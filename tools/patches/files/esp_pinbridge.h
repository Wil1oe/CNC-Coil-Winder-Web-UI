/*
 * ESP32-C3 pin bridge (coil-winder simulator patch)
 *
 * Reports every GPIO pin level change (plain GPIO registers AND the dedicated-GPIO CPU CSRs) to an
 * external process over a unix socket, with QEMU virtual-clock timestamps, and reads input pin
 * levels back from it.  Enabled by env ESP_PINBRIDGE=<unix socket path>.
 *   QEMU -> host:  "E <ns> <pin> <level>\n"   then waits for   "I <hex mask of pins 0..21>\n"
 */
#pragma once
#include "qemu/osdep.h"

bool     esp_pinbridge_matrix_write(uint32_t off, uint32_t val);
bool     esp_pinbridge_matrix_read(uint32_t off, uint32_t *val);
void     esp_pinbridge_plain_update(uint32_t out, uint32_t enable);
uint32_t esp_pinbridge_plain_in(void);
void     esp_pinbridge_dedic_write(int csr, uint32_t value);   /* csr: 0x803 oen, 0x805 out */
uint32_t esp_pinbridge_dedic_read(int csr);                    /* 0x803, 0x804 in, 0x805 */
