/**
  ******************************************************************************
  * @file    xtmap.h
  * @brief   Pitch and colour for any key, worked out by Xentonal.
  *
  * The board's original maps ('Q' for pitch, 'J' for colour, in main.c) know
  * one kind of scale only: the meantone diatonic, with the octave fixed at 1200
  * cents. This module does the same two jobs for any rank-2 tuning: any period,
  * any generator, any MOS depth, any layout. It asks Xentonal (xentonal.h,
  * copied in by tools/sync-xentonal.sh) and holds no tuning maths of its own.
  *
  * Both blocks start with the same GEOMETRY: what the keys play. It is repeated
  * in each block, rather than sent once, because the two travel differently.
  * Pitch is for the master only, since only the master sounds notes. Colour
  * goes down the whole mesh, since every board lights its own LEDs.
  *
  * Every multi-byte field is little-endian. Floats are IEEE 754 single
  * precision, sent as their bits, so a board computes with exactly the numbers
  * the companion computed with.
  *
  *   geometry, 38 bytes
  *     0  u16 edo         0: the tuning is in cents. >0: exact, steps\edo
  *     2  u16 steps       exact only: the generator in steps of the edo
  *     4  f32 period      cents
  *     8  f32 generator   cents; ignored when exact
  *    12  u8  depth       the MOS the steps below are counted in
  *    13  u8  0           reserved
  *    14  i16 k1x k1y k2x k2y      key vectors K (columns)
  *    22  i16 v1x v1y v2x v2y      step vectors V at `depth` (columns)
  *    30  i16 anchor key x, y      a key, in absolute grid coordinates ...
  *    34  i16 anchor pitch p, g    ... and the pitch it plays (periods,
  *                                 generators, from the reference)
  *
  *   pitch block ('X'), 42 bytes
  *     0  geometry
  *    38  f32 reference   cents of the reference pitch above MIDI note 0.
  *                        This is the concert pitch, and where the companion
  *                        puts the board's register.
  *
  *   colour block ('Y'), 86 bytes
  *     0  geometry
  *    38  u8  scheme      0: levels (chroma rows), 1: partitions
  *    39  u8  origin rule 0 named, 1 raised, 2 lowered (XT_OriginRule)
  *    40  u8  count       colours used, 1..8: levels cycle through them;
  *                        partitions have one each
  *    41  u8  brightness  percent, 1..100
  *    42  i16 start       levels: the level given colour 0.
  *                        partitions: the chain position where partition 0 starts
  *    44  u16 wrap period 0: no wrap. Otherwise fold positions into a window
  *                        this long before colouring ("wrap to EDO")
  *    46  i16 wrap origin the window's first position
  *    48  u32 lighten     mask of letters to lighten, bit n = letter n
  *                        (counted from the reference's letter, 0..31)
  *    52  u8  lighten %   how far toward white, 0..100
  *    53  u8  0           reserved
  *    54  8 x RGB         colours at full brightness
  *    78  8 x u8 widths   partitions only: generators in each, 1..255
  ******************************************************************************
  */

#ifndef __XTMAP_H
#define __XTMAP_H

#ifdef __cplusplus
extern "C" {
#endif

#include <stdint.h>

#define XTMAP_GEOMETRY_LEN  38
#define XTMAP_PITCH_LEN     42
#define XTMAP_COLOUR_LEN    86
#define XTMAP_COLOURS_MAX   8

/* Bounds on what a block may hold. A block comes from a host, so it is
 * checked before anything uses it. A value past these could still be a
 * meaningful layout, but none the companion sends would come near them. */
#define XTMAP_KEY_VEC_MAX   64     /* |each entry of K| */
#define XTMAP_STEP_VEC_MAX  4096   /* |each entry of V| */
#define XTMAP_ANCHOR_MAX    4096   /* |anchor key and pitch entries| */
#define XTMAP_DEPTH_MAX     44     /* XT_MAX_DEPTH */
#define XTMAP_EDO_MAX       10000
#define XTMAP_REF_MAX       12800.0f   /* reference cents above MIDI note 0 */

/* Install the built-in defaults (XTMAP_DEFAULT_PITCH and _COLOUR). Call once
 * at boot, before anything asks for a pitch or a colour. Returns 1; 0 would
 * mean the defaults are broken, which the host test rules out. */
uint8_t xtmap_init(void);
extern const uint8_t XTMAP_DEFAULT_PITCH[];
extern const uint8_t XTMAP_DEFAULT_COLOUR[];

/* Install a block. Returns 1 if it was accepted, 0 (keeping the previous one)
 * if it cannot describe a layout: out of bounds, an unknown value, or
 * rejected by Xentonal (e.g. collinear key vectors, or a depth past where the
 * tuning becomes equal-stepped). */
uint8_t xtmap_pitch_apply(const uint8_t *block);
uint8_t xtmap_colour_apply(const uint8_t *block);

/* Whether a block is installed (always, once xtmap_init has run). */
uint8_t xtmap_pitch_ready(void);
uint8_t xtmap_colour_ready(void);

/* Cents above MIDI note 0 for the key at absolute grid coordinate (x, y).
 * Returns 0 if Xentonal refuses (overflow, far outside any real grid). */
uint8_t xtmap_pitch_cents(int32_t x, int32_t y, float *cents);

/* The same as a MIDI note and a 14-bit pitch bend (8192 = none) for a bend
 * range of bend_cents either way: the note nearest the pitch, bent the rest of
 * the way. Returns 0 outside MIDI's 0..127, or where xtmap_pitch_cents does. */
uint8_t xtmap_pitch_midi(int32_t x, int32_t y, int32_t bend_cents,
                         uint8_t *note, uint16_t *bend);

/* Colour of the key at absolute grid coordinate (x, y), brightness applied.
 * Black if Xentonal refuses the key. */
void xtmap_colour_for_xy(int32_t x, int32_t y, uint8_t rgb[3]);

/* The installed blocks, for the mesh to relay and for 'i'. */
void xtmap_colour_pack(uint8_t *block);
void xtmap_pitch_summary(int *edo, int *steps, float *period, float *generator,
                         int *depth, float *reference);

#ifdef __cplusplus
}
#endif

#endif /* __XTMAP_H */
