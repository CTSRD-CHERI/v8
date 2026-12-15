#!/usr/bin/env python3
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.
"""Check a wasm bounds measurement campaign.

The input directory is produced by cheri/bench/run-wasm-memory64-bounds.sh and
must contain effects.csv and run-order.csv. Campaign failures (too few runs,
high run-median CV, missing guard regions, wrong bounds strategy, high load)
exit 1. Performance thresholds are reported, not enforced.
"""

import argparse
import csv
import json
import os
import statistics
import sys

from campaign_spec import (
    LOAD_WORKLOADS,
    STORE_MAX_REGRESSION_PCT,
    STORE_WORKLOADS,
    THRESHOLDS,
    WORKLOADS,
)


def read_csv(path):
    with open(path, newline="") as f:
        return list(csv.DictReader(f))


def sample_drift(data_dir):
    """Largest first-five vs last-five median drift per workload record."""
    drifts = []
    path = os.path.join(data_dir, "raw.jsonl")
    if not os.path.exists(path):
        return drifts
    for line in open(path):
        line = line.strip()
        if not line.startswith("{"):
            continue
        obj = json.loads(line)
        samples = obj.get("samples_ms") or []
        if len(samples) < 10:
            continue
        first = statistics.median(samples[:5])
        last = statistics.median(samples[-5:])
        all_median = statistics.median(samples)
        if all_median == 0:
            continue
        drifts.append((
            abs(last - first) / all_median * 100.0,
            obj.get("config"),
            obj.get("workload"),
            obj.get("mem64"),
            obj.get("run"),
        ))
    return sorted(drifts, reverse=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("data_dir", help="campaign output directory")
    ap.add_argument(
        "--expect-runs", type=int, default=5, help="expected runs (default 5)"
    )
    ap.add_argument(
        "--max-load",
        type=float,
        default=1.0,
        help="maximum accepted 1-minute load average (default 1.0)",
    )
    ap.add_argument(
        "--max-cv",
        type=float,
        default=5.0,
        help="maximum accepted run-median CV in percent (default 5)",
    )
    args = ap.parse_args()

    effects_path = os.path.join(args.data_dir, "effects.csv")
    if not os.path.exists(effects_path):
        print("missing " + effects_path, file=sys.stderr)
        return 1
    effects = read_csv(effects_path)
    if not effects:
        print("empty effects.csv", file=sys.stderr)
        return 1

    valid = True
    print("campaign quality")
    expected_workloads = set(WORKLOADS)
    for tier in THRESHOLDS:
        for memory in ("memory64", "memory32"):
            workloads = {
                r["workload"] for r in effects
                if r["tier"] == tier and r["memory"] == memory
            }
            if workloads != expected_workloads:
                valid = False
                print(
                    f"  FAIL {tier}/{memory}: workloads "
                    f"missing={sorted(expected_workloads - workloads)} "
                    f"unexpected={sorted(workloads - expected_workloads)}"
                )
    for row in effects:
        tag = f"{row['tier']}/{row['memory']}/{row['workload']}"
        runs = int(row["paired_runs"])
        ecv = float(row["explicit_cv_pct"])
        tcv = float(row["trap_cv_pct"])
        guards = (row["explicit_guard"], row["trap_guard"])
        strategies = (row["explicit_trap_handler"], row["trap_trap_handler"])
        problems = []
        if runs < args.expect_runs:
            problems.append(f"only {runs} paired runs")
        if ecv > args.max_cv or tcv > args.max_cv:
            problems.append(f"CV explicit {ecv:.2f}% trap {tcv:.2f}%")
        if guards != ("true", "true"):
            problems.append(f"guard regions {guards}")
        if strategies != ("false", "true"):
            problems.append(f"strategy explicit/trap {strategies}")
        if problems:
            valid = False
            print(f"  FAIL {tag}: " + "; ".join(problems))
    if valid:
        print(f"  OK: {len(effects)} workload rows, "
              f"{args.expect_runs}+ paired runs, CV <= {args.max_cv:g}%, "
              f"guard regions and explicit/trap strategies certified")

    run_order_path = os.path.join(args.data_dir, "run-order.csv")
    if os.path.exists(run_order_path):
        orders = read_csv(run_order_path)
        loads = [
            float(row[field])
            for field in ("load1_before", "load1_after")
            for row in orders
            if row.get(field)
        ]
        if loads:
            max_load = max(loads)
            print(f"background load: max 1-minute load average {max_load:.2f} "
                  f"(limit {args.max_load:g})")
            if max_load > args.max_load:
                valid = False
                print("  FAIL: campaign ran above the load limit")
    else:
        valid = False
        print("  FAIL: no run-order.csv; load and order not recorded")

    print("performance decision (worst run per workload group)")
    for tier, threshold in sorted(THRESHOLDS.items()):
        for memory in ("memory64", "memory32"):
            rows = [
                r for r in effects
                if r["tier"] == tier and r["memory"] == memory
            ]
            load_rows = [r for r in rows if r["workload"] in LOAD_WORKLOADS]
            store_rows = [r for r in rows if r["workload"] in STORE_WORKLOADS]
            if not load_rows or not store_rows:
                continue
            worst_load = min(float(r["paired_min_pct"]) for r in load_rows)
            best_load = max(float(r["effect_pct"]) for r in load_rows)
            meets = worst_load >= threshold
            print(f"  {tier}/{memory}: load worst-run {worst_load:+.1f}% "
                  f"(median up to {best_load:+.1f}%) vs {threshold:g}% -> "
                  f"{'MET' if meets else 'NOT MET'}")
            worst_store = min(float(r["paired_min_pct"]) for r in store_rows)
            store_ok = worst_store >= -STORE_MAX_REGRESSION_PCT
            print(f"    stores worst-run {worst_store:+.1f}% "
                  f"(limit -{STORE_MAX_REGRESSION_PCT:g}%) -> "
                  f"{'OK' if store_ok else 'REGRESSION'}")

    drifts = sample_drift(args.data_dir)
    if drifts:
        print("steady-state check: first-five vs last-five median drift")
        drift, config, workload, mem64, run = drifts[0]
        print(f"  max {drift:.2f}% ({config}/{workload}/mem64={mem64}/run{run})")
        print(f"  records with >5% drift: "
              f"{sum(1 for d in drifts if d[0] > 5.0)}/{len(drifts)}")
    else:
        print("steady-state check: no per-sample data in raw.jsonl")

    print("campaign valid" if valid else "campaign INVALID")
    return 0 if valid else 1


if __name__ == "__main__":
    sys.exit(main())
