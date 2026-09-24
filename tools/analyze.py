#!/usr/bin/env python3
"""
Turn results/procs.csv and results/runs.csv (written by tools/runexp.py) into
the figures and the numbers used in the report.

    python tools/analyze.py [results-dir] [output-dir]

Writes one PNG per figure into <output-dir> and every number quoted in the
report into <output-dir>/numbers.json.
"""

import json
import math
import os
import sys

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

procs = pd.read_csv(os.path.join(RES, "procs.csv"))
runs = pd.read_csv(os.path.join(RES, "runs.csv"))
# (config, run) identifies one schedtest run.
procs["run_key"] = procs["config"] + "/" + procs["run"].astype(str)
runs["run_key"] = runs["config"] + "/" + runs["run"].astype(str)
extra = runs.set_index("run_key")[["nproc", "units", "policy"]]
procs = procs.join(extra, on="run_key")
assert procs.policy.notna().all(), "a process row has no matching run row"

for c in ["turn_us", "resp_us", "run_us", "wait_us", "wake_us", "wake_max_us"]:
    procs[c.replace("_us", "_ms")] = procs[c] / 1000.0

numbers = {}


def ms(x):
    return round(float(x), 2)


def bar_labels(ax, bars, fmt="{:.0f}", tops=None, inside=False):
    """Values at the bar tips (the relief for the two low-contrast slots).
    tops: where to put each label instead of the bar end, e.g. above an
    error bar.  inside: just below the bar end, inside the fill."""
    for i, b in enumerate(bars):
        h = b.get_height()
        if not math.isfinite(h):
            continue
        y = tops[i] if tops is not None else h
        if inside:
            ax.annotate(fmt.format(h), (b.get_x() + b.get_width() / 2, h),
                        xytext=(0, -3), textcoords="offset points",
                        ha="center", va="top", fontsize=6.5, color=INK)
        else:
            ax.annotate(fmt.format(h), (b.get_x() + b.get_width() / 2, y),
                        xytext=(0, 2), textcoords="offset points",
                        ha="center", va="bottom", fontsize=6.5, color=INK2)


def grouped(ax, groups, series, values, colors, width=0.8, fmt="{:.0f}",
            errs=None, labels=True, label_groups=None, label_series=None):
    """Grouped columns: groups on x, one column per series, 2px gaps.
    label_groups: indexes of the groups whose columns get value labels
    (label selectively; the rest is in the text and tables)."""
    n = len(series)
    w = width / n
    handles = []
    for i, s in enumerate(series):
        xs = [g + (i - (n - 1) / 2) * w for g in range(len(groups))]
        ys = [values[s][j] for j in range(len(groups))]
        e = [errs[s][j] for j in range(len(groups))] if errs else None
        b = ax.bar(xs, ys, w * 0.86, color=colors[s], label=s, zorder=2,
                   yerr=e, error_kw=dict(ecolor=INK2, elinewidth=0.7,
                                         capsize=1.5))
        handles.append(b)
        if labels and (label_series is None or s in label_series):
            keep = [bb for j, bb in enumerate(b)
                    if label_groups is None or j in label_groups]
            tops = None
            if e:
                tops = [ys[j] + e[j] for j in range(len(groups))
                        if label_groups is None or j in label_groups]
            bar_labels(ax, keep, fmt, tops=tops)
    ax.set_xticks(range(len(groups)))
    ax.set_xticklabels(groups)
    ax.tick_params(axis="x", length=0)
    return handles


def save(fig, name):
    fig.savefig(os.path.join(OUT, name))
    plt.close(fig)


def per_run(df, fn):
    """Apply fn to each schedtest run and return one value per run."""
    return df.groupby("run_key").apply(fn, include_groups=False)


def mean_sd(series):
    return float(series.mean()), float(series.std(ddof=1)) if len(series) > 1 else 0.0


# ------------------------------------------------------------------ E1
base = procs[procs.experiment == "baseline"]
wl = ["cpu", "io", "mix"]
wl_label = {"cpu": "cpu", "io": "io", "mix": "mix"}
turn, resp, wait = {}, {}, {}
numbers["baseline"] = {}
for p in POLICIES:
    turn[p], resp[p], wait[p] = [], [], []
    for w in wl:
        d = base[(base.policy == p) & (base.workload == w)]
        t = per_run(d, lambda g: g.turn_ms.mean())
        r = per_run(d, lambda g: g.resp_ms.mean())
        q = per_run(d, lambda g: g.wait_ms.mean())
        turn[p].append(t.mean())
        resp[p].append(r.mean())
        wait[p].append(q.mean())
        numbers["baseline"].setdefault(p, {})[w] = dict(
            turnaround_ms=ms(t.mean()), turnaround_sd=ms(t.std()),
            waiting_ms=ms(q.mean()), response_ms=ms(r.mean()), runs=len(t))

fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.5))
# Label only the groups the text discusses: mix for turnaround, cpu for
# response (lottery's slow first dispatch).
grouped(axes[0], [wl_label[w] for w in wl], POLICIES, turn, COLOR,
        label_groups=[2], label_series=["RR", "MLFQ"])
axes[0].set_title("Average turnaround time (ms)")
grouped(axes[1], [wl_label[w] for w in wl], POLICIES, resp, COLOR,
        label_groups=[0])
axes[1].set_title("Average response time (ms)")
axes[0].legend(ncol=4, loc="upper left", bbox_to_anchor=(0, -0.1))
fig.tight_layout()
save(fig, "fig_baseline.png")

# I/O-bound processes' wakeup latency in the mix workload (0.1 s tick).
def wake_latency(d):
    io = d[d.kind.isin(["io", "phase"])]
    return io.wake_ms.sum() / max(io.nwake.sum(), 1)


numbers["mix_wake_ms"] = {}
for p in POLICIES:
    d = base[(base.policy == p) & (base.workload == "mix")]
    v = per_run(d, wake_latency)
    numbers["mix_wake_ms"][p] = dict(mean=ms(v.mean()), sd=ms(v.std()))

# MLFQ's spread in mix comes from whether a boost tick (a multiple of the
# boost period) falls inside the run.
d = base[(base.policy == "MLFQ") & (base.workload == "mix")]
boost_period = int(runs[runs.config == "baseline-MLFQ"].boost.iloc[0])
with_b, without_b = [], []
for _, g in d.groupby("run_key"):
    lo, hi = g.ctime.min(), g.etime.max()
    hit = any(t % boost_period == 0 for t in range(lo, hi + 1))
    (with_b if hit else without_b).append(wake_latency(g))
numbers["mlfq_mix_boost"] = dict(
    runs_with_boost=len(with_b), with_boost_ms=ms(sum(with_b) / max(len(with_b), 1)),
    runs_without=len(without_b), without_ms=ms(sum(without_b) / max(len(without_b), 1)))

# ------------------------------------------------------------------ E2
share = procs[procs.experiment == "share"].copy()
share["share"] = share.run_us / share.groupby("run_key").run_us.transform("sum")
ideal = [10 / 100, 20 / 100, 30 / 100, 40 / 100]
vals, errs = {}, {}
numbers["share"] = {}
for p in POLICIES:
    d = share[share.policy == p]
    g = d.groupby("tickets").share
    vals[p] = list(g.mean().values * 100)
    errs[p] = list(g.std().fillna(0).values * 100)
    mae = per_run(d, lambda x: (x.share - x.tickets / x.tickets.sum()).abs().mean())
    numbers["share"][p] = dict(shares=[round(v, 1) for v in vals[p]],
                               mae_pct=round(float(mae.mean()) * 100, 1))

fig, ax = plt.subplots(figsize=(6.8, 2.4))
grouped(ax, ["10 tickets", "20 tickets", "30 tickets", "40 tickets"],
        POLICIES, vals, COLOR, errs=errs, labels=False)
for i, v in enumerate(ideal):
    ax.plot([i - 0.42, i + 0.42], [v * 100] * 2, color=INK, lw=1.2, zorder=3)
ax.plot([], [], color=INK, lw=1.2, label="ticket ratio (ideal)")
ax.set_title("CPU share of each child over 100 ticks (%)  -  lottery 4 100, 1 CPU")
ax.legend(ncol=5, loc="upper left", bbox_to_anchor=(0, -0.1))
ax.set_ylim(0, max(v + e for p in POLICIES for v, e in zip(vals[p], errs[p])) * 1.08)
fig.tight_layout()
save(fig, "fig_share.png")

# Lottery convergence.
conv = procs[procs.experiment == "converge"].copy()
conv["share"] = conv.run_us / conv.groupby("run_key").run_us.transform("sum")
conv["err"] = (conv.share - conv.tickets / conv.groupby("run_key").tickets.transform("sum")).abs()
cm = conv.groupby(["units", "run_key"]).err.mean().groupby("units")
xs = list(cm.mean().index)
ys = list(cm.mean().values * 100)
es = list(cm.std().fillna(0).values * 100)
numbers["converge"] = {int(x): dict(mae_pct=round(y, 2), sd=round(e, 2))
                       for x, y, e in zip(xs, ys, es)}
fig, ax = plt.subplots(figsize=(3.3, 2.3))
ax.errorbar(xs, ys, yerr=es, color=SINGLE, lw=2, marker="o", ms=4.5,
            mfc=SINGLE, mec="white", mew=1.2, capsize=2, ecolor=INK2,
            elinewidth=0.7, zorder=3)
# Binomial reference: the error of a share estimated from n draws falls
# like 1/sqrt(n); anchored at the first point.
ref = [ys[0] * math.sqrt(xs[0] / x) for x in xs]
ax.plot(xs, ref, color=MUTED, lw=1, zorder=2)
mid = len(xs) // 2
ax.annotate("~ 1/sqrt(n)", (xs[mid], ref[mid]), xytext=(4, 5),
            textcoords="offset points", ha="left", fontsize=7, color=MUTED)
ax.set_xscale("log")
ax.set_xticks(xs)
ax.set_xticklabels([str(int(x)) for x in xs])
ax.minorticks_off()
ax.set_xlabel("run length (ticks = lottery draws)")
ax.set_title("Lottery: mean |share - ticket ratio| (pts)")
fig.tight_layout()
save(fig, "fig_converge.png")

# ------------------------------------------------------------------ E3
aging = procs[procs.experiment == "aging"].copy()
aging["share"] = aging.run_us / aging.groupby("run_key").run_us.transform("sum")
labels, low, first20 = [], [], []
numbers["aging"] = {}
for cfg in ["aging-0", "aging-2", "aging-5", "aging-10", "aging-20"]:
    d = aging[aging.config == cfg]
    a = int(cfg.split("-")[1])
    lo = per_run(d, lambda g: g[g.priority > 0].share.sum() * 100)
    f = per_run(d, lambda g: g[g.priority == 20].resp_ms.iloc[0]
                if g[g.priority == 20].firstrun.iloc[0] >= 0 else float("nan"))
    ran = per_run(d, lambda g: int(g[g.priority == 20].nsched.iloc[0]) > 1 or
                  g[g.priority == 20].rtime.iloc[0] > 0)
    labels.append("off" if a == 0 else f"{a} ticks")
    low.append(lo.mean())
    numbers["aging"][cfg] = dict(low_share_pct=round(lo.mean(), 1),
                                 prio20_run_ms=round(float(
                                     d[d.priority == 20].run_ms.mean()), 1))
fig, ax = plt.subplots(figsize=(3.3, 2.3))
b = ax.bar(range(len(labels)), low, 0.5, color=SINGLE, zorder=2)
bar_labels(ax, b, "{:.1f}%")
ax.set_xticks(range(len(labels)))
ax.set_xticklabels(labels)
ax.tick_params(axis="x", length=0)
ax.set_xlabel("aging threshold (AGINGTICKS)")
ax.set_title("PRIORITY: CPU share of the three\nlower-priority children (%)")
fig.tight_layout()
save(fig, "fig_aging.png")
for p in ["RR", "LOTTERY", "MLFQ"]:
    d = aging[aging.config == f"aging-{p}"]
    lo = per_run(d, lambda g: g[g.priority > 0].share.sum() * 100)
    numbers["aging"][f"aging-{p}"] = dict(low_share_pct=round(lo.mean(), 1))

# ------------------------------------------------------------------ E4
t10 = procs[procs.experiment == "tick10"]
lat, lsd = {}, {}
numbers["wake"] = {}
for p in POLICIES:
    lat[p], lsd[p] = [], []
    for exp, d0 in [("0.1 s tick", base), ("10 ms tick", t10)]:
        d = d0[(d0.policy == p) & (d0.workload == "mix")]
        v = per_run(d, wake_latency)
        lat[p].append(v.mean())
        lsd[p].append(v.std())
        numbers["wake"].setdefault(p, {})[exp] = dict(mean=ms(v.mean()),
                                                      sd=ms(v.std()))
fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
for k, (ax, lab) in enumerate(zip(axes, ["0.1 s tick", "10 ms tick"])):
    b = ax.bar(range(len(POLICIES)), [lat[p][k] for p in POLICIES], 0.5,
               color=[COLOR[p] for p in POLICIES], zorder=2,
               yerr=[lsd[p][k] for p in POLICIES],
               error_kw=dict(ecolor=INK2, elinewidth=0.7, capsize=1.5))
    bar_labels(ax, b, "{:.1f}",
               tops=[lat[p][k] + (lsd[p][k] if lsd[p][k] == lsd[p][k] else 0)
                     for p in POLICIES])
    ax.set_xticks(range(len(POLICIES)))
    ax.set_xticklabels(POLICIES)
    ax.tick_params(axis="x", length=0)
    ax.set_title(f"Wakeup latency of I/O-bound children (ms), {lab}")
fig.tight_layout()
save(fig, "fig_wakeup.png")

# Tick sampling versus the time counter, for I/O-bound processes.
numbers["sampling"] = {}
for exp, d0, tick_ms in [("0.1 s tick", base, 100.0), ("10 ms tick", t10, 10.0)]:
    io = d0[(d0.workload == "io")]
    numbers["sampling"][exp] = dict(
        tick_run_ms=ms((io.rtime * tick_ms).mean()),
        counter_run_ms=ms(io.run_ms.mean()),
        tick_sleep_ms=ms((io.stime * tick_ms).mean()),
        tick_wait_ms=ms((io.wtime * tick_ms).mean()),
        counter_wait_ms=ms(io.wait_ms.mean()))

# ------------------------------------------------------------------ E5/E6
def phase_wake(d):
    ph = d[d.kind == "phase"]
    return ph.wake_ms.sum() / max(ph.nwake.sum(), 1)


def cpu_share(d):
    return d[d.kind == "cpu"].run_us.sum() / d.run_us.sum() * 100


bst = procs[procs.experiment == "boost"]
bl, bm, be, bs = [], [], [], []
numbers["boost"] = {}
for b_ in [0, 5, 10, 20, 40, 80]:
    d = bst[bst.config == f"boost-{b_}"]
    v = per_run(d, phase_wake)
    s = per_run(d, cpu_share)
    mx = d[d.kind == "phase"].wake_max_ms.max()
    bl.append("none" if b_ == 0 else str(b_))
    bm.append(v.mean())
    be.append(v.std())
    bs.append(s.mean())
    numbers["boost"][b_] = dict(wake_ms=ms(v.mean()), sd=ms(v.std()),
                                max_ms=ms(mx), cpu_share_pct=round(s.mean(), 1))
fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.4))
b = axes[0].bar(range(len(bl)), bm, 0.5, color=SINGLE, zorder=2, yerr=be,
                error_kw=dict(ecolor=INK2, elinewidth=0.7, capsize=1.5))
bar_labels(axes[0], b, "{:.0f}", tops=[m + e for m, e in zip(bm, be)])
axes[0].set_title("Wakeup latency in the interactive phase (ms)")
b = axes[1].bar(range(len(bl)), bs, 0.5, color=SINGLE, zorder=2)
bar_labels(axes[1], b, "{:.1f}")
axes[1].set_title("CPU share of the CPU-bound children (%)")
axes[1].set_ylim(0, 100)
for ax in axes:
    ax.set_xticks(range(len(bl)))
    ax.set_xticklabels(bl)
    ax.tick_params(axis="x", length=0)
    ax.set_xlabel("MLFQ boost period (ticks)")
fig.tight_layout()
save(fig, "fig_boost.png")

qt = procs[procs.experiment == "quanta"]
qr = runs[runs.experiment == "quanta"]
qsets = ["1-1-1", "1-2-4", "2-4-8", "1-4-16", "4-4-4"]
qwake, qturn, qsw, qph = [], [], [], []
numbers["quanta"] = {}
for q in qsets:
    d = qt[(qt.config == f"quanta-{q}")]
    mix = d[d.workload == "mix"]
    ph = d[d.workload == "phase"]
    w = per_run(mix, wake_latency)
    t = per_run(mix, lambda g: g[g.kind == "cpu"].turn_ms.mean())
    p_ = per_run(ph, phase_wake)
    r = qr[(qr.config == f"quanta-{q}") & (qr.workload == "mix")]
    sw = (r.switches / (r.elapsed_us / 1e6)).mean()
    qwake.append(w.mean())
    qturn.append(t.mean())
    qsw.append(sw)
    qph.append(p_.mean())
    numbers["quanta"][q] = dict(mix_wake_ms=ms(w.mean()),
                                cpu_turn_ms=ms(t.mean()),
                                switches_per_s=round(sw, 1),
                                phase_wake_ms=ms(p_.mean()))
qlabels = [q.replace("-", "/") for q in qsets]
fig, axes = plt.subplots(1, 3, figsize=(6.8, 2.3))
for ax, ys, title, fmt in [
        (axes[0], qph, "phase: interactive wakeup (ms)", "{:.0f}"),
        (axes[1], qwake, "mix: I/O wakeup latency (ms)", "{:.1f}"),
        (axes[2], qturn, "mix: CPU-bound turnaround (ms)", "{:.0f}")]:
    b = ax.bar(range(len(qsets)), ys, 0.5, color=SINGLE, zorder=2)
    bar_labels(ax, b, fmt)
    ax.set_xticks(range(len(qsets)))
    ax.set_xticklabels(qlabels, fontsize=7)
    ax.tick_params(axis="x", length=0)
    ax.set_title(title, fontsize=8.5)
    ax.set_xlabel("quanta, levels 0/1/2 (ticks)", fontsize=7.5)
fig.tight_layout()
save(fig, "fig_quanta.png")

# ------------------------------------------------------------------ E7
smp = procs[procs.experiment == "smp3"]
numbers["smp3"] = {}
for p in POLICIES:
    d = smp[smp.policy == p]
    lot = d[d.workload == "lottery"].copy()
    lot["share"] = lot.run_us / lot.groupby("run_key").run_us.transform("sum")
    mae = per_run(lot, lambda x: (x.share - x.tickets / x.tickets.sum()).abs().mean())
    cpu = d[d.workload == "cpu"]
    jain = per_run(cpu, lambda g: g.run_us.sum() ** 2 /
                   (len(g) * (g.run_us ** 2).sum()))
    numbers["smp3"][p] = dict(
        cpu_turn_ms=ms(per_run(cpu, lambda g: g.turn_ms.mean()).mean()),
        cpu_jain=round(float(jain.mean()), 3),
        mix_wake_ms=ms(per_run(d[d.workload == "mix"], wake_latency).mean()),
        lottery_mae_pct=round(float(mae.mean()) * 100, 1),
        lottery_shares=[round(v * 100, 1) for v in
                        lot.groupby("tickets").share.mean().values])

# 1 vs 3 CPUs, the lottery share of each child as a fraction of the ideal.
fig, axes = plt.subplots(1, 2, figsize=(6.8, 2.3))
one = share[share.policy == "LOTTERY"].groupby("tickets").share.mean() * 100
lot3 = smp[(smp.policy == "LOTTERY") & (smp.workload == "lottery")].copy()
lot3["share"] = lot3.run_us / lot3.groupby("run_key").run_us.transform("sum")
three = lot3.groupby("tickets").share.mean() * 100
for ax, s, title in [(axes[0], one, "1 CPU, 4 children"),
                     (axes[1], three, "3 CPUs, 6 children")]:
    tk = list(s.index)
    idealv = [t / sum(tk) * 100 for t in tk]
    ax.bar(range(len(tk)), s.values, 0.5, color=COLOR["LOTTERY"], zorder=2)
    for i, v in enumerate(idealv):
        ax.plot([i - 0.32, i + 0.32], [v, v], color=INK, lw=1.2, zorder=3)
    # The values go under the axis: at the bar ends they would collide with
    # the ideal marks.
    ax.set_xticks(range(len(tk)))
    ax.set_xticklabels([f"{t}\n{v:.1f}%" for t, v in zip(tk, s.values)],
                       fontsize=7)
    ax.tick_params(axis="x", length=0)
    ax.set_xlabel("tickets / measured share", fontsize=7.5)
    ax.set_title(f"LOTTERY share (%), {title}")
axes[1].plot([], [], color=INK, lw=1.2, label="ticket ratio (ideal)")
axes[1].legend(loc="upper left")
fig.tight_layout()
save(fig, "fig_smp_lottery.png")

# ------------------------------------------------------------------ E8
ovr = runs[runs.experiment == "overhead"].copy()
ovr["us_per"] = ovr.cycles / ovr.decisions / 10.0
ov = {}
numbers["overhead"] = {}
ns = sorted(ovr.nproc.unique())
numbers["overhead_idle_pct"] = {}
for p in POLICIES:
    ov[p] = [ovr[(ovr.policy == p) & (ovr.nproc == n)].us_per.mean() for n in ns]
    numbers["overhead"][p] = {int(n): round(v, 2) for n, v in zip(ns, ov[p])}
    # Decisions that found nothing to run (and so did not switch).
    numbers["overhead_idle_pct"][p] = {
        int(n): round(float(((r.decisions - r.switches) / r.decisions).mean() * 100), 1)
        for n in ns for r in [ovr[(ovr.policy == p) & (ovr.nproc == n)]]}
smpr = runs[runs.experiment == "smp3"].copy()
smpr["us_per"] = smpr.cycles / smpr.decisions / 10.0
numbers["overhead_smp3"] = {p: round(float(smpr[smpr.policy == p].us_per.mean()), 2)
                            for p in POLICIES}
fig, ax = plt.subplots(figsize=(6.8, 2.3))
grouped(ax, [f"{n} CPU-bound processes" for n in ns], POLICIES, ov, COLOR,
        fmt="{:.1f}")
ax.set_title("Mean cost of one scheduling decision (us), 1 CPU")
ax.legend(ncol=4, loc="upper left", bbox_to_anchor=(0, -0.1))
fig.tight_layout()
save(fig, "fig_overhead.png")

with open(os.path.join(OUT, "numbers.json"), "w") as f:
    json.dump(numbers, f, indent=1, default=float)
print(json.dumps(numbers, indent=1, default=float))

