// The one module that knows music theory.
//
// Two libraries, with a line between them. Xentonal (./xentonal, the
// TypeScript copy of the library the firmware runs) does every calculation that
// produces a sound or a frame: cents, MIDI notes, Hz, the `X` frame. meantonal
// is kept for the words the UI still speaks, which are all diatonic: note names
// like "D4", interval names, and layouts written as (w, h) matrices. The section
// "Xentonal" below converts between the two. It stays diatonic until the UI
// can say other scales.
//
// meantonal represents a pitch as a 2-vector (w, h) — whole steps and diatonic
// semitones above C₋₁ — where an octave is (5, 2) and a sharp is (1, −1).
// That is exactly the Miso board's axial basis (see layout.ts), so a board
// coordinate is a pitch vector plus a fixed anchor, and `pitch.accidental`
// gives the Bosanquet row directly.
//
// Two things are deliberately separate here:
//
//  - A LAYOUT is a basis change on the grid — which direction is a whole tone,
//    which is a fifth. It lives entirely in (w, h) pitch space and so is
//    independent of tuning: Bosanquet, Wicki-Hayden and the Harmonic Table mean
//    the same thing in any EDO.
//  - A TUNING is one number, the width of the fifth in cents. Every tuning in
//    the meantone family is determined by it, and an EDO is just one way to
//    choose it. That is why this module needs no per-EDO step lattice.

import { Pitch, Interval, Map2D, MapVec, SPN, WICKI_FROM } from "meantonal";
import {
  Tuning as XtTuning, Mos, Layout as XtLayout, Pitch as XtPitch, Interval as XtInterval, MAX_DEPTH,
  type Map2D as XtMap2D, type Key as XtKey,
} from "./xentonal/index.ts";

export type LayoutId = "bosanquet" | "wicki-hayden" | "harmonic-table";

export interface Layout {
  id: LayoutId;
  name: string;
  /** Board grid coordinates -> meantonal (w, h) pitch coordinates. */
  matrix: Map2D;
  /** Added after mapping, placing the layout at an absolute pitch. */
  anchor: { w: number; h: number };
}

/** Board axes are already meantonal's axes, so Bosanquet needs no basis change. */
const IDENTITY = new Map2D(1, 0, 0, 1);

export const LAYOUTS: Record<LayoutId, Layout> = {
  bosanquet: {
    id: "bosanquet",
    name: "Bosanquet",
    matrix: IDENTITY,
    // Puts D4 on the centre key (3,3) and reproduces the board's boot pattern.
    // This is the firmware default (TUNE_W0/TUNE_H0 in Core/Src/main.c).
    anchor: { w: 23, h: 7 },
  },
  "wicki-hayden": {
    id: "wicki-hayden",
    name: "Wicki-Hayden",
    // meantonal's Wicki basis composed with a vertical flip of the board.
    //
    // WICKI_FROM alone puts fifths on the down-right diagonal, mirroring the
    // standard layout: a semitone then lands a major 7th out (verified on the
    // hardware). Flipping restores the convention — whole tone to the right,
    // fifth up-right, fourth up-left.
    //
    // In a skewed axial basis a vertical flip is (x, y) -> (x + y, -y), NOT
    // (x, -y): plain negation would break hex adjacency, turning one diagonal
    // into a major 6th. Composed this is w = x - 2y, h = -y — i.e. the matrix
    // fields read (1, -2, 0, -1): signed, as everything in the `X` frame is.
    matrix: WICKI_FROM.compose(new Map2D(1, 1, 0, -1)),
    anchor: { w: 29, h: 13 }, // also D4 on the centre key
  },
  "harmonic-table": {
    id: "harmonic-table",
    name: "Harmonic Table",
    // Wicki-Hayden with its whole-tone axis exchanged for a major third (2, 0),
    // the fifth staying up-right at (3, 1). The third hex direction is then
    // their difference, a minor third (1, 1), so every upward triangle of keys
    // is a major triad and every downward one a minor triad.
    //
    // In grid terms +x -> (2, 0) and up-right (1, -1) -> (3, 1), which leaves
    // +y -> (-1, -1): w = 2x - y, h = -y, the matrix (2, -1, 0, -1).
    //
    // Its determinant is -2, not ±1, so the keys reach only every other point
    // of (w, h) space. That is the layout, not a bug: thirds and fifths cannot
    // build a whole tone or an octave without tempering. In 12-TET the missing
    // half is enharmonic with the half that is there, so every pitch class
    // still appears; in other tunings it does not.
    matrix: new Map2D(2, -1, 0, -1),
    anchor: { w: 23, h: 13 }, // also D4 on the centre key
  },
};

const QUALITY: Record<string, string> = {
  P: "perfect", M: "major", m: "minor", A: "augmented", d: "diminished",
};
const ORDINAL = ["unison", "second", "third", "fourth", "fifth", "sixth", "seventh", "octave"];
// The three smallest steps go by their everyday names.
const STEP_NAME: Record<string, string> = {
  M2: "whole tone", m2: "diatonic semitone", A1: "chromatic semitone",
};

/**
 * The interval one step across the keys makes under a layout, in words:
 * "whole tone", "perfect fifth", "perfect fourth down".
 *
 * `dx, dy` is a grid direction — (1, 0), (0, 1) and (1, −1) are the three
 * through a hexagon's edges. The name is meantonal's, spelled out; a layout is a
 * basis change in (w, h), so it is the same in every tuning.
 */
export function stepIntervalName(matrix: Map2D, dx: number, dy: number): string {
  const v = matrix.map(new MapVec(dx, dy));
  const short = new Interval(v.x, v.y).name; // e.g. "M2", "-P4", "AA1"
  const down = short.startsWith("-");
  const m = /^-?([PMm]|A+|d+)(\d+)$/.exec(short);
  if (!m) return short;
  const code = m[1] + m[2];
  const number = +m[2];
  const quality =
    m[1].length > 1
      ? `${m[1].length}× ${QUALITY[m[1][0]]}`
      : QUALITY[m[1]];
  const name = STEP_NAME[code] ?? `${quality} ${ORDINAL[number - 1] ?? `${number}th`}`;
  return down ? `${name} down` : name;
}

// --- Rotation ---------------------------------------------------------------

/**
 * One sixth of a turn clockwise, as it acts on a grid direction: east (1, 0)
 * goes to (0, 1), which on screen is the next edge round clockwise.
 */
export function rotateStep(dx: number, dy: number, turns = 1): [number, number] {
  let x = dx, y = dy;
  for (let i = ((turns % 6) + 6) % 6; i > 0; i--) [x, y] = [-y, x + y];
  return [x, y];
}

// The inverse of that, as a matrix: to find the pitch at a key of a mapping
// turned clockwise, turn the key back anticlockwise and ask the unturned one.
const UNTURN = new Map2D(1, 1, -1, 0);

/**
 * The matrix a pitch generator actually maps keys with: its layout's, turned
 * by `rotation` sixths of a turn clockwise about the anchor key.
 *
 * Still a 2×2 integer matrix, so a rotated mapping needs nothing new from the
 * firmware — and because the anchor is worked out from this matrix
 * (`anchorVec`), the anchor note stays on the anchor key however it is turned.
 */
export function layoutMatrix(g: Pick<PitchGenerator, "layout" | "rotation">): Map2D {
  let m = LAYOUTS[g.layout].matrix;
  for (let i = ((((g.rotation ?? 0) % 6) + 6) % 6); i > 0; i--) m = m.compose(UNTURN);
  return m;
}

/** The board's centre key — the natural place to pin an anchor note. */
export const CENTRE_KEY: readonly [number, number] = [3, 3];

export function pitchAt(
  layout: Layout,
  x: number,
  y: number,
  offset: readonly [number, number] = [0, 0],
): Pitch {
  const v = layout.matrix.map(new MapVec(x + offset[0], y + offset[1]));
  return new Pitch(v.x + layout.anchor.w, v.y + layout.anchor.h);
}

function glyphs(n: number): string {
  if (n === 0) return "";
  const g = n > 0 ? "♯" : "♭";
  const count = Math.abs(n);
  return count <= 3 ? g.repeat(count) : `${g}×${count}`;
}

/** Row label for an accidental: ♭♭, ♭, ♮, ♯, ♯♯, ♯×4 … */
export function accidentalLabel(n: number): string {
  return n === 0 ? "♮" : glyphs(n);
}

/** Display name of a pitch, e.g. "C♯5". */
export function noteName(p: Pitch): string {
  return `${p.letter}${glyphs(p.accidental)}${p.octave}`;
}

// --- Tuning -----------------------------------------------------------------

/**
 * A tuning, however the user chose to say it.
 *
 * Both forms reduce to a single fifth width in cents. The `edo` form is the
 * familiar one; the `fifth` form is the escape hatch, because the historical
 * temperaments are not EDOs — 1/4-comma meantone's 696.578¢ fifth gives a pure
 * 5:4 major third, and no equal division does.
 */
export type Tuning =
  | { kind: "edo"; edo: number }
  | { kind: "fifth"; cents: number };

/**
 * The fifths that give a diatonic scale: from 4/7 of an octave up to, but not
 * including, 3/5. At 3/5 (5-EDO, 720¢) the diatonic semitone is zero and the
 * scale has collapsed to five notes, so there is no seven-note scale for
 * Xentonal to build, and every tuning sent to the board needs one. Every
 * tuning must pass `tuningError` before it reaches either library.
 */
export const FIFTH_MIN = 4800 / 7; // 685.714…
export const FIFTH_MAX = 720; // exclusive
/**
 * The widest fifth the controls offer. Just under 720¢ the diatonic semitone is
 * thinner than Xentonal's float32 can resolve (it gives out at about 719.9988¢,
 * a semitone of 0.006¢), so the controls stop at a round number short of it.
 */
export const FIFTH_LARGEST = 719.99;

export const DEFAULT_TUNING: Tuning = { kind: "edo", edo: 31 };

/** Steps of `edo` in its best fifth. The rounding here is the whole algorithm. */
function fifthStepsOf(edo: number): number {
  return Math.round(Math.log2(1.5) * edo);
}

/** The one number a tuning reduces to. */
export function fifthCents(t: Tuning): number {
  return t.kind === "edo" ? (fifthStepsOf(t.edo) * 1200) / t.edo : t.cents;
}

/** EDOs whose best fifth is diatonic, i.e. the ones meantonal will accept. */
export const VALID_EDOS: readonly number[] = (() => {
  const out: number[] = [];
  for (let edo = 5; edo <= 96; edo++) {
    const f = (fifthStepsOf(edo) * 1200) / edo;
    if (f >= FIFTH_MIN && f < FIFTH_MAX) out.push(edo);
  }
  return out;
})();

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/**
 * The smaller EDO that `edo`'s chain of fifths actually walks, or `edo` itself
 * when the chain reaches every step.
 *
 * Every pitch here is a stack of fifths and octaves, so an EDO whose fifth
 * shares a factor with its size only ever lands on a fraction of its steps:
 * 24-EDO's fifth is 14 steps, which is 12-EDO's 7 doubled, so its quarter tones
 * are unreachable and it plays as 12-EDO. That is a limit of mapping with
 * integer coordinates over a fifth-generated basis, not of the tuning.
 */
export function effectiveEdo(edo: number): number {
  return edo / gcd(fifthStepsOf(edo), edo);
}

/**
 * The EDOs offered for selection: the valid ones the keys can play in full.
 *
 * Narrower than `VALID_EDOS` on purpose. The rest still load and sound — a
 * stored preset in 24-EDO keeps working, as 12 — they are just not offered,
 * because picking one would not give what its name promises. Being a multiple
 * of a smaller EDO is not the test: 50 is a multiple of 5 and 10, but its fifth
 * is 29 steps, which reaches all fifty.
 */
export const SELECTABLE_EDOS: readonly number[] = VALID_EDOS.filter(
  (edo) => effectiveEdo(edo) === edo,
);

/**
 * The EDO a tuning plays as, or null if it is not one.
 *
 * A fifth typed or dragged to exactly an offered EDO's counts as that EDO —
 * the tuning row lights the same button for it. An EDO whose fifth cannot reach
 * all its steps plays as the smaller one it does reach (24 as 12).
 */
export function edoOf(t: Tuning): number | null {
  if (tuningError(t) !== null) return null;
  if (t.kind === "edo") return effectiveEdo(t.edo);
  return SELECTABLE_EDOS.find((e) => Math.abs(fifthCents({ kind: "edo", edo: e }) - t.cents) < 0.0005) ?? null;
}

/**
 * Why this tuning cannot be used at all, or null if it can.
 *
 * Checked before anything is built from it, so a half-typed number in an input
 * field surfaces as a message rather than an exception inside a `$derived`.
 */
export function tuningError(t: Tuning): string | null {
  if (t.kind === "edo") {
    if (!Number.isInteger(t.edo) || t.edo < 5) return "EDO must be a whole number of 5 or more.";
    if (!VALID_EDOS.includes(t.edo)) {
      return `${t.edo}-EDO has no diatonic fifth, so it has no Bosanquet or Wicki-Hayden layout.`;
    }
    return null;
  }
  if (!Number.isFinite(t.cents)) return "Enter a fifth in cents.";
  if (t.cents < FIFTH_MIN || t.cents >= FIFTH_MAX) {
    return `A fifth must be at least ${FIFTH_MIN.toFixed(3)}¢ and under ${FIFTH_MAX}¢ to give a diatonic scale.`;
  }
  // In range, but so close to 720¢ that Xentonal, in float32, cannot tell the
  // semitone from nothing (see FIFTH_LARGEST). Asked of Xentonal directly, so
  // the limit is its own rather than a copy of it.
  const xt = XtTuning.fromCents(1200, t.cents);
  if (xt === null || diatonicMos(xt) === null) {
    return `A fifth this close to ${FIFTH_MAX}¢ leaves too small a semitone to lay out; the widest is ${FIFTH_LARGEST}¢.`;
  }
  return null;
}

/**
 * Why this tuning is usable but strange on this board, or null if it is not.
 *
 * A legal tuning, called out because of what it does to a hex layout.
 */
export function tuningWarning(t: Tuning): string | null {
  const fifth = fifthCents(t);
  // In the (w, h) basis a diatonic semitone is (0, 1) and a whole tone is
  // (1, 0), so cents(w,h) = fifth·(2w − 5h) + 1200·(3h − w) gives both. They
  // coincide at the bottom of the legal range, 4800/7 = 685.714¢ (7-EDO).
  const semitone = 3600 - 5 * fifth;
  const wholeTone = 2 * fifth - 1200;
  if (Math.abs(semitone - wholeTone) < 1e-9) {
    return "Whole tone and diatonic semitone are the same width in this tuning, so the layout loses its diatonic shape.";
  }
  return null;
}

export function tuningLabel(t: Tuning): string {
  const fifth = fifthCents(t);
  return t.kind === "edo"
    ? `${t.edo}-EDO · fifth ${fifth.toFixed(3)}¢`
    : `fifth ${fifth.toFixed(3)}¢`;
}

// --- Xentonal --------------------------------------------------------------
//
// Xentonal writes a pitch as (p, g): p octaves plus g fifths above its
// reference, which is F (the start of the chain of fifths) in octave 4. A
// meantonal pitch converts by its (w, h) offset from F4: a whole tone is two
// fifths up and an octave down, and a diatonic semitone three octaves up and
// five fifths down.

/** F4 in meantonal's (w, h): Xentonal's reference pitch. */
const XT_REFERENCE = { w: 27, h: 11 };

/** A meantonal (w, h) displacement in octaves and fifths. */
export function xtInterval(w: number, h: number): XtInterval {
  return new XtInterval(3 * h - w, 2 * w - 5 * h);
}

/** A meantonal pitch as Xentonal's (p, g) from F4. */
export function xtPitch(p: { w: number; h: number }): XtPitch {
  const i = xtInterval(p.w - XT_REFERENCE.w, p.h - XT_REFERENCE.h);
  return new XtPitch(i.p, i.g);
}

/** The tuning as Xentonal has it, or null for one `tuningError` rejects. */
export function xtTuning(t: Tuning): XtTuning | null {
  if (tuningError(t) !== null) return null;
  return t.kind === "edo" ? XtTuning.fromEdo(fifthStepsOf(t.edo), t.edo) : XtTuning.fromCents(1200, t.cents);
}

/**
 * The diatonic scale of a tuning: the depth of Xentonal's descent with seven
 * notes, where the steps are the whole tone and the diatonic semitone. Every
 * legal tuning has one (see `FIFTH_MAX`).
 */
export function diatonicMos(t: XtTuning): Mos | null {
  for (let depth = 0; depth <= MAX_DEPTH; depth++) {
    const m = Mos.fromTuning(t, depth);
    if (m === null || m.notes > 7) return null;
    if (m.notes === 7) return m;
  }
  return null;
}

/**
 * MIDI cents of Xentonal's reference, F4, with every C on a 12-TET C: a fourth
 * above C4 (6000¢). Doubles, for display; what the board is sent is rounded
 * to a float32 by `referenceCents`.
 */
function referenceUnshifted(t: XtTuning): number {
  return 7200 - t.generator;
}

/** Where a pitch falls in MIDI note numbers with every C on a 12-TET C. */
function midiFloatUnshifted(t: Tuning, p: Pitch): number {
  const xt = xtTuning(t);
  if (xt === null) return NaN;
  return (referenceUnshifted(xt) + xtPitch(p).cents(xt)) / 100;
}

// --- Concert pitch ----------------------------------------------------------

/**
 * Concert pitch: one spelled note, and the frequency it sounds at.
 *
 * A tuning says how wide every interval is; this says where the whole thing
 * sits. "A4 = 440 Hz" and "C4 = 261.63 Hz" are the same statement in 12-TET
 * and different ones in every other tuning, which is why it has to be said
 * with a note.
 */
export interface Reference {
  /** SPN, e.g. "C4". */
  note: string;
  hz: number;
}

/**
 * C4 on its 12-TET frequency — 261.63 Hz to the two places anyone quotes it to.
 *
 * Held at full precision rather than as 261.63 so that the default is exactly
 * what the firmware plays with no concert pitch set (every C on a 12-TET C).
 * Rounding it would put a default preset three hundredths of a cent away from
 * a board that has never heard from this app.
 */
export const DEFAULT_REFERENCE: Reference = { note: "C4", hz: 440 * 2 ** (-9 / 12) };

export const REFERENCE_HZ_MIN = 20;
export const REFERENCE_HZ_MAX = 8000;

/** Why a reference cannot be used, or null if it can. */
export function referenceError(ref: Reference): string | null {
  try {
    SPN.toPitch(ref.note);
  } catch {
    return `"${ref.note}" isn't a note name — try C4, A4 or F#3.`;
  }
  if (!Number.isFinite(ref.hz) || ref.hz < REFERENCE_HZ_MIN || ref.hz > REFERENCE_HZ_MAX) {
    return `Concert pitch must be between ${REFERENCE_HZ_MIN} and ${REFERENCE_HZ_MAX} Hz.`;
  }
  return null;
}


/**
 * How far, in cents, concert pitch moves every key from where it would be with
 * each C on a 12-TET C. Zero for the default reference.
 *
 * It is one number for the whole instrument: the reference note has to land on
 * its frequency, and every other note keeps its interval from it.
 */
export function referenceOffsetCents(t: Tuning, ref: Reference = DEFAULT_REFERENCE): number {
  if (referenceError(ref) !== null) return 0; // an unusable one changes nothing
  const want = 69 + 12 * Math.log2(ref.hz / 440);
  const cents = (want - midiFloatUnshifted(t, SPN.toPitch(ref.note))) * 100;
  // The default is zero up to float32 noise in Xentonal's cents; make it
  // exactly zero.
  return Math.abs(cents) < 1e-3 ? 0 : cents;
}

/** The reference a pitch generator carries, falling back to the default. */
export function referenceOf(g: Pick<PitchGenerator, "referenceNote" | "referenceHz">): Reference {
  return {
    note: g.referenceNote ?? DEFAULT_REFERENCE.note,
    hz: g.referenceHz ?? DEFAULT_REFERENCE.hz,
  };
}

/** Frequency of a pitch given in cents above MIDI note 0, in Hz. */
export function hzOfMidiCents(cents: number): number {
  return 440 * 2 ** ((cents / 100 - 69) / 12);
}

/** Frequency of a pitch in a tuning at a concert pitch, in Hz. */
export function hzAt(t: Tuning, p: Pitch, ref: Reference = DEFAULT_REFERENCE): number {
  const midi = midiFloatUnshifted(t, p) + referenceOffsetCents(t, ref) / 100;
  return 440 * 2 ** ((midi - 69) / 12);
}

// --- MIDI / MPE -------------------------------------------------------------

export const MPE_BEND_SEMITONES = 48;

export interface MidiPitch {
  /** Nearest 12-EDO MIDI note. */
  note: number;
  /** 14-bit pitch bend carrying the remainder. */
  bend: number;
  /** That remainder in cents (negative = flat of the MIDI note). */
  cents: number;
}

const f32 = Math.fround;

/**
 * A MIDI note and bend from cents above MIDI note 0: the nearest note, bent the
 * rest of the way. The same float32 steps, in the same order, as the board's
 * `xtmap_pitch_midi` (Core/Src/xtmap.c), so the two agree to the bend count.
 * Not range-checked: the board stays silent for a note outside 0..127.
 */
export function midiFromCents(cents: number, bendSemitones = MPE_BEND_SEMITONES): MidiPitch {
  const c = f32(cents);
  const note = Math.floor(f32(f32(c / 100) + 0.5));
  const rem = f32(c - f32(note * 100));
  const bend = 8192 + Math.floor(f32(f32(f32(rem * 8192) / (bendSemitones * 100)) + 0.5));
  return { note, bend, cents: rem };
}

/**
 * Cents above MIDI note 0 of Xentonal's reference pitch, F4, at the concert
 * pitch: the last field of the `X` frame. A float32, because that is what the
 * board adds every key's cents to.
 */
export function referenceCents(t: Tuning, ref: Reference = DEFAULT_REFERENCE): number {
  const xt = xtTuning(t);
  if (xt === null) return NaN;
  return f32(referenceUnshifted(xt) + referenceOffsetCents(t, ref));
}

/**
 * What a pitch should sound as MPE: a MIDI note plus a bend for the remainder,
 * worked out the way the board does (`keyMidi` for the cents of a key).
 */
export function midiFor(
  p: Pitch,
  t: Tuning,
  bendSemitones = MPE_BEND_SEMITONES,
  ref: Reference = DEFAULT_REFERENCE,
): MidiPitch {
  const xt = xtTuning(t);
  if (xt === null) return { note: NaN, bend: NaN, cents: NaN };
  return midiFromCents(f32(referenceCents(t, ref) + xtPitch(p).cents(xt)), bendSemitones);
}

/** Cents a received bend value represents, for decoding monitored messages. */
export function centsFromBend(bend: number, bendSemitones = MPE_BEND_SEMITONES): number {
  return ((bend - 8192) / 8192) * bendSemitones * 100;
}

/** Cents carried by one step of the 14-bit bend: 0.586¢ at the default ±48. */
export function bendLsbCents(bendSemitones = MPE_BEND_SEMITONES): number {
  return (bendSemitones * 100) / 8192;
}

/**
 * How far a monitored note may sit from its expected pitch and still count as
 * a match.
 *
 * The app works a key's note and bend out with the same float32 steps as the
 * board, from the same frame, so they should agree exactly
 * (scripts/check-firmware-xt.mjs checks that they do). One bend LSB, 0.586¢ at
 * ±48 semitones, plus 0.05¢ is allowed anyway, so that a difference in how a
 * synth reports a bend is not taken for a wrong note. Still 24x tighter than
 * one step of 72-EDO, so a wrong key or a stale push is never mistaken for it.
 */
export function matchToleranceCents(bendSemitones = MPE_BEND_SEMITONES): number {
  return bendLsbCents(bendSemitones) + 0.05;
}

// --- Pitch mappings ---------------------------------------------------------

/**
 * A procedural pitch mapping: a layout over a tuning, pinned by one note on one
 * key.
 *
 * Note there is no `offset` here. `pitchAt` applies
 * an offset BEFORE the matrix, so `M·(v + o) + a` means an offset and an anchor
 * are not interchangeable — under Wicki-Hayden `M·(0,1)` is `(−2,−1)`, not
 * `(0,1)`. Placement is expressed once, as `anchorNote` on `anchorKey`, which
 * folds the multiply in correctly and is what a player actually wants to say.
 */
export interface PitchGenerator {
  layout: LayoutId;
  tuning: Tuning;
  /** SPN, e.g. "D4". */
  anchorNote: string;
  /** Which grid coordinate that note sits on. */
  anchorKey: [number, number];
  /** MPE bend range the note+bend encoding assumes. */
  bendSemitones: number;
  /**
   * The layout turned about the anchor key, in sixths of a turn clockwise
   * (0–5, so 60° each). See `layoutMatrix`.
   */
  rotation: number;
  /** Concert pitch: this note, in SPN… */
  referenceNote: string;
  /** …sounds at this frequency. See `Reference`. */
  referenceHz: number;
}

/**
 * A preset's pitch mapping: a generator, which answers for every coordinate,
 * including those of a board attached later. It is what the `X` frame
 * carries; the board has no per-key table.
 */
export interface PitchMap {
  generator: PitchGenerator;
}

export const DEFAULT_PITCH_GENERATOR: PitchGenerator = {
  layout: "bosanquet",
  tuning: DEFAULT_TUNING,
  anchorNote: "D4",
  anchorKey: [...CENTRE_KEY] as [number, number],
  bendSemitones: MPE_BEND_SEMITONES,
  rotation: 0,
  referenceNote: DEFAULT_REFERENCE.note,
  referenceHz: DEFAULT_REFERENCE.hz,
};

export function defaultPitchMap(): PitchMap {
  return { generator: { ...DEFAULT_PITCH_GENERATOR } };
}

/**
 * The anchor vector a generator implies: the pitch offset that puts
 * `anchorNote` on `anchorKey`.
 *
 * anchor = SPN(note) − M·key. With the defaults this reproduces the firmware's
 * compiled-in constants exactly — Bosanquet D4 on (3,3) gives (23, 7),
 * Wicki-Hayden gives (29, 13) and the Harmonic Table (23, 13), which are the
 * literals in `LAYOUTS` above.
 */
export function anchorVec(g: PitchGenerator): { w: number; h: number } {
  const matrix = layoutMatrix(g);
  let note: Pitch;
  try {
    note = SPN.toPitch(g.anchorNote);
  } catch {
    note = SPN.toPitch(DEFAULT_PITCH_GENERATOR.anchorNote);
  }
  const v = matrix.map(new MapVec(g.anchorKey[0], g.anchorKey[1]));
  return { w: note.w - v.x, h: note.h - v.y };
}

/**
 * Pitch a generator puts on a coordinate, spelled: for names. What it sounds
 * as comes from Xentonal (`keyMidi`, `hzAt`), which agrees with this by
 * construction, since both start from the same layout matrix and anchor.
 */
export function generatePitchAt(g: PitchGenerator, x: number, y: number): Pitch {
  const v = layoutMatrix(g).map(new MapVec(x, y));
  const a = anchorVec(g);
  return new Pitch(v.x + a.w, v.y + a.h);
}

/** The note spelled on a key: an alias kept for the callers that read a map. */
export function pitchOn(m: PitchMap, x: number, y: number): Pitch {
  return generatePitchAt(m.generator, x, y);
}

// --- Xentonal geometry, and the `X` frame -------------------------------------

/**
 * A pitch generator as Xentonal has it: the tuning, its diatonic scale, and a
 * layout. The keys are the grid's own unit vectors, (1, 0) and (0, 1), playing
 * the steps that the layout matrix sends them to; the anchor key plays the
 * anchor note. Rotation is already in the matrix.
 */
export interface XtGeometry {
  tuning: XtTuning;
  mos: Mos;
  layout: XtLayout;
}

const geometryCache = new Map<string, XtGeometry | null>();

function anchorPitchOf(g: PitchGenerator): Pitch {
  try {
    return SPN.toPitch(g.anchorNote);
  } catch {
    return SPN.toPitch(DEFAULT_PITCH_GENERATOR.anchorNote);
  }
}

/** A pitch generator's Xentonal geometry, or null for an unusable tuning. */
export function xtGeometry(g: Pick<PitchGenerator, "tuning" | "layout" | "rotation" | "anchorNote" | "anchorKey">): XtGeometry | null {
  const id = JSON.stringify([g.tuning, g.layout, g.rotation ?? 0, g.anchorNote, g.anchorKey]);
  const hit = geometryCache.get(id);
  if (hit !== undefined) return hit;

  let out: XtGeometry | null = null;
  const tuning = xtTuning(g.tuning);
  const mos = tuning && diatonicMos(tuning);
  if (tuning && mos) {
    const m = layoutMatrix(g as PitchGenerator);
    const s1 = mos.toSteps(xtInterval(m.m00, m.m10));
    const s2 = mos.toSteps(xtInterval(m.m01, m.m11));
    if (s1 && s2) {
      const keys: XtMap2D = { m00: 1, m01: 0, m10: 0, m11: 1 };
      const steps: XtMap2D = { m00: s1.x, m01: s2.x, m10: s1.y, m11: s2.y };
      const anchorKey: XtKey = { x: g.anchorKey[0], y: g.anchorKey[1] };
      const layout = XtLayout.create(keys, steps, anchorKey, xtPitch(anchorPitchOf(g as PitchGenerator)), mos);
      if (layout) out = { tuning, mos, layout };
    }
  }
  if (geometryCache.size > 64) geometryCache.clear();
  geometryCache.set(id, out);
  return out;
}

/**
 * Cents above MIDI note 0 that a key sounds, as the board works it out:
 * the reference's float32 cents plus the key's cents from Xentonal.
 */
export function keyCents(g: PitchGenerator, x: number, y: number): number | null {
  const geo = xtGeometry(g);
  if (geo === null) return null;
  const c = geo.layout.cents({ x, y }, geo.tuning);
  if (c === null) return null;
  return f32(referenceCents(g.tuning, referenceOf(g)) + c);
}

/**
 * The MIDI note and bend a key sounds as MPE, as the board sends them. Null for
 * a key the board leaves silent: an unusable tuning, or a pitch that would round
 * to a note outside 0..127.
 */
export function keyMidi(g: PitchGenerator, x: number, y: number): MidiPitch | null {
  const c = keyCents(g, x, y);
  if (c === null || !(c >= -50 && c < 12750)) return null;
  return midiFromCents(c, g.bendSemitones);
}

/** Bytes of the geometry block both `X` and `Y` start with (Core/Inc/xtmap.h). */
export const XT_GEOMETRY_LEN = 38;

/**
 * Writes the geometry block at `at`: the tuning, the depth, the key and step
 * vectors (columns), and the anchor key and pitch. Little-endian; the floats as
 * their float32 bits, so the board computes with exactly these numbers.
 */
export function writeGeometry(dv: DataView, at: number, geo: XtGeometry): void {
  const { tuning, layout } = geo;
  dv.setUint16(at, tuning.edo, true);
  dv.setUint16(at + 2, tuning.steps, true);
  dv.setFloat32(at + 4, tuning.period, true);
  dv.setFloat32(at + 8, tuning.generator, true);
  dv.setUint8(at + 12, layout.depth);
  dv.setUint8(at + 13, 0);
  const k = layout.keys, v = layout.steps;
  [k.m00, k.m10, k.m01, k.m11, v.m00, v.m10, v.m01, v.m11,
   layout.anchorKey.x, layout.anchorKey.y, layout.anchorPitch.p, layout.anchorPitch.g]
    .forEach((n, i) => dv.setInt16(at + 14 + 2 * i, n, true));
}

export const PITCH_FRAME_LEN = 43; // 'X' + 42 payload bytes

/**
 * The pitch map, as the board takes it: 'X', the geometry, and the reference
 * pitch's float32 cents above MIDI note 0 (which carries the concert pitch).
 * One frame for the whole grid: the master plays every key from it, at
 * absolute coordinates. Null for an unusable tuning.
 */
export function pitchFrame(m: PitchMap): Uint8Array | null {
  const g = m.generator;
  const geo = xtGeometry(g);
  if (geo === null) return null;
  const frame = new Uint8Array(PITCH_FRAME_LEN);
  frame[0] = 0x58; // 'X'
  const dv = new DataView(frame.buffer);
  writeGeometry(dv, 1, geo);
  dv.setFloat32(1 + XT_GEOMETRY_LEN, referenceCents(g.tuning, referenceOf(g)), true);
  return frame;
}
