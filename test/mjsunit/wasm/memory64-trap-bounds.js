// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax

// Memory64 trap-handler memories need guard regions. On purecap, the stored
// base must be tagged and cover kMaxMemory64Size, either through exact
// tightening or the mmap fallback.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestMemory64TrapHandlerBounds() {
  if (!%IsWasmTrapHandlerEnabled()) return;

  const builder = new WasmModuleBuilder();
  builder.addMemory64(1, 1);
  builder.exportMemoryAs('memory');
  const instance = builder.instantiate();

  if (!%WasmMemoryUsesTrapHandler(instance, 0)) return;
  assertTrue(%WasmMemoryHasGuardRegions(instance.exports.memory),
             'trap strategy must have guard regions');
  assertTrue(%WasmMemoryTrapHandlerBoundsAreValid(instance, 0),
             'memory64 trap reservation base must be valid');
})();
