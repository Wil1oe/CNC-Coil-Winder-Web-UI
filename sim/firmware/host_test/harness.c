/* Host harness: runs main.c's real logic against stub drivers in virtual time, with a tiny machine model
 * that feeds the limit switches back. Writes every STEP/DIR/EN edge to a trace for the JS model to replay.
 *   build: see ../run_host_test.sh        */
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include "driver/gptimer.h"
#include "driver/dedic_gpio.h"
#include "hal/dedic_gpio_cpu_ll.h"
#include "esp_rom_sys.h"

void app_main(void);
#define OUT_OFF 1      /* deliberately non-zero channel offsets to exercise the shift logic */
#define IN_OFF  2
static gptimer_alarm_cb_t cb; static uint64_t now_us, alarm_us = UINT64_MAX; static int running;
static FILE *frame;
static int out_gpio[8]; static int n_out; static uint32_t out_reg;   /* channel-aligned */
static double carriage_mm = 100.0, spindle_steps; static long carriage_steps;
static FILE *trace; static const double NEAR_TRIP = 54.5, SPACING = 135.8;
static int C_micro = 4;

int dedic_gpio_new_bundle(const dedic_gpio_bundle_config_t *c, dedic_gpio_bundle_handle_t *h) {
  if (c->flags.out_en) { n_out = c->array_size; for (int i = 0; i < n_out; i++) out_gpio[i] = c->gpio_array[i]; }
  *h = (void *)c; return 0; }
int dedic_gpio_get_out_mask(dedic_gpio_bundle_handle_t h, uint32_t *m) { *m = ((1u << n_out) - 1) << OUT_OFF; return 0; }
int dedic_gpio_get_in_mask(dedic_gpio_bundle_handle_t h, uint32_t *m) { *m = 0x3u << IN_OFF; return 0; }
int gptimer_new_timer(const gptimer_config_t *c, gptimer_handle_t *t) { *t = (void *)1; return 0; }
int gptimer_register_event_callbacks(gptimer_handle_t t, const gptimer_event_callbacks_t *c, void *x) { cb = c->on_alarm; return 0; }
int gptimer_enable(gptimer_handle_t t) { return 0; }
int gptimer_set_alarm_action(gptimer_handle_t t, const gptimer_alarm_config_t *c) { alarm_us = c->alarm_count; return 0; }   /* absolute count, 1 MHz */
int gptimer_start(gptimer_handle_t t) { running = 1; return 0; }
int gptimer_get_raw_count(gptimer_handle_t t, uint64_t *v) { *v = now_us; return 0; }
static FILE *replyf;
int esp_rom_uart_tx_one_char(uint8_t c) { if (replyf) fputc(c, replyf); return 0; }          /* binary reply frames */
static void finish_host(void) {
  printf("HOST: carriage=%.4f mm  spindle=%.4f turns  virtual time=%.3f s\n", carriage_mm, spindle_steps / 800.0, now_us / 1e6); fflush(stdout);
  fclose(trace); if (replyf) fclose(replyf); exit(0); }
int esp_rom_uart_rx_one_char(uint8_t *c) {
  int ch = frame ? fgetc(frame) : EOF;
  if (ch == EOF) { static int idle; if (++idle > 3000) finish_host(); return -1; }       /* all commands consumed and finished */
  *c = (uint8_t)ch; return 0; }

uint32_t dedic_gpio_cpu_ll_read_in(void) {
  int near = carriage_mm <= NEAR_TRIP, far = carriage_mm >= NEAR_TRIP + SPACING;
  return (uint32_t)((!near) | ((!far) << 1)) << IN_OFF;            /* pressed = 0 (NO to GND, pull-up) */
}
void dedic_gpio_cpu_ll_write_mask(uint32_t mask, uint32_t value) {
  uint32_t nw = (out_reg & ~mask) | (value & mask), ch = (nw ^ out_reg) >> OUT_OFF; uint32_t old = out_reg; out_reg = nw;
  for (int i = 0; i < n_out; i++) if (ch & (1u << i)) {
    int lvl = (nw >> (OUT_OFF + i)) & 1; fprintf(trace, "%llu %d %d\n", (unsigned long long)now_us * 1000ULL, out_gpio[i], lvl);
    if (i == 0 && lvl) {                                            /* carriage STEP rising */
      int en_low = !((nw >> (OUT_OFF + 2)) & 1), dir = (nw >> (OUT_OFF + 1)) & 1;
      if (en_low) { carriage_steps += dir ? 1 : -1; carriage_mm += (dir ? 1 : -1) * 1.0 / (200.0 * C_micro); } }
    if (i == 3 && lvl) { int en_low = !((nw >> (OUT_OFF + 5)) & 1), dir = (nw >> (OUT_OFF + 4)) & 1; if (en_low) spindle_steps += dir ? 1 : -1; }
  }
  (void)old;
}
void esp_rom_delay_us(uint32_t us) {
  if (us >= 100000) {                                               /* app_main's idle loop: job finished */
    printf("HOST: carriage=%.4f mm  spindle=%.4f turns  virtual time=%.3f s\n", carriage_mm, spindle_steps / 800.0, now_us / 1e6); fflush(stdout);
    fclose(trace); exit(0); }
  uint64_t end = now_us + us;
  while (running && alarm_us <= end) {                              /* one-shot alarm, re-armed by the ISR */
    uint64_t a = alarm_us; now_us = a < now_us ? now_us : a; alarm_us = UINT64_MAX;
    gptimer_alarm_event_data_t ev = { .count_value = now_us, .alarm_value = a }; cb(0, &ev, 0); }
  now_us = end;
}
int main(int argc, char **argv) { trace = fopen(argc > 1 ? argv[1] : "trace.txt", "w"); frame = argc > 2 ? fopen(argv[2], "rb") : NULL; replyf = argc > 3 ? fopen(argv[3], "wb") : NULL; out_reg = 0; app_main(); return 0; }
