#!/usr/bin/env python3
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.
"""Workloads and thresholds shared by the wasm bounds campaign tools."""

LOAD_WORKLOADS = [
    "load_i32_off0",
    "load_i32_off8",
    "load_i32_off4k",
    "load_i8_off0",
]
STORE_WORKLOADS = ["store_i32_off0", "store_i32_off8", "store_i8_off0"]
WORKLOADS = LOAD_WORKLOADS + STORE_WORKLOADS
THRESHOLDS = {"liftoff": 5.0, "turboshaft": 1.0}
STORE_MAX_REGRESSION_PCT = 2.0
