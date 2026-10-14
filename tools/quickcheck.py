#!/usr/bin/env python3
"""Run a few ad-hoc configurations with runexp's machinery, for spot checks.

    tools/quickcheck.py OUTDIR 'NAME|POLICY|CPUS|MAKEVAR=V,...|CMD*REPS;CMD*REPS'
"""
import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
import runexp  # noqa: E402


def main():
    out = sys.argv[1]
    os.makedirs(os.path.join(out, "raw"), exist_ok=True)
    for spec in sys.argv[2:]:
        name, policy, cpus, mv, cmds = spec.split("|")
        makevars = dict(kv.split("=") for kv in mv.split(",") if kv)
        cmdlist = [(c.split("*")[0], int(c.split("*")[1])) for c in cmds.split(";")]
        cfg = runexp.config(name, "check", policy, cmdlist, cpus=int(cpus), **makevars)
        runexp.build(cfg)
        procs, runs = [], []
        with open(os.path.join(out, "raw", name + ".log"), "wb") as log:
            g = runexp.Guest(cfg["cpus"], log)
            try:
                g.boot()
                run = 0
                for command, reps in cfg["cmds"]:
                    for rep in range(reps):
                        o = g.run("schedtest -c " + command, 600)
                        runexp.parse(o, cfg, run, rep, procs, runs)
                        run += 1
            finally:
                g.quit()
        runexp.write_csv(os.path.join(out, "procs.csv"), procs, runexp.PROC_FIELDS)
        runexp.write_csv(os.path.join(out, "runs.csv"), runs, runexp.RUN_FIELDS)
        print("done", name, flush=True)


if __name__ == "__main__":
    main()
