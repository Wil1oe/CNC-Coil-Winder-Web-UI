/* SIMULATION-ONLY UART transport for the motion structs in motion_profile.h.
 * The simulator needs framing (magic, length, CRC32) and a compact array encoding because it talks over a console UART shared with
 * debug output; a real link between two microcontrollers would not. Keep your own firmware independent of this file: only
 * sim_uart.h's five functions touch the UART, everything else uses the structs.
 *
 * Host -> firmware, little endian:
 *   "CWMH" | u32 len (=12) | home_cmd_t words | u32 crc32                                         (HOME)
 *   "CWMP" | u32 len | carriage then spindle struct | u32 crc32                                   (RUN)
 *     carriage: timer_hz, dir, accel_len, accel[], cruise_period, cruise_steps, decel_len, decel[]
 *     spindle : timer_hz, dir, accel_len, accel[], cruise_steps, decel_len, decel[], velocity_um_s, radius_um,
 *               wire_diameter_um, layer_count, steps_per_rev          (only the used array elements are sent)
 *   "CWMW" | u32 len | coil_profile_t fields in order, used array elements only               (WIND)
 *   "CWMM" | u32 len | carriage_profile_t fields in order, used array elements only          (MOVE)
 * Firmware -> host:
 *   "CWMR" | u32 len (=sizeof(fw_reply_t)=22) | fw_reply_t (packed) | u32 crc32
 *   sent while idle at boot (READY, repeated until the first command), after receiving a command (ACK or NAK|BAD_*),
 *   and when it finishes (HOME_DONE / RUN_DONE, with READY if another command can follow, FAULT if not).
 *
 * API:  char sim_wait_command(void);                       blocks, returns 'H' or 'P' (repeats READY at boot)
 *       int  sim_receive_home(home_cmd_t *h);              after 'H'  -> MP_OK or MP_ERR_*
 *       int  sim_receive_run(carriage_profile_t*, spindle_profile_t*);   after 'P'
 *       void sim_send_reply(const fw_reply_t *r);
 *       void sim_uart_idle_delay_us(uint32_t us);          (used while waiting; override with SIM_UART_DELAY_US)
 */
#pragma once
#include <stdint.h>
#include <stdbool.h>
#include "esp_rom_uart.h"
#include "esp_rom_sys.h"
#include "motion_profile.h"

static inline uint32_t mp_crc32_update(uint32_t crc, uint8_t b)
{
    crc ^= b;
    for (int k = 0; k < 8; k++) crc = (crc & 1) ? (crc >> 1) ^ 0xEDB88320u : crc >> 1;
    return crc;
}

static inline bool sim_rx_byte(uint8_t *b) { return esp_rom_uart_rx_one_char(b) == 0; }
static inline void sim_tx_byte(uint8_t b) { esp_rom_uart_tx_one_char(b); }

static inline void sim_send_reply(const fw_reply_t *r)
{
    const uint8_t *p = (const uint8_t *)r;          /* little endian target: the packed struct is already the wire format */
    uint32_t crc = 0xFFFFFFFFu, len = sizeof(*r);
    for (uint32_t i = 0; i < len; i++) crc = mp_crc32_update(crc, p[i]);
    crc = ~crc;
    const uint8_t hdr[8] = { 'C', 'W', 'M', 'R', (uint8_t)len, (uint8_t)(len >> 8), (uint8_t)(len >> 16), (uint8_t)(len >> 24) };
    for (int i = 0; i < 8; i++) sim_tx_byte(hdr[i]);
    for (uint32_t i = 0; i < len; i++) sim_tx_byte(p[i]);
    for (int i = 0; i < 4; i++) sim_tx_byte((uint8_t)(crc >> (8 * i)));
}

typedef struct { uint32_t crc; } sim_rd_t;
static inline uint32_t sim_u32(sim_rd_t *r, bool crc)
{
    uint32_t v = 0; uint8_t b;
    for (int i = 0; i < 4; i++) {
        while (!sim_rx_byte(&b)) esp_rom_delay_us(100);
        v |= (uint32_t)b << (8 * i);
        if (crc) r->crc = mp_crc32_update(r->crc, b);
    }
    return v;
}
static inline int sim_array(sim_rd_t *r, uint32_t *len, uint32_t *arr)
{
    uint32_t n = sim_u32(r, true);
    if (n > MP_MAX) return MP_ERR_RANGE;
    *len = n;
    for (uint32_t i = 0; i < n; i++) arr[i] = sim_u32(r, true);
    return MP_OK;
}

/* Blocks for a frame header ("CWM" + 'P', 'H', 'W' or 'M'); until the first one arrives it repeats a READY reply every ~0.5 s,
 * because the host connects to the UART a moment after boot. Returns the type character. */
static inline char sim_wait_command(void)
{
    static bool host_seen;
    int m = 0; uint8_t b; uint32_t idle = 0;
    for (;;) {
        while (!sim_rx_byte(&b)) {
            esp_rom_delay_us(100);
            if (!host_seen && ++idle % 5000 == 0) { fw_reply_t r = { .flags = MP_F_READY }; sim_send_reply(&r); }
        }
        if (m < 3) m = (b == "CWM"[m]) ? m + 1 : (b == 'C' ? 1 : 0);
        else if (b == 'P' || b == 'H' || b == 'W' || b == 'M') { host_seen = true; return (char)b; }
        else m = (b == 'C') ? 1 : 0;
    }
}

/* After sim_wait_command() returned 'P'. */
static inline int sim_receive_run(carriage_profile_t *c, spindle_profile_t *s)
{
    sim_rd_t r = { 0xFFFFFFFFu }; int e;
    uint32_t len = sim_u32(&r, false), crc_rx;
    c->timer_hz = sim_u32(&r, true); c->dir = sim_u32(&r, true);
    if ((e = sim_array(&r, &c->accel_len, c->accel))) return e;
    c->cruise_period = sim_u32(&r, true); c->cruise_steps = sim_u32(&r, true);
    if ((e = sim_array(&r, &c->decel_len, c->decel))) return e;
    s->timer_hz = sim_u32(&r, true); s->dir = sim_u32(&r, true);
    if ((e = sim_array(&r, &s->accel_len, s->accel))) return e;
    s->cruise_steps = sim_u32(&r, true);
    if ((e = sim_array(&r, &s->decel_len, s->decel))) return e;
    s->velocity_um_s = sim_u32(&r, true); s->radius_um = sim_u32(&r, true);
    s->wire_diameter_um = sim_u32(&r, true); s->layer_count = sim_u32(&r, true); s->steps_per_rev = sim_u32(&r, true);
    uint32_t used = 4 * (6 + c->accel_len + c->decel_len) + 4 * (10 + s->accel_len + s->decel_len);
    if (used != len) return MP_ERR_LEN;
    uint32_t crc = ~r.crc;
    crc_rx = sim_u32(&r, false);
    return crc == crc_rx ? MP_OK : MP_ERR_CRC;
}

/* After sim_wait_command() returned 'M': one carriage_profile_t. */
static inline int sim_receive_move(carriage_profile_t *c)
{
    sim_rd_t r = { 0xFFFFFFFFu }; int e;
    uint32_t len = sim_u32(&r, false);
    c->timer_hz = sim_u32(&r, true); c->dir = sim_u32(&r, true);
    if ((e = sim_array(&r, &c->accel_len, c->accel))) return e;
    c->cruise_period = sim_u32(&r, true); c->cruise_steps = sim_u32(&r, true);
    if ((e = sim_array(&r, &c->decel_len, c->decel))) return e;
    if (len != 4 * (6 + c->accel_len + c->decel_len)) return MP_ERR_LEN;
    uint32_t crc = ~r.crc;
    return crc == sim_u32(&r, false) ? MP_OK : MP_ERR_CRC;
}

/* After sim_wait_command() returned 'W'. */
static inline int sim_receive_wind(coil_profile_t *c)
{
    sim_rd_t r = { 0xFFFFFFFFu }; int e;
    uint32_t len = sim_u32(&r, false);
    c->timer_hz = sim_u32(&r, true); c->spindle_dir = sim_u32(&r, true);
    if ((e = sim_array(&r, &c->accel_len, c->accel))) return e;
    if ((e = sim_array(&r, &c->decel_len, c->decel))) return e;
    c->velocity_um_s = sim_u32(&r, true); c->radius_um = sim_u32(&r, true); c->wire_diameter_um = sim_u32(&r, true);
    c->layer_count = sim_u32(&r, true); c->turns_per_layer = sim_u32(&r, true); c->steps_per_rev = sim_u32(&r, true);
    c->carriage_steps_per_mm = sim_u32(&r, true); c->start_offset_steps = sim_u32(&r, true); c->offset_sps = sim_u32(&r, true);
    if (len != 4 * (13 + c->accel_len + c->decel_len)) return MP_ERR_LEN;
    uint32_t crc = ~r.crc;
    return crc == sim_u32(&r, false) ? MP_OK : MP_ERR_CRC;
}

/* After sim_wait_command() returned 'H'. */
static inline int sim_receive_home(home_cmd_t *h)
{
    sim_rd_t r = { 0xFFFFFFFFu };
    uint32_t len = sim_u32(&r, false);
    if (len != 12) return MP_ERR_LEN;
    h->seek_sps = sim_u32(&r, true); h->backoff_steps = sim_u32(&r, true); h->max_travel_steps = sim_u32(&r, true);
    uint32_t crc = ~r.crc;
    return crc == sim_u32(&r, false) ? MP_OK : MP_ERR_CRC;
}
