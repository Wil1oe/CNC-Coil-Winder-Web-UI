# QEMU (Espressif esp-develop-9.2.2-20261109, qemu-system-riscv32 -M esp32c3) findings

Stock binary only. For the patched build see tools/patches/README.md and run_pinbridge_probe.sh.

Reproduce: `python3 csr_probe.py probe.bin` then
`qemu-system-riscv32 -M esp32c3 -nographic -serial file:uart.txt -monitor none -device loader,file=probe.bin,addr=0x4037C000,cpu-num=0`

* Dedicated-GPIO CSRs 0x803/0x804/0x805: **illegal-instruction trap on every access** (uart.txt = `AT1T2T3N`).
  Control with a normal CSR (mscratch 0x340) = `A123M`, so the probe itself is valid.
* Plain memory-mapped GPIO registers (OUT_W1TS/W1TC/ENABLE_W1TS at 0x60004000+): execute without trapping.
* `esp32c3.gpio` exposes only one `sysbus-irq` line: no per-pin outputs, no pin-input injection; this build
  has no memory_region_ops trace events. Pin edges cannot be observed or driven from outside without a TCG plugin or a patched QEMU.
* Modelled: gpio(regs only), timg, systimer, intmatrix, uart, spi, gdma, sha, aes, rsa, rtc_cntl, twai. Not present: RMT, LEDC, MCPWM, PCNT.
