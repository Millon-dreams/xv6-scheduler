#!/bin/bash
#
# Run the schedtest battery under each scheduler and save the output.
#
#   tools/runexp.sh                  # all four policies, 1 CPU
#   tools/runexp.sh -c 3             # all four policies, 3 CPUs
#   tools/runexp.sh MLFQ             # just one policy
#   tools/runexp.sh -t 100000 MLFQ   # with a 10 ms timer tick
#
# Results go to results/<policy>-<cpus>cpu[-tick<n>].txt.  qemu is driven over
# a pipe: each command is typed, then the script waits long enough for it to
# finish before typing the next one, and finally sends ctrl-a x to quit.
#
set -u

cd "$(dirname "$0")/.." || exit 1

CPUS=1
TICK=1000000
EXTRA=""

while getopts "c:t:x:" opt; do
  case $opt in
    c) CPUS=$OPTARG ;;
    t) TICK=$OPTARG ;;
    x) EXTRA=$OPTARG ;;          # extra make variables, e.g. -x "BOOSTTICKS=0"
    *) echo "usage: $0 [-c cpus] [-t tickcycles] [-x 'MAKEVAR=v'] [policy...]"
       exit 1 ;;
  esac
done
shift $((OPTIND - 1))

POLICIES=${*:-"RR PRIORITY LOTTERY MLFQ"}

# Each entry is "seconds-to-wait command".  The waits are generous; a run that
# ends early just idles at the shell prompt.
EXPERIMENTS=(
  "40  schedtest cpu 4 6"
  "25  schedtest io 4 6"
  "40  schedtest mix 6 4"
  "130 schedtest lottery 4 100"
  "80  schedtest prio 4 60"
  "10  ps"
)

mkdir -p results

for policy in $POLICIES; do
  tag="$policy-${CPUS}cpu"
  [ "$TICK" = 1000000 ] || tag="$tag-tick$TICK"
  out="results/$tag.txt"

  echo "building $policy (CPUS=$CPUS, tick=$TICK $EXTRA)"
  if ! make SCHEDULER="$policy" CPUS="$CPUS" TICKCYCLES="$TICK" $EXTRA \
            kernel/kernel fs.img >/tmp/xv6build.log 2>&1; then
    echo "  build failed, see /tmp/xv6build.log"
    continue
  fi

  total=10
  for e in "${EXPERIMENTS[@]}"; do
    total=$((total + ${e%% *}))
  done

  echo "running $policy, about $total s"
  {
    sleep 5
    for e in "${EXPERIMENTS[@]}"; do
      printf '%s\n' "${e#* }"
      sleep "${e%% *}"
    done
    printf '\x01x'              # ctrl-a x quits qemu
    sleep 1
  } | timeout $((total + 90)) qemu-system-riscv64 -machine virt -bios none \
        -kernel kernel/kernel -m 128M -smp "$CPUS" -nographic \
        -global virtio-mmio.force-legacy=false \
        -drive file=fs.img,if=none,format=raw,id=x0 \
        -device virtio-blk-device,drive=x0,bus=virtio-mmio-bus.0 \
      > "$out" 2>&1

  echo "  -> $out"
done
