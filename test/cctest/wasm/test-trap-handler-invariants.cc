// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "src/base/macros.h"
#include "src/execution/frames.h"
#include "src/wasm/wasm-objects.h"
#include "test/cctest/cctest.h"

namespace v8::internal::wasm {

#if defined(__CHERI_PURE_CAPABILITY__)
TEST(TightenReservationCapabilityFallback) {
  // 2 MiB is representable from a 16-byte-aligned allocation and large
  // enough for the inexact lengths below.
  constexpr size_t kLength = size_t{2} << 20;
  uint8_t* buffer = new uint8_t[kLength];
  uint8_t* cap =
      static_cast<uint8_t*>(V8_CHERI_SET_BOUNDS_EXACT(buffer, kLength));
  CHECK(V8_CHERI_TAG_GET(cap));
  CHECK_EQ(kLength, V8_CHERI_LENGTH_GET(cap));

  // Exact bounds are applied.
  uint8_t* tightened =
      WasmTrustedInstanceData::TightenReservationCapability(cap, 4096);
  CHECK(V8_CHERI_TAG_GET(tightened));
  CHECK_EQ(size_t{4096}, V8_CHERI_LENGTH_GET(tightened));
  CHECK_EQ(V8_CHERI_ADDR_GET(cap), V8_CHERI_ADDR_GET(tightened));

  // (1<<20)+1 is odd and needs a non-zero exponent, so it is not exactly
  // representable. 2*kLength is outside the source bounds. Both make SCBNDSE
  // clear the tag, so the helper must keep the original capability.
  for (size_t length : {(size_t{1} << 20) + 1, size_t{2} * kLength}) {
    uint8_t* fallback =
        WasmTrustedInstanceData::TightenReservationCapability(cap, length);
    CHECK(V8_CHERI_TAG_GET(fallback));
    CHECK_EQ(kLength, V8_CHERI_LENGTH_GET(fallback));
    CHECK_EQ(V8_CHERI_ADDR_GET(cap), V8_CHERI_ADDR_GET(fallback));
  }
  delete[] buffer;
}

#endif  // __CHERI_PURE_CAPABILITY__

TEST(TrapHandlerFaultingFrameScopeRestoresState) {
  Address initial_fp = WasmFrame::TrapHandlerFaultingFrameForTesting();
  int initial_offset = WasmFrame::TrapHandlerFaultingCodeOffsetForTesting();
  {
    WasmFrame::ScopedTrapHandlerFaultingFrame outer(
        static_cast<Address>(0x1000), 11);
    CHECK_EQ(static_cast<Address>(0x1000),
             WasmFrame::TrapHandlerFaultingFrameForTesting());
    CHECK_EQ(11, WasmFrame::TrapHandlerFaultingCodeOffsetForTesting());
    {
      WasmFrame::ScopedTrapHandlerFaultingFrame inner(
          static_cast<Address>(0x2000), 22);
      CHECK_EQ(static_cast<Address>(0x2000),
               WasmFrame::TrapHandlerFaultingFrameForTesting());
      CHECK_EQ(22, WasmFrame::TrapHandlerFaultingCodeOffsetForTesting());
    }
    // The outer override is active again after the inner scope exits.
    CHECK_EQ(static_cast<Address>(0x1000),
             WasmFrame::TrapHandlerFaultingFrameForTesting());
    CHECK_EQ(11, WasmFrame::TrapHandlerFaultingCodeOffsetForTesting());
  }
  CHECK_EQ(initial_fp, WasmFrame::TrapHandlerFaultingFrameForTesting());
  CHECK_EQ(initial_offset,
           WasmFrame::TrapHandlerFaultingCodeOffsetForTesting());
}

}  // namespace v8::internal::wasm
