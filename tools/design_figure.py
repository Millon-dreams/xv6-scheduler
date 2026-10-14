#!/usr/bin/env python3
"""Draw the design overview figure of the report (report/figures/fig_design.png)."""

import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import FancyBboxPatch

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "report", "figures")
os.makedirs(OUT, exist_ok=True)

INK, INK2, MUTED = "#0b0b0b", "#52514e", "#898781"
LINE = "#c3c2b7"
FILL = "#f0efec"
ACCENT_FILL = "#e3eefc"
ACCENT = "#2a78d6"

plt.rcParams.update({"font.family": ["Segoe UI", "DejaVu Sans", "sans-serif"]})

fig, ax = plt.subplots(figsize=(6.8, 4.1))
ax.set_xlim(0, 100)
ax.set_ylim(-4, 64)
ax.axis("off")


def box(x, y, w, h, title, lines, new=True):
    ax.add_patch(FancyBboxPatch((x, y), w, h,
                                boxstyle="round,pad=0,rounding_size=1.2",
                                fc=ACCENT_FILL if new else FILL,
                                ec=ACCENT if new else LINE, lw=0.8))
    ax.text(x + 1.5, y + h - 1.6, title, ha="left", va="top", fontsize=7,
            fontweight="bold", color=INK)
    for i, s in enumerate(lines):
        ax.text(x + 1.5, y + h - 5.4 - i * 2.9, s, ha="left", va="top",
                fontsize=6.2, color=INK2)


def arrow(x1, y1, x2, y2):
    ax.annotate("", (x2, y2), (x1, y1),
                arrowprops=dict(arrowstyle="-|>", color=MUTED, lw=0.8,
                                shrinkA=0, shrinkB=0, mutation_scale=7))


def note(x, y, s, ha="left"):
    ax.text(x, y, s, fontsize=6.2, color=MUTED, ha=ha, va="center",
            style="italic")


# Row 1: the timer interrupt.
box(1, 48, 20, 14, "Timer interrupt",
    ["every TICK_CYCLES of", "the time counter,", "on every CPU"], new=False)
box(25, 48, 36, 14, "clockintr()   (CPU 0 only)",
    ["ticks++, wakeup(&ticks)", "sched_tick_all(): charge wtime / stime,",
     "age priorities, MLFQ boost"])
box(65, 48, 34, 14, "sched_tick_proc()   (each CPU)",
    ["rtime++.  MLFQ: stop and demote if", "running on would pass the allotment;",
     "stop if a higher queue has work"])
arrow(21, 55, 25, 55)
arrow(61, 55, 65, 55)

# Row 2: back in the trap handler.
box(65, 27, 34, 14, "usertrap() / kerneltrap()",
    ["yield() only when sched_tick_proc()", "says so (RR, PRIORITY, LOTTERY:",
     "every tick, exactly as in xv6)"])
box(25, 27, 36, 14, "yield() / sleep() / wakeup()",
    ["make_runnable(): stamp ready_cyc,", "woke = 1 when coming out of sleep",
     "sched(): swtch to this CPU's scheduler"])
arrow(82, 48, 82, 41)
arrow(65, 34, 61, 34)

# Row 3: the scheduler loop.
box(1, 0, 50, 21, "scheduler()   (one loop per CPU)",
    ["t0 = r_time()",
     "p = pickproc():  RR cyclic scan  |  PRIORITY lowest eprio",
     "        LOTTERY draw a ticket  |  MLFQ highest non-empty level",
     "re-check p->state == RUNNABLE under p->lock, else rescan",
     "cycles += r_time() - t0;  decisions++"])
box(55, 0, 44, 21, "runproc()",
    ["wait_cyc += now - ready_cyc (and wakeup latency)",
     "eprio = priority; seq stamp",
     "swtch(&c->context, &p->context)",
     "ran = r_time() - now: run_cyc, lvl_cyc += ran",
     "MLFQ: demote if the tick said so, or at the allotment"])
arrow(36, 27, 36, 21)
note(37.5, 24, "swtch")
arrow(51, 10.5, 55, 10.5)
arrow(90, 21, 90, 27)
note(88.5, 24, "process runs", ha="right")

note(1, -3, "Blue: added or changed for this project.  Gray: unchanged xv6.")
fig.savefig(os.path.join(OUT, "fig_design.png"), dpi=300, bbox_inches="tight",
            facecolor="white")
print("ok")

