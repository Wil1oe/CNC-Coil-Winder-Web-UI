/*
 * Template for your own firmware. Copy this folder (sim/projects/template) to sim/projects/<yourname>, edit firmware.json
 * (change "name"), then pick it in the web page's "Firmware" drop-down. See sim/FIRMWARE_INTERFACE.md.
 *
 * motion_profile.h : the structs you receive and the reply struct you send back (the interface, independent of transport)
 * sim_uart.h       : SIMULATION-ONLY UART transport for those structs (framing, CRC). A real controller link would not use it.
 *
 * What you write: reading the limit switches, STEP/DIR with your GPTimer ISR + dedicated GPIO, the homing sequence, running the profiles.
 */
#include <stdio.h>
#include <stdint.h>
#include <stdbool.h>
#include "esp_rom_sys.h"
#include "motion_profile.h"
#include "sim_uart.h"

/* The web page passes these as compiler defines (idf.py -DCOIL_DEFS="PIN_C_STEP=4;..."), derived from its wiring diagram:
 *   PIN_C_STEP PIN_C_DIR PIN_C_EN   PIN_S_STEP PIN_S_DIR PIN_S_EN   PIN_NEAR PIN_FAR
 *   NEAR_ACTIVE_LEVEL FAR_ACTIVE_LEVEL (pin level when pressed)   NEAR_PULL FAR_PULL (0 none, 1 up, 2 down)
 *   C_MICROSTEPS S_MICROSTEPS FULL_STEPS_REV LEAD_UM   C_DIR_HIGH_IS_AWAY S_DIR_HIGH_IS_PLUS   TIMER_HZ   MP_MAX
 * Only use the ones you need. */

static carriage_profile_t cprof;
static spindle_profile_t sprof;
static home_cmd_t hcmd;
static fw_reply_t rep;
static void reply(uint16_t flags) { rep.flags = flags; sim_send_reply(&rep); }

void app_main(void)
{
    /* TODO: configure GPIO / dedicated GPIO bundles / GPTimer here */
    for (;;) {
        reply(MP_F_READY);                                   /* tell the host it can send the next command */
        char k = sim_wait_command();
        if (k == 'H') {
            int e = sim_receive_home(&hcmd);
            if (e) { reply(MP_F_NAK | MP_F_READY | (e == MP_ERR_CRC ? MP_F_BAD_CRC : MP_F_BAD_LEN)); continue; }
            reply(MP_F_ACK);
            /* TODO: seek near switch, back off hcmd.backoff_steps, seek far switch counting steps, return and stop on the near switch */
            int32_t span = -1;
            if (span < 0) { reply(MP_F_FAULT); break; }
            rep.span_steps = (uint32_t)span;
            reply(MP_F_HOME_DONE | MP_F_READY);
        } else if (k == 'W' || k == 'M') {
            /* coil_profile_t from the coil designer (see motion_profile.h). TODO: sim_receive_wind() / sim_receive_move() and run them. */
            printf("WIND / MOVE are not implemented\n");
            reply(MP_F_FAULT);
            break;
        } else {
            int e = sim_receive_run(&cprof, &sprof);
            if (e) { reply(MP_F_NAK | MP_F_READY | (e == MP_ERR_CRC ? MP_F_BAD_CRC : e == MP_ERR_LEN ? MP_F_BAD_LEN : MP_F_BAD_RANGE)); continue; }
            reply(MP_F_ACK);
            rep.carriage_steps_expected = cprof.accel_len + cprof.cruise_steps + cprof.decel_len;
            rep.spindle_steps_expected = sprof.accel_len + sprof.cruise_steps + sprof.decel_len;
            /* TODO: run cprof and sprof together; count the steps you emit into rep.*_steps_done.
             * The spindle cruise period is yours to compute:
             *   omega = velocity_um_s / radius_um; period = timer_hz / (omega * steps_per_rev / 2pi) */
            reply(MP_F_RUN_DONE | MP_F_FAULT);               /* RUN_DONE | PASS | READY when your checks pass */
            break;
        }
    }
    for (;;) esp_rom_delay_us(100000);
}
