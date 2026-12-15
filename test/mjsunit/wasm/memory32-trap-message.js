// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax --wasm-staging
// Flags: --wasm-inlining-call-indirect --wasm-inlining-ignore-call-counts

// OOB loads and 1-byte stores must report a memory access out of bounds trap
// with both explicit checks and the trap handler, in Liftoff and the
// optimizing tier. The second test uses an inlined tail call so the trap
// runtime has to read the faulting instruction's source position rather than
// the call site.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestMemory32DirectTrapMessages() {
  const builder = new WasmModuleBuilder();
  builder.addMemory(1, 1);
  builder.exportMemoryAs('memory');
  builder.addFunction('load_oob', kSig_i_i)
      .addBody([kExprLocalGet, 0, kExprI32LoadMem, 2, 0])
      .exportFunc();
  builder.addFunction('store8_oob', kSig_v_ii)
      .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI32StoreMem8, 0, 0])
      .exportFunc();
  const instance = builder.instantiate();
  const {load_oob, store8_oob} = instance.exports;

  function check() {
    assertTraps(kTrapMemOutOfBounds, () => load_oob(65536));
    assertTraps(kTrapMemOutOfBounds, () => store8_oob(65536, 1));
  }

  check();
  %WasmTierUpFunction(load_oob);
  %WasmTierUpFunction(store8_oob);
  check();
})();

(function TestMemory32InlinedTrapMessage() {
  const builder = new WasmModuleBuilder();
  builder.startRecGroup();
  builder.addArray(kWasmI8, true, kNoSuperType, true);
  builder.endRecGroup();
  const sig5 = builder.addType(makeSig([], [kWasmI32]));
  const callee_017 = builder.addFunction(undefined, sig5);
  const callee_118 = builder.addFunction(undefined, sig5);
  const main = builder.addFunction(undefined, kSig_i_i);
  builder.addMemory(0, 32);
  const table = builder.addTable(kWasmFuncRef, 5, 5);
  builder.addActiveElementSegment(
      table.index, wasmI32Const(0),
      [[kExprRefFunc, callee_017.index], [kExprRefFunc, callee_118.index]],
      kWasmFuncRef);

  callee_017.addLocals(kWasmI32, 1).addBody([
    // Make the return call in main polymorphic.
    kExprI32Const, 1,
    kExprCallFunction, main.index,
    ...wasmI32Const(1),
    ...wasmI32Const(2),
    kSimdPrefix, kExprS128LoadMem, 1, ...wasmSignedLeb(50629),
    kExprDrop, kExprDrop,
  ]);

  callee_118.addBody([...wasmI32Const(-1)]);

  main.addBody([
    kExprLocalGet, 0,
    kExprReturnCallIndirect, sig5, table.index,
  ]);

  builder.addExport('main', main.index);
  const instance = builder.instantiate({});

  function check() {
    assertTraps(kTrapMemOutOfBounds, () => instance.exports.main(0));
  }

  check();
  %WasmTierUpFunction(instance.exports.main);
  check();
})();
