#!/bin/bash
#
# Install what this project needs on Ubuntu / Debian (including WSL 2).
#
#   tools/setup.sh              # build and run xv6: RISC-V gcc, QEMU, make, bc
#   tools/setup.sh --analysis   # + pandas and matplotlib, for tools/analyze.py
#   tools/setup.sh --report     # + Node.js, the docx package and LibreOffice,
#                               #   for report/build.sh
#   tools/setup.sh --all        # everything
#
# Afterwards, tools/selftest.py checks that all four schedulers build, boot
# and run.
#
set -e

want_analysis=0
want_report=0
for arg in "$@"; do
  case "$arg" in
    --analysis) want_analysis=1 ;;
    --report)   want_report=1 ;;
    --all)      want_analysis=1; want_report=1 ;;
    -h|--help)  sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "unknown option '$arg' (try --help)"; exit 1 ;;
  esac
done

if ! command -v apt-get >/dev/null; then
  echo "This script needs apt-get (Ubuntu or Debian, e.g. under WSL 2)."
  echo "Elsewhere install by hand: a riscv64 gcc toolchain, qemu-system-riscv64"
  echo "(7.2 or newer), make, bc, perl and python3."
  exit 1
fi

SUDO=""
[ "$(id -u)" -ne 0 ] && SUDO="sudo"

pkgs="build-essential gcc-riscv64-linux-gnu binutils-riscv64-linux-gnu \
      qemu-system-misc bc perl python3 git"
[ $want_analysis -eq 1 ] && pkgs="$pkgs python3-pandas python3-matplotlib"
[ $want_report -eq 1 ] && pkgs="$pkgs nodejs npm libreoffice-writer-nogui \
      poppler-utils fonts-liberation"

echo "== installing: $pkgs"
$SUDO apt-get update -qq
# shellcheck disable=SC2086
$SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $pkgs

if [ $want_report -eq 1 ]; then
  # report/build.sh finds the docx package through NODE_PATH=~/docxgen/node_modules.
  echo "== installing the docx package into ~/docxgen"
  mkdir -p ~/docxgen
  (cd ~/docxgen && [ -f package.json ] || npm init -y >/dev/null)
  (cd ~/docxgen && npm install --silent docx@9)
fi

echo
echo "== versions"
riscv64-linux-gnu-gcc --version | head -1
qemu-system-riscv64 --version | head -1
python3 --version
[ $want_report -eq 1 ] && node --version
echo
echo "Done.  Now run:  python3 tools/selftest.py"
