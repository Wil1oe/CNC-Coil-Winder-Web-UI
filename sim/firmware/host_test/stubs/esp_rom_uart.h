#pragma once
#include <stdint.h>
int esp_rom_uart_rx_one_char(uint8_t *c);
int esp_rom_uart_tx_one_char(uint8_t c);
