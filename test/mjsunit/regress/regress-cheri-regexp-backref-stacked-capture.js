// Copyright 2026 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

// Flags: --regexp-tier-up-ticks=0

// Regression test for an untagged capture address in the irregexp ARM64
// back-reference path on a purecap CHERI target.
//
// Irregexp caches the first kNumCachedRegisters (16) capture registers in
// x0-x7. A back-reference to capture group 8 uses start_reg == 16, i.e. the
// first capture pair that lives on the stack, so CheckNotBackReference() and
// CheckNotBackReferenceIgnoreCase() read it through
//
//     __ Ldp(w11, w10, capture_location(start_reg, x10));
//
// capture_location() (regexp-macro-assembler-arm64.cc) only uses the frame
// pointer as the base when the slot offset fits in the signed 7-bit immediate
// of Ldp; otherwise it materializes the address in a scratch register:
//
//     __ Add(scratch.C() /* c10 */, frame_pointer() /* c29 */, offset);
//     return MemOperand(scratch);
//
// On a purecap CHERI target kSystemPointerSize is 16, so the frame locals are
// 16-byte slots and kFirstCaptureOnStackOffset is -168: even the first stacked
// capture pair is out of int7 range. The scratch is a capability scratch and
// must be written through its C view. Deriving the address in the X view (as
// this code previously did) emits a plain integer subtraction
// ("sub x10, x29, #0xa8"), which clears c10's tag; the following Ldp from
// [x10] then dereferences an untagged capability and raises SIGPROT
// CHERI_TAG_FAULT.
//
// Debug builds used to stop earlier, while emitting the instruction, at
// assembler-arm64-inl.h's AreSameSizeAndType(rd, rn) check (X destination,
// C source). Both failures were the same missing capability-preserving add.
//
// The test forces the JIT path: with --regexp-tier-up-ticks=0 the regexp is
// compiled to native code on its first execution instead of starting in the
// bytecode interpreter. The subject is varied so the results cache cannot
// short-circuit execution, and both the Latin1 and UC16 regexp code objects
// are compiled (a two-byte subject forces the latter).

(function TestBackReferenceToStackedCapture() {
  const re = /(a)(a)(a)(a)(a)(a)(a)(a)\8/;
  for (let i = 0; i < 10; i++) {
    const subject = 'a'.repeat(16 + i);
    const result = re.exec(subject);
    assertNotNull(result, 'iteration ' + i);
    assertEquals('a'.repeat(9), result[0], 'iteration ' + i);
    assertEquals('a', result[8], 'iteration ' + i);
  }

  // Force compilation of the UC16 native code as well.
  const twoByteSubject = 'a'.repeat(31) + '\u1234';
  const result = re.exec(twoByteSubject);
  assertNotNull(result);
  assertEquals('a'.repeat(9), result[0]);
})();

(function TestIgnoreCaseBackReferenceToStackedCapture() {
  const re = /(a)(a)(a)(a)(a)(a)(a)(a)\8/i;
  const subject = 'a'.repeat(32);
  const result = re.exec(subject);
  assertNotNull(result);
  assertEquals('a'.repeat(9), result[0]);
  assertEquals('a', result[8]);
})();