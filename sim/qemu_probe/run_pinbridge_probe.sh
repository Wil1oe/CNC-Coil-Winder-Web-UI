#!/bin/sh
# Regression test for the patched QEMU: hand-assembled program drives dedicated GPIO (pin 4 x4) + plain GPIO (pin 7 x3)
# and reads inputs; the host model must see 4 carriage steps and 3 spindle steps and the program must print "ADHPh".
set -e
HERE=$(cd "$(dirname "$0")" && pwd); ROOT=$(cd "$HERE/../.." && pwd); W=$(mktemp -d)
python3 "$HERE/pinbridge_probe.py" "$W/p.bin" >/dev/null
cd "$W"
node "$ROOT/sim/bridge/pinbridge.mjs" pb.sock > bridge.txt 2>/dev/null &
sleep 1
ESP_PINBRIDGE=pb.sock timeout 6 "$ROOT/tools/qemu-system-riscv32-pinbridge" -L "$ROOT/tools/qemu/qemu/share/qemu" -M esp32c3 -nographic \
  -serial file:uart.txt -monitor none -icount shift=3 -device loader,file=p.bin,addr=0x4037C000,cpu-num=0 >/dev/null 2>&1 || true
sleep 1
echo "uart: $(cat uart.txt)   bridge: $(cat bridge.txt)"
grep -q '^ADHPh$' uart.txt && grep -q '"carriageMm":99.995' bridge.txt && echo "pin bridge probe OK" || { echo "pin bridge probe FAILED"; exit 1; }
