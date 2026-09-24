# Priority, Lottery and MLFQ scheduling in xv6

This tree is `mit-pdos/xv6-riscv` at tag **`xv6-riscv-rev5`** (commit `7d7adbb`,
the revision the xv6 book describes), with three extra scheduling policies next
to the original round-robin, per-process time accounting, four new system
calls, and two new user programs (`ps`, `schedtest`).

The policy is chosen at build time:

```bash
make qemu                     # RR, the unmodified xv6 policy (default)
make qemu SCHEDULER=PRIORITY  # static priority 0..20 with aging
make qemu SCHEDULER=LOTTERY   # proportional share by tickets
make qemu SCHEDULER=MLFQ      # 3-level feedback queue with periodic boost
```

Building a different policy rebuilds the kernel automatically: the Makefile
keeps the flags in `.schedconf` and every kernel object depends on that file,
so there is no need to `make clean` in between.

## Toolchain

```bash
sudo apt-get install gcc-riscv64-linux-gnu binutils-riscv64-linux-gnu \
                     qemu-system-misc bc
```

Verified with `riscv64-linux-gnu-gcc` 13.3 and QEMU 8.2.2 on Ubuntu 24.04
(WSL2). Quit qemu with `ctrl-a x`; `ctrl-p` prints the process table.

## Build-time knobs

| Variable | Default | Meaning |
|---|---|---|
| `SCHEDULER` | `RR` | `RR`, `PRIORITY`, `LOTTERY` or `MLFQ` |
| `CPUS` | `3` | CPUs qemu gives the guest (`CPUS=1` for clean comparisons) |
| `TICKCYCLES` | `1000000` | time-counter cycles per tick; 10 MHz, so this is 0.1 s. `TICKCYCLES=100000` gives a 10 ms tick |
| `BOOSTTICKS` | `40` | MLFQ: ticks between boosts to the top queue, `0` disables it |
| `AGINGTICKS` | `5` | PRIORITY: ticks of waiting before a process ages one level, `0` disables aging |

Example: `make qemu SCHEDULER=MLFQ CPUS=1 TICKCYCLES=100000 BOOSTTICKS=200`.

## Where the changes are

| File | Change |
|---|---|
| `kernel/sched.h` | **new.** Policy ids, the tunables above, and `struct procinfo` / `struct schedstat`, which are shared with user space |
| `kernel/rand.c` | **new.** xorshift64\* generator (`randinit`, `rand64`, `randn`); the kernel had none, and lottery scheduling needs one |
| `kernel/proc.h` | `struct proc`: priority, effective priority, tickets, MLFQ level, quantum used, wait counter, dispatch stamp, and the timing fields. `struct cpu`: per-CPU scheduler counters |
| `kernel/proc.c` | `sched_initproc()`; inheritance in `kfork()`; exit tick in `kexit()`; `pickproc()`/`runproc()` and the new `scheduler()`; `sched_tick_proc()`, `sched_tick_all()`; `setpriority()`, `settickets()`, `getprocinfo()`, `getschedstat()`; extra columns in `procdump()` |
| `kernel/trap.c` | `clockintr()` uses `TICK_CYCLES` and calls `sched_tick_all()`; both trap paths yield only when `sched_tick_proc()` says the quantum is up |
| `kernel/main.c` | calls `randinit()`, prints the policy at boot |
| `kernel/syscall.[ch]`, `kernel/sysproc.c`, `user/usys.pl`, `user/user.h` | the four new system calls |
| `user/ps.c`, `user/schedtest.c` | **new.** process listing and the workload/measurement suite |
| `Makefile` | `SCHEDULER` and the other knobs, `$K/rand.o`, `_ps`, `_schedtest`, `.schedconf` |
| `tools/runexp.sh` | **new.** runs the whole battery under each policy into `results/` |

## Design

All four policies share one dispatch path in `scheduler()`:

```
t0 = r_time()
p  = pickproc()        # policy-specific choice, returns p with p->lock held
cycles += r_time() - t0
runproc(p)             # stamp, state = RUNNING, swtch
```

`pickproc()` scans the process table taking one `p->lock` at a time, so the
winner's state can change before its lock is taken again for the switch. It is
therefore re-checked under that lock, and the scan restarts if the winner is no
longer `RUNNABLE` — this is what makes the policies safe with more than one CPU.
Ties are broken by a dispatch stamp (`p->seq`, bumped atomically), so equal
candidates are served round-robin rather than in table order.

**RR.** A cyclic scan that resumes where this CPU stopped last time, with a
one-tick quantum. Behaviour matches upstream xv6; it was rewritten in terms of
`pickproc()` so that all four policies are measured the same way.

**Priority with aging.** `priority` is 0 (highest) to 20, default 10, inherited
on `fork()`, set by `setpriority()`. The scheduler runs the `RUNNABLE` process
with the smallest effective priority `eprio`. A process that has been
`RUNNABLE` for `AGINGTICKS` ticks without running moves up one level; `eprio`
falls back to `priority` as soon as it is dispatched, so the boost is a way out
of starvation and not a permanent promotion.

**Lottery.** `tickets`, default 10, inherited on `fork()`, set by
`settickets()`. One pass adds up the tickets of all `RUNNABLE` processes, then
`randn(total)` draws a winner and a second pass finds it. The draw happens with
no `p->lock` held. Because processes can come and go between the two passes,
the last `RUNNABLE` process seen is used as a fallback.

**MLFQ.** Three queues with quanta of 1, 2 and 4 ticks (`1 << level`). New
processes start in the top queue. A process that uses its whole quantum drops
one level; one that blocks first never reaches that code and so keeps its
level. Every `BOOSTTICKS` ticks every process returns to the top queue.

One addition to the design in the abstract: when the running process is below
the top queue and some process is waiting in a queue above it,
`sched_tick_proc()` makes it yield at the next tick instead of finishing a long
quantum. Without this, a process that wakes up in the top queue can wait up to
four ticks for a level-2 process, which is worse than plain RR — the whole
point of MLFQ is short response time for interactive work.

### Accounting

`clockintr()` still increments the global tick counter on CPU 0 only, and now
also calls `sched_tick_all()`, which walks the table and charges each process a
tick of *waiting* (`RUNNABLE`) or *sleeping* (`SLEEPING`) time, ages priorities
and performs the MLFQ boost. Time spent *running* is charged on the CPU that
runs the process, from `sched_tick_proc()` in the timer-interrupt path, so it
is correct with several CPUs and nothing is counted twice.

`sched_tick_all()` runs after `tickslock` is released, because it takes
`p->lock` and `wakeup()` already establishes the order `tickslock` →
`p->lock`. `ticks` is read without `tickslock` in `sched_initproc()` and
`kexit()` for the same reason; the worst case is one tick of error.

Per process: `ctime` (creation), `firstrun` (first dispatch, −1 if never),
`etime` (exit), `rtime`, `wtime`, `stime`, `nsched`. From these,
turnaround = `etime - ctime`, response = `firstrun - ctime`, waiting = `wtime`.

## System calls

```c
int setpriority(int pid, int priority);   // 0..20, pid 0 = self; returns the old value
int settickets(int pid, int tickets);     // >= 1, pid 0 = self; returns the old value
int getprocinfo(struct procinfo *buf, int nmax);   // one entry per live process
int getschedstat(struct schedstat *st);            // policy, parameters, counters
```

Both structures are declared in `kernel/sched.h`; user programs include
`kernel/types.h` and then `kernel/sched.h`. `getprocinfo()` returns how many
entries it wrote. `getschedstat()` reports the policy name, the number of CPUs
that have entered the scheduler, the tick length, and the total number of
scheduling decisions, the cycles spent making them, and the context switches —
which is how the cost of one scheduling decision is measured.

## ps

```
$ ps
scheduler MLFQ   cpus 1   uptime 214 ticks   runnable 2
PID  PPID  NAME      STATE   PRI EPRI TKTS  LVL CTIME  RESP  RUN   WAIT  SLEEP  NSCHED
1    0     init      sleep   10  10   10    0   0      1     0     1     213    35
2    1     sh        sleep   10  10   10    0   1      0     0     0     213    16
```

`RESP` is `firstrun - ctime`. `ps -a` also lists processes that are still being
set up (state `used`).

## schedtest

```
schedtest <workload> [nproc] [work]
```

Fixed-work workloads — the third argument is units of work per child, one unit
being roughly one tick of CPU:

* `cpu` — `nproc` CPU-bound children (tight loops)
* `io` — `nproc` I/O-bound children: a short burst, then `pause(1)`
* `mix` — half CPU-bound, half I/O-bound
* `trace` — CPU-bound children that print their progress, for the demo

Fixed-duration workloads — the third argument is how many ticks to run. Every
child stops at the same tick, so the CPU each one gets is decided by the policy
and not by the work handed out. These are the CPU-share experiments:

* `lottery` — children with 1x, 2x, 3x … the default tickets
* `prio` — children with priorities spread over 0 (highest) to 20 (lowest)

Each child measures itself with `getprocinfo()` and reports over a pipe; the
parent prints a row per process and then averages of turnaround, waiting and
response time, the CPU share per process, Jain's fairness index over the
CPU-bound children (equal share, and per ticket), the longest wait, and the
average cost of a scheduling decision.

`SPIN` in `user/schedtest.c` sets how much work one unit is. It is calibrated
so that a unit costs about one tick under qemu on the machine this was written
on; adjust it if a run is too short to measure or too slow to sit through.

`tools/runexp.sh` runs the whole battery under every policy and writes the
output to `results/`:

```bash
tools/runexp.sh                 # all four policies, 1 CPU
tools/runexp.sh -c 3            # the same on 3 CPUs
tools/runexp.sh -t 100000 MLFQ  # MLFQ with a 10 ms tick
tools/runexp.sh -x AGINGTICKS=0 PRIORITY   # priority scheduling without aging
```

## Results so far

One CPU, qemu 8.2.2, 0.1 s tick. Times are in ticks; these numbers depend on
how fast the host runs qemu, so they are here to show the shape of the result,
not as absolutes.

**Proportional share** — `schedtest lottery 4 100`, tickets 10/20/30/40:

| policy | share per child | Jain (per ticket) |
|---|---|---|
| LOTTERY | 13% / 18% / 27% / 42% | 0.975 |
| RR | 25% / 25% / 25% / 25% | 0.761 |

Over 100 draws lottery tracks the ticket ratios closely; over 20 ticks it is
still visibly noisy, which is worth saying in the report.

**Starvation** — `schedtest prio 4 60`, priorities 0/6/13/20 under PRIORITY:

| aging | shares | longest wait | first run of the lowest-priority child |
|---|---|---|---|
| off (`AGINGTICKS=0`) | 100 / 0 / 0 / 0 | 60 | never ran |
| on, 5 ticks | 95 / 3 / 1 / 1 | 149 | tick 52 |

Without aging the three lower-priority children never run at all; with aging
they all get the CPU, but the highest-priority one still keeps most of it —
which is what aging is meant to do.

**Interactive work** — `schedtest mix 6 4`, three CPU-bound and three
I/O-bound children:

| policy | avg turnaround | avg waiting | turnaround of the I/O children |
|---|---|---|---|
| MLFQ | 8.5 | 6.7 | 7 / 7 / 7 |
| RR | 11.2 | 9.2 | 11 / 11 / 12 |

The CPU-bound children sink to levels 1–2 while the I/O-bound ones stay in the
top queue, so they finish considerably sooner.

**Finer tick** — the same `mix 6 4` under MLFQ with `TICKCYCLES=100000`
(10 ms) and `BOOSTTICKS=400`, so that the boost period stays at 4 s:

| | I/O children (turnaround) | CPU children (turnaround) | I/O children's CPU share |
|---|---|---|---|
| 0.1 s tick | 7 / 7 / 8 | 8 / 11 / 11 | 0% (below the resolution) |
| 10 ms tick | 7 / 7 / 15 | 116 / 121 / 123 | 0.8% |

At 10 ms the numbers are in units ten times finer, so a burst that took less
than one tick before is now visible, and the gap between interactive and
CPU-bound work is unmistakable.

**Three CPUs** — `make CPUS=3`. With four runnable processes on three CPUs
almost nothing ever waits, so `lottery 4 100` compresses to 16 / 24 / 29 / 30%
instead of 10 / 20 / 30 / 40%: a process cannot use more than one CPU, so
proportional share only means anything when the CPUs are oversubscribed. Runs
meant to compare policies should use `CPUS=1`, or more processes than CPUs.
`getschedstat()` reports 3 CPUs, and decisions (54) exceed context switches
(34) because an idle CPU keeps asking for work and finding none.

**Cost of one scheduling decision** (`schedtest`'s own report, mean over a run):

| policy | cycles per decision |
|---|---|
| RR | 60–180 |
| MLFQ | 280–390 |
| PRIORITY | 390–680 |
| LOTTERY | 450–680 |

RR stops at the first `RUNNABLE` process, priority and MLFQ scan all 64 slots,
and lottery scans them twice. One cycle of the RISC-V time counter is 100 ns
under qemu, and the counter only has that resolution, so single decisions are
at the edge of what can be measured — only the averages mean anything, and they
include qemu's own overhead for the atomics in `acquire()`.

`usertests` passes on 3 CPUs under all four policies.

## Limitations and what is left

* With a 0.1 s tick, an I/O-bound process that runs for 5 ms per burst is
  usually charged no running time at all, so its CPU share reads as 0%. The
  10 ms tick (`TICKCYCLES=100000`) is the fix; that is objective O4.
* `getprocinfo()` only reports live processes, so `schedtest` children report
  their own numbers just before exiting rather than being measured by the
  parent after `wait()`.
* Aging raises one level per `AGINGTICKS`, so with priorities spread over the
  whole 0..20 range a process at priority 20 needs 20 × `AGINGTICKS` ticks of
  waiting to reach the top. A larger step, or a boost straight to the top,
  would be an easy thing to compare.
* Lottery draws a fresh ticket at every decision; a stride or compensating
  scheme would reduce the short-run variance.
* Not yet done from the project plan: a full multi-CPU measurement sweep (the
  3-CPU runs above are spot checks), the MLFQ parameter sweep over quanta and
  boost period, and the charts for the report.
