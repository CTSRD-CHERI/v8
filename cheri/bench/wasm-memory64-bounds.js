// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Measure memory64 load/store throughput, trap cost, and instantiation time.
// Use memory32 as a control.
//
// For example, run from the V8 root with Liftoff and explicit bounds checks.
//   out/morello-uncompr-release/d8 --allow-natives-syntax --liftoff-only \
//       --wasm-enforce-bounds-checks cheri/bench/wasm-memory64-bounds.js
//
// Output is one JSON object per workload on stdout.
// cheri/bench/run-wasm-memory64-bounds.sh runs the matrix and aggregates it.
//
// Each loop advances a local address by the access size, exercising dynamic
// bounds checks. The *_off8 and *_off4k workloads use nonzero static offsets.
//
// Each throughput workload reports all 15 timed samples after 5 warm-ups.
// Before warm-up, loads compile and must sum to zero on zeroed memory.
// Stores verify the first and last writes after timing.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

const kMemPages = 1;
const kMemSize = kMemPages * kPageSize;
const kWarmup = 5;
const kSamples = 15;
const kCallsPerSample = 200;
const kTrapCount = 1000;

// Workload parameters are shared by module construction and measurement so
// names and access patterns cannot drift.
const LOAD_WORKLOADS = [
  {name: 'load_i32_off0', offset: 0, opcode: kExprI32LoadMem, align: 2,
   step: 4},
  {name: 'load_i32_off8', offset: 8, opcode: kExprI32LoadMem, align: 2,
   step: 4},
  {name: 'load_i8_off0', offset: 0, opcode: kExprI32LoadMem8U, align: 0,
   step: 1},
  {name: 'load_i32_off4k', offset: 4096, opcode: kExprI32LoadMem,
   align: 2, step: 4},
];
const STORE_WORKLOADS = [
  {name: 'store_i32_off0', offset: 0, opcode: kExprI32StoreMem, align: 2,
   step: 4, value: 0x12345678},
  {name: 'store_i32_off8', offset: 8, opcode: kExprI32StoreMem, align: 2,
   step: 4, value: 0x12345678},
  {name: 'store_i8_off0', offset: 0, opcode: kExprI32StoreMem8, align: 0,
   step: 1, value: 0x5a},
];

let sink = 0;
// guard_regions describes allocation and trap_handler describes the compiled
// strategy. --wasm-enforce-bounds-checks keeps guard regions while compiling
// explicit checks. %IsWasmTrapHandlerEnabled() reports installation.
const guardRegions = {};
const trapHandler = {};

function report(workload, mem64, stats, ops) {
  print(JSON.stringify({
    workload,
    mem64,
    guard_regions: guardRegions[mem64],
    trap_handler: trapHandler[mem64],
    median_ms: stats.median,
    min_ms: stats.min,
    max_ms: stats.max,
    samples_ms: stats.samples,
    ops,
    ns_per_op: stats.median * 1e6 / ops,
  }));
}

function timeMedian(fn) {
  for (let i = 0; i < kWarmup; i++) fn();
  const samples = [];
  for (let i = 0; i < kSamples; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  const raw = samples.slice();
  samples.sort((a, b) => a - b);
  return {
    median: samples[kSamples >> 1],
    min: samples[0],
    max: samples[kSamples - 1],
    samples: raw,
  };
}

// Local layout for the loops: params are addr=0 and n=1, local sum=2.
function emitAddrAdd(is64, step) {
  if (is64) {
    return [kExprLocalGet, 0, kExprI64Const, step, kExprI64Add,
            kExprLocalSet, 0];
  }
  return [kExprLocalGet, 0, kExprI32Const, step, kExprI32Add,
          kExprLocalSet, 0];
}

function addLoadLoop(builder, name, is64, offset, opcode, align, step) {
  const addrType = is64 ? kWasmI64 : kWasmI32;
  const body = [
    kExprI32Const, 0, kExprLocalSet, 2,
    kExprBlock, kWasmVoid,
      kExprLoop, kWasmVoid,
        // if (n == 0) break
        kExprLocalGet, 1, kExprI32Eqz, kExprBrIf, 1,
        // sum += load(addr + offset)
        kExprLocalGet, 2,
        kExprLocalGet, 0, opcode, align, ...wasmSignedLeb64(offset),
        kExprI32Add,
        kExprLocalSet, 2,
        // addr += step
        ...emitAddrAdd(is64, step),
        // n -= 1
        kExprLocalGet, 1, kExprI32Const, 1, kExprI32Sub, kExprLocalSet, 1,
        kExprBr, 0,
      kExprEnd,
    kExprEnd,
    kExprLocalGet, 2,
  ];
  builder.addFunction(name, makeSig([addrType, kWasmI32], [kWasmI32]))
      .addLocals(kWasmI32, 1)
      .addBody(body)
      .exportFunc();
}

function addStoreLoop(builder, name, is64, offset, opcode, align, step,
                      value) {
  const addrType = is64 ? kWasmI64 : kWasmI32;
  const body = [
    kExprBlock, kWasmVoid,
      kExprLoop, kWasmVoid,
        // if (n == 0) break
        kExprLocalGet, 1, kExprI32Eqz, kExprBrIf, 1,
        // store(addr + offset, value)
        kExprLocalGet, 0, kExprI32Const, ...wasmSignedLeb(value), opcode, align,
        ...wasmSignedLeb64(offset),
        // addr += step
        ...emitAddrAdd(is64, step),
        // n -= 1
        kExprLocalGet, 1, kExprI32Const, 1, kExprI32Sub, kExprLocalSet, 1,
        kExprBr, 0,
      kExprEnd,
    kExprEnd,
    kExprI32Const, 0,
  ];
  builder.addFunction(name, makeSig([addrType, kWasmI32], [kWasmI32]))
      .addBody(body)
      .exportFunc();
}

function buildModules() {
  const result = {};
  for (const is64 of [false, true]) {
    const builder = new WasmModuleBuilder();
    if (is64) {
      builder.addMemory64(kMemPages, kMemPages);
    } else {
      builder.addMemory(kMemPages, kMemPages);
    }
    builder.exportMemoryAs('memory');

    // Suffix the function names so `--print-wasm-code` output can be
    // attributed to the memory32 or memory64 module unambiguously.
    const suffix = is64 ? '_m64' : '_m32';
    for (const w of LOAD_WORKLOADS) {
      addLoadLoop(builder, w.name + suffix, is64, w.offset, w.opcode, w.align,
                  w.step);
    }
    for (const w of STORE_WORKLOADS) {
      addStoreLoop(builder, w.name + suffix, is64, w.offset, w.opcode, w.align,
                   w.step, w.value);
    }
    builder.addFunction('load_oob' + suffix,
                        makeSig([is64 ? kWasmI64 : kWasmI32], [kWasmI32]))
        .addBody([kExprLocalGet, 0, kExprI32LoadMem, 2, 0])
        .exportFunc();

    const instance = builder.instantiate();
    guardRegions[is64] =
        %WasmMemoryHasGuardRegions(instance.exports.memory);
    trapHandler[is64] = %WasmMemoryUsesTrapHandler(instance, 0);
    result[is64] = instance;
  }
  return result;
}

// Number of loads/stores a loop can perform at a given static offset/step.
function loopCount(offset, step) {
  return Math.floor((kMemSize - offset) / step);
}

function runLoadWorkload(modules, is64, baseName, offset, step) {
  const exports = modules[is64].exports;
  const name = baseName + (is64 ? '_m64' : '_m32');
  const fn = exports[name];
  const addr = is64 ? 0n : 0;
  const count = loopCount(offset, step);
  const ops = kCallsPerSample * count;
  // Compile before warm-up and verify that loads from zeroed memory sum to 0.
  const check = fn(addr, count) | 0;
  if (check !== 0) {
    throw new Error(name + ': loads returned ' + check + ', expected 0');
  }
  const stats = timeMedian(() => {
    let local = 0;
    for (let r = 0; r < kCallsPerSample; r++) {
      local = (local + fn(addr, count)) | 0;
    }
    sink ^= local;
  });
  report(baseName, is64, stats, ops);
}

function runStoreWorkload(modules, is64, baseName, offset, step, opcode, value) {
  const exports = modules[is64].exports;
  const name = baseName + (is64 ? '_m64' : '_m32');
  const fn = exports[name];
  const addr = is64 ? 0n : 0;
  const count = loopCount(offset, step);
  const ops = kCallsPerSample * count;
  const stats = timeMedian(() => {
    for (let r = 0; r < kCallsPerSample; r++) fn(addr, count);
  });
  // Verify the first and last writes to catch incorrect store codegen.
  const memory = modules[is64].exports.memory;
  const view = new Uint8Array(memory.buffer);
  const last = offset + step * (count - 1);
  if (opcode === kExprI32StoreMem) {
    const dv = new DataView(memory.buffer);
    if (dv.getUint32(offset, true) !== (value >>> 0) ||
        dv.getUint32(last, true) !== (value >>> 0)) {
      throw new Error(name + ': i32 store check failed');
    }
  } else if (view[offset] !== value || view[last] !== value) {
    throw new Error(name + ': i8 store check failed');
  }
  report(baseName, is64, stats, ops);
}

function runTrapWorkload(modules, is64) {
  const exports = modules[is64].exports;
  const fn = exports[is64 ? 'load_oob_m64' : 'load_oob_m32'];
  // One past the end: explicit checks and guard pages both trap.
  const oobAddr = is64 ? BigInt(kMemSize) : kMemSize;
  // Warm up the trap path.
  for (let i = 0; i < 10; i++) {
    try { fn(oobAddr); } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
    }
  }
  const start = performance.now();
  for (let i = 0; i < kTrapCount; i++) {
    let trapped = false;
    try {
      fn(oobAddr);
    } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      trapped = true;
    }
    if (!trapped) throw new Error('expected a wasm trap');
  }
  const elapsed = performance.now() - start;
  print(JSON.stringify({
    workload: 'trap_1000',
    mem64: is64,
    guard_regions: guardRegions[is64],
    trap_handler: trapHandler[is64],
    median_ms: elapsed,
    min_ms: elapsed,
    max_ms: elapsed,
    samples_ms: [elapsed],
    ops: kTrapCount,
    ns_per_op: elapsed * 1e6 / kTrapCount,
  }));
}

function runInstantiationWorkload(is64, count) {
  const builder = new WasmModuleBuilder();
  if (is64) {
    builder.addMemory64(kMemPages, kMemPages);
  } else {
    builder.addMemory(kMemPages, kMemPages);
  }
  const module = new WebAssembly.Module(builder.toBuffer());
  // Keep the warm-up and timed instances alive through the measurement so
  // their memories stay allocated.
  const instances = [];
  instances.push(new WebAssembly.Instance(module));
  const start = performance.now();
  for (let i = 0; i < count; i++) {
    instances.push(new WebAssembly.Instance(module));
  }
  const elapsed = performance.now() - start;
  sink ^= instances.length;
  print(JSON.stringify({
    workload: `instantiate_${count}`,
    mem64: is64,
    guard_regions: guardRegions[is64],
    trap_handler: trapHandler[is64],
    median_ms: elapsed,
    min_ms: elapsed,
    max_ms: elapsed,
    samples_ms: [elapsed],
    ops: count,
    ns_per_op: elapsed * 1e6 / count,
  }));
}

const modules = buildModules();

for (const is64 of [false, true]) {
  for (const w of LOAD_WORKLOADS) {
    runLoadWorkload(modules, is64, w.name, w.offset, w.step);
  }
  for (const w of STORE_WORKLOADS) {
    runStoreWorkload(modules, is64, w.name, w.offset, w.step, w.opcode,
                     w.value);
  }
  runTrapWorkload(modules, is64);
  runInstantiationWorkload(is64, 1);
  runInstantiationWorkload(is64, 10);
}

print(JSON.stringify({workload: 'sink', mem64: false, sink}));
