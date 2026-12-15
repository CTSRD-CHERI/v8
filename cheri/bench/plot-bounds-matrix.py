#!/usr/bin/env python3
# Copyright 2026 the V8 project authors. All rights reserved.
# Use of this source code is governed by a BSD-style license that can be
# found in the LICENSE file.
"""Plot wasm memory bounds measurements from run-wasm-memory64-bounds.sh.

Figure 1 shows explicit vs trap-handler medians and per-run ranges as paired
dumbbells, grouped by tier and memory kind. Figure 2 shows the percent change
with the per-run median range against the pre-declared thresholds. The range
is an observed min/max, not a confidence interval.
"""

import argparse
import csv
import json
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D

from campaign_spec import THRESHOLDS, WORKLOADS

TIERS = [("liftoff", "Liftoff"), ("turboshaft", "Turboshaft")]
MEMORIES = [(True, "memory64"), (False, "memory32")]
COLORS = {True: "#0072B2", False: "#D55E00"}  # Okabe-Ito blue / vermillion
NEUTRAL = "#3c4043"
EXPLICIT_RANGE = "#9aa0a6"


def read_data(out_dir, strict, expected_runs):
    summary_path = os.path.join(out_dir, "summary.csv")
    rows = list(csv.DictReader(open(summary_path)))
    summary = {}
    for r in rows:
        summary[(r["config"], r["workload"], r["mem64"] == "true")] = r
    runs = {}
    ns_mismatches = 0
    for tier_key, _ in TIERS:
        for config in (f"{tier_key}_explicit", f"{tier_key}_trap"):
            for run in range(1, expected_runs + 1):
                path = os.path.join(out_dir, f"{config}.run{run}.jsonl")
                if not os.path.exists(path):
                    continue
                for line in open(path):
                    line = line.strip()
                    if not line.startswith("{"):
                        continue
                    obj = json.loads(line)
                    if obj.get("workload") == "sink":
                        continue
                    key = (config, obj["workload"], bool(obj["mem64"]))
                    # Use the benchmark's supplied per-run ns/op. Check that it
                    # agrees with median_ms / ops so a unit error cannot pass
                    # silently.
                    ns = float(obj["ns_per_op"])
                    derived = float(obj["median_ms"]) * 1e6 / float(obj["ops"])
                    if abs(ns - derived) > 1e-6 * max(abs(ns), 1e-12):
                        ns_mismatches += 1
                    runs.setdefault(key, []).append(ns)
    if ns_mismatches:
        print(
            f"warning: {ns_mismatches} run rows disagree with "
            f"median_ms/ops beyond 1e-6 relative",
            file=sys.stderr,
        )

    missing = []
    bad_counts = []
    for tier_key, _ in TIERS:
        for config in (f"{tier_key}_explicit", f"{tier_key}_trap"):
            for workload in WORKLOADS:
                for mem64, _ in MEMORIES:
                    key = (config, workload, mem64)
                    if key not in summary:
                        missing.append(key)
                    n = len(runs.get(key, []))
                    if n != expected_runs:
                        bad_counts.append((key, n))
    if missing or bad_counts:
        msg = []
        if missing:
            msg.append(f"{len(missing)} missing (config, workload, memory) rows")
        if bad_counts:
            msg.append(
                f"{len(bad_counts)} keys do not have {expected_runs} runs "
                f"(e.g. {bad_counts[:3]})"
            )
        text = "; ".join(msg)
        if strict:
            raise SystemExit("incomplete benchmark matrix: " + text)
        print("warning: incomplete benchmark matrix: " + text, file=sys.stderr)
        print(f"warning: plotting {len(summary)} summary rows and "
              f"{len(runs)} run keys anyway", file=sys.stderr)
    return summary, runs


def median_ns(summary, config, workload, mem64):
    row = summary.get((config, workload, mem64))
    return None if row is None else float(row["median_ns_per_op"])


def run_range(runs, config, workload, mem64):
    values = runs.get((config, workload, mem64))
    if not values:
        return None
    return min(values), max(values)


def style(ax):
    ax.grid(axis="x", color="#dadce0", lw=0.7)
    ax.grid(axis="y", visible=False)
    ax.set_axisbelow(True)
    for side in ("top", "right"):
        ax.spines[side].set_visible(False)
    ax.spines["left"].set_color("#bdc1c6")
    ax.spines["bottom"].set_color("#bdc1c6")
    ax.tick_params(colors="#202124", labelsize=8.5)


def paired_values(summary, tier_key, workload, mem64):
    e = median_ns(summary, f"{tier_key}_explicit", workload, mem64)
    t = median_ns(summary, f"{tier_key}_trap", workload, mem64)
    if e is None or t is None:
        return None
    return e, t


def column_x_limits(summary, runs, tier_key):
    values = []
    for mem64, _ in MEMORIES:
        for workload in WORKLOADS:
            pair = paired_values(summary, tier_key, workload, mem64)
            if pair is None:
                continue
            values.extend(pair)
            for config in (f"{tier_key}_explicit", f"{tier_key}_trap"):
                r = run_range(runs, config, workload, mem64)
                if r:
                    values.extend(r)
    if not values:
        return None
    lo, hi = min(values), max(values)
    span = hi - lo if hi > lo else max(hi * 0.05, 1e-9)
    pad = span * 0.06
    # Reserve room on the right for the right-aligned percent annotations.
    return lo - pad, hi + max(3.0 * pad, span * 0.12)


def plot_dumbbells(summary, runs, out, stage):
    fig, axes = plt.subplots(
        2, 2, figsize=(12.0, 8.6), constrained_layout=True, sharex="col"
    )
    column_limits = {}
    for tier_key, _ in TIERS:
        limits = column_x_limits(summary, runs, tier_key)
        if limits:
            column_limits[tier_key] = limits

    for col, (tier_key, tier_name) in enumerate(TIERS):
        for row, (mem64, mem_name) in enumerate(MEMORIES):
            ax = axes[row][col]
            values = []
            for workload in WORKLOADS:
                pair = paired_values(summary, tier_key, workload, mem64)
                if pair is not None:
                    values.append((workload, pair[0], pair[1]))
            if not values:
                ax.set_visible(False)
                continue
            ys = list(range(len(values)))
            for y, (workload, e, t) in zip(ys, values):
                er = run_range(runs, f"{tier_key}_explicit", workload, mem64)
                tr = run_range(runs, f"{tier_key}_trap", workload, mem64)
                if er:
                    ax.plot(er, [y, y], color=EXPLICIT_RANGE, lw=1.0, alpha=0.55)
                if tr:
                    ax.plot(
                        tr, [y, y], color=COLORS[mem64], lw=1.0, alpha=0.28
                    )
                ax.plot([e, t], [y, y], color=COLORS[mem64], lw=1.8, zorder=2)
                ax.scatter(
                    [e],
                    [y],
                    facecolors="white",
                    edgecolors=NEUTRAL,
                    marker="o",
                    s=58,
                    linewidths=1.2,
                    zorder=3,
                )
                ax.scatter(
                    [t],
                    [y],
                    color=COLORS[mem64],
                    marker="o",
                    s=34,
                    zorder=4,
                )
                d = (e - t) / e * 100.0
                ds = "0.0%" if abs(d) < 0.05 else f"{d:+.1f}%"
                ax.annotate(
                    ds,
                    (0.985, y),
                    xycoords=("axes fraction", "data"),
                    ha="right",
                    va="center",
                    fontsize=8.5,
                    color="#202124",
                )
            ax.set_yticks(ys)
            ax.set_yticklabels([w for w, _, _ in values], fontsize=8.5)
            ax.invert_yaxis()
            style(ax)
            if row == 0:
                ax.tick_params(labelbottom=False)
            ax.set_title(
                f"{tier_name} \u2014 {mem_name}", fontsize=10, loc="left"
            )
            if row == 1:
                ax.set_xlabel(
                    "median ns per access (lower is better)", fontsize=9
                )
    for col, (tier_key, _) in enumerate(TIERS):
        if tier_key in column_limits:
            axes[0][col].set_xlim(*column_limits[tier_key])

    handles = [
        Line2D(
            [], [], marker="o", ls="", mfc="white", mec=NEUTRAL, ms=6,
            label="explicit checks",
        ),
        Line2D(
            [], [], marker="o", ls="", color=COLORS[True], ms=6,
            label="trap handler (memory64)",
        ),
        Line2D(
            [], [], marker="o", ls="", color=COLORS[False], ms=6,
            label="trap handler (memory32)",
        ),
        Line2D(
            [], [], color=EXPLICIT_RANGE, lw=1.0,
            label="per-run median range (thin lines)",
        ),
    ]
    fig.legend(
        handles=handles,
        loc="upper center",
        bbox_to_anchor=(0.5, -0.015),
        ncol=4,
        frameon=False,
        fontsize=8.5,
    )
    fig.suptitle(
        f"wasm memory bounds: explicit vs trap-handler checks ({stage})",
        fontsize=12,
        fontweight="bold",
        x=0.01,
        ha="left",
    )
    fig.savefig(out, bbox_inches="tight", metadata={"Date": None})
    plt.close(fig)


def effect_values(summary, runs):
    """Return each facet's median effect and range across trap runs.

    Both use the explicit median as the baseline. Positive percentages mean
    the trap handler is faster.
    """
    facets = {}
    lo = hi = 0.0
    for tier_key, _ in TIERS:
        for mem64, _ in MEMORIES:
            values = []
            for workload in WORKLOADS:
                pair = paired_values(summary, tier_key, workload, mem64)
                if pair is None:
                    continue
                e, t = pair
                d = (e - t) / e * 100.0
                tr = run_range(runs, f"{tier_key}_trap", workload, mem64)
                if tr:
                    run_lo = (e - tr[1]) / e * 100.0
                    run_hi = (e - tr[0]) / e * 100.0
                else:
                    run_lo = run_hi = d
                values.append((workload, d, run_lo, run_hi))
                lo = min(lo, run_lo)
                hi = max(hi, run_hi)
            facets[(tier_key, mem64)] = values
    return facets, lo, hi


def plot_effect_sizes(summary, runs, out, stage):
    facets, data_lo, data_hi = effect_values(summary, runs)
    span = data_hi - data_lo
    # The right margin leaves room for the right-aligned percent annotations.
    xlim = (
        min(data_lo, 0.0) - max(1.0, span * 0.04),
        max(data_hi, 0.0) + max(4.0, span * 0.20),
    )

    fig, axes = plt.subplots(
        2, 2, figsize=(10.0, 7.4), constrained_layout=True, sharex=True
    )
    for col, (tier_key, tier_name) in enumerate(TIERS):
        for row, (mem64, mem_name) in enumerate(MEMORIES):
            ax = axes[row][col]
            values = facets[(tier_key, mem64)]
            if not values:
                ax.set_visible(False)
                continue
            ys = list(range(len(values)))
            ax.axvline(0.0, color=NEUTRAL, lw=1.0)
            th = THRESHOLDS[tier_key]
            ax.axvline(th, color="#1e8e3e", lw=1.2, ls="--")
            ax.axvspan(th, xlim[1], color="#e6f4ea", alpha=0.65, zorder=0)
            for y, (workload, d, lo, hi) in zip(ys, values):
                ax.errorbar(
                    d,
                    y,
                    xerr=[[d - lo], [hi - d]],
                    fmt="o",
                    color=COLORS[mem64],
                    ecolor=EXPLICIT_RANGE,
                    elinewidth=1.2,
                    capsize=2.5,
                    ms=5.5,
                    zorder=3,
                )
                ds = "0.0%" if abs(d) < 0.05 else f"{d:+.1f}%"
                ax.annotate(
                    ds,
                    (0.985, y),
                    xycoords=("axes fraction", "data"),
                    ha="right",
                    va="center",
                    fontsize=8.5,
                )
            ax.set_xlim(*xlim)
            ax.set_yticks(ys)
            ax.set_yticklabels([w for w, _, _, _ in values], fontsize=8.5)
            ax.invert_yaxis()
            style(ax)
            if row == 0:
                ax.tick_params(labelbottom=False)
            ax.set_title(
                f"{tier_name} \u2014 {mem_name} ({th:g}% threshold)",
                fontsize=10,
                loc="left",
            )
            if row == 1:
                ax.set_xlabel(
                    "change vs explicit checks (%; + = trap faster)",
                    fontsize=9,
                )

    handles = [
        Line2D(
            [], [], marker="o", ls="", color=COLORS[True], ms=5.5,
            label="memory64",
        ),
        Line2D(
            [], [], marker="o", ls="", color=COLORS[False], ms=5.5,
            label="memory32",
        ),
        Line2D(
            [], [], color=EXPLICIT_RANGE, lw=1.2, marker="|", ms=6,
            label="range of the trap per-run medians",
        ),
        Line2D(
            [], [], color="#1e8e3e", lw=1.2, ls="--",
            label="pre-declared threshold",
        ),
    ]
    fig.legend(
        handles=handles,
        loc="upper center",
        bbox_to_anchor=(0.5, -0.015),
        ncol=4,
        frameon=False,
        fontsize=8.5,
    )
    fig.suptitle(
        f"effect size and pre-declared thresholds ({stage})",
        fontsize=12,
        fontweight="bold",
        x=0.01,
        ha="left",
    )
    fig.savefig(out, bbox_inches="tight", metadata={"Date": None})
    plt.close(fig)


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("data_dir", help="benchmark output dir with summary.csv")
    ap.add_argument(
        "--plot-dir", default="cheri/bench/plots", help="plot output dir"
    )
    ap.add_argument("--stage", default="final", help="label for the figures")
    ap.add_argument(
        "--strict",
        action="store_true",
        help="fail if the matrix is incomplete instead of warning",
    )
    ap.add_argument(
        "--expect-runs",
        type=int,
        default=3,
        help="number of runs per (config, workload, memory) key (default 3)",
    )
    args = ap.parse_args()
    os.makedirs(args.plot_dir, exist_ok=True)
    summary, runs = read_data(args.data_dir, args.strict, args.expect_runs)
    for name, plot in (
        ("bounds-matrix", plot_dumbbells),
        ("bounds-effect-size", plot_effect_sizes),
    ):
        for ext in ("svg", "png"):
            out = os.path.join(args.plot_dir, f"{name}.{ext}")
            plot(summary, runs, out, args.stage)
    print(f"wrote plots to {args.plot_dir}")


if __name__ == "__main__":
    main()
