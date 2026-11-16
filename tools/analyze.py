#!/usr/bin/env python3
"""
Turn results/procs.csv and results/runs.csv (written by tools/runexp.py) into
the figures and the numbers used in the report.

    python tools/analyze.py [results-dir] [output-dir]

Writes one PNG per figure into <output-dir> and every number quoted in the
report into <output-dir>/numbers.json.

Runs with the same kernel configuration and the same schedtest command are
pooled, whichever experiment they were run for, so every setting is reported
with one number (e.g. MLFQ's mix workload appears in E1, E5 and E9).
"""

import json
import math
import os
import sys
from decimal import ROUND_HALF_UP, Decimal

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RES = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "results")
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "report", "figures")
os.makedirs(OUT, exist_ok=True)

POLICIES = ["RR", "PRIORITY", "LOTTERY", "MLFQ"]
# Categorical slots 1-4 of the reference palette, in fixed order, one per
# policy everywhere in the report.  Validated (adjacent pairs) for light mode.
COLOR = {"RR": "#2a78d6", "PRIORITY": "#eb6834", "LOTTERY": "#1baf7a",
         "MLFQ": "#eda100"}
SINGLE = "#2a78d6"                      # single-series charts
# Ordinal blue ramp (steps 250 / 450 / 650) for the three lower-priority
# children, which are ordered by priority.
ORDINAL = ["#86b6ef", "#2a78d6", "#104281"]
INK, INK2, MUTED = "#0b0b0b", "#52514e", "#898781"
GRID, AXIS = "#e1e0d9", "#c3c2b7"

plt.rcParams.update({
    "font.family": ["Segoe UI", "DejaVu Sans", "sans-serif"],
    "font.size": 8.5,
    "axes.edgecolor": AXIS,
    "axes.linewidth": 0.8,
    "axes.labelcolor": INK2,
    "axes.titlesize": 9,
    "axes.titleweight": "bold",
    "axes.titlecolor": INK,
    "axes.titlelocation": "left",
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "axes.grid.axis": "y",
    "grid.color": GRID,
    "grid.linewidth": 0.6,
    "xtick.color": MUTED,
    "ytick.color": MUTED,
    "xtick.labelcolor": INK2,
    "ytick.labelcolor": INK2,
    "legend.frameon": False,
    "legend.fontsize": 8,
    "figure.facecolor": "white",
    "axes.facecolor": "white",
    "savefig.dpi": 300,
    "savefig.bbox": "tight",
})

# ------------------------------------------------------------------ data
procs = pd.read_csv(os.path.join(RES, "procs.csv"))
runs = pd.read_csv(os.path.join(RES, "runs.csv"))
runs["run_key"] = runs["config"] + "/" + runs["run"].astype(str)
procs["run_key"] = procs["config"] + "/" + procs["run"].astype(str)

# A run's signature: everything that determines what it measured.
SIG = ["policy", "ncpu", "tick_cycles", "q0", "q1", "q2", "boost", "aging",
       "strict", "workload", "nproc", "units"]
runs["sig"] = runs[SIG].astype(str).agg("|".join, axis=1)
procs = procs.join(runs.set_index("run_key")[["sig", "policy", "nproc", "units",
                                              "boost"]], on="run_key")
assert procs.sig.notna().all(), "a process row has no matching run row"

for c in ["turn_us", "resp_us", "run_us", "wait_us", "wake_us", "wake_max_us"]:
    procs[c.replace("_us", "_ms")] = procs[c] / 1000.0
procs["share"] = procs.run_us / procs.groupby("run_key").run_us.transform("sum")

numbers = {"total": dict(runs=len(runs), procs=len(procs),
                         configs=int(runs.config.nunique()))}

# ------------------------------------------------------------------ calibration
# Every boot starts with schedtest cpu 1 10: one process, ten units of work,
# alone on the CPU.  Its CPU time per unit says how fast the host ran QEMU in
# that boot.
cal = procs[(procs.workload == "cpu") & (procs.nproc == 1) & (procs.units == 10)]
boot_unit = (cal.groupby("config").run_ms.mean() / 10).rename("unit_ms")
UNIT_REF = float(boot_unit.mean())
numbers["calib"] = dict(
    boots=int(len(boot_unit)), mean=float(boot_unit.mean()),
    sd=float(boot_unit.std()), min=float(boot_unit.min()),
    max=float(boot_unit.max()),
    spread_pct=float((boot_unit.max() / boot_unit.min() - 1) * 100),
    # Most boots run at about the same speed; a few are slowed by other work
    # on the host.  Count the boots within 10% of the median and the slow ones.
    median=float(boot_unit.median()),
    within10=int(((boot_unit / boot_unit.median() - 1).abs() <= 0.10).sum()),
    slow=sorted(float(v) for v in boot_unit[boot_unit > 1.10 * boot_unit.median()]),
    slow_configs=sorted(boot_unit[boot_unit > 1.10 * boot_unit.median()].index))
procs = procs.join(boot_unit, on="config")
# Calibration runs are not part of any experiment.
procs = procs[~((procs.workload == "cpu") & (procs.nproc == 1) & (procs.units == 10))]
runs = runs[~((runs.workload == "cpu") & (runs.nproc == 1) & (runs.units == 10))]
numbers["total"] = dict(runs=len(runs), procs=len(procs),
                        configs=int(runs.config.nunique()))


def boots_of(config):
    """Rows of `runs` from the boot named `config`, or from all its boots
    (config-a, config-b, ...) when the experiment used several."""
    return (runs.config == config) | runs.config.str.startswith(config + "-")


def pooled(config, workload, nproc=None, units=None):
    """Process rows of every run with the same signature as `config` running
    `workload` (optionally with this nproc/units), whichever boot it is in."""
    r = runs[boots_of(config) & (runs.workload == workload)]
    if nproc is not None:
        r = r[r.nproc == nproc]
    if units is not None:
        r = r[r.units == units]
    sigs = r.sig.unique()
    assert len(sigs) == 1, f"{config} {workload}: {len(sigs)} signatures"
    return procs[procs.sig == sigs[0]]


def pooled_runs(config, workload, nproc=None, units=None):
    r = runs[boots_of(config) & (runs.workload == workload)]
    if nproc is not None:
        r = r[r.nproc == nproc]
    if units is not None:
        r = r[r.units == units]
    return runs[runs.sig.isin(r.sig.unique())]


def per_run(df, fn):
    """fn applied to each run: one value per run."""
    return df.groupby("run_key").apply(fn, include_groups=False)


def stat(series, digits=None):
    """Mean, standard deviation and count.  Stored at full precision (the
    report rounds, like the figures, from the unrounded value, so the two
    cannot disagree by double rounding); `digits` is accepted for
    readability at the call sites but no longer used."""
    s = series.dropna()
    return dict(mean=round(float(s.mean()), 6),
                sd=round(float(s.std(ddof=1)), 6) if len(s) > 1 else 0.0,
                n=int(len(s)))


def wake_latency(d):
    """Mean wakeup latency (ms) of the interactive processes of one run."""
    io = d[d.kind.isin(["io", "phase", "gamer"])]
    return io.wake_ms.sum() / io.nwake.sum() if io.nwake.sum() else float("nan")


def share_error(d):
    """Mean |share - ticket ratio| of one run, in percentage points."""
    return float((d.share - d.tickets / d.tickets.sum()).abs().mean() * 100)


def jain(x):
    x = list(x)
    return sum(x) ** 2 / (len(x) * sum(v * v for v in x))


# ------------------------------------------------------------------ drawing
def half_up(v, fmt):
    """Format v rounding halves up, as the report's text does (Python's
    format() rounds halves to even, so 608.5 would print as 608 in a figure
    and 609 in the text)."""
    digits = int(fmt.split(".")[1][0]) if "." in fmt else 0
    q = Decimal(1).scaleb(-digits)
    return fmt.format(float(Decimal(repr(float(v))).quantize(q, rounding=ROUND_HALF_UP)))


def bar_labels(ax, bars, fmt="{:.0f}", tops=None):
    """Values at the bar tips (the relief for the two low-contrast slots);
    tops puts a label above an error bar instead of the bar end."""
    for i, b in enumerate(bars):
        h = b.get_height()
        if not math.isfinite(h):
            continue
        y = tops[i] if tops is not None and math.isfinite(tops[i]) else h
        ax.annotate(half_up(h, fmt), (b.get_x() + b.get_width() / 2, y),
                    xytext=(0, 2), textcoords="offset points", ha="center",
                    va="bottom", fontsize=6.5, color=INK2)


def bars(ax, labels, values, errs=None, colors=SINGLE, fmt="{:.0f}",
         width=0.5, label=True):
    b = ax.bar(range(len(values)), values, width, color=colors, zorder=2,
               yerr=errs, error_kw=dict(ecolor=INK2, elinewidth=0.7,
                                        capsize=1.5))
    if label:
        tops = [v + (e or 0) for v, e in zip(values, errs)] if errs else None
        bar_labels(ax, b, fmt, tops)
    ax.set_xticks(range(len(values)))
    ax.set_xticklabels(labels)
    ax.tick_params(axis="x", length=0)
    return b


def grouped(ax, groups, series, values, colors, width=0.8, fmt="{:.0f}",
            errs=None, label_groups=None, label_series=None):
    """Grouped columns: groups on x, one column per series, with surface gaps.
    Values are labelled only for label_groups x label_series."""
    n = len(series)
    w = width / n
    for i, s in enumerate(series):
        xs = [g + (i - (n - 1) / 2) * w for g in range(len(groups))]
        ys = values[s]
        e = errs[s] if errs else None
        b = ax.bar(xs, ys, w * 0.86, color=colors[s], label=s, zorder=2,
                   yerr=e, error_kw=dict(ecolor=INK2, elinewidth=0.7,
                                         capsize=1.5))
        if label_series is not None and s not in label_series:
            continue
        keep = [j for j in range(len(groups))
                if label_groups is None or j in label_groups]
        bar_labels(ax, [b[j] for j in keep], fmt,
                   [ys[j] + (e[j] if e else 0) for j in keep])
    ax.set_xticks(range(len(groups)))
    ax.set_xticklabels(groups)
    ax.tick_params(axis="x", length=0)


def save(fig, name):
    fig.tight_layout()
    fig.savefig(os.path.join(OUT, name))
    plt.close(fig)


# ------------------------------------------------------------------ E1
WL = ["cpu", "io", "mix"]
WL_ARGS = {"cpu": (4, 6), "io": (4, 6), "mix": (6, 4)}
numbers["baseline"] = {}
turn, resp, turn_e, resp_e = {}, {}, {}, {}
for p in POLICIES:
    turn[p], resp[p], turn_e[p], resp_e[p] = [], [], [], []
    for w in WL:
        d = pooled(f"baseline-{p}", w, *WL_ARGS[w])
        t = per_run(d, lambda g: g.turn_ms.mean())
        r = per_run(d, lambda g: g.resp_ms.mean())
        q = per_run(d, lambda g: g.wait_ms.mean())
        turn[p].append(t.mean())
        resp[p].append(r.mean())
        turn_e[p].append(t.std())
        resp_e[p].append(r.std())
        numbers["baseline"].setdefault(p, {})[w] = dict(
            turnaround=stat(t), response=stat(r), waiting=stat(q))

# CPU time per unit of schedtest work: every CPU-bound child of the cpu
# workload does 6 units.  The same under every policy if the accounting is
# right; any difference comes from the host's speed in the boots involved.
numbers["unit_ms"] = {p: stat(pooled(f"baseline-{p}", "cpu", 4, 6).run_ms / 6, 1)
                      for p in POLICIES}

# Boot-to-boot: the per-boot mean of the cpu workload's turnaround, and the
# turnaround divided by that boot's speed (calibration unit / mean unit).
numbers["baseline_boots"] = {}
numbers["baseline_norm"] = {}
for p in POLICIES:
    for w in WL:
        d = pooled(f"baseline-{p}", w, *WL_ARGS[w])
        per = per_run(d, lambda g: g.turn_ms.mean())
        speed = per_run(d, lambda g: g.unit_ms.iloc[0] / UNIT_REF)
        numbers["baseline_norm"].setdefault(p, {})[w] = stat(per / speed)
        numbers["baseline_boots"].setdefault(p, {})[w] = [
            float(v) for v in d.groupby("config").apply(
                lambda g: g.groupby("run_key").turn_ms.mean().mean(),
                include_groups=False)]

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.5))
grouped(axes[0], WL, POLICIES, turn, COLOR, errs=turn_e, label_groups=[2],
        label_series=["RR", "MLFQ"])
axes[0].set_title("Average turnaround time (ms)")
grouped(axes[1], WL, POLICIES, resp, COLOR, errs=resp_e, label_groups=[0])
axes[1].set_title("Average response time (ms)")
axes[0].legend(ncol=4, loc="upper left", bbox_to_anchor=(0, -0.1))
save(fig, "fig_baseline.png")

# ------------------------------------------------------------------ E4 + wakeup
numbers["wake"] = {}
lat = {p: [] for p in POLICIES}
lsd = {p: [] for p in POLICIES}
for p in POLICIES:
    for key, cfg in [("0.1 s", f"baseline-{p}"), ("10 ms", f"tick10-{p}")]:
        v = per_run(pooled(cfg, "mix", 6, 4), wake_latency)
        numbers["wake"].setdefault(p, {})[key] = stat(v)
        lat[p].append(v.mean())
        lsd[p].append(v.std())

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
for k, (ax, lab) in enumerate(zip(axes, ["0.1 s tick", "10 ms tick"])):
    bars(ax, POLICIES, [lat[p][k] for p in POLICIES],
         [lsd[p][k] for p in POLICIES], [COLOR[p] for p in POLICIES], "{:.1f}")
    ax.set_title(f"Wakeup latency of I/O-bound children (ms), {lab}")
save(fig, "fig_wakeup.png")

# MLFQ's spread in mix: does a boost tick fall inside the run?
d = pooled("baseline-MLFQ", "mix", 6, 4)
with_b, without_b = [], []
for _, g in d.groupby("run_key"):
    period = int(g.boost.iloc[0])
    lo, hi = int(g.ctime.min()), int(g.etime.max())
    hit = period > 0 and any(t % period == 0 for t in range(lo, hi + 1))
    (with_b if hit else without_b).append(wake_latency(g))
numbers["mlfq_mix_boost"] = dict(
    period=int(d.boost.iloc[0]),
    with_boost=stat(pd.Series(with_b)), without_boost=stat(pd.Series(without_b)))

# The same setting measured in different boots: do they agree?
numbers["crossboot"] = {
    cfg: stat(per_run(d[d.config == cfg], wake_latency), 1)
    for cfg in sorted(d.config.unique())}
numbers["crossboot_unit"] = {cfg: float(boot_unit[cfg])
                             for cfg in sorted(d.config.unique())}

# Tick sampling versus the time counter, for I/O-bound processes.
numbers["sampling"] = {}
for key, cfg, tick_ms in [("0.1 s", "baseline", 100.0), ("10 ms", "tick10", 10.0)]:
    io = pd.concat([pooled(f"{cfg}-{p}", "io", 4, 6) for p in POLICIES])
    numbers["sampling"][key] = dict(
        tick_run_ms=round(float((io.rtime * tick_ms).mean()), 1),
        counter_run_ms=round(float(io.run_ms.mean()), 1),
        tick_sleep_ms=round(float((io.stime * tick_ms).mean()), 1),
        tick_wait_ms=round(float((io.wtime * tick_ms).mean()), 1),
        counter_wait_ms=round(float(io.wait_ms.mean()), 1))

# ------------------------------------------------------------------ E2
numbers["share"] = {}
vals, errs = {}, {}
for p in POLICIES:
    d = pooled(f"share-{p}", "lottery", 4, 100)
    g = d.groupby("tickets").share
    vals[p] = list(g.mean().values * 100)
    errs[p] = list(g.std().fillna(0).values * 100)
    per = per_run(d, share_error)
    ideal = d.groupby("tickets").tickets.first() / d.groupby("tickets").tickets.first().sum()
    mean_err = float((g.mean() - ideal).abs().mean() * 100)
    numbers["share"][p] = dict(
        shares=[round(v, 1) for v in vals[p]],
        shares_sd=[round(v, 1) for v in errs[p]],
        error_per_run=stat(per, 1), error_of_mean=round(mean_err, 1),
        runs=int(d.run_key.nunique()))

fig, ax = plt.subplots(figsize=(6.8, 2.4))
grouped(ax, ["10 tickets", "20 tickets", "30 tickets", "40 tickets"],
        POLICIES, vals, COLOR, errs=errs, label_groups=[])
for i, v in enumerate([10, 20, 30, 40]):
    ax.plot([i - 0.42, i + 0.42], [v, v], color=INK, lw=1.2, zorder=3)
ax.plot([], [], color=INK, lw=1.2, label="ticket ratio (ideal)")
ax.set_title("CPU share of each child over 100 ticks (%), lottery 4 100, 1 CPU")
ax.legend(ncol=5, loc="upper left", bbox_to_anchor=(0, -0.1))
ax.set_ylim(0, max(v + e for p in POLICIES for v, e in zip(vals[p], errs[p])) * 1.08)
save(fig, "fig_share.png")

# Seeds: every boot of a LOTTERY kernel should have drawn its own.
lot = runs[runs.policy == "LOTTERY"]
numbers["seeds"] = dict(boots=int(lot.config.nunique()),
                        distinct=int(lot.groupby("config").seed.first().nunique()),
                        runs=int(len(lot)))

# Short-term fairness with equal entitlements (fair 4 100).
numbers["fair"] = {}
jv, je = [], []
for p in POLICIES:
    d = pooled(f"share-{p}", "fair", 4, 100)
    j = per_run(d, lambda g: jain(g.run_us))
    numbers["fair"][p] = dict(jain=stat(j, 3),
                              min_share=round(float(d.share.min() * 100), 1))
    jv.append(j.mean())
    je.append(j.std())

# Lottery convergence (the 100-tick point is share-LOTTERY's runs).
conv = {}
for u in [10, 25, 50, 100, 200]:
    cfg = "share-LOTTERY" if u == 100 else "converge-LOTTERY"
    conv[u] = per_run(pooled(cfg, "lottery", 4, u), share_error)
numbers["converge"] = {u: stat(v, 1) for u, v in conv.items()}

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
xs = list(conv)
ys = [conv[u].mean() for u in xs]
es = [conv[u].std() for u in xs]
ax = axes[0]
ax.errorbar(xs, ys, yerr=es, color=SINGLE, lw=2, marker="o", ms=4.5,
            mfc=SINGLE, mec="white", mew=1.2, capsize=2, ecolor=INK2,
            elinewidth=0.7, zorder=3)
# Reference line falling as 1/sqrt(n); the caption explains it (a label on
# the plot would sit on top of the data).
ref = [ys[0] * math.sqrt(xs[0] / x) for x in xs]
ax.plot(xs, ref, color=MUTED, lw=1, zorder=2)
ax.set_xscale("log")
ax.set_xticks(xs)
ax.set_xticklabels([str(x) for x in xs])
ax.minorticks_off()
ax.set_xlabel("run length (ticks = lottery draws)")
ax.set_title("LOTTERY: share error per run (pts)")
# A dot plot, not bars: the interesting range is 0.9-1.0, and a bar that does
# not start at zero would exaggerate the differences.
ax = axes[1]
for i, p in enumerate(POLICIES):
    ax.errorbar([i], [jv[i]], yerr=[je[i]], fmt="o", ms=6, color=COLOR[p],
                mec="white", mew=1.2, ecolor=INK2, elinewidth=0.7, capsize=2,
                zorder=3)
    ax.annotate(half_up(jv[i], "{:.3f}"), (i, jv[i]), xytext=(9, -3),
                textcoords="offset points", fontsize=6.5, color=INK2)
ax.set_xticks(range(len(POLICIES)))
ax.set_xticklabels(POLICIES)
ax.set_xlim(-0.5, len(POLICIES) - 0.3)
ax.tick_params(axis="x", length=0)
ax.set_ylim(0.9, 1.01)
ax.set_title("Jain's index, equal entitlements (fair)")
save(fig, "fig_converge_fair.png")

# ------------------------------------------------------------------ E3
AGING = [0, 2, 5, 10, 20]
numbers["aging"] = {}
child_share = {6: [], 13: [], 20: []}
child_sd = {6: [], 13: [], 20: []}
for a in AGING:
    d = pooled(f"aging-{a}", "prio", 4, 300)
    per_child = {}
    for pr, g in d.groupby("priority"):
        # A child that never ran before the 300-tick deadline is still
        # dispatched once afterwards, only to see the deadline and exit;
        # that does not count as running.
        ran = g[g.resp_ms < 300 * 100]
        per_child[int(pr)] = dict(
            share=round(float(g.share.mean() * 100), 1),
            share_sd=round(float(g.share.std() * 100), 1),
            # First dispatch, in ticks after creation (0.1 s tick).
            first_run_ticks=round(float(ran.resp_ms.mean() / 100), 1) if len(ran) else None,
            ran_in=f"{len(ran)}/{len(g)}")
    low = per_run(d, lambda g: g[g.priority > 0].share.sum() * 100)
    numbers["aging"][a] = dict(children=per_child, low_share=stat(low, 1))
    for pr in child_share:
        child_share[pr].append(per_child[pr]["share"])
        child_sd[pr].append(per_child[pr]["share_sd"])
for p in ["RR", "LOTTERY", "MLFQ"]:
    d = pooled(f"aging-{p}", "prio", 4, 300)
    low = per_run(d, lambda g: g[g.priority > 0].share.sum() * 100)
    numbers["aging"][p] = dict(low_share=stat(low, 1))

fig, ax = plt.subplots(figsize=(6.8, 2.3))
grouped(ax, ["off" if a == 0 else f"{a} ticks" for a in AGING],
        ["priority 6", "priority 13", "priority 20"],
        {f"priority {pr}": child_share[pr] for pr in child_share},
        {f"priority {pr}": c for pr, c in zip(child_share, ORDINAL)},
        width=0.7, fmt="{:.1f}",
        errs={f"priority {pr}": child_sd[pr] for pr in child_sd})
ax.set_xlabel("aging threshold (AGINGTICKS)")
ax.set_title("PRIORITY, 300 ticks: CPU share of each lower-priority child (%)")
ax.legend(ncol=3, loc="upper right")
save(fig, "fig_aging.png")

# ------------------------------------------------------------------ E5/E6
def phase_wake(d):
    ph = d[d.kind == "phase"]
    return ph.wake_ms.sum() / ph.nwake.sum() if ph.nwake.sum() else float("nan")


BOOSTS = [0, 5, 10, 20, 40, 80]
numbers["boost"] = {}
bm, be, bs = [], [], []
for b_ in BOOSTS:
    d = pooled(f"boost-{b_}", "phase", 6, 6)
    v = per_run(d, phase_wake)
    s = per_run(d, lambda g: g[g.kind == "cpu"].run_us.sum() / g.run_us.sum() * 100)
    numbers["boost"][b_] = dict(wake=stat(v, 1),
                                max_ms=round(float(d[d.kind == "phase"].wake_max_ms.max()), 0),
                                cpu_share=stat(s, 1))
    bm.append(v.mean())
    be.append(v.std())
    bs.append(s.mean())
fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
bars(axes[0], ["none" if b_ == 0 else str(b_) for b_ in BOOSTS], bm, be)
axes[0].set_title("Wakeup latency in the interactive phase (ms)")
bars(axes[1], ["none" if b_ == 0 else str(b_) for b_ in BOOSTS], bs, fmt="{:.1f}")
axes[1].set_ylim(0, 100)
axes[1].set_title("CPU share of the CPU-bound children (%)")
for ax in axes:
    ax.set_xlabel("MLFQ boost period (ticks)")
save(fig, "fig_boost.png")

QS = ["1-1-1", "1-2-4", "2-4-8", "1-4-16", "4-4-4"]
numbers["quanta"] = {}
qd = {k: ([], []) for k in ["phase", "wake", "turn"]}
for q in QS:
    mix = pooled(f"quanta-{q}", "mix", 6, 4)
    ph = pooled(f"quanta-{q}", "phase", 6, 6)
    m = dict(phase=per_run(ph, phase_wake), wake=per_run(mix, wake_latency),
             turn=per_run(mix, lambda g: g[g.kind == "cpu"].turn_ms.mean()))
    numbers["quanta"][q] = {k: stat(v, 1) for k, v in m.items()}
    for k, v in m.items():
        qd[k][0].append(v.mean())
        qd[k][1].append(v.std())
fig, axes = plt.subplots(1, 3, figsize=(6.8, 2.4))
for ax, k, title, fmt in [(axes[0], "phase", "phase: interactive wakeup (ms)", "{:.0f}"),
                          (axes[1], "wake", "mix: I/O wakeup latency (ms)", "{:.1f}"),
                          (axes[2], "turn", "mix: CPU-bound turnaround (ms)", "{:.0f}")]:
    bars(ax, [q.replace("-", "/") for q in QS], qd[k][0], qd[k][1], fmt=fmt)
    ax.tick_params(axis="x", labelsize=7)
    ax.set_title(title, fontsize=8.5)
    ax.set_xlabel("quanta, levels 0/1/2 (ticks)", fontsize=7.5)
save(fig, "fig_quanta.png")

# ------------------------------------------------------------------ E9
numbers["game"] = {}
gs_hog, ge_hog = [], []
for key, cfg in [("RR", "game-RR"), ("original", "game-strict0"),
                 ("strict", "game-strict1")]:
    d = pooled(cfg, "game", 6, 60)
    hog = per_run(d, lambda g: g[g.kind == "cpu"].share.sum() * 100)
    gam = d[d.kind == "gamer"]
    numbers["game"][key] = dict(
        hog_share=stat(hog, 1),
        gamer_share=stat(per_run(d, lambda g: g[g.kind == "gamer"].share.sum() * 100), 1),
        gamer_tick_run_ms=round(float((gam.rtime * 100).mean()), 0),
        gamer_counter_run_ms=round(float(gam.run_ms.mean()), 0),
        gamer_levels=sorted(gam.level.value_counts().to_dict().items()))
    gs_hog.append(hog.mean())
    ge_hog.append(hog.std())
# The cost of the new rule for honest interactive processes: mix 6 4 (4
# bursts each), mix 6 30 (30 bursts, spanning more than one boost period) and
# the interactive phase of phase 6 6, under both rules.
RULE_W = [("mix 6x4", "mix", 6, 4, wake_latency),
          ("mix 6x30", "mix", 6, 30, wake_latency),
          ("phase 6x6", "phase", 6, 6, phase_wake)]
cost = {"original": [], "strict": []}
cost_e = {"original": [], "strict": []}
numbers["rule_cost"] = {}
for label, w, n, u, fn in RULE_W:
    for key, cfg in [("original", "game-strict0"), ("strict", "game-strict1")]:
        try:
            d = pooled(cfg, w, n, u)
        except AssertionError:
            # The new rule's mix 6 4 and phase 6 6 runs were made elsewhere.
            d = pooled("baseline-MLFQ" if w == "mix" else "boost-20", w, n, u)
        v = per_run(d, fn)
        io = d[d.kind.isin(["io", "phase"])]
        cpu = d[d.kind == "cpu"]
        numbers["rule_cost"].setdefault(label, {})[key] = dict(
            wake=stat(v, 1),
            demoted_pct=round(float((io.level > 0).mean() * 100), 0),
            turn=stat(per_run(d, lambda g: g.turn_ms.mean()), 0),
            # How the CPU-bound children's CPU time splits over the levels:
            # the time they spend in the top queue is time the interactive
            # processes have to compete with them there.
            cpu_lvl_ms=[round(float(cpu[f"lvl{i}_us"].mean() / 1000), 1) for i in range(3)],
            cpu_lvl0_pct=round(float((cpu.lvl0_us / cpu.run_us).mean() * 100), 1))
        cost[key].append(v.mean())
        cost_e[key].append(v.std())

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
bars(axes[0], ["RR", "MLFQ,\noriginal rule", "MLFQ,\nnew rule"], gs_hog, ge_hog,
     fmt="{:.1f}")
axes[0].axhline(50, color=INK, lw=1, zorder=3, label="fair share (3 of 6)")
axes[0].legend(loc="upper right")
axes[0].set_ylim(0, 100)
axes[0].set_title("game: CPU share of the 3 CPU-bound children (%)")
grouped(axes[1], [x[0] for x in RULE_W], ["original rule", "new rule"],
        {"original rule": cost["original"], "new rule": cost["strict"]},
        {"original rule": ORDINAL[0], "new rule": ORDINAL[2]}, width=0.6,
        fmt="{:.0f}",
        errs={"original rule": cost_e["original"], "new rule": cost_e["strict"]})
axes[1].legend(ncol=2, loc="upper left", bbox_to_anchor=(0, -0.12))
axes[1].set_title("MLFQ: interactive wakeup latency (ms)")
save(fig, "fig_game.png")

# ------------------------------------------------------------------ E7
numbers["smp3"] = {}
for p in POLICIES:
    cpu = pooled(f"smp3-{p}", "cpu", 6, 6)
    lot3 = pooled(f"smp3-{p}", "lottery", 6, 100)
    fair3 = pooled(f"smp3-{p}", "fair", 6, 100)
    numbers["smp3"][p] = dict(
        cpu_turn=stat(per_run(cpu, lambda g: g.turn_ms.mean()), 0),
        # Fixed work gives every child the same CPU time under any policy, so
        # fairness is measured on fair 6 100 (equal processes, fixed time).
        fair_jain=stat(per_run(fair3, lambda g: jain(g.run_us)), 3),
        fair_min_share=round(float(fair3.share.min() * 100), 1),
        cpu_run_ms=stat(cpu.run_ms, 0),
        mix_wake=stat(per_run(pooled(f"smp3-{p}", "mix", 9, 4), wake_latency), 1),
        lottery_error=stat(per_run(lot3, share_error), 1),
        lottery_shares=[round(v * 100, 1) for v in lot3.groupby("tickets").share.mean().values])

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.3))
for ax, d, title in [(axes[0], pooled("share-LOTTERY", "lottery", 4, 100), "1 CPU, 4 children"),
                     (axes[1], pooled("smp3-LOTTERY", "lottery", 6, 100), "3 CPUs, 6 children")]:
    s = d.groupby("tickets").share.mean() * 100
    e = d.groupby("tickets").share.std() * 100
    tk = list(s.index)
    ax.bar(range(len(tk)), s.values, 0.5, color=COLOR["LOTTERY"], zorder=2,
           yerr=e.values, error_kw=dict(ecolor=INK2, elinewidth=0.7, capsize=1.5))
    for i, t in enumerate(tk):
        v = t / sum(tk) * 100
        ax.plot([i - 0.32, i + 0.32], [v, v], color=INK, lw=1.2, zorder=3)
    # Values under the axis: at the bar ends they would collide with the
    # ideal marks.
    ax.set_xticks(range(len(tk)))
    ax.set_xticklabels([f"{t}\n{half_up(v, '{:.1f}')}%" for t, v in zip(tk, s.values)],
                       fontsize=7)
    ax.tick_params(axis="x", length=0)
    ax.set_xlabel("tickets / measured share", fontsize=7.5)
    ax.set_title(f"LOTTERY share (%), {title}")
axes[1].plot([], [], color=INK, lw=1.2, label="ticket ratio (ideal)")
axes[1].legend(loc="upper left")
save(fig, "fig_smp_lottery.png")

# ------------------------------------------------------------------ E8
ovr = runs[runs.config.str.startswith("overhead-")].copy()
ovr["us_per"] = ovr.cycles / ovr.decisions / 10.0
ovr["idle"] = (ovr.decisions - ovr.switches) / ovr.decisions * 100
ns = sorted(ovr.nproc.unique())
numbers["overhead"] = {}
ov, oe = {}, {}
for p in POLICIES:
    ov[p], oe[p] = [], []
    for n in ns:
        r = ovr[(ovr.policy == p) & (ovr.nproc == n)]
        numbers["overhead"].setdefault(p, {})[int(n)] = dict(
            us=stat(r.us_per, 1), idle_pct=round(float(r.idle.mean()), 1))
        ov[p].append(r.us_per.mean())
        oe[p].append(r.us_per.std())
smpr = runs[runs.config.str.startswith("smp3-")].copy()
smpr["us_per"] = smpr.cycles / smpr.decisions / 10.0
numbers["overhead_smp3"] = {p: stat(smpr[smpr.policy == p].us_per, 1) for p in POLICIES}
fig, ax = plt.subplots(figsize=(6.8, 2.3))
grouped(ax, [f"{n} CPU-bound processes" for n in ns], POLICIES, ov, COLOR,
        errs=oe, fmt="{:.1f}")
ax.set_title("Mean cost of one scheduling decision (us), 1 CPU")
ax.legend(ncol=4, loc="upper left", bbox_to_anchor=(0, -0.1))
save(fig, "fig_overhead.png")

with open(os.path.join(OUT, "numbers.json"), "w") as f:
    json.dump(numbers, f, indent=1, default=float)
print(json.dumps(numbers, indent=1, default=float))
