// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --liftoff-only

// Regression test for Liftoff restoring a cached memory-start register with an
// 8-byte load on a purecap CHERI target.
//
// Liftoff caches the memory-0 start pointer in a register. On a backward jump
// (br to a loop), if the target label state has that register cached but the
// source state does not (e.g. because a call cleared all cache registers),
// MergeStackWith() reloads it at liftoff-assembler.cc:
//
//     LoadFromInstance(target.cached_mem_start, instance_data,
//                      ToTagged(kMemory0StartOffset), sizeof(size_t));
//
// which selects the 8-byte "Ldr X" case in LoadFromInstance. That is correct
// on non-CHERI targets, where the field is pointer-sized (8 bytes), but on a
// purecap CHERI target kMemory0StartOffset is kSystemPointerSize == 16 bytes
// and the field holds a capability. Writing the X view clears the capability
// tag, so the next memory access through the reloaded register faults with a
// capability tag fault instead of executing.
//
// This test forces the path:
//   1. A memory access before the loop caches the memory-0 start pointer.
//   2. The loop label captures that cache state (Loop() calls
//      CacheState::Split()).
//   3. The loop body's first memory access takes the cached fast path.
//   4. A wasm call clears all Liftoff cache registers.
//   5. The br_if back edge reaches MergeStackWith(kBackwardJump) with the
//      target caching the memory start and the source caching nothing, which
//      triggers the reload above.
//   6. The second iteration's first load uses the reloaded register as the
//      capability base of an i32.load.
//
// On Morello purecap the unfixed code crashes (SIGPROT TAG fault) on the
// second iteration. On other targets, and after switching the reload to
// kSystemPointerSize, the function returns the loop counter.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestBackwardJumpRestoresCachedMemoryStart() {
  const builder = new WasmModuleBuilder();
  builder.addMemory(1, 1);

  // Calling any function clears all Liftoff cache registers.
  const clobber = builder.addFunction('clobber', kSig_v_v).addBody([]);

  builder.addFunction('run', kSig_i_v)
      .addLocals(kWasmI32, 1)
      .addBody([
        // Seed CacheState::cached_mem_start before the loop.
        kExprI32Const, 0,
        kExprI32LoadMem, 0, 0,
        kExprDrop,

        kExprLoop, kWasmVoid,
          // The loop label state was captured with the memory start cached, so
          // this load uses the cached register (the fast path).
          kExprI32Const, 0,
          kExprI32LoadMem, 0, 0,
          kExprDrop,

          // Clear the cache registers; the back edge then has to reload the
          // memory start into the loop label's cached register.
          kExprCallFunction, clobber.index,

          // i = i + 1; if (i < 2) br 0;
          kExprLocalGet, 0,
          kExprI32Const, 1,
          kExprI32Add,
          kExprLocalTee, 0,
          kExprI32Const, 2,
          kExprI32LtU,
          kExprBrIf, 0,
        kExprEnd,

        // The loop must have run exactly twice.
        kExprLocalGet, 0,
      ])
      .exportFunc();

  const instance = builder.instantiate();
  assertEquals(2, instance.exports.run());
})();