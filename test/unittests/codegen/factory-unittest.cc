// Copyright 2018 the V8 project authors. All rights reserved.
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include <memory>

#include "include/v8-isolate.h"
#include "src/codegen/code-desc.h"
#include "src/execution/isolate.h"
#include "src/handles/handles-inl.h"
#include "src/heap/heap-inl.h"
#include "src/sandbox/js-dispatch-table-inl.h"
#include "src/snapshot/embedded/embedded-data-inl.h"
#include "test/unittests/test-utils.h"
#include "testing/gtest/include/gtest/gtest.h"

namespace v8 {
namespace internal {

using FactoryCodeBuilderTest = TestWithIsolate;

#if defined(__CHERI_PURE_CAPABILITY__) && V8_TARGET_ARCH_ARM64
TEST_F(FactoryCodeBuilderTest, EmbeddedBuiltinBodyAndEntrypoint) {
  Isolate* isolate = i_isolate();
  constexpr Builtin builtin = Builtin::kInterpreterEntryTrampoline;
  EmbeddedData blob = EmbeddedData::FromBlob(isolate);
  Tagged<Code> code = isolate->builtins()->code(builtin);
  Address start = blob.InstructionStartOf(builtin);
  Address body = code->instruction_start();
  Address entry = code->callable_entry();

  CHECK(V8_CHERI_TAG_GET(start));
  CHECK(!V8_CHERI_SEALED(start));
  CHECK_EQ(V8_CHERI_ADDR_GET(start) & 3, 0);
  CHECK(V8_CHERI_TAG_GET(entry));
  CHECK_EQ(V8_CHERI_SEALED(entry), V8_CHERI_SEALED(blob.code()));
  CHECK_EQ(V8_CHERI_ADDR_GET(entry), V8_CHERI_ADDR_GET(start) + 1);
  CHECK(V8_CHERI_TAG_GET(body));
  CHECK(!V8_CHERI_SEALED(body));
  CHECK_EQ(body, start);
  CHECK_EQ(code->InstructionStart(isolate, entry), start);
  CHECK_EQ(0, code->GetOffsetFromInstructionStart(isolate, entry));
  CHECK(code->contains(isolate, start));
  CHECK(code->contains(isolate, entry));
  CHECK_EQ(code, isolate->heap()->FindCodeForInnerPointer(start));
  CHECK_EQ(code, isolate->heap()->FindCodeForInnerPointer(entry));
}

TEST_F(FactoryCodeBuilderTest, PreallocatedDispatchUsesCallableEntry) {
  Isolate* isolate = i_isolate();
  Tagged<Code> code =
      isolate->builtins()->code(Builtin::kInterpreterEntryTrampoline);

  // Reserve a slot directly so the test also runs without static handles.
  struct TestDispatchTable : JSDispatchTable {
    using JSDispatchTable::AllocateEntry;
  };
  TestDispatchTable table;
  JSDispatchTable::Space space;
  table.Initialize();
  table.InitializeSpace(&space);
  const uint32_t index = table.AllocateEntry(&space);
  const JSDispatchHandle handle(index << kJSDispatchHandleShift);
  table.InitializePreAllocatedEntry(&space, handle, code,
                                    code->parameter_count());
  const Address entry = table.GetEntrypoint(handle);
  table.TearDownSpace(&space);
  table.TearDown();

  const Address code_entry = code->callable_entry();
  CHECK(V8_CHERI_IS_CODE_ENTRY(entry));
  CHECK_EQ(entry, code_entry);
  CHECK_EQ(V8_CHERI_SEALED(entry), V8_CHERI_SEALED(code_entry));
}
#endif

TEST_F(FactoryCodeBuilderTest, Factory_CodeBuilder) {
  // Create a big function that ends up in CODE_LO_SPACE.
  const int instruction_size =
      i_isolate()->heap()->MaxRegularHeapObjectSize(AllocationType::kCode) + 1;
  std::unique_ptr<uint8_t[]> instructions(new uint8_t[instruction_size]);

  CodeDesc desc;
  desc.buffer = instructions.get();
  desc.buffer_size = instruction_size;
  desc.instr_size = instruction_size;
  desc.reloc_size = 0;
  desc.constant_pool_size = 0;
  desc.unwinding_info = nullptr;
  desc.unwinding_info_size = 0;
  desc.origin = nullptr;
  DirectHandle<Code> code =
      Factory::CodeBuilder(i_isolate(), desc, CodeKind::FOR_TESTING).Build();

  CHECK(
      i_isolate()->heap()->InSpace(code->instruction_stream(), CODE_LO_SPACE));
#if VERIFY_HEAP
  Object::ObjectVerify(*code, i_isolate());
#endif
}

// This needs to be large enough to create a new nosnap Isolate, but smaller
// than kMaximalCodeRangeSize so we can recover from the OOM.
constexpr int kInstructionSize = 100 * MB;
static_assert(kInstructionSize < kMaximalCodeRangeSize ||
              !kPlatformRequiresCodeRange);

size_t NearHeapLimitCallback(void* raw_bool, size_t current_heap_limit,
                             size_t initial_heap_limit) {
  bool* oom_triggered = static_cast<bool*>(raw_bool);
  *oom_triggered = true;
  return kInstructionSize * 2;
}

class FactoryCodeBuilderOOMTest : public TestWithIsolate {
 public:
  static void SetUpTestSuite() {
    v8_flags.max_old_space_size = kInstructionSize / MB / 2;  // In MB.
    // Keep semi-space size small so that the heuristics don't think we have
    // enough combined space for the allocation.
    v8_flags.max_semi_space_size = 8;
  }

  void SetUp() override {
    isolate()->heap()->AddNearHeapLimitCallback(NearHeapLimitCallback,
                                                &oom_triggered_);
  }

  bool oom_triggered() const { return oom_triggered_; }

 private:
  bool oom_triggered_ = false;
};

TEST_F(FactoryCodeBuilderOOMTest, Factory_CodeBuilder_BuildOOM) {
  std::unique_ptr<uint8_t[]> instructions(new uint8_t[kInstructionSize]);
  CodeDesc desc;
  desc.instr_size = kInstructionSize;
  desc.buffer = instructions.get();

  const DirectHandle<Code> code =
      Factory::CodeBuilder(i_isolate(), desc, CodeKind::FOR_TESTING).Build();

  CHECK(!code.is_null());
  CHECK(oom_triggered());
}

TEST_F(FactoryCodeBuilderOOMTest, Factory_CodeBuilder_TryBuildOOM) {
  std::unique_ptr<uint8_t[]> instructions(new uint8_t[kInstructionSize]);
  CodeDesc desc;
  desc.instr_size = kInstructionSize;
  desc.buffer = instructions.get();

  const MaybeDirectHandle<Code> code =
      Factory::CodeBuilder(i_isolate(), desc, CodeKind::FOR_TESTING).TryBuild();

  CHECK(code.is_null());
  CHECK(!oom_triggered());
}

}  // namespace internal
}  // namespace v8
