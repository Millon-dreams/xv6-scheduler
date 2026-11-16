#!/usr/bin/env python3
"""
Run the scheduling experiments of the evaluation and collect the results.

    tools/runexp.py                 # every experiment
    tools/runexp.py baseline share  # only some of them
    tools/runexp.py --list

For every configuration the kernel is rebuilt with the right make variables,
xv6 is booted under qemu, and each command is typed at the shell; the next
command is sent as soon as the shell prompt comes back.  schedtest runs with
-c, so besides its human-readable report it prints "@P," lines (one per child)
and an "@S," line (one per run), which are collected into

    results/procs.csv   one row per child process
    results/runs.csv    one row per schedtest run
    results/raw/*.log   the full console output of each boot
"""

import argparse
import csv
import os
import subprocess
import sys
import threading
import time

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
POLICIES = ["RR", "PRIORITY", "LOTTERY", "MLFQ"]

PROC_FIELDS = ["workload", "pid", "kind", "tickets", "priority", "level",
               "done", "ctime", "firstrun", "etime", "rtime", "wtime", "stime",
               "nsched", "turn_us", "resp_us", "run_us", "wait_us", "wake_us",
               "wake_max_us", "nwake", "lvl0_us", "lvl1_us", "lvl2_us"]

# Run at the start of every boot: one CPU-bound process doing 10 units of work
# alone.  Its CPU time per unit measures how fast the host ran QEMU during that
# boot, so that differences between boots can be told from differences
# between policies.
CALIBRATION = "cpu 1 10"
RUN_FIELDS = ["workload", "policy", "ncpu", "nproc", "units", "tick_cycles",
              "q0", "q1", "q2", "boost", "aging", "decisions", "cycles",
              "switches", "elapsed_us", "strict", "seed"]


def config(name, experiment, policy, cmds, cpus=1, **makevars):
    """One boot: a kernel configuration and the commands to run on it.
    cmds is a list of (command, repetitions)."""
    return dict(name=name, experiment=experiment, policy=policy, cpus=cpus,
                makevars=makevars, cmds=cmds)


BOOTS = ["a", "b", "c"]


def experiments():
    """Every boot of the evaluation, in the order they are run.

    A *boot* is one build and boot of a kernel with one command list; its name
    is the configuration name.  Runs with the same *setting* -- kernel
    parameters plus schedtest command -- are pooled by tools/analyze.py
    whichever boot they were made in (e.g. MLFQ's mix 6 4 runs from E1, E5 and
    E9), so each setting is reported with one number.

    Every experiment runs each of its settings in three boots, interleaved --
    for E1, RR, PRIORITY, LOTTERY, MLFQ, RR, ... -- so that a slow or fast
    boot of the host does not masquerade as a difference between policies or
    settings, and every error bar includes boot-to-boot variation."""
    ex = []

    # E1: the four policies on the three fixed-work workloads.
    for b in BOOTS:
        for p in POLICIES:
            ex.append(config(f"baseline-{p}-{b}", "baseline", p,
                             [("cpu 4 6", 4), ("io 4 6", 4), ("mix 6 4", 4)]))

    # E2: CPU share.  fair: equal entitlements (Jain's index on one CPU);
    # lottery: tickets 1:2:3:4.  converge: lottery over shorter and longer
    # runs (the 100-tick point is share-LOTTERY's runs).
    for b in BOOTS:
        for p in POLICIES:
            ex.append(config(f"share-{p}-{b}", "share", p,
                             [("fair 4 100", 2),
                              ("lottery 4 100", 4 if p == "LOTTERY" else 2)]))
        ex.append(config(f"converge-LOTTERY-{b}", "converge", "LOTTERY",
                         [("lottery 4 10", 4), ("lottery 4 25", 4),
                          ("lottery 4 50", 4), ("lottery 4 200", 2)]))

    # E3: starvation under priority scheduling, with and without aging.
    # 300 ticks is long enough for even the priority-20 child to age to the
    # top at a threshold of 10 ticks.
    for b in BOOTS:
        for a in [0, 2, 5, 10, 20]:
            ex.append(config(f"aging-{a}-{b}", "aging", "PRIORITY",
                             [("prio 4 300", 2)], AGINGTICKS=a))
        for p in ["RR", "LOTTERY", "MLFQ"]:
            ex.append(config(f"aging-{p}-{b}", "aging", p, [("prio 4 300", 1)]))

    # E4: a 10 ms tick.  Boost and aging are scaled by 10 so that they cover
    # the same wall-clock time as with the default 0.1 s tick.
    for b in BOOTS:
        for p in POLICIES:
            ex.append(config(f"tick10-{p}-{b}", "tick10", p,
                             [("cpu 4 6", 2), ("io 4 6", 2), ("mix 6 4", 4)],
                             TICKCYCLES=100000, BOOSTTICKS=200, AGINGTICKS=50))

    # E5: MLFQ quanta.
    for b in BOOTS:
        for q in ["1 1 1", "1 2 4", "2 4 8", "1 4 16", "4 4 4"]:
            ex.append(config(f"quanta-{q.replace(' ', '-')}-{b}", "quanta",
                             "MLFQ", [("mix 6 4", 4), ("phase 6 6", 2)],
                             MLFQQUANTA=q))

    # E6: MLFQ boost period.
    for b in BOOTS:
        for period in [0, 5, 10, 20, 40, 80]:
            ex.append(config(f"boost-{period}-{b}", "boost", "MLFQ",
                             [("phase 6 6", 2)], BOOSTTICKS=period))

    # E7: three CPUs.  fair 6 100: six equal processes for 100 ticks, for
    # Jain's index (fixed work would give every process the same CPU time
    # whatever the policy).
    for b in BOOTS:
        for p in POLICIES:
            ex.append(config(f"smp3-{p}-{b}", "smp3", p,
                             [("cpu 6 6", 2), ("mix 9 4", 2), ("fair 6 100", 2),
                              ("lottery 6 100", 2)],
                             cpus=3))

    # E8: cost of a scheduling decision against the number of processes.
    for b in BOOTS:
        for p in POLICIES:
            ex.append(config(f"overhead-{p}-{b}", "overhead", p,
                             [("cpu 2 6", 2), ("cpu 8 3", 2), ("cpu 16 2", 2)]))

    # E9: the MLFQ gaming attack, under the original demotion rule and under
    # the rule that charges CPU time per level; and what the new rule costs
    # honest interactive processes.  mix 6 30 gives each I/O-bound child 30
    # bursts, spanning several boost periods.  mix 6 4 and phase 6 6 under the
    # new rule are pooled with E1 and E6.
    for b in BOOTS:
        for s in [0, 1]:
            cmds = [("game 6 60", 2), ("mix 6 30", 3)]
            if s == 0:
                cmds += [("mix 6 4", 4), ("phase 6 6", 2)]
            ex.append(config(f"game-strict{s}-{b}", "game", "MLFQ", cmds,
                             MLFQSTRICT=s))
        ex.append(config(f"game-RR-{b}", "game", "RR", [("game 6 60", 2)]))

    return ex


class Guest:
    """xv6 running under qemu, driven through its console."""

    def __init__(self, cpus, log):
        cmd = ["qemu-system-riscv64", "-machine", "virt", "-bios", "none",
               "-kernel", "kernel/kernel", "-m", "128M", "-smp", str(cpus),
               "-nographic", "-global", "virtio-mmio.force-legacy=false",
               "-drive", "file=fs.img,if=none,format=raw,id=x0",
               "-device", "virtio-blk-device,drive=x0,bus=virtio-mmio-bus.0"]
        self.p = subprocess.Popen(cmd, cwd=ROOT, stdin=subprocess.PIPE,
                                  stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT, bufsize=0)
        self.buf = bytearray()
        self.cv = threading.Condition()
        self.log = log
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        while True:
            data = self.p.stdout.read1(4096) if hasattr(self.p.stdout, "read1") \
                else os.read(self.p.stdout.fileno(), 4096)
            if not data:
                break
            self.log.write(data)
            with self.cv:
                self.buf += data
                self.cv.notify_all()

    def wait_for(self, pattern, start, timeout):
        deadline = time.time() + timeout
        with self.cv:
            while True:
                i = self.buf.find(pattern, start)
                if i >= 0:
                    return i + len(pattern)
                left = deadline - time.time()
                if left <= 0 or self.p.poll() is not None:
                    raise TimeoutError(f"no {pattern!r} after {timeout}s")
                self.cv.wait(min(left, 1.0))

    def boot(self):
        self.wait_for(b"init: starting sh\n$ ", 0, 60)

    def run(self, command, timeout):
        with self.cv:
            mark = len(self.buf)
        # The whole line at once is fine: xv6's console buffer holds 128
        # characters and every command here is far shorter.
        self.p.stdin.write(command.encode() + b"\n")
        self.p.stdin.flush()
        end = self.wait_for(b"\n$ ", mark + len(command), timeout)
        with self.cv:
            return self.buf[mark:end].decode(errors="replace")

    def quit(self):
        try:
            self.p.stdin.write(b"\x01x")
            self.p.stdin.flush()
            self.p.wait(10)
        except Exception:
            self.p.kill()
            self.p.wait()


def build(cfg):
    vars_ = dict(SCHEDULER=cfg["policy"], CPUS=cfg["cpus"])
    vars_.update(cfg["makevars"])
    args = ["make"] + [f"{k}={v}" for k, v in vars_.items()] + \
        ["kernel/kernel", "fs.img"]
    r = subprocess.run(args, cwd=ROOT, capture_output=True, text=True)
    if r.returncode != 0:
        sys.exit(f"build failed for {cfg['name']}:\n{r.stdout}\n{r.stderr}")


def parse(output, cfg, run, rep, procs, runs):
    """run numbers the schedtest runs of one boot, so (config, run) is unique;
    rep counts the repetitions of the same command."""
    tags = dict(config=cfg["name"], experiment=cfg["experiment"], run=run,
                rep=rep)
    for line in output.splitlines():
        line = line.strip()
        if line.startswith("@P,"):
            procs.append({**tags, **dict(zip(PROC_FIELDS, line[3:].split(",")))})
        elif line.startswith("@S,"):
            runs.append({**tags, **dict(zip(RUN_FIELDS, line[3:].split(",")))})


def write_csv(path, rows, fields):
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["config", "experiment", "run", "rep"] + fields)
        if new:
            w.writeheader()
        w.writerows(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("experiments", nargs="*",
                    help="experiments to run (default: all)")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--out", default=os.path.join(ROOT, "results"))
    args = ap.parse_args()

    ex = experiments()
    if args.list:
        for e in sorted({c["experiment"] for c in ex}):
            print(e, sum(c["experiment"] == e for c in ex), "configurations")
        return
    if args.experiments:
        ex = [c for c in ex if c["experiment"] in args.experiments]

    os.makedirs(os.path.join(args.out, "raw"), exist_ok=True)
    procs_csv = os.path.join(args.out, "procs.csv")
    runs_csv = os.path.join(args.out, "runs.csv")

    t0 = time.time()
    for n, cfg in enumerate(ex, 1):
        build(cfg)
        print(f"[{n}/{len(ex)}] {cfg['name']} "
              f"({time.time() - t0:.0f}s elapsed)", flush=True)
        procs, runs = [], []
        with open(os.path.join(args.out, "raw", cfg["name"] + ".log"), "wb") as log:
            g = Guest(cfg["cpus"], log)
            try:
                g.boot()
                g.run("ps", 30)
                run = 0
                for command, reps in [(CALIBRATION, 1)] + cfg["cmds"]:
                    for rep in range(reps):
                        out = g.run("schedtest -c " + command, 600)
                        if "@S," not in out:
                            print(f"  run {run} ({command}) reported nothing; "
                                  "see the raw log", flush=True)
                        parse(out, cfg, run, rep, procs, runs)
                        run += 1
            finally:
                g.quit()
        write_csv(procs_csv, procs, PROC_FIELDS)
        write_csv(runs_csv, runs, RUN_FIELDS)
    print(f"done in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
