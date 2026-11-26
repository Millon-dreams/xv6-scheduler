# xv6-scheduler: priority, lottery and MLFQ scheduling in xv6

An operating systems term project (Fall 2026). Starting from MIT's
[xv6-riscv](https://github.com/mit-pdos/xv6-riscv) at tag `xv6-riscv-rev5`, we
added three scheduling policies next to the original round-robin, selectable at
build time:

- **PRIORITY**: static priorities 0 (highest) to 20, with aging against starvation
- **LOTTERY**: proportional share by tickets
- **MLFQ**: three-level feedback queue with a periodic boost, preemption at the
  tick boundary, and a demotion rule that charges CPU time per level, so a
  process cannot game it by sleeping just before each tick

The project also adds per-process time accounting at tick and 0.1 µs resolution,
four system calls, a `ps` command, a workload generator (`schedtest`) and a
harness that runs the whole evaluation under QEMU. All four kernels pass xv6's
`usertests` on three CPUs.

## Selected results

One CPU with a 0.1 s tick; 723 runs in 129 QEMU boots:

- MLFQ cuts the wakeup latency of interactive processes from 127.1 ms under
  round-robin to 26.0 ms.
- Lottery gives CPU shares of 10.0 / 21.4 / 30.2 / 38.3% for tickets in the ratio 1:2:3:4.
- Under textbook MLFQ, three processes that sleep before every tick leave three
  CPU-bound processes 41.1% of the CPU. The fair share is 50%. With per-level CPU-time
  accounting, the CPU-bound processes get 54.2%.

## Documents

- [Final report](report/Final_Report_xv6_Scheduling.pdf): design, methodology and all results
- [SCHEDULERS.md](SCHEDULERS.md): build options, where the changes are, and how to re-run the evaluation
- [MANUAL_zh-TW.md](MANUAL_zh-TW.md): user manual in Traditional Chinese

## Quick start

On Ubuntu 24.04 (or WSL 2):

```bash
sudo apt-get install gcc-riscv64-linux-gnu binutils-riscv64-linux-gnu qemu-system-misc bc
make qemu SCHEDULER=MLFQ      # or RR, PRIORITY, LOTTERY
```

Quit QEMU with `ctrl-a x`. Inside xv6, `ctrl-p` prints the process table with
each process's priority, tickets and MLFQ level.

## License

xv6 is distributed under the MIT license (see [LICENSE](LICENSE)); our changes
are released under the same license. The original xv6 README is in [README](README).
