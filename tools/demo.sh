#!/bin/bash
#
# Prepare and run the demonstration.
#
#   tools/demo.sh build        # build every kernel the demo uses, into demo/
#   tools/demo.sh run NAME     # boot one of them on one CPU
#   tools/demo.sh list         # the kernels and what to type in each
#
# Building everything first means nothing is compiled while recording, and
# each kernel boots on a fresh copy of the same file system.  Run one qemu at
# a time: the time counter follows the host clock, so two instances competing
# for the host would skew each other's numbers.
#
set -e
cd "$(dirname "$0")/.."

NAMES="LOTTERY PRIORITY-noaging PRIORITY-aging2 RR MLFQ MLFQ-oldrule"

vars() {
  case "$1" in
    LOTTERY)          echo "SCHEDULER=LOTTERY" ;;
    PRIORITY-noaging) echo "SCHEDULER=PRIORITY AGINGTICKS=0" ;;
    PRIORITY-aging2)  echo "SCHEDULER=PRIORITY AGINGTICKS=2" ;;
    RR)               echo "SCHEDULER=RR" ;;
    MLFQ)             echo "SCHEDULER=MLFQ" ;;
    MLFQ-oldrule)     echo "SCHEDULER=MLFQ MLFQSTRICT=0" ;;
    *) return 1 ;;
  esac
}

what() {
  case "$1" in
    LOTTERY)          echo "schedtest lottery 4 100 &    then Ctrl-P a few times (RUN grows 1:2:3:4)" ;;
    PRIORITY-noaging) echo "schedtest prio 4 60          (priorities 6/13/20 never run)" ;;
    PRIORITY-aging2)  echo "schedtest prio 4 60          (they first run after about 1.1, 2.5 and 3.9 s)" ;;
    RR)               echo "schedtest mix 6 4            (note the wakeup latency line)" ;;
    MLFQ)             echo "schedtest mix 6 4            then  schedtest game 6 60" ;;
    MLFQ-oldrule)     echo "schedtest game 6 60 &        then Ctrl-P: gamers stay at level 0" ;;
  esac
}

case "${1:-list}" in
  build)
    mkdir -p demo
    for n in $NAMES; do
      echo "building $n"
      make $(vars "$n") CPUS=1 kernel/kernel fs.img >/tmp/demo-build.log 2>&1 \
        || { cat /tmp/demo-build.log; exit 1; }
      cp kernel/kernel "demo/kernel-$n"
    done
    cp fs.img demo/fs.img
    echo "done: $(ls demo | tr '\n' ' ')"
    ;;
  run)
    n="$2"
    vars "$n" >/dev/null || { echo "unknown kernel '$n'; try: $NAMES"; exit 1; }
    [ -f "demo/kernel-$n" ] || { echo "run 'tools/demo.sh build' first"; exit 1; }
    cp demo/fs.img demo/fs-run.img
    echo "=== $n ($(vars "$n")) -- type: $(what "$n")"
    echo "=== quit with ctrl-a x"
    qemu-system-riscv64 -machine virt -bios none -kernel "demo/kernel-$n" \
      -m 128M -smp 1 -nographic -global virtio-mmio.force-legacy=false \
      -drive file=demo/fs-run.img,if=none,format=raw,id=x0 \
      -device virtio-blk-device,drive=x0,bus=virtio-mmio-bus.0
    ;;
  list)
    for n in $NAMES; do
      printf '%-17s %s\n' "$n" "$(what "$n")"
    done
    ;;
  *)
    echo "usage: $0 build | run NAME | list"
    exit 1
    ;;
esac
