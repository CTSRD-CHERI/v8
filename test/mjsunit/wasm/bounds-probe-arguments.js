// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax --fuzzing

// The test-only memory probes must reject bad arguments instead of crashing
// under --fuzzing.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

const builder = new WasmModuleBuilder();
builder.addMemory(1, 1);
builder.exportMemoryAs('memory');
const instance = builder.instantiate();

// Valid arguments report a boolean.
assertEquals(
    'boolean', typeof %WasmMemoryHasGuardRegions(instance.exports.memory));
assertEquals('boolean', typeof %WasmMemoryUsesTrapHandler(instance, 0));
assertEquals('boolean',
             typeof %WasmMemoryTrapHandlerBoundsAreValid(instance, 0));

// Invalid indices and receivers return undefined under --fuzzing.
assertEquals(undefined, %WasmMemoryHasGuardRegions());
assertEquals(undefined, %WasmMemoryHasGuardRegions(null));
assertEquals(undefined, %WasmMemoryHasGuardRegions(instance));

assertEquals(undefined, %WasmMemoryUsesTrapHandler(instance, 1));
assertEquals(undefined, %WasmMemoryUsesTrapHandler(instance, -1));
assertEquals(undefined, %WasmMemoryUsesTrapHandler(instance, 'x'));
assertEquals(undefined, %WasmMemoryUsesTrapHandler(null, 0));

assertEquals(undefined, %WasmMemoryTrapHandlerBoundsAreValid(instance, 1));
assertEquals(undefined, %WasmMemoryTrapHandlerBoundsAreValid(instance, -1));
assertEquals(undefined, %WasmMemoryTrapHandlerBoundsAreValid(instance, 'x'));
assertEquals(undefined, %WasmMemoryTrapHandlerBoundsAreValid(null, 0));
