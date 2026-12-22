#!/bin/sh
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.
#
# Run the wasm memory bounds benchmark across tiers and strategies, then
# aggregate the results.
#
# Usage
#   cheri/bench/run-wasm-memory64-bounds.sh <d8> [output-dir]
#
# Set RUNS=5 for the final measurement gate (default 3). Even runs reverse
# config order to reduce bias from drift across measurements.
#
# A typical path for the synced d8 on a Morello test machine is
#   ~/cv8/v8/out/morello-uncompr-release/d8
#
# Configurations
#   liftoff_explicit      --liftoff-only --wasm-enforce-bounds-checks
#   turboshaft_explicit   --no-liftoff  --wasm-enforce-bounds-checks
#   liftoff_trap          --liftoff-only --wasm-trap-handler
#   turboshaft_trap       --no-liftoff  --wasm-trap-handler
#
# Trap configs require trap-handler support. --wasm-enforce-bounds-checks
# keeps guard regions while generating explicit checks, so both strategies
# use the same allocation layout in one binary.
#
# Files written under <output-dir>
#   <config>.run<N>.jsonl / .err      raw per-run benchmark output
#   raw.jsonl                         the same records with config/run labels
#   summary.csv                       median of the per-run medians
#   effects.csv                       paired trap-vs-explicit effects
#   run-order.csv                     run order, epochs, load averages
#   environment.txt                   host, kernel, d8 identity, load
#   code-size.csv                     static code size of benchmark loops
#   <config>.disasm.txt               --print-wasm-code output (one run)

set -eu

if [ "$#" -lt 1 ]; then
  echo "usage: $0 <d8> [output-dir]" >&2
  exit 2
fi

D8=$1
case "$D8" in
  /*) ;;
  *) D8="$(pwd)/$D8" ;;
esac
if [ ! -x "$D8" ]; then
  echo "d8 is not executable: $D8" >&2
  exit 1
fi

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
OUT=${2:-"$ROOT/cheri/bench/results"}
case "$OUT" in
  /*) ;;
  *) OUT="$(pwd)/$OUT" ;;
esac
BENCH="$ROOT/cheri/bench/wasm-memory64-bounds.js"
RUNS=${RUNS:-3}
mkdir -p "$OUT"
# The benchmark JS resolves test/mjsunit/... against the process CWD.
cd "$ROOT"

{
  date
  uname -a
  sysctl kern.osrelease hw.model hw.ncpu hw.physmem 2>/dev/null || true
  echo "d8: $D8"
  sha256sum "$D8" 2>/dev/null || sha256 -q "$D8" 2>/dev/null || true
  echo "cpuset: $(command -v cpuset || echo none)"
  echo "pmcstat: $(command -v pmcstat || echo none)"
  uptime
} > "$OUT/environment.txt" 2>&1
echo "run,config,start_epoch,end_epoch,load1_before,load1_after" \
    > "$OUT/run-order.csv"

if command -v cpuset >/dev/null 2>&1; then
  run_d8() { cpuset -l 0 "$D8" "$@"; }
else
  run_d8() { "$D8" "$@"; }
fi

if run_d8 --wasm-trap-handler --allow-natives-syntax \
    -e 'if (!%IsWasmTrapHandlerEnabled()) quit(1);' >/dev/null 2>&1; then
  has_trap=1
else
  has_trap=0
  echo "trap handler not supported by this d8; running explicit configs only" >&2
fi

configs="liftoff_explicit turboshaft_explicit"
if [ "$has_trap" = 1 ]; then
  configs="$configs liftoff_trap turboshaft_trap"
fi

flags_for() {
  case "$1" in
    liftoff_explicit) echo "--liftoff-only --wasm-enforce-bounds-checks" ;;
    turboshaft_explicit) echo "--no-liftoff --wasm-enforce-bounds-checks" ;;
    liftoff_trap) echo "--liftoff-only --wasm-trap-handler" ;;
    turboshaft_trap) echo "--no-liftoff --wasm-trap-handler" ;;
    *) echo "unknown config: $1" >&2; exit 2 ;;
  esac
}

load1() {
  uptime | sed -e 's/.*load averages*: *//' -e 's/,.*//'
}
failed=0
run=1
while [ "$run" -le "$RUNS" ]; do
  if [ $((run % 2)) -eq 0 ]; then
    order=$(printf '%s\n' $configs | awk \
        '{a[NR]=$0} END {for (i=NR;i>=1;i--) printf "%s%s", a[i], (i>1?" ":"")}')
  else
    order=$configs
  fi
  for config in $order; do
    flags=$(flags_for "$config")
    echo "== $config run $run ($flags)" >&2
    start=$(date +%s)
    before=$(load1)
    if ! run_d8 $flags --allow-natives-syntax "$BENCH" \
        > "$OUT/$config.run$run.jsonl" \
        2> "$OUT/$config.run$run.err"; then
      echo "run failed: $config run $run (see $OUT/$config.run$run.err)" >&2
      failed=1
    fi
    end=$(date +%s)
    after=$(load1)
    echo "$run,$config,$start,$end,$before,$after" >> "$OUT/run-order.csv"
  done
  run=$((run + 1))
done
uptime >> "$OUT/environment.txt" 2>&1

# Each throughput run reports the median of 15 samples. summary.csv takes
# the median across runs, raw.jsonl keeps every run record, and effects.csv
# pairs the strategies by run.
PYTHONPATH="$ROOT/cheri/bench${PYTHONPATH:+:$PYTHONPATH}" \
python3 - "$OUT" "$RUNS" $configs <<'PY' || failed=1
import json
import os
import statistics
import sys

from campaign_spec import WORKLOADS

out = sys.argv[1]
runs_expected = int(sys.argv[2])
configs = sys.argv[3:]

records = []
for config in configs:
    for run in range(1, runs_expected + 1):
        path = os.path.join(out, f'{config}.run{run}.jsonl')
        if not os.path.exists(path):
            continue
        for line in open(path):
            line = line.strip()
            if not line.startswith('{'):
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError:
                continue
            obj['config'] = config
            obj['run'] = run
            records.append(obj)

raw_path = os.path.join(out, 'raw.jsonl')
with open(raw_path, 'w') as f:
    for obj in records:
        f.write(json.dumps(obj, sort_keys=True) + '\n')
print('wrote ' + raw_path, file=sys.stderr)

data = {}
for obj in records:
    if obj.get('workload') == 'sink':
        continue
    key = (obj['config'], obj['workload'], bool(obj['mem64']))
    data.setdefault(key, []).append(obj)

rows = []
short = 0
for (config, workload, mem64), objs in sorted(data.items()):
    if len(objs) != runs_expected:
        short += 1
    guard_regions = objs[0].get('guard_regions')
    if guard_regions is None:
        guard_regions = 'n/a'
    else:
        guard_regions = str(bool(guard_regions)).lower()
    trap_handler = objs[0].get('trap_handler')
    if trap_handler is None:
        trap_handler = 'n/a'
    else:
        trap_handler = str(bool(trap_handler)).lower()
    rows.append((
        config,
        workload,
        str(mem64).lower(),
        guard_regions,
        trap_handler,
        statistics.median(o['median_ms'] for o in objs),
        min(o['min_ms'] for o in objs),
        max(o['max_ms'] for o in objs),
        statistics.median(o['ns_per_op'] for o in objs),
        len(objs),
    ))

path = os.path.join(out, 'summary.csv')
with open(path, 'w') as f:
    f.write('config,workload,mem64,guard_regions,trap_handler,median_ms,'
            'min_ms,max_ms,median_ns_per_op,runs\n')
    for row in rows:
        f.write(','.join(str(x) for x in row) + '\n')
print('wrote ' + path, file=sys.stderr)

effects_path = os.path.join(out, 'effects.csv')
with open(effects_path, 'w') as f:
    f.write('tier,memory,workload,explicit_ns_per_op,trap_ns_per_op,'
            'effect_pct,paired_median_pct,paired_min_pct,paired_max_pct,'
            'paired_runs,explicit_cv_pct,trap_cv_pct,'
            'explicit_guard,trap_guard,'
            'explicit_trap_handler,trap_trap_handler\n')
    for tier in ('liftoff', 'turboshaft'):
        ecfg = tier + '_explicit'
        tcfg = tier + '_trap'
        if ecfg not in configs or tcfg not in configs:
            continue
        for mem64 in (True, False):
            for workload in WORKLOADS:
                e_by_run = {
                    o['run']: o
                    for o in data.get((ecfg, workload, mem64), [])
                }
                t_by_run = {
                    o['run']: o
                    for o in data.get((tcfg, workload, mem64), [])
                }
                common = sorted(set(e_by_run) & set(t_by_run))
                if not common:
                    continue
                e_vals = [e_by_run[r]['ns_per_op'] for r in common]
                t_vals = [t_by_run[r]['ns_per_op'] for r in common]
                e_med = statistics.median(e_vals)
                t_med = statistics.median(t_vals)
                effect = (e_med - t_med) / e_med * 100.0
                paired = [
                    (explicit - trap) / explicit * 100.0
                    for explicit, trap in zip(e_vals, t_vals)
                ]

                def cv(values):
                    mean = statistics.mean(values)
                    if len(values) < 2 or mean == 0:
                        return 0.0
                    return statistics.pstdev(values) / mean * 100.0

                e_guard = str(
                    bool(e_by_run[common[0]].get('guard_regions'))).lower()
                t_guard = str(
                    bool(t_by_run[common[0]].get('guard_regions'))).lower()
                e_trap = str(
                    bool(e_by_run[common[0]].get('trap_handler'))).lower()
                t_trap = str(
                    bool(t_by_run[common[0]].get('trap_handler'))).lower()
                f.write(','.join(str(x) for x in (
                    tier, 'memory64' if mem64 else 'memory32', workload,
                    e_med, t_med, effect, statistics.median(paired),
                    min(paired), max(paired), len(common),
                    cv(e_vals), cv(t_vals), e_guard, t_guard, e_trap, t_trap,
                )) + '\n')
print('wrote ' + effects_path, file=sys.stderr)
if short:
    print(f'warning: {short} (config, workload, memory) keys do not have '
          f'{runs_expected} runs', file=sys.stderr)
    sys.exit(2)
PY

# Collect static sizes for the hot loops from "Instructions (size = N ...)".
# This purecap build omits instruction bytes under --print-wasm-code, and
# Morello lacks hwpmc for dynamic instruction counts.
for config in $configs; do
  flags=$(flags_for "$config")
  run_d8 $flags --allow-natives-syntax --print-wasm-code "$BENCH" \
      > "$OUT/$config.disasm.txt" 2>&1 || true
done

python3 - "$OUT" $configs <<'PY'
import os
import re
import sys

out = sys.argv[1]
configs = sys.argv[2:]
functions = [
    'load_i32_off0_m64',
    'load_i32_off0_m32',
    'store_i32_off0_m64',
    'store_i32_off0_m32',
    'store_i32_off8_m64',
    'store_i32_off8_m32',
]
size_re = re.compile(r'Instructions \(size = (\d+)')
path = os.path.join(out, 'code-size.csv')
missing = False
with open(path, 'w') as w:
    w.write('config,function,code_bytes\n')
    for config in configs:
        disasm = os.path.join(out, config + '.disasm.txt')
        if not os.path.exists(disasm):
            continue
        lines = open(disasm, errors='ignore').read().splitlines()
        for fn in functions:
            start = None
            for i, line in enumerate(lines):
                if line.strip() == 'name: ' + fn:
                    start = i
                    break
            if start is None:
                continue
            size = None
            for line in lines[start:]:
                if line.startswith('--- End code ---'):
                    break
                m = size_re.search(line)
                if m:
                    size = int(m.group(1))
                    break
            if size is None:
                missing = True
                w.write(f'{config},{fn},n/a\n')
            else:
                w.write(f'{config},{fn},{size}\n')
if missing:
    print('note: some functions had no "Instructions (size = ...)" line; '
          'recorded as n/a', file=sys.stderr)
print('wrote ' + path, file=sys.stderr)
PY

echo "results in $OUT" >&2
exit "$failed"
