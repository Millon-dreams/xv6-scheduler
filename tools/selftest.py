#!/usr/bin/env python3
"""
Check that this project works on this machine: for each of the four
schedulers, build the kernel, boot it under QEMU, run ps and a short
schedtest, and check what comes back.  Takes well under a minute.

    python3 tools/selftest.py               # the four schedulers on 1 CPU
    python3 tools/selftest.py --cpus 3      # the same on 3 CPUs
    python3 tools/selftest.py --usertests   # also xv6's own usertests suite
                                            # (about 5 minutes per scheduler)

Prints PASS or FAIL per scheduler, and the time one unit of schedtest work
takes on this machine (the evaluation was calibrated at about 75 ms).
The console output of every boot is kept in /tmp/xv6-selftest/.
"""

import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import runexp  # noqa: E402

POLICIES = ["RR", "PRIORITY", "LOTTERY", "MLFQ"]
LOGDIR = "/tmp/xv6-selftest"


def check(policy, cpus, usertests):
    cfg = runexp.config(f"selftest-{policy}", "selftest", policy, [], cpus=cpus)
    t0 = time.time()
    runexp.build(cfg)
    problems = []
    unit_ms = None
    with open(os.path.join(LOGDIR, f"{policy}.log"), "wb") as log:
        g = runexp.Guest(cpus, log)
        try:
            g.boot()
            ps = g.run("ps", 30)
            if f"scheduler {policy}" not in ps:
                problems.append("ps does not report the scheduler")

            out = g.run("schedtest -c cpu 1 10", 120)
            procs, runs = [], []
            runexp.parse(out, cfg, 0, 0, procs, runs)
            if not runs or runs[0]["policy"] != policy:
                problems.append("schedtest cpu did not report")
            elif procs:
                unit_ms = int(procs[0]["run_us"]) / 10 / 1000

            out = g.run("schedtest -c mix 4 2", 120)
            procs, runs = [], []
            runexp.parse(out, cfg, 0, 0, procs, runs)
            if len(procs) != 4:
                problems.append(f"schedtest mix reported {len(procs)} of 4 children")

            if usertests:
                out = g.run("usertests", 1800)
                if "ALL TESTS PASSED" not in out:
                    problems.append("usertests did not pass")
        except Exception as e:  # a boot or a command that never finished
            problems.append(f"{type(e).__name__}: {e}")
        finally:
            g.quit()
    return problems, unit_ms, time.time() - t0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--cpus", type=int, default=1)
    ap.add_argument("--usertests", action="store_true")
    args = ap.parse_args()

    os.makedirs(LOGDIR, exist_ok=True)
    failed = 0
    units = []
    for p in POLICIES:
        print(f"{p:9s} ", end="", flush=True)
        problems, unit_ms, secs = check(p, args.cpus, args.usertests)
        if problems:
            failed += 1
            print(f"FAIL ({secs:.0f} s): " + "; ".join(problems))
        else:
            units.append(unit_ms)
            print(f"PASS ({secs:.0f} s, one unit of work = {unit_ms:.0f} ms)")

    print()
    if failed:
        print(f"{failed} scheduler(s) failed; console output in {LOGDIR}/")
        sys.exit(1)
    mean = sum(units) / len(units)
    print(f"All four schedulers work.  One unit of schedtest work takes "
          f"{mean:.0f} ms here")
    if not 50 <= mean <= 110:
        print("(the evaluation assumed about 75 ms; to make runs take about as "
              "long as in the report, scale SPIN in user/schedtest.c by "
              f"{75 / mean:.2f})")
    sys.exit(0)


if __name__ == "__main__":
    main()
