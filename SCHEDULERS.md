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
| `BOOSTTICKS` | `20` | MLFQ: ticks between boosts to the top queue, `0` disables it (20 was the best period in the tuning experiment) |
| `MLFQSTRICT` | `1` | MLFQ demotion rule: `1` = charge CPU time per level across sleeps, measured with the time counter; `0` = the original per-quantum rule, which can be gamed |
| `AGINGTICKS` | `5` | PRIORITY: ticks of waiting before a process ages one level, `0` disables aging |
| `MLFQQUANTA` | `1 2 4` | MLFQ: quantum of levels 0, 1 and 2, in ticks |

Example: `make qemu SCHEDULER=MLFQ CPUS=1 TICKCYCLES=100000 BOOSTTICKS=200 MLFQQUANTA="1 4 16"`.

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
| `tools/runexp.py` | **new.** builds each kernel configuration, boots it under qemu and runs the evaluation into `results/` |
| `tools/analyze.py`, `tools/design_figure.py` | **new.** turn `results/` into the report's figures and `report/figures/numbers.json` |
| `tools/demo.sh` | **new.** builds the demonstration kernels in advance and boots them one at a time |
| `report/` | **new.** the final report (`build_report.js` generates the .docx from `numbers.json`) |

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
no `p->lock` held; the generator (xorshift64\*, `kernel/rand.c`) has one state
for all CPUs, protected by its own `rand_lock`. It is seeded once per boot from
the time counter, mixed with splitmix64; the seed is printed at boot and
reported by `getschedstat()`, so every run records it. Because processes can
come and go between the two passes, the last `RUNNABLE` process seen is used
as a fallback.

**MLFQ.** Three queues with quanta of 1, 2 and 4 ticks (`MLFQQUANTA`). New
processes start in the top queue, and every `BOOSTTICKS` ticks every process
returns to the top queue.

Demotion follows OSTEP's improved rule (`MLFQSTRICT=1`, the default): the CPU
time a process uses at its level is added up across sleeps in `lvl_cyc`,
measured with the time counter in `runproc()`, and once it reaches the level's
allotment (its quantum) the process drops a level, however it spent the time.
The original rule (`MLFQSTRICT=0`) — a process that uses a whole quantum in
one go drops a level, one that blocks first keeps it — can be gamed: a process
that always sleeps just before the timer tick is never charged a tick and
keeps the top queue forever. `schedtest game` demonstrates it.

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

A 0.1 s tick is far too coarse for interactive processes, so the same times are
also kept in cycles of the RISC-V time counter (10 MHz, 0.1 µs): every place
that makes a process `RUNNABLE` goes through `make_runnable()`, which stamps
`ready_cyc` and notes whether it came out of `sleep()`; `runproc()` adds the
time since then to `wait_cyc` (and, after a wakeup, to `wake_cyc`/`wake_max`,
the wakeup latency) and the time until it gets the CPU back to `run_cyc`.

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
schedtest [-c] <workload> [nproc] [work]
```

`-c` also prints one `@P,` line per child and one `@S,` line per run, which is
what `tools/runexp.py` collects.

Fixed-work workloads — the third argument is units of work per child, one unit
being roughly one tick of CPU:

* `cpu` — `nproc` CPU-bound children (tight loops)
* `io` — `nproc` I/O-bound children: a short burst, then `pause(1)`
* `mix` — half CPU-bound, half I/O-bound
* `trace` — CPU-bound children that print their progress, for the demo

Fixed-duration workloads — the third argument is how many ticks to run. Every
child stops at the same tick, so the CPU each one gets is decided by the policy
and not by the work handed out. These are the CPU-share experiments:

* `fair` — children with equal tickets and priorities (Jain's index on one CPU)
* `lottery` — children with 1x, 2x, 3x … the default tickets
* `prio` — children with priorities spread over 0 (highest) to 20 (lowest)
* `game` — half CPU-bound, half *gamers* that compute for 0.3 units (about a
  quarter of a tick) and sleep until the next tick; three of them fit well
  inside one tick, so they almost never hold the CPU when the timer fires

A workload whose behaviour changes, for the MLFQ boost:

* `phase` — half the children are CPU-bound until 10 × `work` ticks have
  passed; the other half compute for `work` units and then turn interactive for
  4 × `work` bursts. Their wakeup latency in the second phase shows whether
  MLFQ noticed the change.

Each child measures itself with `getprocinfo()` just before exiting and leaves
the result in a file of its own (`st.<i>`), which the parent reads after every
child has exited. A shared pipe does not work: xv6's `pipewrite()` is not
atomic once the 512-byte buffer is full, so reports from many children that
finish together interleave. The parent prints a row per process and then the
averages of turnaround, waiting, response time and wakeup latency (from the
time counter), Jain's fairness index over the CPU-bound children (equal share,
and per ticket), the longest wait, and the average cost of a scheduling
decision.

`SPIN` in `user/schedtest.c` sets how much work one unit is. It is calibrated
so that a unit costs about one tick under qemu on the machine this was written
on; adjust it if a run is too short to measure or too slow to sit through.

## Reproducing the evaluation

```bash
python3 tools/runexp.py            # all 129 boots, about 80 minutes
python3 tools/runexp.py --list     # the experiments: baseline share converge aging tick10 quanta boost smp3 overhead game
python3 tools/runexp.py boost      # just one of them
python3 tools/analyze.py           # results/*.csv -> report/figures/*.png + numbers.json
python3 tools/design_figure.py     # the design overview figure
NODE_PATH=~/docxgen/node_modules node report/build_report.js   # the report
```

`runexp.py` rebuilds the kernel for each configuration, boots it under qemu,
types each `schedtest -c ...` command at the shell and sends the next one as
soon as the prompt returns. It writes `results/procs.csv` (one row per child),
`results/runs.csv` (one row per run; `(config, run)` identifies a run) and the
full console output of every boot in `results/raw/`. Every boot starts with a
calibration run (`schedtest cpu 1 10`) whose CPU time per unit measures how
fast the host ran QEMU in that boot; it varies by several percent between
boots. Every experiment therefore runs each of its settings in three
interleaved boots (`baseline-RR-a`, `baseline-PRIORITY-a`, … `baseline-RR-b`,
…), so that a slow boot cannot pass for a slow policy or setting. `analyze.py` pools the runs of
identical kernel configuration and command, whichever boot they were made in,
so each setting is reported with one number. The report generator needs
the `docx` npm package; LibreOffice converts the result to PDF.

The measured results, figures and their discussion are in
`report/Final_Report_xv6_Scheduling.pdf`.

## Demonstration

```bash
tools/demo.sh build             # build every demo kernel into demo/ (nothing compiles on screen)
tools/demo.sh list              # the kernels, and what to type in each
tools/demo.sh run LOTTERY       # boot one on one CPU; quit with ctrl-a x
```

Kernels: `LOTTERY`, `PRIORITY-noaging`, `PRIORITY-aging2`, `RR`, `MLFQ`,
`MLFQ-oldrule`. Run one qemu at a time — the time counter follows the host
clock, so two instances would skew each other's numbers. While a workload runs
in the background (`schedtest lottery 4 100 &`), press Ctrl-P: the console
interrupt prints the process table at once, whereas `ps` would first have to
win the CPU from the workload. Both show a process's running time twice: in
ticks (`run` / `RUN`) and measured with the time counter (`cpu_ms` /
`CPUms`); under the original MLFQ rule the `game` workload's gamers show 0
ticks but as much CPU time as the CPU-bound processes.

## Limitations

* The scans in `pickproc()` are O(NPROC); per-level run queues would make them
  constant-time.
* `getprocinfo()` only reports live processes, so `schedtest` children report
  their own numbers just before exiting rather than being measured by the
  parent after `wait()`.
* Aging raises one level per `AGINGTICKS`, so a process at priority 20 needs
  20 × `AGINGTICKS` ticks of waiting to reach the top.
* Lottery draws a fresh ticket at every decision, so short-run shares vary; a
  stride scheduler would remove the variance.
* All timing is under qemu's TCG emulator, where atomics are expensive; absolute
  times, especially the cost of a scheduling decision, would differ on hardware.