// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax

// Check that OOB recovery follows each memory's compiled strategy. Guard
// regions can coexist with explicit checks (--wasm-enforce-bounds-checks or
// asm.js), as covered by trap-handler-memory-strategy-explicit.js.
//
// On arm64, multi-byte stores keep explicit bounds checks even with the trap
// strategy (kPartialOOBWritesAreNoops is false) to avoid partial writes.
// Other platforms can recover them through the handler.
//
// %IsWasmTrapHandlerEnabled() reports whether the handler is installed, and
// %WasmMemoryUsesTrapHandler(instance, index) reports the memory's strategy.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestPerMemoryTrapHandlerStrategy() {
  // Without an installed handler there is no strategy to compare.
  if (!%IsWasmTrapHandlerEnabled()) return;

  function checkLoad(instance, memory_index, memory, load, oob_addr) {
    const uses_trap = %WasmMemoryUsesTrapHandler(instance, memory_index);
    const has_guard_regions = %WasmMemoryHasGuardRegions(memory);
    assertTrue(!uses_trap || has_guard_regions,
               'trap strategy must have guard regions');
    const before = %GetWasmRecoveredTrapCount();
    assertTraps(kTrapMemOutOfBounds, () => load(oob_addr));
    const after = %GetWasmRecoveredTrapCount();
    if (uses_trap) {
      // The load faults in an uncommitted guard page and is recovered by the
      // signal handler.
      assertTrue(after > before,
                 'trap-strategy memory must recover the trap via the handler');
    } else {
      // The explicit bounds check branches to the throw stub directly.
      assertEquals(before, after,
                   'explicit-check memory must not use the trap handler');
    }
  }

  function checkStore(instance, memory_index, memory, store, oob_addr) {
    const uses_trap = %WasmMemoryUsesTrapHandler(instance, memory_index);
    const before = %GetWasmRecoveredTrapCount();
    assertTraps(kTrapMemOutOfBounds, () => store(oob_addr, 1));
    const after = %GetWasmRecoveredTrapCount();
    if (!uses_trap) {
      assertEquals(before, after,
                   'explicit-check memory must not use the trap handler');
    } else if (%IsWasmPartialOOBWriteNoop()) {
      assertTrue(after > before,
                 'trap-handler store must recover via the handler');
    } else {
      // Multi-byte stores keep an explicit bounds check on arm64.
      assertEquals(before, after,
                   'multi-byte stores must keep explicit bounds checks');
    }
  }

  function buildAndCheck(is64) {
    const builder = new WasmModuleBuilder();
    if (is64) {
      builder.addMemory64(1, 1);
    } else {
      builder.addMemory(1, 1);
    }
    builder.exportMemoryAs('memory');
    const address_type = is64 ? kWasmI64 : kWasmI32;
    builder.addFunction('load_oob', makeSig([address_type], [kWasmI32]))
        .addBody([kExprLocalGet, 0, kExprI32LoadMem, 2, 0])
        .exportFunc();
    builder.addFunction('store_oob', makeSig([address_type, kWasmI32], []))
        .addBody([kExprLocalGet, 0, kExprLocalGet, 1, kExprI32StoreMem, 2, 0])
        .exportFunc();
    const instance = builder.instantiate();
    const memory = instance.exports.memory;
    const load = instance.exports.load_oob;
    const store = instance.exports.store_oob;
    const oob_addr = is64 ? 65536n : 65536;

    checkLoad(instance, 0, memory, load, oob_addr);
    checkStore(instance, 0, memory, store, oob_addr);
    %WasmTierUpFunction(load);
    %WasmTierUpFunction(store);
    checkLoad(instance, 0, memory, load, oob_addr);
    checkStore(instance, 0, memory, store, oob_addr);
  }

  buildAndCheck(false);
  buildAndCheck(true);
})();
