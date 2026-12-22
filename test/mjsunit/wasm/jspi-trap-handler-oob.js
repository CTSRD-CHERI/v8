// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --wasm-trap-handler

// An out-of-bounds access after a JSPI suspension runs on the resumed stack.
// It must still trap through the wasm trap handler and throw a RuntimeError,
// not trip the central-stack CHECK in Runtime_TrapHandlerThrowWasmError.

d8.file.execute('test/mjsunit/wasm/wasm-module-builder.js');

(function TestOutOfBoundsAfterResume() {
  const builder = new WasmModuleBuilder();
  builder.addMemory(1, 1);
  const suspend = builder.addImport('m', 'suspend', kSig_v_v);
  builder.addFunction('test', kSig_i_i)
      .addBody([
        kExprCallFunction, suspend,
        kExprLocalGet, 0,
        kExprI32LoadMem, 2, 0,
      ])
      .exportFunc();
  const suspending = new WebAssembly.Suspending(() => Promise.resolve());
  const instance = builder.instantiate({m: {suspend: suspending}});
  const wrapped = WebAssembly.promising(instance.exports.test);
  assertPromiseResult(wrapped(65536),
    () => { throw new Error('expected a wasm trap'); },
    e => { assertInstanceof(e, WebAssembly.RuntimeError); });
})();
