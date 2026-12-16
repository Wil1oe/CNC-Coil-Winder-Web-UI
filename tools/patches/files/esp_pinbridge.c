/* ESP32-C3 pin bridge, see include/hw/gpio/esp_pinbridge.h */
#include "qemu/osdep.h"
#include "qemu/timer.h"
#include "qemu/error-report.h"
#include "qemu/thread.h"
#include <sys/socket.h>
#include <sys/un.h>
#include "hw/gpio/esp_pinbridge.h"

#define NPINS            22
#define OUT_SEL_BASE     0x554
#define IN_SEL_BASE      0x154
#define NSIGS            128
#define SIG_GPIO_OUT     0x80          /* plain GPIO output */
#define SIG_CPU_GPIO0    28            /* CPU_GPIO_IN0/OUT0_IDX on ESP32-C3, 8 channels */

static struct {
    bool inited;
    int fd;
    uint32_t out_sel[NPINS];
    uint32_t in_sel[NSIGS];
    uint32_t plain_out, plain_en, dedic_oen, dedic_out;
    int8_t last[NPINS];
    uint32_t in_mask;
    /* batching: events are buffered and sent together; the host answers once per batch */
    QemuMutex lock;
    QEMUTimer *flush_timer;
    char tx[16384];
    size_t txlen;
    int pending, window;
} B;

#define FLUSH_VIRTUAL_NS 1000000     /* never hold events longer than 1 ms of virtual time */

static void __attribute__((constructor)) pinbridge_ctor(void)
{
    qemu_mutex_init(&B.lock);
}

static void bridge_timer_cb(void *opaque);
static void bridge_atexit(void);

static void bridge_init(void)
{
    if (B.inited) {
        return;
    }
    B.inited = true;
    B.fd = -1;
    B.in_mask = 0x3fffff;                       /* all pulled up unless the host says otherwise */
    for (int i = 0; i < NPINS; i++) {
        B.out_sel[i] = SIG_GPIO_OUT;
        B.last[i] = -1;
    }
    for (int i = 0; i < NSIGS; i++) {
        B.in_sel[i] = 0x1f;                     /* constant low (C3: GPIO_MATRIX_CONST_ZERO_INPUT) */
    }
    const char *w = getenv("ESP_PINBRIDGE_WINDOW");
    B.window = w ? atoi(w) : 16;
    if (B.window < 1) {
        B.window = 1;
    }
    const char *path = getenv("ESP_PINBRIDGE");
    if (!path) {
        return;
    }
    struct sockaddr_un sa = { .sun_family = AF_UNIX };
    snprintf(sa.sun_path, sizeof(sa.sun_path), "%s", path);
    B.fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (B.fd < 0 || connect(B.fd, (struct sockaddr *)&sa, sizeof(sa)) < 0) {
        error_report("esp_pinbridge: cannot connect to %s", path);
        exit(1);
    }
    B.flush_timer = timer_new_ns(QEMU_CLOCK_VIRTUAL, bridge_timer_cb, NULL);
    atexit(bridge_atexit);
}

/* Send the buffered events plus a sync marker "S" and wait for the host's "I <hex>" reply.  Caller holds B.lock. */
static void bridge_flush_locked(bool final)
{
    if (B.fd < 0 || B.pending == 0) {
        B.txlen = 0;
        B.pending = 0;
        return;
    }
    if (B.flush_timer) {
        timer_del(B.flush_timer);
    }
    B.tx[B.txlen++] = 'S';
    B.tx[B.txlen++] = '\n';
    size_t off = 0;
    while (off < B.txlen) {
        ssize_t w = write(B.fd, B.tx + off, B.txlen - off);
        if (w <= 0) {
            if (final) {
                return;
            }
            error_report("esp_pinbridge: write failed");
            exit(1);
        }
        off += w;
    }
    B.txlen = 0;
    B.pending = 0;
    if (final) {
        return;
    }
    char buf[64];
    size_t len = 0;
    while (len < sizeof(buf) - 1) {
        ssize_t r = read(B.fd, buf + len, 1);
        if (r <= 0) {
            error_report("esp_pinbridge: host closed the connection");
            exit(0);
        }
        if (buf[len] == '\n') {
            break;
        }
        len++;
    }
    buf[len] = 0;
    if (buf[0] == 'I') {
        B.in_mask = (uint32_t)strtoul(buf + 2, NULL, 16);
    }
}

static void bridge_timer_cb(void *opaque)
{
    qemu_mutex_lock(&B.lock);
    bridge_flush_locked(false);
    qemu_mutex_unlock(&B.lock);
}

static void bridge_atexit(void)
{
    qemu_mutex_lock(&B.lock);
    bridge_flush_locked(true);
    qemu_mutex_unlock(&B.lock);
}

static void bridge_queue(int64_t t, int pin, int level)
{
    if (B.fd < 0) {
        return;
    }
    if (B.txlen > sizeof(B.tx) - 96) {
        bridge_flush_locked(false);
    }
    B.txlen += snprintf(B.tx + B.txlen, sizeof(B.tx) - B.txlen, "E %" PRId64 " %d %d\n", t, pin, level);
    if (B.pending++ == 0) {
        timer_mod(B.flush_timer, t + FLUSH_VIRTUAL_NS);
    }
    if (B.pending >= B.window) {
        bridge_flush_locked(false);
    }
}

/* Level driven on a pin by the chip, or -1 if it is not an output. */
static int pin_level(int p)
{
    uint32_t sig = B.out_sel[p] & 0xff;
    if (sig >= SIG_CPU_GPIO0 && sig < SIG_CPU_GPIO0 + 8) {
        return (B.dedic_out >> (sig - SIG_CPU_GPIO0)) & 1;
    }
    if (sig == SIG_GPIO_OUT) {
        return ((B.plain_en >> p) & 1) ? (int)((B.plain_out >> p) & 1) : -1;
    }
    return -1;
}

static void recompute(void)
{
    bridge_init();
    for (int p = 0; p < NPINS; p++) {
        int l = pin_level(p);
        if (l == B.last[p]) {
            continue;
        }
        B.last[p] = l;
        if (l >= 0) {
            bridge_queue(qemu_clock_get_ns(QEMU_CLOCK_VIRTUAL), p, l);
        }
    }
}

static uint32_t pin_in(int p)
{
    int l = pin_level(p);
    return l >= 0 ? (uint32_t)l : ((B.in_mask >> p) & 1);
}

static bool esp_pinbridge_matrix_write_u(uint32_t off, uint32_t val)
{
    if (off >= OUT_SEL_BASE && off < OUT_SEL_BASE + 4 * NPINS) {
        bridge_init();
        B.out_sel[(off - OUT_SEL_BASE) / 4] = val;
        recompute();
        return true;
    }
    if (off >= IN_SEL_BASE && off < IN_SEL_BASE + 4 * NSIGS) {
        bridge_init();
        B.in_sel[(off - IN_SEL_BASE) / 4] = val;
        return true;
    }
    return false;
}

static bool esp_pinbridge_matrix_read_u(uint32_t off, uint32_t *val)
{
    if (off >= OUT_SEL_BASE && off < OUT_SEL_BASE + 4 * NPINS) {
        bridge_init();
        *val = B.out_sel[(off - OUT_SEL_BASE) / 4];
        return true;
    }
    if (off >= IN_SEL_BASE && off < IN_SEL_BASE + 4 * NSIGS) {
        bridge_init();
        *val = B.in_sel[(off - IN_SEL_BASE) / 4];
        return true;
    }
    return false;
}

static void esp_pinbridge_plain_update_u(uint32_t out, uint32_t enable)
{
    bridge_init();
    B.plain_out = out;
    B.plain_en = enable;
    recompute();
}

static uint32_t esp_pinbridge_plain_in_u(void)
{
    bridge_init();
    uint32_t r = 0;
    for (int p = 0; p < NPINS; p++) {
        r |= pin_in(p) << p;
    }
    return r;
}

static void esp_pinbridge_dedic_write_u(int csr, uint32_t value)
{
    bridge_init();
    if (csr == 0x803) {
        B.dedic_oen = value & 0xff;
    } else if (csr == 0x805) {
        B.dedic_out = value & 0xff;
        recompute();
    }
}

static uint32_t esp_pinbridge_dedic_read_u(int csr)
{
    bridge_init();
    if (csr == 0x803) {
        return B.dedic_oen;
    }
    if (csr == 0x805) {
        return B.dedic_out;
    }
    uint32_t r = 0;                                   /* 0x804: input channels */
    for (int c = 0; c < 8; c++) {
        uint32_t sel = B.in_sel[SIG_CPU_GPIO0 + c];
        int pin = sel & 0x1f;                         /* C3: IN_SEL[4:0], INV bit 5, SIG_IN_SEL bit 6 */
        uint32_t v = pin < NPINS ? pin_in(pin) : (pin == 0x1e ? 1 : 0);   /* 0x1e = const one, 0x1f = const zero */
        if (sel & 0x20) {                             /* GPIO_FUNCn_IN_INV_SEL */
            v ^= 1;
        }
        r |= v << c;
    }
    static int dbg_n;
    if (getenv("ESP_PINBRIDGE_DEBUG") && dbg_n++ < 6) {
        fprintf(stderr, "pinbridge: CSR IN=%02x in_sel[28..35]=", r);
        for (int c = 0; c < 8; c++) {
            fprintf(stderr, "%02x ", B.in_sel[SIG_CPU_GPIO0 + c]);
        }
        fprintf(stderr, " in_mask=%x out_sel[0]=%x\n", B.in_mask, B.out_sel[0]);
    }
    return r;
}

/* ---- public entry points: serialise vCPU thread and the flush timer (main loop thread) ---- */
#define LOCKED(ret_t, call)          \
    ret_t r;                         \
    qemu_mutex_lock(&B.lock);        \
    r = call;                        \
    qemu_mutex_unlock(&B.lock);      \
    return r;

bool esp_pinbridge_matrix_write(uint32_t off, uint32_t val) { LOCKED(bool, esp_pinbridge_matrix_write_u(off, val)) }
bool esp_pinbridge_matrix_read(uint32_t off, uint32_t *val) { LOCKED(bool, esp_pinbridge_matrix_read_u(off, val)) }
uint32_t esp_pinbridge_plain_in(void) { LOCKED(uint32_t, esp_pinbridge_plain_in_u()) }
uint32_t esp_pinbridge_dedic_read(int csr) { LOCKED(uint32_t, esp_pinbridge_dedic_read_u(csr)) }
void esp_pinbridge_plain_update(uint32_t out, uint32_t enable)
{
    qemu_mutex_lock(&B.lock);
    esp_pinbridge_plain_update_u(out, enable);
    qemu_mutex_unlock(&B.lock);
}
void esp_pinbridge_dedic_write(int csr, uint32_t value)
{
    qemu_mutex_lock(&B.lock);
    esp_pinbridge_dedic_write_u(csr, value);
    qemu_mutex_unlock(&B.lock);
}
