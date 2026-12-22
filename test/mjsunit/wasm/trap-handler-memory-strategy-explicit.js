// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --allow-natives-syntax --wasm-enforce-bounds-checks

// Run the shared strategy test with explicit bounds checks.

d8.file.execute('test/mjsunit/wasm/trap-handler-memory-strategy.js');
