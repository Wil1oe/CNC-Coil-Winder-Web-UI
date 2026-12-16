#pragma once
#include <stdint.h>
#include <stddef.h>
typedef struct dedic_gpio_bundle_t *dedic_gpio_bundle_handle_t;
typedef struct { const int *gpio_array; size_t array_size; struct { unsigned in_en:1, in_invert:1, out_en:1, out_invert:1; } flags; } dedic_gpio_bundle_config_t;
int dedic_gpio_new_bundle(const dedic_gpio_bundle_config_t *cfg, dedic_gpio_bundle_handle_t *h);
int dedic_gpio_get_out_mask(dedic_gpio_bundle_handle_t h, uint32_t *mask);
int dedic_gpio_get_in_mask(dedic_gpio_bundle_handle_t h, uint32_t *mask);
