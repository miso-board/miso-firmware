/**
  ******************************************************************************
  * @file    xtmap.c
  * @brief   Pitch and colour for any key, worked out by Xentonal. See xtmap.h
  *          for the block layouts.
  ******************************************************************************
  */

/* Round every float operation on its own, as the companion's TypeScript port
 * of Xentonal does, so the board and the companion get the same cents to the
 * bit. Left to itself GCC fuses a*b+c into one VFMA, which rounds once and can
 * differ in the last bit. The pragma keeps this independent of the IDE's
 * build settings, which are not in the repository's control the way this file
 * is. (Clang ignores this pragma: the host test passes -ffp-contract=off.) */
#if defined(__GNUC__) && !defined(__clang__)
#pragma GCC optimize ("fp-contract=off")
#endif

#define XENTONAL
#include "xentonal.h"
#include "xtmap.h"

#include <math.h>
#include <string.h>

/* What a geometry block works out to: everything Xentonal needs per key. */
typedef struct {
  XT_Tuning tuning;
  XT_Mos    mos;
  XT_Layout layout;
} geometry_t;

typedef struct {
  geometry_t geo;
  float      reference;   /* cents of the reference above MIDI note 0 */
} pitch_t;

typedef struct {
  geometry_t geo;
  uint8_t    block[XTMAP_COLOUR_LEN];   /* as received, for the mesh to relay */
  uint8_t    scheme;
  XT_OriginRule rule;
  uint8_t    count;
  uint8_t    brightness;
  int16_t    start;
  uint16_t   wrap_period;
  int16_t    wrap_origin;
  uint32_t   lighten;
  uint8_t    lighten_pct;
  uint8_t    rgb[XTMAP_COLOURS_MAX][3];
  int        widths[XTMAP_COLOURS_MAX];
} colour_t;

enum { SCHEME_LEVELS = 0, SCHEME_PARTITIONS = 1 };

static pitch_t  pitch;
static colour_t colour;
static uint8_t  pitch_ok, colour_ok;

static uint16_t get_u16(const uint8_t *m) { return (uint16_t)(m[0] | (m[1] << 8)); }
static int16_t  get_i16(const uint8_t *m) { return (int16_t)get_u16(m); }

static uint32_t get_u32(const uint8_t *m)
{
  return (uint32_t)m[0] | ((uint32_t)m[1] << 8) | ((uint32_t)m[2] << 16) | ((uint32_t)m[3] << 24);
}

static float get_f32(const uint8_t *m)
{
  uint32_t bits = get_u32(m);
  float f;
  memcpy(&f, &bits, sizeof(f));
  return f;
}

/* NaN and the infinities fail every comparison here, so this also rejects them. */
static int within(float v, float lo, float hi) { return v >= lo && v <= hi; }

static int bounded(int v, int max) { return v >= -max && v <= max; }

static uint8_t geometry_parse(const uint8_t *m, geometry_t *g)
{
  int edo = get_u16(m), steps = get_u16(m + 2), depth = m[12];
  float period = get_f32(m + 4), generator = get_f32(m + 8);
  if (m[13] != 0 || depth > XTMAP_DEPTH_MAX || edo > XTMAP_EDO_MAX) return 0;
  if (!within(period, 1.0f, 100000.0f)) return 0;

  int v[12];
  for (int i = 0; i < 12; i++) v[i] = get_i16(m + 14 + 2 * i);
  for (int i = 0; i < 4; i++)  if (!bounded(v[i], XTMAP_KEY_VEC_MAX)) return 0;
  for (int i = 4; i < 8; i++)  if (!bounded(v[i], XTMAP_STEP_VEC_MAX)) return 0;
  for (int i = 8; i < 12; i++) if (!bounded(v[i], XTMAP_ANCHOR_MAX)) return 0;

  geometry_t out;
  if (edo > 0) {
    if (!XT_TuningFromEdo(steps, edo, period, &out.tuning)) return 0;
  } else {
    if (steps != 0 || !within(generator, 0.0f, period)) return 0;
    if (!XT_TuningFromCents(period, generator, &out.tuning)) return 0;
  }
  if (!XT_MosFromTuning(out.tuning, depth, &out.mos)) return 0;

  /* The vectors are columns; XT_Map2D is row-major. */
  XT_Map2D keys  = { v[0], v[2], v[1], v[3] };
  XT_Map2D steps_v = { v[4], v[6], v[5], v[7] };
  XT_Key   anchor_key = { v[8], v[9] };
  XT_Pitch anchor_pitch = { v[10], v[11] };
  if (!XT_LayoutCreate(keys, steps_v, anchor_key, anchor_pitch, out.mos, &out.layout)) return 0;

  *g = out;
  return 1;
}

uint8_t xtmap_pitch_apply(const uint8_t *m)
{
  pitch_t p;
  if (!geometry_parse(m, &p.geo)) return 0;
  p.reference = get_f32(m + XTMAP_GEOMETRY_LEN);
  if (!within(p.reference, -XTMAP_REF_MAX, XTMAP_REF_MAX)) return 0;

  /* The anchor key must sound, or nothing near it will. */
  float c;
  if (!XT_LayoutCents(&p.geo.layout, p.geo.layout.anchor_key, p.geo.tuning, &c)) return 0;

  pitch = p;
  pitch_ok = 1;
  return 1;
}

uint8_t xtmap_colour_apply(const uint8_t *m)
{
  colour_t c;
  if (!geometry_parse(m, &c.geo)) return 0;

  const uint8_t *s = m + XTMAP_GEOMETRY_LEN;
  c.scheme      = s[0];
  c.count       = s[2];
  c.brightness  = s[3];
  c.start       = get_i16(s + 4);
  c.wrap_period = get_u16(s + 6);
  c.wrap_origin = get_i16(s + 8);
  c.lighten     = get_u32(s + 10);
  c.lighten_pct = s[14];
  if (c.scheme != SCHEME_LEVELS && c.scheme != SCHEME_PARTITIONS) return 0;
  if (s[1] > XT_ORIGIN_LOWERED) return 0;
  c.rule = (XT_OriginRule)s[1];
  if (c.count == 0 || c.count > XTMAP_COLOURS_MAX) return 0;
  if (c.brightness == 0 || c.brightness > 100) return 0;
  if (c.lighten_pct > 100 || s[15] != 0) return 0;

  for (int i = 0; i < XTMAP_COLOURS_MAX; i++) {
    for (int k = 0; k < 3; k++) c.rgb[i][k] = s[16 + i * 3 + k];
    c.widths[i] = s[16 + XTMAP_COLOURS_MAX * 3 + i];
    if (c.scheme == SCHEME_PARTITIONS && i < c.count && c.widths[i] == 0) return 0;
  }

  memcpy(c.block, m, XTMAP_COLOUR_LEN);
  colour = c;
  colour_ok = 1;
  return 1;
}

uint8_t xtmap_pitch_ready(void)  { return pitch_ok; }
uint8_t xtmap_colour_ready(void) { return colour_ok; }

/* What a board plays and shows before the companion has sent anything: the
 * companion's own default preset, byte for byte -- Bosanquet in 31-EDO with D4
 * on the centre key (3, 3), every C on a 12-TET C, and rows of red, orange,
 * yellow, green and blue from double flats up, at 10% brightness.
 * companion/scripts/check-firmware-xt.mjs checks these against the frames the
 * companion builds for that preset, so the two cannot drift apart. */
const uint8_t XTMAP_DEFAULT_PITCH[XTMAP_PITCH_LEN] = {
  0x1f, 0x00, 0x12, 0x00, 0x00, 0x00, 0x96, 0x44, 0x8c, 0x31, 0x2e, 0x44,
  0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x03, 0x00, 0x03, 0x00, 0xfe, 0xff,
  0x03, 0x00, 0xce, 0x39, 0xcb, 0x45,
};

const uint8_t XTMAP_DEFAULT_COLOUR[XTMAP_COLOUR_LEN] = {
  0x1f, 0x00, 0x12, 0x00, 0x00, 0x00, 0x96, 0x44, 0x8c, 0x31, 0x2e, 0x44,
  0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x03, 0x00, 0x03, 0x00, 0xfe, 0xff,
  0x03, 0x00, 0x00, 0x00, 0x05, 0x0a, 0xfe, 0xff, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x23, 0x00, 0xfa, 0x14, 0x14, 0xfa, 0x64, 0x14,
  0xc8, 0xc8, 0x14, 0x32, 0xfa, 0x32, 0x32, 0x32, 0xfa, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00,
};

uint8_t xtmap_init(void)
{
  return xtmap_pitch_apply(XTMAP_DEFAULT_PITCH) && xtmap_colour_apply(XTMAP_DEFAULT_COLOUR);
}

uint8_t xtmap_pitch_cents(int32_t x, int32_t y, float *cents)
{
  if (!pitch_ok) return 0;
  XT_Key k = { (int)x, (int)y };
  float c;
  if (!XT_LayoutCents(&pitch.geo.layout, k, pitch.geo.tuning, &c)) return 0;
  *cents = pitch.reference + c;
  return 1;
}

uint8_t xtmap_pitch_midi(int32_t x, int32_t y, int32_t bend_cents,
                         uint8_t *note, uint16_t *bend)
{
  float c;
  if (!xtmap_pitch_cents(x, y, &c)) return 0;
  /* Checked before converting to an integer, which is undefined out of range.
   * Notes 0..127 cover pitches from -50 up to 12750 cents. */
  if (!(c >= -50.0f && c < 12750.0f)) return 0;
  int32_t n = (int32_t)floorf(c / 100.0f + 0.5f);
  float rem = c - (float)n * 100.0f;                        /* within +-50 cents */
  int32_t b = 8192 + (int32_t)floorf(rem * 8192.0f / (float)bend_cents + 0.5f);
  if (n < 0 || n > 127 || b < 0 || b > 16383) return 0;
  *note = (uint8_t)n;
  *bend = (uint16_t)b;
  return 1;
}

/* Round to nearest on non-negative operands, as the companion's toHex() does
 * (Math.round), so the two agree byte for byte. The same rounding as main.c's
 * round_pct for the 'J' colours. */
static uint8_t round_pct(uint32_t num, uint32_t den)
{
  uint32_t v = (num + den / 2) / den;
  return (uint8_t)((v > 255u) ? 255u : v);
}

/* Which colour, and whether to lighten it. 0 if Xentonal refuses the key. */
static uint8_t colour_index(const colour_t *c, XT_Key k, int *index, int *lighten)
{
  const XT_Layout *l = &c->geo.layout;
  XT_FinePitch u;
  XT_Origins origins = { c->rule, NULL, 0 };
  int pos, letter;
  if (!XT_LayoutPitch(l, k, &u)) return 0;
  if (!XT_ChainPosition(c->geo.mos, l->den, u, &origins, NULL, &pos)) return 0;
  if (c->wrap_period && !XT_ChainWrap(pos, c->wrap_origin, c->wrap_period, &pos)) return 0;

  if (c->scheme == SCHEME_PARTITIONS) {
    if (!XT_ChainPartition(pos, c->start, c->widths, c->count, index)) return 0;
  } else {
    int level;
    if (!XT_ChainLevel(c->geo.mos, pos, &level)) return 0;
    int i = (level - c->start) % c->count;   /* level and start are both small */
    *index = (i < 0) ? i + c->count : i;
  }

  /* A letter is lightened on every key spelled with it, whatever its accidental,
   * as the 'J' colours do. Keys between letters (a fraction of a step past one)
   * are never lightened. */
  *lighten = 0;
  if (c->lighten && XT_MosLetter(c->geo.mos, l->den, u, &letter) && letter % l->den == 0) {
    int n = letter / l->den;
    *lighten = n < 32 && ((c->lighten >> n) & 1u);
  }
  return 1;
}

void xtmap_colour_for_xy(int32_t x, int32_t y, uint8_t rgb[3])
{
  XT_Key k = { (int)x, (int)y };
  int index, lighten;
  if (!colour_ok || !colour_index(&colour, k, &index, &lighten)) {
    rgb[0] = rgb[1] = rgb[2] = 0;
    return;
  }
  for (int i = 0; i < 3; i++) {
    uint32_t v = colour.rgb[index][i];
    /* Lighten first, then scale, rounding at both steps, as 'J' does. */
    if (lighten) v = round_pct(v * (100u - colour.lighten_pct) + 255u * colour.lighten_pct, 100);
    rgb[i] = round_pct(v * colour.brightness, 100);
  }
}

void xtmap_colour_pack(uint8_t *block)
{
  memcpy(block, colour.block, XTMAP_COLOUR_LEN);
}

void xtmap_pitch_summary(int *edo, int *steps, float *period, float *generator,
                         int *depth, float *reference)
{
  *edo = pitch.geo.tuning.edo;
  *steps = pitch.geo.tuning.steps;
  *period = pitch.geo.tuning.period;
  *generator = pitch.geo.tuning.generator;
  *depth = pitch.geo.mos.depth;
  *reference = pitch.reference;
}
