/*
 * Coil winder reference firmware (ESP32-C3, ESP-IDF 5.x).
 *
 *  - ONE GPTimer alarm ISR steps both axes. Each axis walks its own profile struct (see motion_profile.h):
 *    s-curve accel array -> constant period for N steps -> decel array. The ISR re-arms the alarm for the earlier of the
 *    two axes' next step times, so the axes run simultaneously with independent timing.
 *  - STEP/DIR/EN outputs and the two limit inputs go through dedicated-GPIO bundles (dedic_gpio_cpu_ll_*)
 *  - app_main: home the carriage, back off, print READY, receive the two structs over UART, run both, report.
 *
 * Wiring defaults (match sim/web/model.js DEFAULT_CONFIG):
 *   carriage TMC2208: STEP=4 DIR=5 EN=6      spindle TMC2208: STEP=7 DIR=10 EN=1
 *   near (home) switch: GPIO0, far switch: GPIO3  (NO contact to GND, internal pull-up => pressed = low)
 *   TMC2208 MS1/MS2 are strapped (MS1=GND, MS2=3V3 => 1/4 microstep); keep MICROSTEPS in sync.
 */
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include "esp_attr.h"
#include "esp_rom_sys.h"
#include "driver/dedic_gpio.h"
#include "driver/gpio.h"
#include "driver/gptimer.h"
#include "hal/dedic_gpio_cpu_ll.h"
#include "motion_profile.h"
#include "sim_uart.h"     /* simulation-only UART transport for the structs */

/* ---------------- configuration ----------------
 * Every value can be overridden at build time with -DNAME=value (the web UI does this: idf.py -DCOIL_DEFS="A=1;B=2").
 * NEAR/FAR_PULL: 0 none, 1 pull-up, 2 pull-down.  *_ACTIVE_LEVEL: pin level when the switch is pressed. */
#ifndef PIN_C_STEP
#define PIN_C_STEP 4
#endif
#ifndef PIN_C_DIR
#define PIN_C_DIR 5
#endif
#ifndef PIN_C_EN
#define PIN_C_EN 6
#endif
#ifndef PIN_S_STEP
#define PIN_S_STEP 7
#endif
#ifndef PIN_S_DIR
#define PIN_S_DIR 10
#endif
#ifndef PIN_S_EN
#define PIN_S_EN 1
#endif
#ifndef PIN_NEAR
#define PIN_NEAR 0
#endif
#ifndef PIN_FAR
#define PIN_FAR 3
#endif
#ifndef NEAR_ACTIVE_LEVEL
#define NEAR_ACTIVE_LEVEL 0
#endif
#ifndef FAR_ACTIVE_LEVEL
#define FAR_ACTIVE_LEVEL 0
#endif
#ifndef NEAR_PULL
#define NEAR_PULL 1
#endif
#ifndef FAR_PULL
#define FAR_PULL 1
#endif
#ifndef C_MICROSTEPS
#define C_MICROSTEPS 4
#endif
#ifndef S_MICROSTEPS
#define S_MICROSTEPS 4
#endif
#ifndef FULL_STEPS_REV
#define FULL_STEPS_REV 200
#endif
#ifndef LEAD_UM
#define LEAD_UM 1000
#endif
#ifndef C_DIR_HIGH_IS_AWAY
#define C_DIR_HIGH_IS_AWAY 1
#endif
#ifndef S_DIR_HIGH_IS_PLUS
#define S_DIR_HIGH_IS_PLUS 1
#endif
#ifndef TIMER_HZ
#define TIMER_HZ 1000000          /* GPTimer resolution; the profiles must be generated for the same value */
#endif

#define C_SPR             (FULL_STEPS_REV * C_MICROSTEPS)
#define S_SPR             (FULL_STEPS_REV * S_MICROSTEPS)
#define C_STEPS_PER_MM    ((C_SPR * 1000) / LEAD_UM)        /* lead screw steps per mm of carriage travel */
#define S_STEPS_PER_REV   S_SPR                              /* spindle is 1:1 */

/* ---------------- dedicated GPIO channel layout ---------------- */
enum { O_C_STEP, O_C_DIR, O_C_EN, O_S_STEP, O_S_DIR, O_S_EN, O_COUNT };
enum { I_NEAR, I_FAR, I_COUNT };
static uint32_t out_off, in_off;                  /* channel offsets of the two bundles */
static gptimer_handle_t timer;

/* ---------------- axis state ---------------- */
typedef struct {                   /* what the ISR walks: built from either struct */
    const uint32_t *accel, *decel;
    uint32_t accel_len, decel_len, cruise_period, cruise_steps;
} run_t;
typedef struct {
    run_t r;
    uint32_t step_bit, dir_bit;
    bool dir_high_is_plus;
    volatile bool active;
    bool dir_pending;
    int phase;                     /* 0 accel, 1 cruise, 2 decel */
    uint32_t idx, left;
    uint64_t next;                 /* absolute timer count of the next STEP */
    int8_t sign;
    volatile int32_t pos;          /* steps, + = plus direction */
    volatile uint32_t done;        /* steps emitted by the current profile */
} axis_t;

static axis_t C = { .step_bit = 1u << O_C_STEP, .dir_bit = 1u << O_C_DIR, .dir_high_is_plus = C_DIR_HIGH_IS_AWAY };
static axis_t S = { .step_bit = 1u << O_S_STEP, .dir_bit = 1u << O_S_DIR, .dir_high_is_plus = S_DIR_HIGH_IS_PLUS };
static volatile int8_t homing;                     /* -1 seeking the near switch, +1 seeking the far switch, 0 off */
static volatile bool fault, near_sw, far_sw;
static volatile uint16_t limit_flags;              /* MP_F_LIMIT_* when a limit stopped a move unexpectedly */

/* next period of the profile, 0 = finished */
static inline uint32_t IRAM_ATTR prof_next(axis_t *a)
{
    const run_t *p = &a->r;
    for (;;) {
        if (a->phase == 0) { if (a->idx < p->accel_len) return p->accel[a->idx++]; a->phase = 1; a->left = p->cruise_steps; }
        else if (a->phase == 1) { if (a->left) { a->left--; return p->cruise_period; } a->phase = 2; a->idx = 0; }
        else if (a->phase == 2) { if (a->idx < p->decel_len) return p->decel[a->idx++]; a->phase = 3; return 0; }
        else return 0;
    }
}

static inline void IRAM_ATTR wr(uint32_t bits, bool high) { dedic_gpio_cpu_ll_write_mask(bits << out_off, (high ? bits : 0u) << out_off); }

static inline void IRAM_ATTR axis_step(axis_t *a)
{
    if (a->dir_pending) { wr(a->dir_bit, (a->sign > 0) == a->dir_high_is_plus); a->dir_pending = false; }
    wr(a->step_bit, true);
    __asm__ volatile("nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop");   /* STEP high >= 100 ns */
    wr(a->step_bit, false);
    a->pos += a->sign; a->done++;
    uint32_t per = prof_next(a);
    if (per) a->next += per; else a->active = false;
}

static inline void IRAM_ATTR arm(uint64_t when)
{
    gptimer_alarm_config_t ac = { .alarm_count = when, .reload_count = 0, .flags.auto_reload_on_alarm = false };
    gptimer_set_alarm_action(timer, &ac);
}

/* ---------------- winding: carriage geared to the spindle ---------------- */
static struct {
    volatile bool on;
    uint32_t c_layer, s_layer;       /* steps per layer */
    uint32_t k;                      /* sub-ticks per spindle step, so the carriage never needs more than one step per tick */
    uint32_t sub, per, acc, s_in, layer, layers;
    uint32_t period[MP_MAX_LAYERS];  /* spindle cruise period of each layer */
} W;

static inline void IRAM_ATTR pulse(axis_t *a)
{
    if (a->dir_pending) { wr(a->dir_bit, (a->sign > 0) == a->dir_high_is_plus); a->dir_pending = false; }
    wr(a->step_bit, true);
    __asm__ volatile("nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop; nop");
    wr(a->step_bit, false);
    a->pos += a->sign; a->done++;
}
static inline uint32_t IRAM_ATTR sub_period(void) { return W.per / W.k + (W.sub < W.per % W.k ? 1 : 0); }

static inline void IRAM_ATTR wind_tick(void)
{
    W.acc += W.c_layer;
    if (W.acc >= W.s_layer * W.k) { W.acc -= W.s_layer * W.k; pulse(&C); }
    if (++W.sub == W.k) {
        W.sub = 0;
        pulse(&S);
        if (++W.s_in == W.s_layer && W.layer + 1 < W.layers) {     /* layer finished: reverse the carriage, new spindle speed */
            W.s_in = 0; W.layer++;
            C.sign = -C.sign; C.dir_pending = true;
            S.r.cruise_period = W.period[W.layer];
        }
        W.per = prof_next(&S);
        if (!W.per) { S.active = false; W.on = false; return; }
    }
    S.next += sub_period();
}

static bool IRAM_ATTR on_alarm(gptimer_handle_t t, const gptimer_alarm_event_data_t *e, void *u)
{
    uint32_t in = dedic_gpio_cpu_ll_read_in() >> in_off;
    bool near = (int)((in >> I_NEAR) & 1u) == NEAR_ACTIVE_LEVEL, far = (int)((in >> I_FAR) & 1u) == FAR_ACTIVE_LEVEL;
    near_sw = near; far_sw = far;
    uint64_t now = e->alarm_value;
    if (homing < 0 && near) C.active = false;                              /* seeking: stop the carriage on the switch */
    else if (homing > 0 && far) C.active = false;
    else if ((C.active || W.on) && ((C.sign > 0 && far) || (C.sign < 0 && near))) { fault = true; limit_flags |= C.sign > 0 ? MP_F_LIMIT_FAR : MP_F_LIMIT_NEAR; C.active = false; S.active = false; W.on = false; }
    if (S.active && S.next <= now) { if (W.on) wind_tick(); else axis_step(&S); }
    if (C.active && C.next <= now) axis_step(&C);
    uint64_t nxt = UINT64_MAX;
    if (C.active) nxt = C.next;
    if (S.active && S.next < nxt) nxt = S.next;
    uint64_t floor_ = e->count_value + 2;                                   /* never arm in the past */
    if (nxt == UINT64_MAX) nxt = e->count_value + 1000000000ULL;            /* idle: park the alarm far away */
    arm(nxt < floor_ ? floor_ : nxt);
    return false;
}

/* ---------------- setup ---------------- */
static void hw_init(void)
{
    const int out_gpio[O_COUNT] = { PIN_C_STEP, PIN_C_DIR, PIN_C_EN, PIN_S_STEP, PIN_S_DIR, PIN_S_EN };
    const int in_gpio[I_COUNT]  = { PIN_NEAR, PIN_FAR };

    gpio_config_t oc = { .mode = GPIO_MODE_OUTPUT, .intr_type = GPIO_INTR_DISABLE };
    for (int i = 0; i < O_COUNT; i++) oc.pin_bit_mask |= 1ULL << out_gpio[i];
    gpio_config(&oc);
    const int in_pull[I_COUNT] = { NEAR_PULL, FAR_PULL };
    for (int i = 0; i < I_COUNT; i++) {
        gpio_config_t ic = { .pin_bit_mask = 1ULL << in_gpio[i], .mode = GPIO_MODE_INPUT, .intr_type = GPIO_INTR_DISABLE,
                             .pull_up_en = in_pull[i] == 1 ? GPIO_PULLUP_ENABLE : GPIO_PULLUP_DISABLE,
                             .pull_down_en = in_pull[i] == 2 ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE };
        gpio_config(&ic);
    }

    dedic_gpio_bundle_handle_t ob, ib;
    dedic_gpio_bundle_config_t ocfg = { .gpio_array = out_gpio, .array_size = O_COUNT, .flags = { .out_en = 1 } };
    dedic_gpio_bundle_config_t icfg = { .gpio_array = in_gpio,  .array_size = I_COUNT, .flags = { .in_en = 1 } };
    dedic_gpio_new_bundle(&ocfg, &ob);
    dedic_gpio_new_bundle(&icfg, &ib);
    uint32_t om, im;
    dedic_gpio_get_out_mask(ob, &om);
    dedic_gpio_get_in_mask(ib, &im);
    out_off = __builtin_ctz(om);
    in_off  = __builtin_ctz(im);
    dedic_gpio_cpu_ll_write_mask(om, ((1u << O_C_EN) | (1u << O_S_EN)) << out_off);   /* ENN high = drivers off; STEP/DIR low */

    gptimer_config_t tc = { .clk_src = GPTIMER_CLK_SRC_DEFAULT, .direction = GPTIMER_COUNT_UP, .resolution_hz = TIMER_HZ };
    gptimer_new_timer(&tc, &timer);
    gptimer_event_callbacks_t cbs = { .on_alarm = on_alarm };
    gptimer_register_event_callbacks(timer, &cbs, NULL);
    gptimer_enable(timer);
    arm(1000000000ULL);
    gptimer_start(timer);
}

static void drivers(bool on) { wr((1u << O_C_EN) | (1u << O_S_EN), !on); esp_rom_delay_us(200); }   /* ENN is active low */

/* ---------------- motion commands (main context) ---------------- */
static void wait_us(uint32_t us) { esp_rom_delay_us(us); }

/* Start one or both axes at the same instant. dir: 1 = plus. */
static void start_axes(const run_t *cp, int cdir, const run_t *sp, int sdir)
{
    uint64_t now; gptimer_get_raw_count(timer, &now);
    uint64_t t0 = now + 200, nxt = UINT64_MAX;
    axis_t *ax[2] = { &C, &S }; const run_t *pr[2] = { cp, sp }; int dr[2] = { cdir, sdir };
    for (int i = 0; i < 2; i++) {
        axis_t *a = ax[i]; a->active = false;
        if (!pr[i]) continue;
        a->r = *pr[i]; a->phase = 0; a->idx = 0; a->left = 0; a->done = 0;
        a->sign = dr[i] ? 1 : -1; a->dir_pending = true;
        uint32_t per = prof_next(a);
        if (!per) continue;
        a->next = t0 + per; a->active = true;
        if (a->next < nxt) nxt = a->next;
    }
    if (nxt != UINT64_MAX) arm(nxt);
}
static bool axes_idle(void) { return !C.active && !S.active; }
static void wait_idle(void) { while (!axes_idle() && !fault) wait_us(1000); }

/* constant-speed move used for homing / back-off (no ramps: fine for a slow, light carriage) */
static run_t aux;
static void aux_profile(uint32_t sps, uint32_t steps)
{
    aux.accel = aux.decel = NULL; aux.accel_len = aux.decel_len = 0; aux.cruise_period = TIMER_HZ / sps; aux.cruise_steps = steps;
}

/* Home sequence: near switch -> back off -> far switch (count steps) -> back to the near switch, stopping on it.
 * Returns the number of steps between the two trip points, or -1 on failure. */
static int32_t seek(int dir, uint32_t sps, uint32_t max_steps)
{
    aux_profile(sps, max_steps); homing = dir > 0 ? 1 : -1;
    start_axes(&aux, dir > 0, NULL, 1);
    wait_idle(); homing = 0;
    return fault ? -1 : 0;
}
static int32_t do_home(const home_cmd_t *h)
{
    if (!h->seek_sps || h->seek_sps > 200000 || !h->max_travel_steps) return -1;
    printf("HOME: seeking near switch\n");
    if (far_sw) { aux_profile(h->seek_sps, h->backoff_steps ? h->backoff_steps : 1); start_axes(&aux, 0, NULL, 1); wait_idle(); if (fault) return -1; }
    if (seek(-1, h->seek_sps, h->max_travel_steps) < 0) return -1;
    if (!near_sw) { printf("FAULT: near switch not found\n"); fault = true; return -1; }
    C.pos = 0;                                                            /* zero at the near trip point */
    aux_profile(h->seek_sps, h->backoff_steps ? h->backoff_steps : 1); start_axes(&aux, 1, NULL, 1); wait_idle();
    if (fault) return -1;
    printf("HOME: measuring travel\n");
    if (seek(1, h->seek_sps, h->max_travel_steps) < 0) return -1;
    if (!far_sw) { printf("FAULT: far switch not found\n"); fault = true; return -1; }
    int32_t span = C.pos;
    printf("HOME: returning to near switch\n");
    aux_profile(h->seek_sps, h->backoff_steps ? h->backoff_steps : 1); start_axes(&aux, 0, NULL, 1); wait_idle(); if (fault) return -1;   /* off the far switch */
    if (seek(-1, h->seek_sps, h->max_travel_steps) < 0) return -1;
    if (!near_sw) { printf("FAULT: near switch not found on return\n"); fault = true; return -1; }
    C.pos = 0;
    return span;
}

/* ---------------- command / reply (transport: sim_uart.h) ---------------- */
static fw_reply_t rep;                              /* counters of the last command; flags are filled per reply */
static void reply(uint16_t flags) { rep.flags = flags; sim_send_reply(&rep); }

static carriage_profile_t cprof;
static spindle_profile_t sprof;

static home_cmd_t hcmd;

static uint16_t bad_flag(int e) { return e == MP_ERR_CRC ? MP_F_BAD_CRC : e == MP_ERR_LEN ? MP_F_BAD_LEN : MP_F_BAD_RANGE; }

static coil_profile_t coil;

static uint16_t do_wind(void)
{
    int e = sim_receive_wind(&coil);
    if (e) { printf("bad wind frame (%d)\n", e); return MP_F_NAK | bad_flag(e); }
    if (coil.timer_hz != TIMER_HZ) return MP_F_NAK | MP_F_BAD_TIMER;
    uint64_t s_layer = (uint64_t)coil.turns_per_layer * coil.steps_per_rev;
    uint64_t c_layer = ((uint64_t)coil.turns_per_layer * coil.wire_diameter_um * coil.carriage_steps_per_mm + 500) / 1000;
    uint64_t s_total = s_layer * coil.layer_count;
    if (!coil.velocity_um_s || !coil.radius_um || !coil.wire_diameter_um || !coil.offset_sps || !s_layer || !c_layer
        || !coil.layer_count || coil.layer_count > MP_MAX_LAYERS || s_total > 0x7fffffff || c_layer > 0x0fffffff || s_layer > 0x0fffffff
        || (uint64_t)coil.accel_len + coil.decel_len > s_total) return MP_F_NAK | MP_F_BAD_RANGE;
    reply(MP_F_ACK);
    for (uint32_t n = 0; n < coil.layer_count; n++) {
        double r = (double)coil.radius_um + coil.wire_diameter_um * (n + 0.5);
        double omega = (double)coil.velocity_um_s / r;
        W.period[n] = (uint32_t)((double)TIMER_HZ / (omega * coil.steps_per_rev / 6.283185307179586) + 0.5);
    }
    rep.carriage_steps_expected = (uint32_t)(c_layer * coil.layer_count); rep.spindle_steps_expected = (uint32_t)s_total;
    rep.carriage_steps_done = rep.spindle_steps_done = 0;
    if (coil.start_offset_steps) {                                   /* move to the start of the coil */
        aux_profile(coil.offset_sps, coil.start_offset_steps); start_axes(&aux, 1, NULL, 1); wait_idle();
        if (fault) return MP_F_RUN_DONE | MP_F_FAULT | limit_flags;
    }
    W.c_layer = (uint32_t)c_layer; W.s_layer = (uint32_t)s_layer; W.layers = coil.layer_count;
    W.k = (uint32_t)((c_layer + s_layer - 1) / s_layer); W.sub = W.acc = W.s_in = W.layer = 0;
    S.r = (run_t){ coil.accel, coil.decel, coil.accel_len, coil.decel_len, W.period[0], (uint32_t)s_total - coil.accel_len - coil.decel_len };
    /* the decel array was built for the last layer's speed */
    S.phase = 0; S.idx = 0; S.left = 0; S.done = 0; S.sign = coil.spindle_dir ? 1 : -1; S.dir_pending = true;
    C.done = 0; C.sign = 1; C.dir_pending = true;
    W.per = prof_next(&S);
    uint64_t now; gptimer_get_raw_count(timer, &now);
    S.next = now + 200 + sub_period(); W.on = true; S.active = true; arm(S.next);
    wait_idle();
    rep.carriage_steps_done = C.done; rep.spindle_steps_done = S.done;
    if (C.done != rep.carriage_steps_expected || S.done != rep.spindle_steps_expected) fault = true;
    return MP_F_RUN_DONE | (fault ? MP_F_FAULT : (MP_F_PASS | MP_F_READY)) | limit_flags;
}

/* A carriage-only move (spindle stopped), e.g. from one bobbin to the next: a carriage_profile_t, command 'M'. */
static uint16_t do_move(void)
{
    int e = sim_receive_move(&cprof);
    if (e) { printf("bad move frame (%d)\n", e); return MP_F_NAK | bad_flag(e); }
    if (cprof.timer_hz != TIMER_HZ) return MP_F_NAK | MP_F_BAD_TIMER;
    reply(MP_F_ACK);
    run_t crun = { cprof.accel, cprof.decel, cprof.accel_len, cprof.decel_len, cprof.cruise_period, cprof.cruise_steps };
    uint32_t total = crun.accel_len + crun.cruise_steps + crun.decel_len;
    rep.carriage_steps_expected = total; rep.spindle_steps_expected = 0; rep.carriage_steps_done = rep.spindle_steps_done = 0;
    start_axes(total ? &crun : NULL, cprof.dir, NULL, 1);
    wait_idle();
    rep.carriage_steps_done = total ? C.done : 0;
    if (rep.carriage_steps_done != total) fault = true;
    return MP_F_RUN_DONE | (fault ? MP_F_FAULT : (MP_F_PASS | MP_F_READY)) | limit_flags;
}

/* returns the flags for the final reply of the run */
static uint16_t do_run(void)
{
    int e = sim_receive_run(&cprof, &sprof);
    if (e) { printf("bad run frame (%d)\n", e); return MP_F_NAK | bad_flag(e); }
    if (cprof.timer_hz != TIMER_HZ || sprof.timer_hz != TIMER_HZ) return MP_F_NAK | MP_F_BAD_TIMER;
    reply(MP_F_ACK);
    /* spindle: the struct carries a linear velocity at the base radius; convert it to a step period here */
    double omega = (double)sprof.velocity_um_s / (double)(sprof.radius_um ? sprof.radius_um : 1);     /* rad/s */
    uint32_t s_period = sprof.velocity_um_s && sprof.radius_um && sprof.steps_per_rev ? (uint32_t)((double)TIMER_HZ / (omega * sprof.steps_per_rev / 6.283185307179586) + 0.5) : 0;
    run_t crun = { cprof.accel, cprof.decel, cprof.accel_len, cprof.decel_len, cprof.cruise_period, cprof.cruise_steps };
    run_t srun = { sprof.accel, sprof.decel, sprof.accel_len, sprof.decel_len, s_period, sprof.cruise_steps };
    uint32_t c_total = crun.accel_len + crun.cruise_steps + crun.decel_len, s_total = srun.accel_len + srun.cruise_steps + srun.decel_len;
    rep.carriage_steps_expected = c_total; rep.spindle_steps_expected = s_total; rep.carriage_steps_done = rep.spindle_steps_done = 0;
    if (!s_period && sprof.cruise_steps) { fault = true; return MP_F_RUN_DONE | MP_F_FAULT; }      /* velocity, radius or steps_per_rev is zero */
    start_axes(c_total ? &crun : NULL, cprof.dir, s_total ? &srun : NULL, sprof.dir);
    wait_idle();
    rep.carriage_steps_done = C.done; rep.spindle_steps_done = S.done;
    if (C.done != c_total || S.done != s_total) fault = true;
    return MP_F_RUN_DONE | (fault ? MP_F_FAULT : (MP_F_PASS | MP_F_READY)) | limit_flags;
}

void app_main(void)
{
    hw_init();
    printf("coil winder ref firmware: mp_max %d\n", MP_MAX);
    drivers(true);
    /* command loop: HOME ("CWMH") and RUN ("CWMP") frames from the host; binary replies ("CWMR") */
    for (;;) {
        reply(MP_F_READY);
        char k = sim_wait_command();
        if (k == 'H') {
            int e = sim_receive_home(&hcmd);
            if (e) { reply(MP_F_NAK | bad_flag(e) | MP_F_READY); continue; }
            reply(MP_F_ACK);
            int32_t span = do_home(&hcmd);
            if (span < 0) { fault = true; reply(MP_F_FAULT | limit_flags); break; }
            rep.span_steps = (uint32_t)span;
            reply(MP_F_HOME_DONE | MP_F_READY);
        } else {
            uint16_t f = k == 'W' ? do_wind() : k == 'M' ? do_move() : do_run();
            if (f & MP_F_NAK) { reply(f | MP_F_READY); continue; }       /* rejected frame: nothing ran, still ready */
            reply(f);
            if (fault) break;
        }
    }
    drivers(false);
    for (;;) wait_us(100000);
}
