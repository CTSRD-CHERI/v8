// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax

// Smoke tests for the memory64 effective-address overflow rule.
//
// The spec computes `ea = i + memarg.offset` in 65 bits and traps when
// `ea + access_size > len(mem)`. A wrapping implementation would alias huge
// indices back into memory: `i32.load offset=4` with `i = -4` computes 2^64
// and reads address 0 instead of trapping. Every index below is an i64
// parameter so the compiler cannot constant-fold the bounds check.
//
// Each case runs on Liftoff and again after forcing Turboshaft with
// %WasmTierUpFunction.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestMemory64EffectiveAddressOverflow() {
const kMemPages = 1;
const kMemSize = kMemPages * kPageSize;
// i64, i64 -> void
const kSig_v_ll = makeSig([kWasmI64, kWasmI64], []);

function expectTrap(fn, ...args) {
  assertTraps(kTrapMemOutOfBounds, () => fn(...args));
}

function expectStoreTrap(fn, index, value, bytes, alias, width) {
  // Make the alias target recognizable so a non-trapping store is visible.
  bytes.fill(0x5a, alias, alias + width);
  const before = Array.from(bytes.slice(alias, alias + width));
  assertTraps(kTrapMemOutOfBounds, () => fn(index, value));
  assertEquals(before, Array.from(bytes.slice(alias, alias + width)),
               `store at alias ${alias} must not modify memory`);
}

// Runs all checks on the Liftoff code, forces `fn` to Turboshaft, then runs
// them again.
function checkBothTiers(fn, checks) {
  for (const check of checks) check();
  %WasmTierUpFunction(fn);
  for (const check of checks) check();
}

const builder = new WasmModuleBuilder();
builder.addMemory64(kMemPages, kMemPages);
builder.exportMemoryAs('memory');

function addLoad32(name, offset) {
  builder.addFunction(name, kSig_i_l)
      .addBody(
          [kExprLocalGet, 0, kExprI32LoadMem, 2, ...wasmSignedLeb64(offset)])
      .exportFunc();
}
function addLoad64(name, offset) {
  builder.addFunction(name, kSig_l_l)
      .addBody(
          [kExprLocalGet, 0, kExprI64LoadMem, 3, ...wasmSignedLeb64(offset)])
      .exportFunc();
}
function addStore32(name, offset) {
  builder.addFunction(name, kSig_v_li)
      .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI32StoreMem, 2,
                ...wasmSignedLeb64(offset)])
      .exportFunc();
}
function addStore64(name, offset) {
  builder.addFunction(name, kSig_v_ll)
      .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI64StoreMem, 3,
                ...wasmSignedLeb64(offset)])
      .exportFunc();
}
function addStore8(name, offset) {
  builder.addFunction(name, kSig_v_li)
      .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI32StoreMem8, 0,
                ...wasmSignedLeb64(offset)])
      .exportFunc();
}

// Small offsets: the wrap window is addresses [0, offset).
addLoad32('load32_off0', 0);
addLoad32('load32_off1', 1);
addLoad32('load32_off4', 4);
addLoad32('load32_off25', 25);
// Large but statically in-bounds offsets (offset + access_size <= 64 KiB).
addLoad32('load32_off65532', 65532);
addLoad64('load64_off8', 8);
addLoad64('load64_off65528', 65528);
// Statically out of bounds: these must still instantiate and trap at runtime.
addLoad32('load32_off65533', 65533);
addLoad32('load32_off4294967295', 0xFFFFFFFF);

addStore32('store32_off4', 4);
addStore32('store32_off65532', 65532);
addStore64('store64_off8', 8);
addStore8('store8_off1', 1);

// Atomics force the explicit bounds-check path even for kTrapHandler memories.
builder.addFunction('atomic_load32_off4', kSig_i_l)
    .addBody([kExprLocalGet, 0, kAtomicPrefix, kExprI32AtomicLoad, 2,
              ...wasmSignedLeb64(4)])
    .exportFunc();

const instance = builder.instantiate();
const memory = instance.exports.memory;
const bytes = new Uint8Array(memory.buffer);
const view = new DataView(memory.buffer);
const {load32_off0, load32_off1, load32_off4, load32_off25,
       load32_off65532, load64_off8, load64_off65528, load32_off65533,
       load32_off4294967295, store32_off4, store32_off65532, store64_off8,
       store8_off1, atomic_load32_off4} = instance.exports;

(function TestLoads() {
  // offset=0: no wrap is possible, but an address near the top of the u64
  // range still must trap.
  checkBothTiers(load32_off0, [
    () => expectTrap(load32_off0, -1n),
    () => {  // boundary control: the last valid word.
      view.setInt32(kMemSize - 4, 0x0badf00d, true);
      assertEquals(0x0badf00d, load32_off0(BigInt(kMemSize - 4)));
    },
    () => expectTrap(load32_off0, BigInt(kMemSize - 3)),
  ]);

  // offset=1: i=-1 gives ea = 2^64, aliasing address 0.
  checkBothTiers(load32_off1, [
    () => expectTrap(load32_off1, -1n),
    () => {
      view.setInt32(1, 0x0badf00d, true);
      assertEquals(0x0badf00d, load32_off1(0n));
    },
  ]);

  // offset=4: i in [-4, -1] aliases addresses [0, 3].
  checkBothTiers(load32_off4, [
    () => expectTrap(load32_off4, -4n),
    () => expectTrap(load32_off4, -3n),
    () => expectTrap(load32_off4, -2n),
    () => expectTrap(load32_off4, -1n),
    // No overflow (ea = 2^64 - 1), but still out of bounds.
    () => expectTrap(load32_off4, -5n),
    () => {
      view.setInt32(4, 0x0badf00d, true);
      assertEquals(0x0badf00d, load32_off4(0n));
    },
    () => {
      view.setInt32(kMemSize - 4, 0x11223344, true);
      assertEquals(0x11223344, load32_off4(BigInt(kMemSize - 8)));
    },
    () => expectTrap(load32_off4, BigInt(kMemSize - 4)),
  ]);

  // offset=25: i in [-25, -1] aliases addresses [0, 24].
  checkBothTiers(load32_off25, [
    () => expectTrap(load32_off25, -25n),
    () => expectTrap(load32_off25, -1n),
    () => expectTrap(load32_off25, -26n),
  ]);

  // offset=65532: the largest offset for a 4-byte load on a 64 KiB memory.
  // Every i in [-65532, -1] wraps. -1 aliases the last valid word start.
  checkBothTiers(load32_off65532, [
    () => expectTrap(load32_off65532, -65532n),
    () => expectTrap(load32_off65532, -65524n),
    () => expectTrap(load32_off65532, -1n),
    () => expectTrap(load32_off65532, -65533n),
    () => {
      view.setInt32(65532, 0x0badf00d, true);
      assertEquals(0x0badf00d, load32_off65532(0n));
    },
    () => expectTrap(load32_off65532, 1n),
    () => expectTrap(load32_off65532, 4n),
  ]);

  // i64 load, offset=8: i in [-8, -1] aliases [0, 7].
  checkBothTiers(load64_off8, [
    () => expectTrap(load64_off8, -8n),
    () => expectTrap(load64_off8, -1n),
    () => expectTrap(load64_off8, -9n),
    () => {
      view.setBigInt64(8, 0x1122334455667788n, true);
      assertEquals(0x1122334455667788n, load64_off8(0n));
    },
    () => {
      view.setBigInt64(kMemSize - 8, 0x0123456789abcdefn, true);
      assertEquals(0x0123456789abcdefn, load64_off8(BigInt(kMemSize - 16)));
    },
    () => expectTrap(load64_off8, BigInt(kMemSize - 8)),
  ]);

  // i64 load, offset=65528: the largest offset for an 8-byte load.
  checkBothTiers(load64_off65528, [
    () => expectTrap(load64_off65528, -65528n),
    () => expectTrap(load64_off65528, -65520n),
    () => expectTrap(load64_off65528, -1n),
    () => {
      view.setBigInt64(65528, 0x1122334455667788n, true);
      assertEquals(0x1122334455667788n, load64_off65528(0n));
    },
    () => expectTrap(load64_off65528, 8n),
  ]);

  // Statically out-of-bounds offsets must still be accepted at instantiation
  // and trap at runtime.
  checkBothTiers(load32_off65533, [
    () => expectTrap(load32_off65533, 0n),
    () => expectTrap(load32_off65533, -1n),
  ]);
  checkBothTiers(load32_off4294967295, [
    () => expectTrap(load32_off4294967295, 0n),
    () => expectTrap(load32_off4294967295, -1n),
  ]);
})();

(function TestStores() {
  // offset=4: a wrapping store would write address 0..3.
  checkBothTiers(store32_off4, [
    () => expectStoreTrap(store32_off4, -4n, 0xdeadbeef, bytes, 0, 4),
    () => expectStoreTrap(store32_off4, -1n, 0xdeadbeef, bytes, 3, 4),
    () => {  // valid boundary store at the last word.
      store32_off4(BigInt(kMemSize - 8), 0x0badf00d);
      assertEquals(0x0badf00d, view.getInt32(kMemSize - 4, true));
    },
  ]);

  // offset=65532: i=-1 aliases address 65531, i=-65532 aliases address 0.
  checkBothTiers(store32_off65532, [
    () => expectStoreTrap(store32_off65532, -65532n, 0xdeadbeef, bytes, 0, 4),
    () => expectStoreTrap(store32_off65532, -1n, 0xdeadbeef, bytes, 65531, 4),
    () => {
      store32_off65532(0n, 0x0badf00d);
      assertEquals(0x0badf00d, view.getInt32(65532, true));
    },
  ]);

  // i64 store, offset=8.
  checkBothTiers(store64_off8, [
    () => expectStoreTrap(store64_off8, -8n, 0xdeadbeefdeadbeefn, bytes, 0, 8),
    () => expectStoreTrap(store64_off8, -1n, 0xdeadbeefdeadbeefn, bytes, 7, 8),
    () => {
      store64_off8(BigInt(kMemSize - 16), 0x0badf00d0badf00dn);
      assertEquals(0x0badf00d0badf00dn,
                   view.getBigInt64(kMemSize - 8, true));
    },
  ]);

  // 1-byte store, offset=1.
  checkBothTiers(store8_off1, [
    () => expectStoreTrap(store8_off1, -1n, 0x99, bytes, 0, 1),
    () => {
      store8_off1(BigInt(kMemSize - 2), 0x99);
      assertEquals(0x99, bytes[kMemSize - 1]);
    },
  ]);
})();

(function TestAtomicLoad() {
  // Atomics check alignment before bounds, so keep the wrap aliases aligned
  // and test the unaligned alias separately with its own trap message.
  checkBothTiers(atomic_load32_off4, [
    () => expectTrap(atomic_load32_off4, -4n),  // alias 0, aligned
    () => expectTrap(atomic_load32_off4, -8n),  // ea = 2^64 - 4, no overflow
    () => assertTraps(kTrapUnalignedAccess,
                      () => atomic_load32_off4(-1n)),  // alias 3
    () => {
      view.setInt32(4, 0x0badf00d, true);
      assertEquals(0x0badf00d, atomic_load32_off4(0n));
    },
  ]);
})();

(function TestMultiMemory() {
  const builder = new WasmModuleBuilder();
  builder.addMemory64(kMemPages, kMemPages);  // memory 0
  builder.addMemory64(kMemPages, kMemPages);  // memory 1
  builder.exportMemoryAs('mem0', 0);
  builder.exportMemoryAs('mem1', 1);

  // With multiple memories, memargs carry the memory index.
  builder.addFunction('load32_m1_off4', kSig_i_l)
      .addBody([kExprLocalGet, 0, kExprI32LoadMem, 0x40, 1,
                ...wasmSignedLeb64(4)])
      .exportFunc();
  builder.addFunction('store32_m1_off4', kSig_v_li)
      .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI32StoreMem, 0x40, 1,
                ...wasmSignedLeb64(4)])
      .exportFunc();

  const instance = builder.instantiate();
  const mem1 = instance.exports.mem1;
  const view1 = new DataView(mem1.buffer);
  const bytes1 = new Uint8Array(mem1.buffer);
  const {load32_m1_off4, store32_m1_off4} = instance.exports;

  checkBothTiers(load32_m1_off4, [
    () => expectTrap(load32_m1_off4, -4n),
    () => expectTrap(load32_m1_off4, -1n),
    () => {
      view1.setInt32(4, 0x0badf00d, true);
      assertEquals(0x0badf00d, load32_m1_off4(0n));
    },
  ]);

  checkBothTiers(store32_m1_off4, [
    () => expectStoreTrap(store32_m1_off4, -4n, 0xdeadbeef, bytes1, 0, 4),
    () => {
      store32_m1_off4(0n, 0x0badf00d);
      assertEquals(0x0badf00d, view1.getInt32(4, true));
    },
  ]);
})();

})();  // TestMemory64EffectiveAddressOverflow
