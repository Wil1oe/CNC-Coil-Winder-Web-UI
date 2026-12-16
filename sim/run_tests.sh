#!/bin/sh
# Runs every test that needs no QEMU / browser.
set -e
cd "$(dirname "$0")"
node test_model.mjs
node --import ./node_three_hook.mjs test_glb.mjs
firmware/run_host_test.sh
node test_firmware_trace.mjs
node test_replies.mjs
for f in motion_profile.h sim_uart.h; do diff -q projects/template/main/$f firmware/main/$f; done && echo 'template headers in sync'
