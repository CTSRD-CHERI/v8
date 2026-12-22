// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax --wasm-staging

// Bulk-memory operations still use explicit runtime bounds checks when loads
// and stores use the trap handler. Test memory32 and memory64, including that
// partially out-of-bounds operations trap without writing.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

const kGuardPageSize = 65536;

function BuildBulkModule(use_memory64) {
  const builder = new WasmModuleBuilder();
  const iptr = use_memory64 ? kWasmI64 : kWasmI32;
  const add = use_memory64 ?
      (min, max) => builder.addMemory64(min, max) :
      (min, max) => builder.addMemory(min, max);
  add(1, 1);
  builder.exportMemoryAs('memory');
  builder.addPassiveDataSegment(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);

  builder.addFunction('fill', makeSig([iptr, kWasmI32, iptr], []))
      .addBody([
        kExprLocalGet, 0, kExprLocalGet, 1, kExprLocalGet, 2,
        kNumericPrefix, kExprMemoryFill, 0,
      ])
      .exportFunc();
  builder.addFunction('copy', makeSig([iptr, iptr, iptr], []))
      .addBody([
        kExprLocalGet, 0, kExprLocalGet, 1, kExprLocalGet, 2,
        kNumericPrefix, kExprMemoryCopy, 0, 0,
      ])
      .exportFunc();
  // The data-segment source and length of memory.init are i32 even for a
  // 64-bit memory. Only the destination index widens.
  builder.addFunction('init', makeSig([iptr, kWasmI32, kWasmI32], []))
      .addBody([
        kExprLocalGet, 0, kExprLocalGet, 1, kExprLocalGet, 2,
        kNumericPrefix, kExprMemoryInit, 0, 0,
      ])
      .exportFunc();
  return builder.instantiate();
}

function TestBulkMemory(use_memory64) {
  const name = use_memory64 ? 'memory64' : 'memory32';
  print('Testing bulk memory on ' + name);
  const instance = BuildBulkModule(use_memory64);
  const memory = instance.exports.memory;
  const view = new Uint8Array(memory.buffer);
  const max = kGuardPageSize;
  const n = use_memory64 ? BigInt : Number;
  const fill = instance.exports.fill;
  const copy = instance.exports.copy;
  const init = instance.exports.init;
  const is_zero = (from, to) => view.subarray(from, to).every((b) => b === 0);
  const is_byte = (from, to, value) =>
      view.subarray(from, to).every((b) => b === value);

  print('  guard regions: ' + %WasmMemoryHasGuardRegions(memory) +
        ', trap strategy: ' + %WasmMemoryUsesTrapHandler(instance, 0));

  // In-bounds operations work.
  fill(n(max - 16), 0x41, n(16));
  assertTrue(is_byte(max - 16, max, 0x41), name + ' fill in bounds');
  fill(n(max - 16), 0, n(16));
  copy(n(max - 16), n(0), n(16));
  assertTrue(is_zero(max - 16, max), name + ' copy in bounds');
  init(n(max - 16), 0, 16);
  assertTrue(
      view.subarray(max - 16, max).every((b, i) => b === i + 1),
      name + ' init in bounds');

  // memory.fill with a partially in-bounds destination traps without
  // writing the in-bounds prefix.
  fill(n(0), 0, n(max));
  assertTraps(
      kTrapMemOutOfBounds, () => fill(n(max - 8), 0x42, n(16)));
  assertTrue(is_zero(max - 8, max), name + ' fill OOB leaves prefix');

  // memory.copy: out-of-bounds destination and out-of-bounds source both
  // trap without writing.
  fill(n(0), 0x55, n(16));
  assertTraps(
      kTrapMemOutOfBounds, () => copy(n(max - 8), n(0), n(16)));
  assertTrue(is_zero(max - 8, max), name + ' copy OOB dst leaves prefix');
  assertTraps(
      kTrapMemOutOfBounds, () => copy(n(0), n(max - 8), n(16)));
  assertTrue(is_byte(0, 16, 0x55), name + ' copy OOB src leaves dst');

  // memory.init: out-of-bounds destination and out-of-bounds source trap
  // without writing.
  fill(n(0), 0x33, n(16));
  assertTraps(
      kTrapMemOutOfBounds, () => init(n(max - 8), 0, 16));
  assertTrue(is_zero(max - 8, max), name + ' init OOB dst leaves prefix');
  assertTraps(
      kTrapMemOutOfBounds, () => init(n(0), 8, 16));
  assertTrue(is_byte(0, 16, 0x33), name + ' init OOB src leaves dst');
}

TestBulkMemory(false);
TestBulkMemory(true);
