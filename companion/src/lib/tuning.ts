// The one module that knows music theory.
//
// Two libraries, with a line between them. Xentonal (./xentonal, the
// TypeScript copy of the library the firmware runs) does every calculation that
// produces a sound or a frame: cents, MIDI notes, Hz, the `X` frame, and names
// every note in its scale's own letters (see "Names"). meantonal is kept for
// interval names in the diatonic ("perfect fifth") and the (w, h) spelling
// the Scala export and the checks use. The section "Xentonal" below converts
// between the two.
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
//  - A TUNING is a period, a generator and a depth (see `Tuning`): any rank-2
//    tuning, heard through any of its MOS scales. Meantone is a fifth on an
//    octave at depth 4, and an EDO is just one way to give the generator.

import { Pitch, Interval, Map2D, MapVec } from "meantonal";
import {
  Tuning as XtTuning, Mos, Layout as XtLayout, Pitch as XtPitch, Interval as XtInterval, MAX_DEPTH,
  type Map2D as XtMap2D, type Key as XtKey,
} from "./xentonal/index.ts";

export type LayoutId = "bosanquet" | "wicki-hayden" | "harmonic-table" | "custom";

/** An interval as Xentonal writes it: p periods plus g generators. */
export interface PG {
  p: number;
  g: number;
}

/** A key vector: a step across the grid, (1, 0) east and (1, −1) up-right (see `EAST`). */
export interface KeyVec {
  x: number;
  y: number;
}

/**
 * A step vector in MOS coordinates: so many of the scale's large steps and so
 * many of its small ones. In a scale whose steps are all one size the two are
 * still told apart (as Xentonal's steps x and y), though they sound alike.
 */
export interface StepVec {
  large: number;
  small: number;
}

/**
 * A layout given by hand: two key vectors, and the step vector each plays,
 * before any rotation. The key vectors must not be on one line, or only that
 * line of keys would sound. The step vectors may be anything, on one line or
 * none: the keys then play a smaller lattice than the tuning's, or a finer
 * one where the key vectors span more than one key (a chromatic semitone on
 * (0, 2) in 12-EDO puts the quarter tones of 24-EDO between).
 */
export interface CustomLayout {
  keys: [KeyVec, KeyVec];
  steps: [StepVec, StepVec];
}

/** Xentonal's step coordinates of a step vector: step x is the large one, or either where they are equal. */
function stepsXY(mos: Mos, v: StepVec): { x: number; y: number } {
  return mos.sigma >= 0 ? { x: v.large, y: v.small } : { x: v.small, y: v.large };
}

function stepVecOf(mos: Mos, s: { x: number; y: number }): StepVec {
  return mos.sigma >= 0 ? { large: s.x, small: s.y } : { large: s.y, small: s.x };
}

export interface Layout {
  id: LayoutId;
  name: string;
}

/**
 * The layouts. Bosanquet and Wicki-Hayden are worked out from the scale's own
 * steps (see `layoutKeys`), so they follow the tuning and depth: a 5L 2s puts
 * its whole tones east and a 7L 5s its larger semitones. The Harmonic Table is
 * a fixed pattern of thirds and fifths, offered only where those are what
 * they say (`harmonicTableAvailable`). Custom is two intervals of your own.
 */
export const LAYOUTS: Record<LayoutId, Layout> = {
  bosanquet: { id: "bosanquet", name: "Bosanquet" },
  "wicki-hayden": { id: "wicki-hayden", name: "Wicki-Hayden" },
  "harmonic-table": { id: "harmonic-table", name: "Harmonic Table" },
  custom: { id: "custom", name: "Custom" },
};

/**
 * Grid directions. +x is east and (1, −1) up-right; (0, −1) is up-left and
 * (0, 1) down-right, so the three directions through a hexagon's edges are
 * (1, 0), (0, 1) and (1, −1).
 */
const EAST: XtKey = { x: 1, y: 0 };
const DOWN_RIGHT: XtKey = { x: 0, y: 1 };
const UP_RIGHT: XtKey = { x: 1, y: -1 };

/**
 * The Harmonic Table in periods and generators, as on a meantone octave: a
 * major third east (four fifths less two octaves) and a fifth up-right, so the
 * third direction is their difference, a minor third, and every upward
 * triangle of keys is a major triad and every downward one minor.
 */
const HARMONIC_TABLE = { east: { p: -2, g: 4 }, upRight: { p: 0, g: 1 } };

/**
 * A custom layout before one is set: a large step east and a small one
 * down-right. Choosing Custom starts from the layout on the keys instead
 * (`layoutAsCustom`), so this is seldom seen.
 */
export const DEFAULT_CUSTOM_LAYOUT: CustomLayout = {
  keys: [{ x: 1, y: 0 }, { x: 0, y: 1 }],
  steps: [{ large: 1, small: 0 }, { large: 0, small: 1 }],
};

/** The largest |entry| a custom key or step vector may have: the board's bound on key vectors. */
export const CUSTOM_LIMIT = 64;

/**
 * Whether the Harmonic Table is offered: its thirds and fifths are major thirds
 * and fifths only on an octave, with a generator from 4\7 up to (not
 * including) 3\5 — the meantone range, where four fifths less two octaves is a
 * third.
 */
export function harmonicTableAvailable(t: Tuning): boolean {
  if (tuningError(t) !== null || !isOctave(t.period)) return false;
  const f = fifthCents(t);
  return f >= FIFTH_MIN && f < FIFTH_MAX;
}

/**
 * A custom layout given as intervals, (p, g), for the east and up-right keys:
 * how presets held them before custom layouts were key and step vectors. Put
 * in the steps of the tuning's scale, or null if it has none to put them in.
 */
export function customFromIntervals(t: Tuning, east: PG, upRight: PG): CustomLayout | null {
  const mos = scaleOf(t);
  const s1 = mos?.toSteps(new XtInterval(east.p, east.g));
  const s2 = mos?.toSteps(new XtInterval(upRight.p, upRight.g));
  if (!mos || !s1 || !s2) return null;
  return { keys: [{ ...EAST }, { ...UP_RIGHT }], steps: [stepVecOf(mos, s1), stepVecOf(mos, s2)] };
}

/** A pitch generator's custom layout, or the default one. */
export function customLayoutOf(g: Pick<PitchGenerator, "customLayout">): CustomLayout {
  return g.customLayout ?? DEFAULT_CUSTOM_LAYOUT;
}

/** Why a custom layout can't be used, or null if it can. */
export function customLayoutError(c: CustomLayout): string | null {
  const [k1, k2] = c.keys, [v1, v2] = c.steps;
  const all = [k1.x, k1.y, k2.x, k2.y, v1.large, v1.small, v2.large, v2.small];
  if (!all.every((v) => Number.isInteger(v) && Math.abs(v) <= CUSTOM_LIMIT)) {
    return `Each key and step vector is whole numbers from −${CUSTOM_LIMIT} to ${CUSTOM_LIMIT}.`;
  }
  if (k1.x * k2.y - k1.y * k2.x === 0) {
    return "The two key vectors point along one line of keys, so only that line would sound. Pick two that are not in line.";
  }
  return null;
}

/**
 * Wicki-Hayden's other key: the less common step goes on (k, −1), with k the
 * whole number nearest ½ − more/less, which keeps the step's neighbours
 * close in pitch to it. Where that is a tie (only when the less common step
 * comes once a period) k = −more, which puts the period up-left.
 */
export function wickiOffset(more: number, less: number): number {
  if (less === 0) return 0; // depth 0: one step only, and nothing to balance
  if (less === 1) return -more;
  return Math.round(0.5 - more / less);
}

/**
 * The two keys a layout pins and what each plays, in the scale's own steps,
 * before rotation. Null for an unusable custom layout, or one that can't be
 * put in this scale's steps.
 */
function layoutKeys(
  g: Pick<PitchGenerator, "layout" | "customLayout">,
  mos: Mos,
): { keys: [XtKey, XtKey]; steps: [{ x: number; y: number }, { x: number; y: number }] } | null {
  const c = mos.m.m10, d = mos.m.m11; // how many of step x, and of step y, in a period
  // The more common step; the larger where there are as many of each.
  const xMore = c > d || (c === d && mos.sigma >= 0);
  const more = xMore ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const less = xMore ? { x: 0, y: 1 } : { x: 1, y: 0 };
  const [nMore, nLess] = xMore ? [c, d] : [d, c];
  switch (g.layout) {
    case "bosanquet":
      return { keys: [EAST, DOWN_RIGHT], steps: [more, less] };
    case "wicki-hayden":
      return { keys: [EAST, { x: wickiOffset(nMore, nLess), y: -1 }], steps: [more, less] };
    case "harmonic-table": {
      const v = HARMONIC_TABLE;
      const s1 = mos.toSteps(new XtInterval(v.east.p, v.east.g));
      const s2 = mos.toSteps(new XtInterval(v.upRight.p, v.upRight.g));
      return s1 && s2 ? { keys: [EAST, UP_RIGHT], steps: [s1, s2] } : null;
    }
    case "custom": {
      const c = customLayoutOf(g);
      if (customLayoutError(c) !== null) return null;
      return { keys: [c.keys[0], c.keys[1]], steps: [stepsXY(mos, c.steps[0]), stepsXY(mos, c.steps[1])] };
    }
  }
}

/**
 * How finely a layout's keys divide the tuning's pitches: 1 where every key
 * plays a whole pitch, as every layout does but a custom one whose key vectors
 * span more than one key, which puts pitches between (Xentonal's den).
 */
export function layoutDen(g: Pick<PitchGenerator, "layout" | "rotation" | "tuning" | "customLayout">): number {
  return xtGeometry({ ...g, anchorPitch: REFERENCE, anchorKey: [0, 0] })?.layout.den ?? 1;
}

/** n/den in lowest terms: "1", "1/2", "−3/4". */
function fraction(n: number, den: number): string {
  const g = gcdOf(Math.abs(n), den);
  return den / g === 1 ? `${n / g}` : `${n / g}/${den / g}`;
}

function gcdOf(a: number, b: number): number {
  return b === 0 ? a : gcdOf(b, a % b);
}

/**
 * The interval one step across the keys makes, in words, in whatever scale the
 * tuning has. Named as the diatonic, it gets meantonal's names ("whole tone",
 * "perfect fifth down"); otherwise, the steps of the scale played ("2L 1s",
 * "1 step" where they are all one size, "period"), and the width in cents. A
 * layout that puts pitches between the tuning's says them in fractions of a
 * step ("1/2s").
 */
export function stepName(g: PitchGenerator, dx: number, dy: number): string {
  const geo = xtGeometry({ ...g, anchorPitch: REFERENCE, anchorKey: [0, 0] });
  const den = geo?.layout.den ?? 1;
  if (den === 1 && hasDiatonicLetters(g.tuning)) return stepIntervalName(layoutMatrix(g), dx, dy);
  const u = geo?.layout.pitch({ x: dx, y: dy });
  if (!geo || !u) return "—";
  // A whole interval of a finer layout still has its diatonic name.
  if (hasDiatonicLetters(g.tuning) && u.p % den === 0 && u.g % den === 0) {
    const p = u.p / den, q = u.g / den;
    return stepIntervalName(new Map2D(5 * p + 3 * q, 0, 2 * p + q, 0), 1, 0);
  }
  // u is a numerator over den: the interval itself is i/den.
  let i = new XtInterval(u.p, u.g);
  let cents = i.cents(geo.tuning) / den;
  const down = cents < 0;
  if (down) {
    i = new XtInterval(-u.p + 0, -u.g + 0);
    cents = -cents;
  }
  const s = geo.mos.toSteps(i);
  const width = `${cents.toFixed(1)}¢`;
  if (s === null) return width;
  const n = (k: number) => fraction(k, den);
  let words: string;
  if (i.p === den && i.g === 0) words = "period";
  else if (geo.mos.sigma === 0) words = `${n(s.x + s.y)} step${s.x + s.y === den ? "" : "s"}`;
  else {
    const [large, small] = geo.mos.sigma > 0 ? [s.x, s.y] : [s.y, s.x];
    const terms = [[large, "L"], [small, "s"]].filter(([k]) => k !== 0) as [number, string][];
    words = terms.length === 0 ? "unison"
      : terms.map(([k, u], j) => (j === 0 ? `${k < 0 ? "−" : ""}${n(Math.abs(k))}${u}` : `${k < 0 ? "−" : "+"} ${n(Math.abs(k))}${u}`)).join(" ");
  }
  return `${words}${down ? " down" : ""} · ${width}`;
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

/** A key turned about the origin; the board turns about the anchor key, which Xentonal's layout does by itself. */
function rotateKey(k: XtKey, turns: number): XtKey {
  const [x, y] = rotateStep(k.x, k.y, turns);
  return { x, y };
}

/**
 * The (w, h) matrix a pitch generator maps keys with, for meantonal, which
 * spells: the interval one key east plays, and one key down-right, as whole
 * tones and diatonic semitones. Worked out from the Xentonal geometry, so the
 * two always agree. A (p, g) interval is (5p + 3g, 2p + g) in (w, h): exactly,
 * both ways, so every key has one spelling.
 *
 * Needs a usable tuning; for one that isn't, the default tuning stands in, so
 * the names and the colours drawn from them still have something to show. And
 * needs keys that play whole pitches (Xentonal's den of 1), as every layout
 * does but a custom one whose key vectors span more than one key: meantonal
 * has no quarter tones. `layoutDen` says which.
 */
export function layoutMatrix(g: Pick<PitchGenerator, "layout" | "rotation" | "tuning" | "customLayout">): Map2D {
  const geo = xtGeometry({ ...g, anchorPitch: REFERENCE, anchorKey: [0, 0] })
    ?? xtGeometry({ ...g, tuning: DEFAULT_TUNING, anchorPitch: REFERENCE, anchorKey: [0, 0] });
  if (geo === null) return new Map2D(1, 0, 0, 1);
  const at = (x: number, y: number) => {
    const u = geo.layout.pitch({ x, y })!; // whole pitches: see above
    return { w: 5 * u.p + 3 * u.g, h: 2 * u.p + u.g };
  };
  const e = at(1, 0), dr = at(0, 1);
  return new Map2D(e.w, dr.w, e.h, dr.h);
}

/**
 * A layout, unrotated, as a custom layout would give it: its two key vectors
 * and the step vectors they play. What choosing Custom starts from, so it
 * changes nothing audible.
 */
export function layoutAsCustom(g: PitchGenerator): CustomLayout | null {
  const geo = xtGeometry({ ...g, rotation: 0, anchorPitch: REFERENCE, anchorKey: [0, 0] });
  if (geo === null) return null;
  const { keys: k, steps: v } = geo.layout;
  return {
    keys: [{ x: k.m00, y: k.m10 }, { x: k.m01, y: k.m11 }],
    steps: [stepVecOf(geo.mos, { x: v.m00, y: v.m10 }), stepVecOf(geo.mos, { x: v.m01, y: v.m11 })],
  };
}

/** The board's centre key — the natural place to pin an anchor note. */
export const CENTRE_KEY: readonly [number, number] = [3, 3];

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

const SUPERSCRIPT = "⁰¹²³⁴⁵⁶⁷⁸⁹";

/**
 * Sharps or flats: ♯, ♯♯, ♯♯♯, then ♯⁴, ♯⁵ … The count is a superscript so a
 * name stays readable, and readable back: "F♯⁴17" is F quadruple-sharp 17.
 */
function glyphs(n: number): string {
  if (n === 0) return "";
  const g = n > 0 ? "♯" : "♭";
  const count = Math.abs(n);
  return count <= 3 ? g.repeat(count) : g + [...String(count)].map((d) => SUPERSCRIPT[Number(d)]).join("");
}

/** Row label for an accidental: ♭♭, ♭, ♮, ♯, ♯♯, ♯⁴ … */
export function accidentalLabel(n: number): string {
  return n === 0 ? "♮" : glyphs(n);
}

/** Display name of a pitch, e.g. "C♯5". */
export function noteName(p: Pitch): string {
  return `${p.letter}${glyphs(p.accidental)}${p.octave}`;
}

// --- Tuning -----------------------------------------------------------------

/**
 * The period: the interval the scale repeats at. The octave, a whole-number
 * ratio wider than it (3/1 is the tritave), or an equal part of the octave.
 */
export type Period =
  | { kind: "ratio"; ratio: number } // ratio:1, from 2 (the octave) to 8
  | { kind: "division"; parts: number }; // 1\parts of the octave, from 2 to 10

/**
 * The generator: the interval that, stacked, makes the scale. Either exactly
 * `steps` of `edo` equal parts of the period (31-EDO's fifth is 18\31), or a
 * width in cents. Anywhere strictly between 0 and the period: g and the period
 * less g give the same scale (Xentonal turns the one into the other), so the
 * ruler offers both halves.
 */
export type Generator =
  | { kind: "edo"; steps: number; edo: number }
  | { kind: "cents"; cents: number };

/**
 * A tuning and the scale it is heard through: a period, a generator, and a
 * depth, which is how far down Xentonal's descent the scale is taken (each step
 * down splits the larger step, so the scale grows: 2, 3, 5, 7, 12 notes … for a
 * fifth). The diatonic is depth 4. Past where the scale becomes equal-stepped
 * there is nothing further, so a depth beyond that plays as that last one (see
 * `effectiveDepth`) and is kept, so a generator moved back finds it again.
 */
export interface Tuning {
  period: Period;
  generator: Generator;
  depth: number;
  /**
   * The depth of the scale the notes are named in, if not the automatic one
   * (see `namesDepth`). Kept as asked, like `depth`, and clamped where it is used.
   */
  nameDepth?: number;
}

export const OCTAVE: Period = { kind: "ratio", ratio: 2 };

/** The deepest Xentonal goes, and so the deepest a tuning may ask for. */
export { MAX_DEPTH };

/** The periods offered: the octave, equal parts of it, then wider ratios. */
export const PERIODS: readonly Period[] = [
  OCTAVE,
  ...[2, 3, 4, 5, 6, 7, 8, 9, 10].map((parts) => ({ kind: "division" as const, parts })),
  ...[3, 4, 5, 6, 7, 8].map((ratio) => ({ kind: "ratio" as const, ratio })),
];

/** The depth at which a fifth gives the diatonic, 5L 2s. */
export const DIATONIC_DEPTH = 4;

export function isOctave(p: Period): boolean {
  return p.kind === "ratio" && p.ratio === 2;
}

export function samePeriod(a: Period, b: Period): boolean {
  return a.kind === b.kind && (a.kind === "ratio" ? a.ratio === (b as typeof a).ratio : a.parts === (b as typeof a).parts);
}

/** A period's width in cents. */
export function periodCents(p: Period): number {
  return p.kind === "ratio" ? 1200 * Math.log2(p.ratio) : 1200 / p.parts;
}

/** A short name for a period: "2/1", "1\3 of 2/1", "3/1". */
export function periodName(p: Period): string {
  return p.kind === "ratio" ? `${p.ratio}/1` : `1\\${p.parts} of 2/1`;
}

/** Steps of `edo` in its best fifth. The rounding here is the whole algorithm. */
function fifthStepsOf(edo: number): number {
  return Math.round(Math.log2(1.5) * edo);
}

/** An EDO of the octave, with its best fifth as generator, at the diatonic depth. */
export function edoTuning(edo: number): Tuning {
  return { period: OCTAVE, generator: { kind: "edo", steps: fifthStepsOf(edo), edo }, depth: DIATONIC_DEPTH };
}

/** A fifth of the octave in cents, at the diatonic depth. */
export function fifthTuning(cents: number): Tuning {
  return { period: OCTAVE, generator: { kind: "cents", cents }, depth: DIATONIC_DEPTH };
}

export const DEFAULT_TUNING: Tuning = edoTuning(31);

/** The generator as given, in cents (not turned into its larger half). */
export function generatorCents(t: Tuning): number {
  const p = periodCents(t.period);
  return t.generator.kind === "edo" ? (t.generator.steps * p) / t.generator.edo : t.generator.cents;
}

/**
 * The generator as Xentonal uses it, the larger of g and the period less g,
 * scaled to an octave: the fifth, for a meantone tuning. What the colours that
 * are worked out from a tuning go by.
 */
export function fifthCents(t: Tuning): number {
  const p = periodCents(t.period);
  const g = generatorCents(t);
  return (Math.max(g, p - g) * 1200) / p;
}

/** EDOs whose best fifth is diatonic: 4\7 of the octave up to, not including, 3\5. */
export const FIFTH_MIN = 4800 / 7; // 685.714…
export const FIFTH_MAX = 720;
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
 * Every pitch here is a stack of generators and periods, so an EDO whose fifth
 * shares a factor with its size only ever lands on a fraction of its steps:
 * 24-EDO's fifth is 14 steps, which is 12-EDO's 7 doubled, so its quarter tones
 * are unreachable and it plays as 12-EDO.
 */
export function effectiveEdo(edo: number): number {
  return edo / gcd(fifthStepsOf(edo), edo);
}

/**
 * The EDO buttons: octave EDOs with a diatonic fifth that reaches all their
 * steps. The rest still load and sound — a stored preset in 24-EDO keeps
 * working, as 12 — they are just not offered.
 */
export const SELECTABLE_EDOS: readonly number[] = VALID_EDOS.filter(
  (edo) => effectiveEdo(edo) === edo,
);

/** The largest EDO a generator may be given in: the board's own limit (xtmap.h). */
export const EDO_LIMIT = 10000;

/**
 * A stored tuning in the current shape. Presets from before periods and depths
 * held `{ kind: "edo", edo }` or `{ kind: "fifth", cents }`, which are a fifth
 * of the octave at the diatonic depth. Anything unreadable is the default.
 * Fields are only coerced here; `tuningError` judges them.
 */
export function normaliseTuning(raw: any): Tuning {
  if (!raw || typeof raw !== "object") return DEFAULT_TUNING;
  if (raw.kind === "edo" && Number.isFinite(raw.edo)) return edoTuning(Number(raw.edo));
  if (raw.kind === "fifth" && Number.isFinite(raw.cents)) return fifthTuning(Number(raw.cents));
  const per = raw.period;
  const period: Period | null =
    per?.kind === "ratio" && Number.isFinite(per.ratio) ? { kind: "ratio", ratio: Number(per.ratio) }
    : per?.kind === "division" && Number.isFinite(per.parts) ? { kind: "division", parts: Number(per.parts) }
    : null;
  const gen = raw.generator;
  const generator: Generator | null =
    gen?.kind === "edo" && Number.isFinite(gen.steps) && Number.isFinite(gen.edo)
      ? { kind: "edo", steps: Number(gen.steps), edo: Number(gen.edo) }
    : gen?.kind === "cents" && Number.isFinite(gen.cents) ? { kind: "cents", cents: Number(gen.cents) }
    : null;
  if (period === null || generator === null) return DEFAULT_TUNING;
  const depth = Number.isFinite(raw.depth) ? Number(raw.depth) : DIATONIC_DEPTH;
  const out: Tuning = { period, generator, depth };
  if (Number.isFinite(raw.nameDepth)) out.nameDepth = Number(raw.nameDepth);
  return out;
}

/**
 * Why this tuning cannot be used at all, or null if it can.
 *
 * Checked before anything is built from it, so a half-typed number in an input
 * field surfaces as a message rather than an exception inside a `$derived`.
 */
export function tuningError(t: Tuning): string | null {
  const per = t.period;
  if (per.kind === "ratio" ? !(Number.isInteger(per.ratio) && per.ratio >= 2 && per.ratio <= 8)
                           : !(Number.isInteger(per.parts) && per.parts >= 2 && per.parts <= 10)) {
    return "The period must be 2/1 to 8/1, or 1\\2 to 1\\10 of the octave.";
  }
  const g = t.generator;
  if (g.kind === "edo") {
    if (!Number.isInteger(g.edo) || g.edo < 2 || g.edo > EDO_LIMIT) {
      return `An EDO must be a whole number from 2 to ${EDO_LIMIT}.`;
    }
    if (!Number.isInteger(g.steps) || g.steps <= 0 || g.steps >= g.edo) {
      return `The generator must be a whole number of steps between 0 and ${g.edo}.`;
    }
  } else {
    const p = periodCents(per);
    if (!Number.isFinite(g.cents)) return "Enter a generator in cents.";
    if (!(g.cents > 0 && g.cents < p)) return `The generator must be between 0 and ${p.toFixed(3)}¢, the period.`;
  }
  if (!Number.isInteger(t.depth) || t.depth < 0 || t.depth > MAX_DEPTH) {
    return `The depth must be a whole number from 0 to ${MAX_DEPTH}.`;
  }
  if (t.nameDepth !== undefined && !(Number.isInteger(t.nameDepth) && t.nameDepth >= 0 && t.nameDepth <= MAX_DEPTH)) {
    return `The naming depth must be a whole number from 0 to ${MAX_DEPTH}.`;
  }
  if (xtTuningOf(t) === null) return "Xentonal can't make a tuning of this generator.";
  return null;
}

/**
 * The EDO of the octave a tuning plays as, and its generator in steps of it,
 * or null if it is not one. A generator in cents within half a millicent of an
 * offered EDO's fifth counts as that EDO — the tuning row lights the same
 * button for it. An EDO whose generator cannot reach all its steps plays as
 * the smaller one it does reach (24 as 12).
 */
export function edoOfTuning(t: Tuning): { edo: number; steps: number } | null {
  if (tuningError(t) !== null || !isOctave(t.period)) return null;
  const g = t.generator;
  if (g.kind === "edo") {
    const d = gcd(g.steps, g.edo);
    const edo = g.edo / d, steps = g.steps / d;
    return { edo, steps: Math.max(steps, edo - steps) };
  }
  const f = fifthCents(t);
  const edo = SELECTABLE_EDOS.find((e) => Math.abs((fifthStepsOf(e) * 1200) / e - f) < 0.0005);
  return edo === undefined ? null : { edo, steps: fifthStepsOf(edo) };
}

/** The EDO of the octave a tuning plays as, or null. See `edoOfTuning`. */
export function edoOf(t: Tuning): number | null {
  return edoOfTuning(t)?.edo ?? null;
}

/** Whether a scale is the diatonic: 5L 2s, or seven equal notes, where its two step sizes meet. */
function isDiatonic(mos: Mos | null): boolean {
  if (mos?.notes !== 7) return false;
  const s = mos.signature;
  return s === null || (s.large === 5 && s.small === 2);
}

/**
 * Whether the notes are named as the diatonic's: F G A B C D E with octave
 * numbers, as everywhere else in music, and intervals with their usual names.
 * True when the scale that names the notes (`namesScaleOf`) is the diatonic on
 * the octave, whichever scale is played: a pentatonic or a 12-note chromatic
 * is spelled in the diatonic's letters, sharps and flats. Any other naming
 * scale, 2L 5s included, is lettered A, B, C … from the reference (see
 * `pitchName`).
 */
export function hasDiatonicLetters(t: Tuning): boolean {
  return isOctave(t.period) && isDiatonic(namesScaleOf(t));
}

/** Whether the scale played, not the one naming it, is the diatonic on the octave. */
export function playsDiatonic(t: Tuning): boolean {
  return isOctave(t.period) && isDiatonic(scaleOf(t));
}

/**
 * "5L 2s", or "12 notes, equal" where the steps are all one size. Depth 0, the
 * period alone, is "1 note" (Xentonal's 1L 0s).
 */
export function scaleSignature(mos: Mos): string {
  if (mos.notes === 1) return "1 note";
  const s = mos.signature;
  return s ? `${s.large}L ${s.small}s` : `${mos.notes} notes, equal`;
}

export function tuningLabel(t: Tuning): string {
  const parts: string[] = [];
  if (!isOctave(t.period)) parts.push(`period ${periodName(t.period)}`);
  const g = t.generator;
  const cents = `${generatorCents(t).toFixed(3)}¢`;
  if (g.kind === "edo" && isOctave(t.period) && g.steps === fifthStepsOf(g.edo)) {
    parts.push(`${g.edo}-EDO · fifth ${cents}`);
  } else {
    parts.push(g.kind === "edo" ? `generator ${g.steps}\\${g.edo} (${cents})` : `generator ${cents}`);
  }
  const mos = scaleOf(t);
  if (mos && !(isOctave(t.period) && mos.notes === 7 && mos.depth === DIATONIC_DEPTH)) parts.push(scaleSignature(mos));
  return parts.join(" · ");
}

// --- Xentonal --------------------------------------------------------------
//
// Xentonal writes a pitch as (p, g): p periods plus g generators above its
// reference, which is F (the start of the chain of fifths) in octave 4. A
// meantonal pitch converts by its (w, h) offset from F4: a whole tone is two
// generators up and a period down, and a diatonic semitone three periods up and
// five generators down. In a meantone tuning those are octaves and fifths; in
// any other they are the same moves along the chain, so a layout written as
// whole tones and semitones still lays out every pitch of any tuning.

/** Xentonal's reference pitch, F4 in the diatonic. */
const REFERENCE: PG = { p: 0, g: 0 };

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

/** Xentonal's tuning, unchecked: the period, and the generator exactly or in cents. */
function xtTuningOf(t: Tuning): XtTuning | null {
  const p = periodCents(t.period);
  const g = t.generator;
  try {
    return g.kind === "edo" ? XtTuning.fromEdo(g.steps, g.edo, p) : XtTuning.fromCents(p, g.cents);
  } catch {
    return null; // a non-integer or non-finite field: tuningError says which
  }
}

/** The tuning as Xentonal has it, or null for one `tuningError` rejects. */
export function xtTuning(t: Tuning): XtTuning | null {
  return tuningError(t) === null ? xtTuningOf(t) : null;
}

/**
 * The depth the scale is actually taken at: the one asked for, or where the
 * descent stops if that comes first (the scale is then equal-stepped, and goes
 * no further).
 */
export function effectiveDepth(t: Tuning): number | null {
  const xt = xtTuning(t);
  if (xt === null) return null;
  return Math.min(t.depth, Mos.haltDepth(xt) ?? MAX_DEPTH);
}

/** The deepest the scale goes: where the descent stops, or Xentonal's limit. */
export function deepestDepth(t: Tuning): number | null {
  const xt = xtTuning(t);
  return xt === null ? null : (Mos.haltDepth(xt) ?? MAX_DEPTH);
}

/** The scale a tuning is heard through, at its effective depth. */
export function scaleOf(t: Tuning): Mos | null {
  const xt = xtTuning(t);
  const depth = effectiveDepth(t);
  return xt === null || depth === null ? null : Mos.fromTuning(xt, depth);
}

/**
 * The depth at which a tuning's scale is the diatonic on the octave, if it
 * ever is: 4 for any fifth from 7-EDO's to 720¢ exclusive (and the fourths
 * that make the same chain). Null otherwise.
 */
export function diatonicDepth(t: Tuning): number | null {
  const xt = xtTuning(t);
  const deepest = deepestDepth(t);
  if (xt === null || deepest === null || !isOctave(t.period)) return null;
  for (let d = 0; d <= deepest; d++) {
    const mos = Mos.fromTuning(xt, d);
    if (mos === null || mos.notes > 7) return null;
    if (isDiatonic(mos)) return d;
  }
  return null;
}

/**
 * The depth notes are named at when none is asked for: the diatonic's, if the
 * tuning has one, so its other scales are spelled as everyone spells them
 * (C D E G A, C C♯ D … B); otherwise the scale played.
 */
export function autoNamesDepth(t: Tuning): number | null {
  return diatonicDepth(t) ?? effectiveDepth(t);
}

/**
 * The depth of the scale that names the notes: the one asked for
 * (`Tuning.nameDepth`), kept within where the descent goes, or else
 * `autoNamesDepth`. It may be shallower or deeper than the scale played, to
 * read a scale in its parent's or a child's letters. It changes names only:
 * colours are always counted in the scale played.
 */
export function namesDepth(t: Tuning): number | null {
  const deepest = deepestDepth(t);
  if (deepest === null) return null;
  if (t.nameDepth !== undefined) return Math.min(Math.max(t.nameDepth, 0), deepest);
  return autoNamesDepth(t);
}

const namesCache = new Map<string, Mos | null>();

/** The scale that names a tuning's notes, at `namesDepth`. */
export function namesScaleOf(t: Tuning): Mos | null {
  const id = JSON.stringify(t);
  const hit = namesCache.get(id);
  if (hit !== undefined) return hit;
  const xt = xtTuning(t);
  const depth = namesDepth(t);
  const out = xt === null || depth === null ? null : Mos.fromTuning(xt, depth);
  if (namesCache.size > 64) namesCache.clear();
  namesCache.set(id, out);
  return out;
}

/**
 * The tuning with notes named at `depth`: stored as automatic (no
 * `nameDepth`) where that is what automatic gives, so it goes on following
 * the scale, or the diatonic, from there.
 */
export function withNamesDepth(t: Tuning, depth: number): Tuning {
  const { nameDepth: _, ...rest } = t;
  return depth === autoNamesDepth(t) ? rest : { ...rest, nameDepth: depth };
}

// --- Names ------------------------------------------------------------------
//
// A note is named by a scale, through Xentonal (`Mos.name`): a letter, the
// number of chromas it is raised or lowered by, and which period it is in.
// The naming scale is the diatonic wherever the tuning has one, whatever the
// depth played, and otherwise the scale played; either can be changed to any
// other depth of the same tuning (`namesDepth`).
//
//  - The diatonic (5L 2s on the octave) is named as everyone names it: letters
//    F G A B C D E, sharps and flats, and octave numbers that change at C. The
//    reference is F4, so these are exactly scientific pitch notation.
//  - Any other scale is lettered A, B, C … upward from the reference, which is
//    A4, with the number counting periods: A4 … then A5 a period up. Past Z the
//    letters go on as AA, AB …
//
// A chroma raises a note a sharp, whatever size that is in the scale; the
// accidental rows of the colour scheme are counted in the same chromas.

/** The diatonic's letters, from the reference up. */
export const DIATONIC_LETTERS = ["F", "G", "A", "B", "C", "D", "E"] as const;

/** The register the reference is in. */
const REFERENCE_REGISTER = 4;

/** A plain letter for a letter index: 0 → A, 25 → Z, 26 → AA. */
function plainLetter(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function plainIndex(s: string): number {
  let n = 0;
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/**
 * The name of letter `i` (counted from the reference's) of the naming scale.
 * For a letter of the scale played, which is what colours count, see `scaleLetterName`.
 */
export function letterName(t: Tuning, i: number): string {
  return hasDiatonicLetters(t) ? DIATONIC_LETTERS[((i % 7) + 7) % 7] : plainLetter(i);
}

/**
 * Letter `i` of the scale played, named in the naming scale, without a
 * register: the pentatonic's letters are F G A C D when it is named as the diatonic.
 */
export function scaleLetterName(t: Tuning, i: number): string {
  const u = scaleOf(t)?.natural(i);
  return (u && pitchName(t, u, { register: false })) ?? letterName(t, i);
}

/**
 * The letters of the scale played, in scale order, for showing in a row: from
 * C where they are named as the diatonic (as a piano reads, C D E F G A B, or
 * C D F G A in the pentatonic), else from the reference's letter.
 */
export function scaleLetterOrder(t: Tuning, max = Infinity): number[] {
  const mos = scaleOf(t);
  const n = Math.min(mos?.notes ?? 7, max);
  let from = 0;
  if (mos && hasDiatonicLetters(t)) {
    // The first letter in the octave above the reference's: C5 and up.
    const up = Array.from({ length: n }, (_, i) => mos.natural(i))
      .findIndex((u) => u !== null && pitchName(t, u)?.endsWith(String(REFERENCE_REGISTER + 1)));
    if (up > 0) from = up;
  }
  return Array.from({ length: n }, (_, k) => (k + from) % n);
}

/** A few pitches by their diatonic names, as (p, g) from the reference F4. */
export const C4_PITCH: PG = { p: -1, g: 1 };
export const D4_PITCH: PG = { p: -2, g: 3 };
export const A4_PITCH: PG = { p: -2, g: 4 };

/**
 * The name of a pitch, (p, g) over `den`, in a tuning's naming scale: "C♯4", or
 * "D♭3" in another scale. A pitch between letters (a fraction of a small step
 * above one, possible only with `den` > 1) gets "+n/den" after the letter.
 * `register: false` leaves the number off. Null for an unusable tuning.
 */
export function pitchName(t: Tuning, u: PG, opts: { den?: number; register?: boolean } = {}): string | null {
  const mos = namesScaleOf(t);
  const den = opts.den ?? 1;
  const nm = mos?.name(u, den);
  if (!mos || !nm) return null;
  const diatonic = hasDiatonicLetters(t);
  const letter = diatonic ? DIATONIC_LETTERS[nm.letter] : plainLetter(nm.letter);
  const between = nm.fraction === 0 ? "" : `+${nm.fraction}/${den}`;
  // Chromas are counted over den as well: a custom layout whose keys fall
  // between the scale's pitches raises some by a part of one (D½♯4).
  const chroma = nm.chroma % den === 0 ? glyphs(nm.chroma / den) : partGlyphs(nm.chroma, den);
  if (opts.register === false) return `${letter}${between}${chroma}`;
  const register = REFERENCE_REGISTER + nm.period + (diatonic && nm.letter >= 4 ? 1 : 0);
  return `${letter}${between}${chroma}${register}`;
}

const VULGAR: Record<string, string> = {
  "1/2": "½", "1/3": "⅓", "2/3": "⅔", "1/4": "¼", "3/4": "¾",
  "1/5": "⅕", "2/5": "⅖", "3/5": "⅗", "4/5": "⅘", "1/6": "⅙", "5/6": "⅚", "1/8": "⅛", "3/8": "⅜", "5/8": "⅝", "7/8": "⅞",
};

/** A part of a chroma, n/den of one: ½♯, 1¼♭, 2/7♯. */
function partGlyphs(n: number, den: number): string {
  const sign = n < 0 ? "♭" : "♯";
  const whole = Math.floor(Math.abs(n) / den), rest = Math.abs(n) % den;
  const g = gcdOf(rest, den);
  const part = `${rest / g}/${den / g}`;
  return `${whole > 0 ? whole : ""}${VULGAR[part] ?? part}${sign}`;
}

const ACCIDENTALS = /([♯♭])([⁰¹²³⁴⁵⁶⁷⁸⁹]+)|𝄪|𝄫|♯|♭|#|b|x/gu;

/**
 * The pitch a name stands for in a tuning's naming scale, as (p, g) from the
 * reference; the inverse of `pitchName`. Takes # and b for ♯ and ♭, x for a
 * double sharp, and ♯⁴ for four. Null if it is not a note of the scale.
 */
export function pitchOfName(t: Tuning, name: string): XtPitch | null {
  const mos = namesScaleOf(t);
  const m = /^([A-Za-z][A-Z]*)(.*?)(-?\d{1,3})$/u.exec(name.trim());
  if (!mos || !m) return null;
  const letters = m[1][0].toUpperCase() + m[1].slice(1);
  const diatonic = hasDiatonicLetters(t);
  const letter = diatonic ? (DIATONIC_LETTERS as readonly string[]).indexOf(letters) : plainIndex(letters);
  if (letter < 0 || letter >= mos.notes) return null;

  let chroma = 0;
  const rest = m[2].replace(ACCIDENTALS, (tok, glyph?: string, count?: string) => {
    if (glyph) chroma += (glyph === "♯" ? 1 : -1) * Number([...count!].map((d) => SUPERSCRIPT.indexOf(d)).join(""));
    else chroma += tok === "𝄪" || tok === "x" ? 2 : tok === "𝄫" ? -2 : tok === "♯" || tok === "#" ? 1 : -1;
    return "";
  });
  if (rest !== "") return null;

  const register = Number(m[3]);
  const period = register - REFERENCE_REGISTER - (diatonic && letter >= 4 ? 1 : 0);
  const u = mos.pitchOf({ letter, period, fraction: 0, chroma }, 1);
  return u === null ? null : new XtPitch(u.p, u.g);
}

/** A pitch's name in a tuning's naming scale, or `fallback` for an unusable tuning. */
export function nameOf(t: Tuning, u: PG, fallback: string): string {
  return pitchName(t, u) ?? fallback;
}

/**
 * MIDI cents of Xentonal's reference, F4, with every C on a 12-TET C. C4 is a
 * generator up and a period down from F4, so F4 sits that far above 6000¢:
 * a fourth in a meantone tuning. Doubles, for display; what the board is sent
 * is rounded to a float32 by `referenceCents`.
 */
function referenceUnshifted(t: XtTuning): number {
  return 6000 + t.period - t.generator;
}

/** Where a pitch falls in MIDI note numbers with every C on a 12-TET C. */
function midiFloatUnshifted(t: Tuning, p: Pitch): number {
  const xt = xtTuning(t);
  if (xt === null) return NaN;
  return (referenceUnshifted(xt) + xtPitch(p).cents(xt)) / 100;
}

// --- Concert pitch ----------------------------------------------------------

/**
 * Concert pitch: one note, and the frequency it sounds at.
 *
 * A tuning says how wide every interval is; this says where the whole thing
 * sits. "A4 = 440 Hz" and "C4 = 261.63 Hz" are the same statement in 12-TET
 * and different ones in every other tuning, which is why it has to be said
 * with a note. The note is kept as a pitch, (p, g) from the reference F4, and
 * named only to be shown (`pitchName`), so it means the same whatever the names.
 */
export interface Reference {
  pitch: PG;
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
export const DEFAULT_REFERENCE: Reference = { pitch: C4_PITCH, hz: 440 * 2 ** (-9 / 12) };

export const REFERENCE_HZ_MIN = 20;
export const REFERENCE_HZ_MAX = 8000;

/** Some names of a tuning's notes, for messages: "C4, A4 or F#3" in the diatonic. */
function exampleNames(t: Tuning): string {
  if (hasDiatonicLetters(t)) return "C4, A4 or F#3";
  const n = namesScaleOf(t)?.notes ?? 1;
  return n >= 2 ? `A4, ${letterName(t, n - 1)}3 or B#4` : "A4 or A#3";
}

/**
 * Why a typed note name cannot be used, or null if it can: it must be a note
 * of the tuning's naming scale (see `pitchName`). An unusable tuning has no
 * scale to read it in.
 */
export function noteNameError(t: Tuning, name: string): string | null {
  if (scaleOf(t) === null) return "Fix the tuning first: it has no scale to name notes in.";
  if (pitchOfName(t, name) !== null) return null;
  return `"${name}" isn't a note of this scale — try ${exampleNames(t)}.`;
}

/** The furthest a stored pitch may be from the reference, in periods or generators. */
export const PITCH_LIMIT = 4096;

/** Whether a stored pitch is whole numbers within `PITCH_LIMIT`. */
export function pitchOk(u: PG): boolean {
  return [u.p, u.g].every((n) => Number.isInteger(n) && Math.abs(n) <= PITCH_LIMIT);
}

/** Why a reference cannot be used, or null if it can. */
export function referenceError(ref: Reference): string | null {
  if (!pitchOk(ref.pitch)) return "Concert pitch needs a note.";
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
  const xt = xtTuning(t);
  if (xt === null || referenceError(ref) !== null) return 0; // an unusable one changes nothing
  const u = new XtPitch(ref.pitch.p, ref.pitch.g);
  const want = 69 + 12 * Math.log2(ref.hz / 440);
  const cents = (want - (referenceUnshifted(xt) + u.cents(xt)) / 100) * 100;
  // The default is zero up to float32 noise in Xentonal's cents; make it
  // exactly zero.
  return Math.abs(cents) < 1e-3 ? 0 : cents;
}

/** The reference a pitch generator carries, falling back to the default. */
export function referenceOf(g: Pick<PitchGenerator, "referencePitch" | "referenceHz">): Reference {
  return {
    pitch: g.referencePitch ?? DEFAULT_REFERENCE.pitch,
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
 * `(0,1)`. Placement is expressed once, as `anchorPitch` on `anchorKey`, which
 * folds the multiply in correctly and is what a player actually wants to say.
 */
export interface PitchGenerator {
  layout: LayoutId;
  /** The intervals of the custom layout; kept when another layout is chosen. */
  customLayout?: CustomLayout;
  tuning: Tuning;
  /**
   * The note the anchor key plays, as (p, g) from the reference F4: D4 is
   * (−2, 3). A pitch, not a name, so it is the same note however notes are
   * named; the panels show and take it by name.
   */
  anchorPitch: PG;
  /** Which grid coordinate that note sits on. */
  anchorKey: [number, number];
  /** MPE bend range the note+bend encoding assumes. */
  bendSemitones: number;
  /**
   * The layout turned about the anchor key, in sixths of a turn clockwise
   * (0–5, so 60° each). See `layoutMatrix`.
   */
  rotation: number;
  /** Concert pitch: this note, as (p, g) like `anchorPitch`… */
  referencePitch: PG;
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
  anchorPitch: D4_PITCH,
  anchorKey: [...CENTRE_KEY] as [number, number],
  bendSemitones: MPE_BEND_SEMITONES,
  rotation: 0,
  referencePitch: DEFAULT_REFERENCE.pitch,
  referenceHz: DEFAULT_REFERENCE.hz,
};

export function defaultPitchMap(): PitchMap {
  return { generator: { ...DEFAULT_PITCH_GENERATOR } };
}

/**
 * The anchor vector a generator implies: the pitch offset that puts
 * `anchorPitch` on `anchorKey`.
 *
 * anchor = note − M·key. With the defaults this reproduces the firmware's
 * compiled-in constants exactly — Bosanquet D4 on (3,3) gives (23, 7),
 * Wicki-Hayden gives (29, 13) and the Harmonic Table (23, 13), which are the
 * literals in `LAYOUTS` above.
 */
export function anchorVec(g: PitchGenerator): { w: number; h: number } {
  const matrix = layoutMatrix(g);
  const u = g.anchorPitch;
  const note = { w: XT_REFERENCE.w + 5 * u.p + 3 * u.g, h: XT_REFERENCE.h + 2 * u.p + u.g };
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
 * A pitch generator as Xentonal has it: the tuning, its scale at the tuning's
 * depth, and a layout: two keys (`layoutKeys`, turned by the rotation) and the
 * steps of the scale each plays, with the anchor key playing the anchor note.
 */
export interface XtGeometry {
  tuning: XtTuning;
  mos: Mos;
  layout: XtLayout;
}

const geometryCache = new Map<string, XtGeometry | null>();

/**
 * A pitch generator's Xentonal geometry, or null for an unusable tuning or
 * custom layout.
 */
export function xtGeometry(
  g: Pick<PitchGenerator, "tuning" | "layout" | "rotation" | "anchorPitch" | "anchorKey" | "customLayout">,
): XtGeometry | null {
  const custom = g.layout === "custom" ? customLayoutOf(g) : null;
  const id = JSON.stringify([g.tuning, g.layout, custom, g.rotation ?? 0, g.anchorPitch, g.anchorKey]);
  const hit = geometryCache.get(id);
  if (hit !== undefined) return hit;

  let out: XtGeometry | null = null;
  const tuning = xtTuning(g.tuning);
  const mos = tuning && scaleOf(g.tuning);
  const lk = tuning && mos && layoutKeys(g, mos);
  if (tuning && mos && lk) {
    const turns = g.rotation ?? 0;
    const [k1, k2] = lk.keys.map((k) => rotateKey(k, turns));
    const [s1, s2] = lk.steps;
    {
      const keys: XtMap2D = { m00: k1.x, m01: k2.x, m10: k1.y, m11: k2.y };
      const steps: XtMap2D = { m00: s1.x, m01: s2.x, m10: s1.y, m11: s2.y };
      const anchorKey: XtKey = { x: g.anchorKey[0], y: g.anchorKey[1] };
      const layout = XtLayout.create(keys, steps, anchorKey, new XtPitch(g.anchorPitch.p, g.anchorPitch.g), mos);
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

/** The name of the note a key plays, in the tuning's scale; "—" where there is none. */
export function keyName(g: PitchGenerator, x: number, y: number): string {
  const geo = xtGeometry(g);
  const u = geo?.layout.pitch({ x, y });
  return (geo && u && pitchName(g.tuning, u, { den: geo.layout.den })) ?? "—";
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

/** The board's bounds on a geometry block (Core/Inc/xtmap.h). */
const BOARD_LIMITS = { keyVec: 64, stepVec: 4096, anchor: 4096, depth: MAX_DEPTH, edo: EDO_LIMIT };

/**
 * Why the board would refuse this geometry, or null if it takes it. Only a deep
 * scale of a tuning in cents comes near: its step vectors grow with depth.
 */
export function geometryBoardError(geo: XtGeometry): string | null {
  const { layout, tuning } = geo;
  const k = layout.keys, v = layout.steps;
  const within = (lim: number, ...n: number[]) => n.every((x) => Math.abs(x) <= lim);
  if (!within(BOARD_LIMITS.stepVec, v.m00, v.m01, v.m10, v.m11)) {
    return "The scale is too deep for the board to lay out: its steps per key exceed what a frame carries.";
  }
  if (!within(BOARD_LIMITS.keyVec, k.m00, k.m01, k.m10, k.m11) ||
      !within(BOARD_LIMITS.anchor, layout.anchorKey.x, layout.anchorKey.y, layout.anchorPitch.p, layout.anchorPitch.g) ||
      layout.depth > BOARD_LIMITS.depth || tuning.edo > BOARD_LIMITS.edo) {
    return "The board can't take this layout: a value is past what a frame carries.";
  }
  return null;
}

/**
 * Why the keys can't be worked out, or the board can't be sent them, or null.
 * Covers a bad tuning, a layout Xentonal refuses, and the board's bounds.
 */
export function pitchMapError(g: PitchGenerator): string | null {
  const err = tuningError(g.tuning);
  if (err) return err;
  if (g.layout === "custom") {
    const c = customLayoutError(customLayoutOf(g));
    if (c) return c;
  }
  if (!pitchOk(g.anchorPitch)) return "The anchor key needs a note.";
  const geo = xtGeometry(g);
  if (geo === null) return "Xentonal can't lay this tuning out on the keys at this depth.";
  return geometryBoardError(geo);
}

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
  if (geo === null || geometryBoardError(geo) !== null) return null;
  const frame = new Uint8Array(PITCH_FRAME_LEN);
  frame[0] = 0x58; // 'X'
  const dv = new DataView(frame.buffer);
  writeGeometry(dv, 1, geo);
  dv.setFloat32(1 + XT_GEOMETRY_LEN, referenceCents(g.tuning, referenceOf(g)), true);
  return frame;
}
