# Patched Espressif QEMU ("pin bridge")

Base: espressif/qemu release esp-develop-9.2.2-20261109 (source tarball), target riscv32-softmmu.
`files/` holds the changed/new files (copy over the same paths in the source tree):

| file | change |
|---|---|
| target/riscv/esp_cpu.c | handle dedicated-GPIO CSRs 0x803 (OEN), 0x804 (IN), 0x805 (OUT) -> pin bridge |
| hw/gpio/esp_pinbridge.c, include/hw/gpio/esp_pinbridge.h | NEW: pin level reporting + input read-back over a unix socket |
| hw/gpio/esp32_gpio.c | route GPIO matrix (FUNCn_IN/OUT_SEL) and plain GPIO_OUT/ENABLE/IN accesses to the bridge |
| hw/gpio/esp32c3_gpio.c | enable the C3's plain GPIO_OUT/W1TS/W1TC/ENABLE/IN register offsets (they were left at 0) |
| hw/gpio/meson.build | build esp_pinbridge.c |

Build-environment workarounds (not part of the feature): meson.build slirp guard (`if not slirp_dep.found() slirp = not_found`),
libfdt from the release tarball, libgcrypt headers extracted from the Ubuntu -dev .deb (no root), keycodemapdb / berkeley-softfloat
subprojects cloned at the revisions in subprojects/*.wrap, ninja bootstrapped from source.

Use: `ESP_PINBRIDGE=<unix socket> qemu-system-riscv32 -M esp32c3 -icount shift=3 ...` with a host process answering
`E <virtual ns> <pin> <level>\n` with `I <hex mask of input levels, GPIO0..21>\n` (sim/bridge/pinbridge.mjs).
Socket paths must be < 108 bytes (use a relative path).  Without ESP_PINBRIDGE the CSRs just keep local state.

## Protocol (batched)
QEMU buffers pin events and sends them as lines `E <virtual ns> <pin> <level>`, then a sync line `S`. The host replies once per
batch with `I <hex mask of input levels>`. A batch is flushed after `ESP_PINBRIDGE_WINDOW` events (default 16), after 1 ms of
virtual time, or when the buffer fills. Run QEMU with `-icount shift=3,sleep=off`.
