/* Host test for Core/Src/xtmap.c, the Xentonal pitch and colour maps.
 *
 *   cc -std=gnu11 -O1 -ffp-contract=off -Wall -Wextra -I Core/Inc \
 *      -o /tmp/test_xtmap tools/test_xtmap.c Core/Src/xtmap.c -lm && /tmp/test_xtmap
 *
 * -ffp-contract=off matches the board, where xtmap.c turns fusing off itself.
 *
 * The main check is old against new. Any 'Q' pitch map and 'J' colour map is a
 * meantone diatonic layout, which can be restated as an 'X' or 'Y' block; the
 * two must then agree on every key of a large grid. The old maps are restated
 * here as they were in main.c (pitch_for_xy and colorgen_for_xy) before
 * 0.14.0 removed them. First, though: the built-in defaults must reproduce
 * what a board did at boot under those old maps. Then: a non-octave tuning, and blocks that must be
 * refused. */
#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include "xentonal.h"
#include "xtmap.h"

static int failures, checks;

#define CHECK(cond, ...) do { checks++; if (!(cond)) { failures++; \
  if (failures <= 20) { printf("FAIL %s:%d: ", __FILE__, __LINE__); printf(__VA_ARGS__); printf("\n"); } } } while (0)

#define GRID 40   /* keys from -GRID to GRID in each coordinate */

/* --- Wire encoding ------------------------------------------------------- */

static void put16(uint8_t *b, int v) { b[0] = (uint8_t)v; b[1] = (uint8_t)((unsigned)v >> 8); }
static void put32(uint8_t *b, uint32_t v) { for (int i = 0; i < 4; i++) b[i] = (uint8_t)(v >> (8 * i)); }
static void putf(uint8_t *b, float f) { uint32_t u; memcpy(&u, &f, 4); put32(b, u); }

typedef struct {
  int edo, steps;
  float period, generator;
  int depth;
  int k[4], v[4];          /* k1x k1y k2x k2y, v1x v1y v2x v2y */
  int akey[2], apitch[2];
} geometry;

static void put_geometry(uint8_t *b, const geometry *g)
{
  memset(b, 0, XTMAP_GEOMETRY_LEN);
  put16(b, g->edo); put16(b + 2, g->steps);
  putf(b + 4, g->period); putf(b + 8, g->generator);
  b[12] = (uint8_t)g->depth;
  for (int i = 0; i < 4; i++) { put16(b + 14 + 2 * i, g->k[i]); put16(b + 22 + 2 * i, g->v[i]); }
  put16(b + 30, g->akey[0]); put16(b + 32, g->akey[1]);
  put16(b + 34, g->apitch[0]); put16(b + 36, g->apitch[1]);
}

/* --- The old maps, as main.c has them ------------------------------------ */

typedef struct { int m00, m01, m10, m11, aw, ah; } old_geometry;

static int32_t floor_div(int32_t n, int32_t d) { int32_t q = n / d; if ((n % d) && ((n < 0) != (d < 0))) q--; return q; }
static int32_t mod_pos(int32_t v, int32_t m) { int32_t r = v % m; return r < 0 ? r + m : r; }
static int32_t div_round(int32_t n, int32_t d) { return n >= 0 ? (n + d / 2) / d : (n - d / 2) / d; }
static uint8_t round_pct(uint32_t n, uint32_t d) { uint32_t v = (n + d / 2) / d; return (uint8_t)(v > 255 ? 255 : v); }

static void old_wh(const old_geometry *o, int x, int y, int *w, int *h)
{
  *w = o->m00 * x + o->m01 * y + o->aw;
  *h = o->m10 * x + o->m11 * y + o->ah;
}

/* Cents above MIDI note 0 (C-1), offset 0, for an exact fifth. */
static double old_cents(const old_geometry *o, double fifth, int x, int y)
{
  int w, h; old_wh(o, x, y, &w, &h);
  return fifth * (2 * w - 5 * h) + 1200.0 * (3 * h - w);
}

static int old_midi(const old_geometry *o, int32_t fifth_milli, int x, int y, uint8_t *note, uint16_t *bend)
{
  int w, h; old_wh(o, x, y, &w, &h);
  int32_t cm = fifth_milli * (2 * w - 5 * h) + 1200000 * (3 * h - w);
  int32_t n = div_round(cm, 100000), rem = cm - n * 100000;
  int32_t b = 8192 + div_round(rem * 8192, 4800 * 1000);
  if (n < 0 || n > 127 || b < 0 || b > 16383) return 0;
  *note = (uint8_t)n; *bend = (uint16_t)b;
  return 1;
}

typedef struct {
  old_geometry g;
  int start_acc, pal_n, letters, brightness, lighten_pct;
  uint8_t pal[8][3];
  int part_n, part_origin, part_w[6];
  int wrap_period, wrap_origin;
} old_colour;

static void old_colour_for_xy(const old_colour *p, int x, int y, uint8_t *rgb)
{
  int w, h; old_wh(&p->g, x, y, &w, &h);
  int32_t fifths = 2 * w - 5 * h + 1, pc7 = mod_pos(w + h, 7);
  int idx = 0;
  if (p->part_n) {
    int32_t total = 0, end = 0;
    for (int i = 0; i < p->part_n; i++) total += p->part_w[i];
    int32_t pos = mod_pos(fifths - p->part_origin, total);
    for (int i = 0; i < p->part_n; i++) { end += p->part_w[i]; if (pos < end) { idx = i; break; } }
  } else {
    int32_t f = fifths;
    if (p->wrap_period) f = p->wrap_origin + mod_pos(f - p->wrap_origin, p->wrap_period);
    idx = mod_pos(floor_div(f, 7) - p->start_acc, p->pal_n);
  }
  int lighten = (p->letters >> pc7) & 1;
  for (int c = 0; c < 3; c++) {
    uint32_t v = p->pal[idx][c];
    if (lighten) v = round_pct(v * (100u - p->lighten_pct) + 255u * p->lighten_pct, 100);
    rgb[c] = round_pct(v * p->brightness, 100);
  }
}

/* --- Old to new ---------------------------------------------------------- */

/* An old (w, h) displacement -- whole tones and diatonic semitones -- in
 * periods and generators. The tone is 2 fifths down an octave and the
 * semitone 3 octaves down 5 fifths, which is cents(w, h) above. */
static XT_Interval wh_interval(int w, int h) { XT_Interval i = { 3 * h - w, 2 * w - 5 * h }; return i; }

/* The depth whose MOS is the diatonic (7 notes). */
static int diatonic_depth(XT_Tuning t, XT_Mos *mos)
{
  for (int d = 0; d <= 44; d++) {
    if (!XT_MosFromTuning(t, d, mos)) break;
    if (XT_MosNotes(*mos) == 7) return d;
  }
  return -1;
}

/* Restate an old layout. Key vectors k1 and k2 (KEYS[keys], columns) play the
 * steps that the old matrix sends them to. The reference is F-1, (w, h) = (2, 1),
 * 1200 - fifth cents above C-1; key (0, 0) plays the old anchor.
 *
 * Any key vectors that aren't collinear give the same map. More than one is
 * used so that the order of K's entries on the wire is tested: the identity is
 * its own transpose. */
static const int KEYS[][4] = {
  { 1, 0, 0, 1 },     /* the grid's unit vectors */
  { 1, 0, 1, 1 },     /* k1 = (1, 0), k2 = (1, 1) */
  { 0, -1, 2, 1 },    /* det 2: the keys a layout's den is built from */
};
#define N_KEYS (int)(sizeof(KEYS) / sizeof(KEYS[0]))

static int restate_keys(const old_geometry *o, int keys, int edo, int steps, float generator, geometry *g)
{
  const int *k = KEYS[keys];
  XT_Tuning t; XT_Mos mos; XT_Steps s1, s2;
  if (edo ? !XT_TuningFromEdo(steps, edo, 1200.0f, &t) : !XT_TuningFromCents(1200.0f, generator, &t)) return 0;
  int depth = diatonic_depth(t, &mos);
  if (depth < 0) return 0;
  int w1 = o->m00 * k[0] + o->m01 * k[1], h1 = o->m10 * k[0] + o->m11 * k[1];
  int w2 = o->m00 * k[2] + o->m01 * k[3], h2 = o->m10 * k[2] + o->m11 * k[3];
  if (!XT_MosIntervalToSteps(mos, wh_interval(w1, h1), &s1)) return 0;
  if (!XT_MosIntervalToSteps(mos, wh_interval(w2, h2), &s2)) return 0;
  XT_Interval a = wh_interval(o->aw - 2, o->ah - 1);
  geometry out = { edo, steps, 1200.0f, generator, depth,
                   { k[0], k[1], k[2], k[3] }, { s1.x, s1.y, s2.x, s2.y }, { 0, 0 }, { a.p, a.g } };
  *g = out;
  return 1;
}

static int restate(const old_geometry *o, int edo, int steps, float generator, geometry *g)
{
  return restate_keys(o, 0, edo, steps, generator, g);
}

/* --- Tests --------------------------------------------------------------- */

static const old_geometry LAYOUTS[] = {
  { 1, 0, 0, 1, 23, 7 },     /* Bosanquet, the board's default */
  { 1, -2, 0, -1, 23, 7 },   /* Wicki-Hayden, as the companion sends it */
  { 1, 1, 0, 1, 20, 5 },
  { 2, 1, 1, 1, 25, 9 },     /* det 1, far from either */
  { 2, 0, 0, 1, 23, 7 },     /* det 2: plays a sublattice */
};
#define N_LAYOUTS (int)(sizeof(LAYOUTS) / sizeof(LAYOUTS[0]))

static void test_pitch(void)
{
  struct { int edo, steps; double fifth; } tunings[] = {
    { 31, 18, 18 * 1200.0 / 31 }, { 12, 7, 700.0 }, { 19, 11, 11 * 1200.0 / 19 },
    { 0, 0, 696.578428 },   /* 1/4-comma, in cents */
  };
  for (unsigned ti = 0; ti < sizeof(tunings) / sizeof(tunings[0]); ti++) {
    for (int li = 0; li < N_LAYOUTS * N_KEYS; li++) {
      const old_geometry *o = &LAYOUTS[li % N_LAYOUTS];
      double fifth = tunings[ti].fifth;
      geometry g;
      CHECK(restate_keys(o, li / N_LAYOUTS, tunings[ti].edo, tunings[ti].steps, (float)fifth, &g),
            "restate t%u l%d", ti, li);
      uint8_t b[XTMAP_PITCH_LEN];
      put_geometry(b, &g);
      putf(b + XTMAP_GEOMETRY_LEN, (float)(1200.0 - fifth));
      CHECK(xtmap_pitch_apply(b), "pitch block t%u l%d refused", ti, li);

      int32_t fifth_milli = (int32_t)lround(fifth * 1000);
      double worst = 0;
      for (int x = -GRID; x <= GRID; x++) {
        for (int y = -GRID; y <= GRID; y++) {
          float c;
          int ok = xtmap_pitch_cents(x, y, &c);
          double want = old_cents(o, fifth, x, y);
          CHECK(ok, "no cents at %d,%d", x, y);
          if (li >= N_LAYOUTS && (x | y) & 4) continue;   /* other K: a sample is enough */
          if (!ok) continue;
          double err = fabs(c - want);
          if (err > worst) worst = err;
          CHECK(err < 0.01, "t%u l%d key %d,%d: %.4f vs %.4f", ti, li, x, y, c, want);

          /* Notes agree exactly; bends to within the old map's own rounding
           * of the fifth to millicents. */
          uint8_t n1, n2; uint16_t b1, b2;
          int in1 = xtmap_pitch_midi(x, y, 4800, &n1, &b1);
          int in2 = old_midi(o, fifth_milli, x, y, &n2, &b2);
          if (in1 && in2) {
            CHECK(n1 == n2 && abs((int)b1 - (int)b2) <= 1,
                  "t%u l%d key %d,%d: note %d bend %d vs %d %d", ti, li, x, y, n1, b1, n2, b2);
          } else {
            /* At the edge of MIDI's range the two may round differently. */
            CHECK(want < 0 || want > 12650, "t%u l%d key %d,%d: in range %d vs %d (%.2f)", ti, li, x, y, in1, in2, want);
          }
        }
      }
      CHECK(worst < 0.01, "worst %.5f", worst);
    }
  }
}

static void old_to_block(const old_colour *p, const geometry *g, uint8_t *b)
{
  memset(b, 0, XTMAP_COLOUR_LEN);
  put_geometry(b, g);
  uint8_t *s = b + XTMAP_GEOMETRY_LEN;
  s[0] = p->part_n ? 1 : 0;
  s[1] = 0;   /* named origins: level 0 is the naturals, as accidental 0 was */
  s[2] = (uint8_t)(p->part_n ? p->part_n : p->pal_n);
  s[3] = (uint8_t)p->brightness;
  put16(s + 4, p->part_n ? p->part_origin : p->start_acc);
  put16(s + 6, p->wrap_period);
  put16(s + 8, p->wrap_origin);
  /* Old letters count from C, new ones from the reference, F: C is letter 4. */
  uint32_t mask = 0;
  for (int i = 0; i < 7; i++) if ((p->letters >> i) & 1) mask |= 1u << ((i + 4) % 7);
  put32(s + 10, mask);
  s[14] = (uint8_t)p->lighten_pct;
  for (int i = 0; i < 8; i++) for (int c = 0; c < 3; c++) s[16 + i * 3 + c] = p->pal[i][c];
  for (int i = 0; i < p->part_n; i++) s[40 + i] = (uint8_t)p->part_w[i];
}

static void test_colour(void)
{
  const old_colour base = {
    { 1, 0, 0, 1, 23, 7 }, -2, 5, 0, 10, 35,
    { {250, 20, 20}, {250, 100, 20}, {200, 200, 20}, {50, 250, 50}, {50, 50, 250},
      {10, 20, 30}, {40, 50, 60}, {70, 80, 90} },
    0, 0, { 0 }, 0, 0,
  };
  old_colour cases[12];
  int n = 0;
  cases[n++] = base;                                       /* the board's default */
  cases[n] = base; cases[n].letters = 0x07; n++;           /* C D E lightened */
  cases[n] = base; cases[n].letters = 0x42; cases[n].lighten_pct = 50; cases[n].brightness = 100; n++;
  cases[n] = base; cases[n].wrap_period = 31; cases[n].wrap_origin = -12; n++;   /* wrapped to 31 */
  cases[n] = base; cases[n].wrap_period = 12; cases[n].wrap_origin = -3; cases[n].pal_n = 3; n++;
  cases[n] = base; cases[n].start_acc = 0; cases[n].pal_n = 8; n++;
  cases[n] = base; cases[n].part_n = 2; cases[n].part_w[0] = 7; cases[n].part_w[1] = 5; n++;   /* piano */
  cases[n] = base; cases[n].part_n = 4; cases[n].part_origin = -5;
  cases[n].part_w[0] = 7; cases[n].part_w[1] = 2; cases[n].part_w[2] = 1; cases[n].part_w[3] = 2; n++;
  cases[n] = base; cases[n].part_n = 6; cases[n].part_origin = 3; cases[n].letters = 0x10;
  for (int i = 0; i < 6; i++) cases[n].part_w[i] = 1 + i * 5;
  n++;

  for (int ci = 0; ci < n; ci++) {
    for (int li = 0; li < N_LAYOUTS + N_KEYS - 1; li++) {
      old_colour p = cases[ci];
      p.g = LAYOUTS[li < N_LAYOUTS ? li : 1];   /* Wicki, with each other K */
      geometry g;
      CHECK(restate_keys(&p.g, li < N_LAYOUTS ? 0 : li - N_LAYOUTS + 1, 31, 18, 0.0f, &g), "restate");
      uint8_t b[XTMAP_COLOUR_LEN];
      old_to_block(&p, &g, b);
      CHECK(xtmap_colour_apply(b), "colour block c%d l%d refused", ci, li);
      for (int x = -GRID; x <= GRID; x++) {
        for (int y = -GRID; y <= GRID; y++) {
          uint8_t got[3], want[3];
          xtmap_colour_for_xy(x, y, got);
          old_colour_for_xy(&p, x, y, want);
          CHECK(memcmp(got, want, 3) == 0, "c%d l%d key %d,%d: %d,%d,%d vs %d,%d,%d",
                ci, li, x, y, got[0], got[1], got[2], want[0], want[1], want[2]);
        }
      }
      uint8_t back[XTMAP_COLOUR_LEN];
      xtmap_colour_pack(back);
      CHECK(memcmp(back, b, XTMAP_COLOUR_LEN) == 0, "pack does not return the block");
    }
  }
}

/* Beyond what 'Q' can say: a third-octave period, at a depth with 1 large and
 * 2 small steps per period. Keys (1, 0) and (0, 1) play the two steps. */
static void test_non_octave(void)
{
  XT_Tuning t; XT_Mos mos;
  CHECK(XT_TuningFromCents(400.0f, 290.0f, &t), "tuning");
  int depth = -1;
  for (int d = 0; d <= 44 && XT_MosFromTuning(t, d, &mos); d++) {
    if (XT_MosNotes(mos) == 3) { depth = d; break; }
  }
  CHECK(depth >= 0, "no 3-note MOS");
  XT_MosFromTuning(t, depth, &mos);
  geometry g = { 0, 0, 400.0f, 290.0f, depth, { 1, 0, 0, 1 }, { 1, 0, 0, 1 }, { 0, 0 }, { 0, 0 } };
  uint8_t b[XTMAP_PITCH_LEN];
  put_geometry(b, &g);
  putf(b + XTMAP_GEOMETRY_LEN, 6000.0f);
  CHECK(xtmap_pitch_apply(b), "non-octave block refused");

  XT_Interval sx = XT_MosStepX(mos), sy = XT_MosStepY(mos);
  float c0 = 0, cx = 0, cy = 0;
  CHECK(xtmap_pitch_cents(0, 0, &c0) && xtmap_pitch_cents(1, 0, &cx) && xtmap_pitch_cents(0, 1, &cy), "cents");
  CHECK(fabsf(c0 - 6000.0f) < 1e-3f, "anchor %.4f", c0);
  CHECK(fabsf((cx - c0) - (sx.p * 400.0f + sx.g * 290.0f)) < 1e-3f, "step x %.4f", cx - c0);
  CHECK(fabsf((cy - c0) - (sy.p * 400.0f + sy.g * 290.0f)) < 1e-3f, "step y %.4f", cy - c0);
  /* Three steps make the period: x + 2y or 2x + y, whichever is the MOS. */
  float steps3 = (mos.m.m10 * (cx - c0) + mos.m.m11 * (cy - c0));
  CHECK(fabsf(steps3 - 400.0f) < 1e-3f, "period from steps %.4f", steps3);
}

/* The origin rule byte. On a layout with den 1 the rules mostly agree, so this
 * uses half steps (keys k1 = (2, 0), k2 = (0, 1) playing a step and a chroma
 * gives den 2), checks each rule's levels against Xentonal directly, and checks
 * that the rules really do differ there, so a byte that was ignored would show. */
static void test_origin_rules(void)
{
  const struct { float gen; } tunings[] = { { 696.0f }, { 720.0f }, { 680.0f } };
  for (unsigned ti = 0; ti < sizeof(tunings) / sizeof(tunings[0]); ti++) {
    XT_Tuning t; XT_Mos mos;
    XT_TuningFromCents(1200.0f, tunings[ti].gen, &t);
    for (int depth = 2; depth <= 4; depth++) {
      if (!XT_MosFromTuning(t, depth, &mos)) continue;
      geometry g = { 0, 0, 1200.0f, tunings[ti].gen, depth,
                     { 2, 0, 0, 1 }, { 1, 0, 1, -1 }, { 0, 0 }, { 0, 0 } };
      uint8_t b[XTMAP_COLOUR_LEN];
      memset(b, 0, sizeof(b));
      put_geometry(b, &g);
      uint8_t *s = b + XTMAP_GEOMETRY_LEN;
      s[2] = 8; s[3] = 100;
      put16(s + 4, -4);
      for (int i = 0; i < 8; i++) s[16 + i * 3] = (uint8_t)(i * 30);   /* red channel = index */

      int differ = 0;
      int levels[3][15][15];
      for (int rule = 0; rule < 3; rule++) {
        s[1] = (uint8_t)rule;
        CHECK(xtmap_colour_apply(b), "t%u d%d rule %d refused", ti, depth, rule);
        XT_Layout l;
        XT_Map2D K = { 2, 0, 0, 1 }, V = { 1, 1, 0, -1 };
        XT_Key ak = { 0, 0 }; XT_Pitch ap = { 0, 0 };
        CHECK(XT_LayoutCreate(K, V, ak, ap, mos, &l), "layout");
        CHECK(l.den == 2, "den %d", l.den);
        XT_Origins o = { (XT_OriginRule)rule, NULL, 0 };
        for (int x = -7; x <= 7; x++) {
          for (int y = -7; y <= 7; y++) {
            XT_Key k = { x, y }; XT_FinePitch u; int pos, level;
            XT_LayoutPitch(&l, k, &u);
            XT_ChainPosition(mos, l.den, u, &o, NULL, &pos);
            XT_ChainLevel(mos, pos, &level);
            levels[rule][x + 7][y + 7] = level;
            uint8_t rgb[3];
            xtmap_colour_for_xy(x, y, rgb);
            int want = ((level + 4) % 8 + 8) % 8;
            CHECK(rgb[0] == want * 30, "t%u d%d rule %d key %d,%d: %d vs %d", ti, depth, rule, x, y, rgb[0] / 30, want);
          }
        }
      }
      for (int x = 0; x < 15; x++) for (int y = 0; y < 15; y++) {
        differ |= levels[0][x][y] != levels[1][x][y];
        differ |= levels[0][x][y] != levels[2][x][y];
      }
      CHECK(differ, "t%u d%d: the rules agree on every key, so this tests nothing", ti, depth);

      /* Lighten every letter all the way to white, on black. Keys between two
       * letters (half a step past one) have no letter, and stay black. */
      memset(s + 16, 0, 24);
      s[1] = 0;
      put32(s + 10, 0xFFFFFFFFu);
      s[14] = 100;
      CHECK(xtmap_colour_apply(b), "lighten block refused");
      int between = 0;
      for (int x = -7; x <= 7; x++) {
        for (int y = -7; y <= 7; y++) {
          XT_Layout l;
          XT_Map2D K = { 2, 0, 0, 1 }, V = { 1, 1, 0, -1 };
          XT_Key ak = { 0, 0 }, k = { x, y }; XT_Pitch ap = { 0, 0 };
          XT_FinePitch u; int letter;
          XT_LayoutCreate(K, V, ak, ap, mos, &l);
          XT_LayoutPitch(&l, k, &u);
          XT_MosLetter(mos, l.den, u, &letter);
          int on = letter % l.den == 0 && letter / l.den < 32;
          between += !on;
          uint8_t rgb[3];
          xtmap_colour_for_xy(x, y, rgb);
          CHECK(rgb[0] == (on ? 255 : 0), "t%u d%d key %d,%d: letter %d/%d lit %d", ti, depth, x, y, letter, l.den, rgb[0]);
        }
      }
      CHECK(between > 0, "no keys between letters, so this tests nothing");
    }
  }
}

static void test_refusals(void)
{
  geometry good;
  const old_geometry bos = { 1, 0, 0, 1, 23, 7 };
  restate(&bos, 31, 18, 0.0f, &good);
  uint8_t ref[XTMAP_PITCH_LEN], b[XTMAP_COLOUR_LEN];
  put_geometry(ref, &good);
  putf(ref + XTMAP_GEOMETRY_LEN, 500.0f);
  CHECK(xtmap_pitch_apply(ref), "good pitch block refused");

  /* Each changes one thing about the good block, which must then be refused,
   * and the map in use must stay the good one. */
  float before;
  xtmap_pitch_cents(3, 3, &before);
  struct { const char *what; int off; int len; uint32_t v; } bad[] = {
    { "collinear keys", 14, 8, 0 },
    { "reserved byte", 13, 1, 1 },
    { "depth past the halt", 12, 1, 40 },
    { "steps >= edo", 2, 2, 31 },
    { "edo too large", 0, 2, 20000 },
    { "key vector too long", 14, 2, 65 },
    { "NaN period", 4, 4, 0x7FC00000u },
    { "zero period", 4, 4, 0 },
    { "infinite reference", 38, 4, 0x7F800000u },
    { "reference out of range", 38, 4, 0x46C80000u },   /* 25600.0f */
  };
  for (unsigned i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
    uint8_t m[XTMAP_PITCH_LEN];
    memcpy(m, ref, sizeof(m));
    if (bad[i].len == 8) memset(m + bad[i].off, 0, 8), put16(m + 14, 1), put16(m + 18, 2);  /* k2 = 2*k1 */
    else if (bad[i].len == 1) m[bad[i].off] = (uint8_t)bad[i].v;
    else if (bad[i].len == 2) put16(m + bad[i].off, (int)bad[i].v);
    else put32(m + bad[i].off, bad[i].v);
    CHECK(!xtmap_pitch_apply(m), "pitch: %s accepted", bad[i].what);
  }
  float after;
  xtmap_pitch_cents(3, 3, &after);
  CHECK(before == after, "a refused block changed the map");

  /* In cents, the generator must be inside the period, and steps zero. */
  uint8_t m[XTMAP_PITCH_LEN];
  memcpy(m, ref, sizeof(m)); put16(m, 0); put16(m + 2, 0); putf(m + 8, 696.0f);
  CHECK(xtmap_pitch_apply(m), "cents tuning refused");
  putf(m + 8, 1300.0f);
  CHECK(!xtmap_pitch_apply(m), "generator past the period accepted");
  putf(m + 8, 696.0f); put16(m + 2, 5);
  CHECK(!xtmap_pitch_apply(m), "steps with a cents tuning accepted");

  /* Colour: the same geometry, then bad scheme bytes. */
  old_colour p = { bos, -2, 5, 0, 10, 35, { {0} }, 0, 0, { 0 }, 0, 0 };
  old_to_block(&p, &good, b);
  CHECK(xtmap_colour_apply(b), "good colour block refused");
  struct { const char *what; int off; uint8_t v; } cbad[] = {
    { "unknown scheme", 38, 2 }, { "unknown origin rule", 39, 3 },
    { "no colours", 40, 0 }, { "nine colours", 40, 9 },
    { "zero brightness", 41, 0 }, { "brightness over 100", 41, 101 },
    { "lighten over 100%", 52, 101 }, { "reserved byte", 53, 1 },
  };
  for (unsigned i = 0; i < sizeof(cbad) / sizeof(cbad[0]); i++) {
    uint8_t c[XTMAP_COLOUR_LEN];
    memcpy(c, b, sizeof(c));
    c[cbad[i].off] = cbad[i].v;
    CHECK(!xtmap_colour_apply(c), "colour: %s accepted", cbad[i].what);
  }
  uint8_t c[XTMAP_COLOUR_LEN];
  memcpy(c, b, sizeof(c));
  c[38] = 1; c[40] = 3; c[78] = 7; c[79] = 0; c[80] = 5;   /* partitions, one empty */
  CHECK(!xtmap_colour_apply(c), "colour: an empty partition accepted");
  c[79] = 2;
  CHECK(xtmap_colour_apply(c), "colour: partitions refused");
}

/* The built-in blocks must be what a board played and showed before 0.14.0,
 * when it booted on the 'Q' and 'J' defaults: Bosanquet in 31-EDO, D4 on the
 * centre key, five colour rows from double flats at 10%. */
static void test_defaults(void)
{
  CHECK(xtmap_init(), "built-in defaults refused");
  const old_geometry o = { 1, 0, 0, 1, 23, 7 };
  old_colour oc;
  memset(&oc, 0, sizeof(oc));
  oc.g = o; oc.start_acc = -2; oc.pal_n = 5; oc.brightness = 10; oc.lighten_pct = 35;
  const uint8_t pal[5][3] = { {250, 20, 20}, {250, 100, 20}, {200, 200, 20}, {50, 250, 50}, {50, 50, 250} };
  memcpy(oc.pal, pal, sizeof(pal));
  for (int x = -GRID; x <= GRID; x++) {
    for (int y = -GRID; y <= GRID; y++) {
      uint8_t n1, n2; uint16_t b1, b2;
      int in1 = xtmap_pitch_midi(x, y, 4800, &n1, &b1);
      int in2 = old_midi(&o, 696774, x, y, &n2, &b2);
      if (in1 && in2) {
        CHECK(n1 == n2 && abs((int)b1 - (int)b2) <= 1,
              "default key %d,%d: note %d bend %d vs %d %d", x, y, n1, b1, n2, b2);
      } else {
        double want = old_cents(&o, 18 * 1200.0 / 31, x, y);
        CHECK(want < 0 || want > 12650, "default key %d,%d: in range %d vs %d", x, y, in1, in2);
      }
      uint8_t got[3], want[3];
      xtmap_colour_for_xy(x, y, got);
      old_colour_for_xy(&oc, x, y, want);
      CHECK(memcmp(got, want, 3) == 0, "default colour %d,%d", x, y);
    }
  }
  /* D4 on the centre key: MIDI 62, two 31-EDO fifths less an octave above C
   * (193.55 cents), so 6.45 cents flat of 12-TET -- a bend of -11. */
  uint8_t n; uint16_t b;
  CHECK(xtmap_pitch_midi(3, 3, 4800, &n, &b) && n == 62 && b == 8181, "centre key %d %d", n, b);
}

int main(void)
{
  test_defaults();
  test_pitch();
  test_colour();
  test_non_octave();
  test_origin_rules();
  test_refusals();
  printf("%s: %d checks, %d failed\n", failures ? "FAIL" : "ok", checks, failures);
  return failures != 0;
}
