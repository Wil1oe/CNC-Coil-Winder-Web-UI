#!/bin/sh
# Builds the reference firmware logic on the PC against stub drivers and runs a full job in virtual time.
# The motion frame is produced by the same JS generator the web UI uses (default motion settings unless a motion JSON is given).
set -e
cd "$(dirname "$0")"
mkdir -p build_host
node ../tools_make_frame.mjs ${1:-} > build_host/frame.bin
gcc -O1 -Wall -Wextra -Wno-unused-parameter -Ihost_test/stubs -Imain \
    -include stdlib.h -o build_host/fw_host main/main.c host_test/harness.c -lm
build_host/fw_host build_host/trace.txt build_host/frame.bin build_host/reply.bin
