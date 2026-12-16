#pragma once
#include <stdint.h>
uint32_t dedic_gpio_cpu_ll_read_in(void);
void dedic_gpio_cpu_ll_write_mask(uint32_t mask, uint32_t value);
