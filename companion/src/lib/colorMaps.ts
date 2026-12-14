// Colour semantics for one preset's LED mapping: what colour a coordinate gets,
// and how a board's 93 RGB bytes are laid out.
//
// Pure — no reactive state, no storage, no transport. Those live in
// presets.svelte.ts, which owns the document this module interprets.
//
// A mapping is keyed by ABSOLUTE grid coordinate ("x,y"), not by LED index, so
// one scheme covers the whole grid however many boards are attached and
// survives boards being added, removed or rearranged. That also matches how the
// procedural generator already worked: it colours a key by the accidental of
// the pitch at its coordinate, which is a function of absolute position.
//
// WHICH pitch is not the colour layer's to choose. The rows follow the preset's
// pitch generator — its tuning, layout and anchor — so a key is always coloured
// by the note it actually plays. There is deliberately no way to colour by one
// layout while sounding another.
//
// Everything is said along the scale's chain of generators (Xentonal's chain
// position): the chain of fifths in the diatonic, … B♭ F C G D A E B F♯ …, and
// the same idea in any other scale. Its N naturals are the positions 0 … N−1,
// the reference's letter first; each N further along is one more chroma (a
// sharp, in the scale's own terms), and each N back one fewer.

import { LED_POS, cellKey } from "./layout";
import {
  edoOf, effectiveDepth, pitchName, scaleOf, xtTuning, xtGeometry, writeGeometry,
  geometryBoardError, XT_GEOMETRY_LEN,
  type LayoutId, type PitchGenerator, type Tuning, type XtGeometry,
} from "./tuning";
import { chainPartition, chainWrap } from "./xentonal/index.ts";
import { parseHex, toHex } from "./ledColor";

/**
 * One slice of the chain, and the colour of every note inside it.
 *
 * Colouring is a partition of the chain: … B♭ F C G D A E B F♯ … in the
 * diatonic is cut into consecutive runs, and a key takes the colour of the run
 * its note falls in. The partitions repeat end to end, so a scheme of total
 * width P colours two notes alike whenever they are P generators apart.
 */
export interface Partition {
  /** How many adjacent generators (fifths, in the diatonic) it spans. */
  width: number;
  /** Colour at full brightness. */
  color: string;
}

export const PARTITION_WIDTH_MAX = 31;
export const PARTITIONS_MAX = 12;

/**
 * Parameters of a procedurally generated (row-coloured) scheme.
 *
 * Only what the rows LOOK like. Where they fall comes from the pitch generator.
 *
 * Three ways of saying how the chain is cut up, chosen by `scheme`. Every
 * set of fields is kept whichever is active, so switching back and forth
 * loses nothing:
 *
 *  - "accidental": equal slices of N (the scale's size) starting on the
 *    reference's letter — the naturals, the sharps, the flats and so on — one
 *    `palette` entry each.
 *  - "piano": the naturals, then the notes the next scale up adds, repeating:
 *    seven then five in the diatonic, as a piano's white and black keys.
 *    Optionally the middle note of each run gets a colour of its own.
 *  - "partitions": slices of any widths, pinned by naming the natural that
 *    starts one of them.
 *
 * The first two are special cases of the third (see `partitionsFromAccidentals`
 * and `pianoPartitions`). They stay modes of their own because they are what
 * people mean, and need far fewer decisions.
 */
export interface GeneratorParams {
  /**
   * Take the colours from the tuning (see autoColors.ts) rather than from the
   * user. The generated colours are still WRITTEN into `palette`, `piano` and
   * `partitions` — by the preset store, whenever the tuning or the rows change —
   * so everything that draws or sends a scheme reads plain stored colours and
   * needs to know nothing about this. Editing a colour by hand turns it off.
   */
  autoColors: boolean;
  scheme: "accidental" | "piano" | "partitions";
  /**
   * "accidental" scheme, in an EDO: wrap the chain at the EDO's size, so each
   * of its notes is coloured once rather than the rows running on into ever
   * more remote accidentals that only repeat notes already coloured. See
   * `edoWrap`. Ignored in a tuning that is not an EDO.
   */
  wrapEdo: boolean;
  /**
   * "accidental" scheme: the rows are mirrored about the naturals. `palette` is
   * then centre-first — ♮, ♯, ♯♯, … — and the flats take the colours of the
   * sharps they mirror; `startAccidental` is not used. See `expandSymmetric`.
   */
  symmetricRows: boolean;
  /**
   * "partitions" scheme: the partitions are mirrored about the first. The list
   * is then centre-first, the partitions above it rising along the chain; the same
   * ones are laid out below it in reverse.
   */
  symmetricPartitions: boolean;
  /** "piano" scheme. */
  piano: PianoColors;
  /** "partitions" scheme: the slices, in rising order along the chain. */
  partitions: Partition[];
  /**
   * "partitions" scheme: the natural that starts a partition, as its chain
   * position (0 is the reference's letter: F, C, G … in the diatonic). Taken
   * modulo the scale's size, so it is always a natural.
   */
  anchorLetter: number;
  /** "partitions" scheme: which partition that natural starts. */
  anchorPartition: number;
  /** Row colours at full brightness; `brightness` dims them on write. */
  palette: string[];
  /** The accidental that receives palette[0]. */
  startAccidental: number;
  /** Percent of full brightness written to the LEDs. */
  brightness: number;
  /**
   * Landmarks: keys lightened toward white so the hand can find its place.
   * Each layout keeps its own, so switching layouts loses nothing: C D E under
   * Wicki-Hayden (the left half of each row) is a different aid from one
   * letter down the columns of Bosanquet.
   */
  landmarks: Record<LayoutId, Landmark>;
}

/** Letters lightened on every key spelled with them, whatever the accidental. */
export interface Landmark {
  on: boolean;
  /** Letters, counted from the reference's (F = 0, C = 4 in the diatonic). */
  letters: number[];
  /** How far toward white: 0 unchanged, 100 white. */
  amount: number;
}

/** The colours of the "piano" scheme, at full brightness. */
export interface PianoColors {
  /** The naturals. */
  natural: string;
  /** The notes the next scale up adds: the five sharps, and the five flats, in the diatonic. */
  accidental: string;
  /** Give the middle note of each run its own colour (see `pianoMiddles`). */
  centres: boolean;
  /** The middle natural: D in the diatonic, the middle of C D E. */
  centreNatural: string;
  /** The middle added note: G♯ / A♭ in the diatonic. */
  centreAccidental: string;
}

/** The default lighten amount.
 *  Paler, not brighter, so it stays distinct from the firmware's velocity glow
 *  (which brightens a key's own colour while held). */
export const LIGHTEN_DEFAULT = 35;

/** The most letters a landmark can name: the board's mask is 32 bits. */
export const LANDMARK_LETTERS_MAX = 32;

/** C, D and E in the diatonic, counted from F. */
const CDE = [4, 5, 6];
/** C. */
const C_LETTER = 4;

/** Each layout's landmark when nothing has been chosen: off, at the default amount. */
export function defaultLandmarks(): Record<LayoutId, Landmark> {
  const one = (letters: number[]): Landmark => ({ on: false, letters, amount: LIGHTEN_DEFAULT });
  return {
    bosanquet: one([C_LETTER]),
    "wicki-hayden": one([...CDE]),
    "harmonic-table": one([C_LETTER]),
    custom: one([C_LETTER]),
  };
}

/** A layout's landmark, whatever a generator holds. */
export function landmarkOf(p: GeneratorParams, layout: LayoutId): Landmark {
  return p.landmarks?.[layout] ?? defaultLandmarks()[layout];
}

/**
 * The letters a generator lightens under a layout in a scale of `notes`
 * letters, a bit each counted from the reference's (bit 0), as the board takes
 * them. Letters the scale does not have are dropped. Zero means no landmark.
 */
export function lightenMask(p: GeneratorParams, layout: LayoutId, notes: number): number {
  const l = landmarkOf(p, layout);
  if (!l.on) return 0;
  let mask = 0;
  for (const i of l.letters) {
    if (Number.isInteger(i) && i >= 0 && i < notes && i < LANDMARK_LETTERS_MAX) mask |= 1 << i;
  }
  return mask >>> 0;
}

/**
 * Each layout's landmark, from a stored generator. Presets from before landmarks were per layout carry
 * Wicki-Hayden's "lighten C D E" and Bosanquet's one letter (counted from C)
 * as flat fields instead; those become the two layouts' landmarks.
 */
export function normaliseLandmarks(raw: any): Record<LayoutId, Landmark> {
  const percent = (v: unknown): number =>
    Number.isFinite(v) ? Math.min(100, Math.max(0, Math.round(Number(v)))) : LIGHTEN_DEFAULT;
  const out = defaultLandmarks();
  const one = (l: any, fallback: Landmark): Landmark => ({
    on: l?.on === true,
    letters: Array.isArray(l?.letters)
      ? [...new Set<number>(l.letters.filter((i: unknown) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < LANDMARK_LETTERS_MAX))].sort((a, b) => a - b)
      : fallback.letters,
    amount: l && "amount" in l ? percent(l.amount) : fallback.amount,
  });
  if (raw.landmarks && typeof raw.landmarks === "object") {
    for (const id of Object.keys(out) as LayoutId[]) out[id] = one(raw.landmarks[id], out[id]);
    return out;
  }
  if ("lightenCDE" in raw || "lightenLetter" in raw) {
    out["wicki-hayden"] = { ...out["wicki-hayden"], on: raw.lightenCDE === true,
      amount: percent(raw.lightenCDEAmount ?? raw.lightenAmount) };
    const i = Number.isInteger(raw.lightenLetterIndex) && raw.lightenLetterIndex >= 0 && raw.lightenLetterIndex < 7
      ? raw.lightenLetterIndex : 0;
    out.bosanquet = { on: raw.lightenLetter === true, letters: [(i + 4) % 7],
      amount: percent(raw.lightenLetterAmount ?? raw.lightenAmount) };
  }
  return out;
}

/**
 * The lighten amount under a layout, as the whole percent that is drawn and
 * sent. Each landmark has its own, so tuning one layout's does not move another's.
 */
export function lightenPercent(p: GeneratorParams, layout: LayoutId): number {
  const raw = landmarkOf(p, layout).amount;
  const v = Number.isFinite(raw) ? raw : LIGHTEN_DEFAULT;
  return Math.min(100, Math.max(0, Math.round(v)));
}

/**
 * A preset's LED mapping.
 *
 * The same shape as a `PitchMap`: a generator that is always there, with
 * hand-painted keys layered on top as overrides. A layer with no overrides is
 * procedural; painting any key makes it custom; clearing the overrides returns
 * it to the generated colours, which is why painting never discards the
 * generator.
 */
export interface ColorLayer {
  /** Hand-painted colours by "x,y", over the generated ones. */
  colors: Record<string, string>;
  generator: GeneratorParams;
}

// Chosen so that at 10% brightness these reproduce the board's boot pattern
// byte for byte (250 -> 25, 100 -> 10, 20 -> 2 …).
export const DEFAULT_GENERATOR: GeneratorParams = {
  // Off by default: these are the colours a board shows with no app attached.
  autoColors: false,
  scheme: "accidental",
  wrapEdo: false,
  symmetricRows: false,
  symmetricPartitions: false,
  partitions: [],
  anchorLetter: 0,
  anchorPartition: 0,
  palette: ["#fa1414", "#fa6414", "#c8c814", "#32fa32", "#3232fa"],
  startAccidental: -2,
  brightness: 10,
  landmarks: defaultLandmarks(),
  // The default palette's naturals and sharps, with its flats and double sharps
  // for the two centre keys.
  piano: {
    natural: "#c8c814",
    accidental: "#32fa32",
    centres: false,
    centreNatural: "#fa6414",
    centreAccidental: "#3232fa",
  },
};

/** A fresh copy of the default generator, safe to mutate. */
export function defaultGenerator(): GeneratorParams {
  return {
    ...DEFAULT_GENERATOR,
    palette: [...DEFAULT_GENERATOR.palette],
    partitions: [],
    piano: { ...DEFAULT_GENERATOR.piano },
    landmarks: defaultLandmarks(),
  };
}

const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** What the colours need to know of a tuning's scale: its size, and which way its chain runs. */
export interface ChainShape {
  /** N: the naturals are chain positions 0 … N−1. */
  notes: number;
  /** +1 if a chroma is N positions up the chain, −1 if N down (Xentonal's σ). */
  sigma: 1 | -1;
}

/** The diatonic's: seven naturals, sharps up the chain of fifths. */
export const DIATONIC_SHAPE: ChainShape = { notes: 7, sigma: 1 };

/** A tuning's chain shape; the diatonic's for an unusable tuning, so there is still something to draw. */
export function chainShape(t: Tuning): ChainShape {
  const mos = scaleOf(t);
  if (mos === null) return DIATONIC_SHAPE;
  return { notes: mos.notes, sigma: mos.sigma < 0 ? -1 : 1 };
}

/**
 * Name of a chain position, without a register: in the diatonic 0 → F,
 * 7 → F♯, −1 → B♭; in other scales the scale's own letters.
 */
export function chainName(t: Tuning, position: number): string {
  return pitchName(t, { p: 0, g: position }, { register: false }) ?? String(position);
}

/** The chroma (accidental row) of a chain position: 0 for the naturals, 1 a sharp further … */
export function chainLevel(shape: ChainShape, position: number): number {
  return shape.sigma * Math.floor(position / shape.notes);
}

/**
 * The accidental scheme, said as partitions: one slice of N per palette row,
 * with the reference's letter starting the naturals' slice. Colours every key
 * identically, as long as the chain runs upward (σ = +1); where it runs the
 * other way the rows are laid out in reverse along it.
 */
export function partitionsFromAccidentals(
  p: Pick<GeneratorParams, "palette" | "startAccidental">,
  shape: ChainShape = DIATONIC_SHAPE,
): Pick<GeneratorParams, "partitions" | "anchorLetter" | "anchorPartition"> {
  const n = Math.max(1, p.palette.length);
  const rows = shape.sigma > 0 ? p.palette : [...p.palette].reverse();
  const naturals = shape.sigma > 0 ? mod(-p.startAccidental, n) : mod(p.startAccidental + n - 1, n);
  return {
    partitions: rows.map((color) => ({ width: shape.notes, color })),
    anchorLetter: 0,
    anchorPartition: naturals,
  };
}

/**
 * The runs of the piano scheme: the scale's naturals, then the notes the next
 * scale up adds, repeating — 7 then 5 in the diatonic, since the next scale up
 * is the 12-note chromatic. Where the scale has gone as deep as it goes (every
 * step one size), there is nothing to add, and the naturals are all there is.
 *
 * Every scale's naturals are chain positions 0 … N−1, the next scale's
 * included, so the added notes always follow the naturals along the chain.
 */
export function pianoRuns(t: Tuning): { naturals: number; accidentals: number } {
  const mos = scaleOf(t);
  const depth = effectiveDepth(t);
  const n = mos?.notes ?? 7;
  if (mos === null || depth === null) return { naturals: 7, accidentals: 5 };
  const next = scaleOf({ ...t, depth: depth + 1 });
  const added = next !== null && next.notes > n ? next.notes - n : 0;
  return { naturals: n, accidentals: added };
}

/** A run of `width` split about its middle note, if it has one: 7 → 3 1 3. */
function aboutMiddle(width: number): number[] {
  if (width < 3 || width % 2 === 0) return [width];
  const side = (width - 1) / 2;
  return [side, 1, side];
}

/** Whether a run has a middle note to pick out. */
export function hasMiddle(width: number): boolean {
  return aboutMiddle(width).length === 3;
}

/**
 * The piano scheme, said as partitions starting on the reference's letter.
 *
 * In the diatonic: seven naturals then five sharps, repeating every twelve
 * fifths — so the five flats take the sharps' colour, and E♯ wraps round to
 * the naturals'.
 *
 * With the centres on, a run with a middle note gets it picked out: D among
 * the naturals (F C G · D · A E B along the fifths, and the middle of C D E on
 * the keys) and G♯ among the sharps (F♯ C♯ · G♯ · D♯ A♯). At most six
 * partitions, which is what the firmware's frame carries.
 */
export function pianoPartitions(
  c: PianoColors,
  runs: { naturals: number; accidentals: number } = { naturals: 7, accidentals: 5 },
): Partition[] {
  const run = (width: number, color: string, centre: string): Partition[] => {
    const parts = c.centres ? aboutMiddle(width) : [width];
    return parts.map((w, i) => ({ width: w, color: parts.length === 3 && i === 1 ? centre : color }));
  };
  return [
    ...run(runs.naturals, c.natural, c.centreNatural),
    ...(runs.accidentals > 0 ? run(runs.accidentals, c.accidental, c.centreAccidental) : []),
  ];
}

/**
 * The middle notes the piano scheme can pick out, by name: the natural one and
 * the added one, each null where its run has no middle. The added one is given
 * both ways it is spelled, a sharp and a flat (G♯ / A♭), since the run of
 * added notes stands for both.
 */
export function pianoMiddles(t: Tuning): { natural: string | null; accidental: string | null } {
  const runs = pianoRuns(t);
  const natural = hasMiddle(runs.naturals) ? chainName(t, (runs.naturals - 1) / 2) : null;
  if (!hasMiddle(runs.accidentals)) return { natural, accidental: null };
  const at = runs.naturals + (runs.accidentals - 1) / 2;
  const [up, down] = [chainName(t, at), chainName(t, at - runs.naturals - runs.accidentals)];
  // The sharp first, as G♯ / A♭: up the chain is sharp where it runs upward.
  return { natural, accidental: chainShape(t).sigma > 0 ? `${up} / ${down}` : `${down} / ${up}` };
}

/**
 * Accidental rows wrapped to an EDO of `period` notes: how wide each run along
 * the chain is, which accidental each stands for, and which run the naturals
 * are, all in order along the chain.
 *
 * The naturals sit in the middle with whole accidentals of N either side —
 * as many as fit, always the same number each side — and the remainder is
 * split between a partial row at each end, the sharp side taking the odd one.
 * In the diatonic:
 *
 *   12-EDO   2 7 3            E♭ B♭ · F…B · F♯ C♯ G♯
 *   19-EDO   6 7 6
 *   31-EDO   5 7 7 7 5
 *
 * Both ends are at most N: the remainder is under 2N, so the flat end is at
 * most N−1 and the sharp end at most N. An EDO no bigger than N is a single
 * run centred on the middle natural (D in the diatonic).
 *
 * Where the chain runs downward (σ = −1), the sharps are on the lower side of
 * it, and everything is laid out mirrored.
 */
export function edoWrap(period: number, shape: ChainShape = DIATONIC_SHAPE): {
  widths: number[];
  accidentals: number[];
  naturals: number;
  /** Where the window starts on the chain (the reference's letter is 0): what the board is sent. */
  origin: number;
} {
  const n = shape.notes;
  if (period <= n) {
    return { widths: [period], accidentals: [0], naturals: 0, origin: Math.floor((n - 1) / 2) - Math.floor((period - 1) / 2) };
  }
  let k = 0; // whole accidentals each side of the naturals
  while (period - n * (2 * k + 3) >= 0) k++;
  const rest = period - n * (2 * k + 1);
  const flat = Math.floor(rest / 2);
  const sharp = rest - flat;
  // Along the chain, from its lower end: the side the flats are on first where σ = +1.
  const [low, high] = shape.sigma > 0 ? [flat, sharp] : [sharp, flat];
  const widths: number[] = [];
  const accidentals: number[] = [];
  if (low > 0) {
    widths.push(low);
    accidentals.push(-shape.sigma * (k + 1));
  }
  for (let r = -k; r <= k; r++) {
    widths.push(n);
    accidentals.push(shape.sigma * r);
  }
  if (high > 0) {
    widths.push(high);
    accidentals.push(shape.sigma * (k + 1));
  }
  return { widths, accidentals, naturals: (low > 0 ? 1 : 0) + k, origin: -(low + n * k) };
}

/**
 * The size of the EDO a tuning's colour rows can be wrapped to, or null: how
 * many notes its chain has before it comes round, per period. An exact tuning
 * has it; one in cents has it where it is an EDO of the octave's fifth.
 */
export function wrapSizeOf(t: Tuning): number | null {
  const xt = xtTuning(t);
  if (xt === null) return null;
  return xt.wrapPeriod ?? edoOf(t);
}

/** The EDO size a generator wraps its colours to under a tuning, or null if it does not. */
export function wrapPeriod(g: GeneratorParams, pitchGen?: Pick<PitchGenerator, "tuning">): number | null {
  if (g.scheme !== "accidental" || !g.wrapEdo || !pitchGen) return null;
  return wrapSizeOf(pitchGen.tuning);
}

/** A centre-first list mirrored about its first entry: [c₂, c₁, c₀, c₁, c₂]. */
function mirror<T>(centreFirst: readonly T[]): T[] {
  const above = centreFirst.slice(1);
  return [...[...above].reverse(), ...centreFirst];
}

/**
 * A generator with any symmetric rows or partitions written out in full, as
 * the ordinary lists they amount to. Everything that draws or sends a scheme
 * goes through this first, so nothing else needs to know symmetry exists.
 *
 * The full list then repeats as any other does: rows cycle through the palette,
 * partitions repeat end to end.
 */
export function expandSymmetric(p: GeneratorParams): GeneratorParams {
  let out = p;
  if (p.symmetricRows && p.palette.length > 0) {
    out = {
      ...out,
      symmetricRows: false,
      palette: mirror(p.palette),
      startAccidental: -(p.palette.length - 1),
    };
  }
  if (p.symmetricPartitions && p.partitions.length > 0) {
    const anchor = Math.min(Math.max(0, p.anchorPartition ?? 0), p.partitions.length - 1);
    out = {
      ...out,
      symmetricPartitions: false,
      partitions: mirror(p.partitions),
      // The anchor names a partition in the centre-first list; in the full one
      // that is its copy on the upper side.
      anchorPartition: p.partitions.length - 1 + anchor,
    };
  }
  return out;
}

/**
 * Accidental rows made symmetric: the naturals' row and every row above it,
 * as they are now. The flat side is then taken from these.
 */
export function symmetricFromRows(
  p: Pick<GeneratorParams, "palette" | "startAccidental">,
): Pick<GeneratorParams, "palette" | "startAccidental"> {
  const n = Math.max(1, p.palette.length);
  const highest = Math.max(0, p.startAccidental + p.palette.length - 1);
  return {
    palette: Array.from({ length: highest + 1 }, (_, a) => p.palette[mod(a - p.startAccidental, n)]),
    startAccidental: 0,
  };
}

/**
 * Partitions made symmetric: the anchored one becomes the centre, with the
 * ones after it above. Its natural still starts it, so nothing moves.
 */
export function symmetricFromPartitions(
  p: Pick<GeneratorParams, "partitions" | "anchorPartition">,
): Pick<GeneratorParams, "partitions" | "anchorPartition"> {
  const k = Math.min(Math.max(0, p.anchorPartition ?? 0), Math.max(0, p.partitions.length - 1));
  return { partitions: p.partitions.slice(k), anchorPartition: 0 };
}

/** True when the generator is using a usable partition scheme. */
function usesPartitions(p: GeneratorParams): boolean {
  return p.scheme === "partitions" && Array.isArray(p.partitions) && p.partitions.length > 0;
}

/**
 * The chain position where each partition starts, for the cycle that contains
 * the anchor. Add or subtract the total width for the other cycles.
 */
export function partitionStarts(p: GeneratorParams, notes = 7): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const part of p.partitions) {
    starts.push(at);
    at += part.width;
  }
  const k = mod(p.anchorPartition ?? 0, Math.max(1, starts.length));
  const shift = mod(p.anchorLetter ?? 0, notes) - (starts[k] ?? 0);
  return starts.map((s) => s + shift);
}

/** Which partition a chain position falls in. */
export function partitionIndexAt(p: GeneratorParams, position: number, notes = 7): number {
  const starts = partitionStarts(p, notes);
  const total = p.partitions.reduce((sum, part) => sum + part.width, 0);
  const pos = mod(position - starts[0], total);
  let acc = 0;
  for (let i = 0; i < p.partitions.length; i++) {
    acc += p.partitions[i].width;
    if (pos < acc) return i;
  }
  return 0;
}

// --- Colour, as the board works it out -------------------------------------
//
// Everything below mirrors xtmap.c in the firmware, step for step, using the
// same library (Xentonal). So the colours drawn here are the colours the board
// lights, byte for byte, and scripts/check-firmware-xt.mjs holds the two to it.

/**
 * A generator reduced to what the board is sent: levels or partitions along
 * the chain, with any symmetry written out, the piano scheme spelled
 * as partitions and wrapped rows as a wrap window. Not limited to what one
 * frame holds: `colourFrame` checks that.
 */
export interface ColourScheme {
  kind: "levels" | "partitions";
  /** At full brightness. Levels cycle through them; each partition has one. */
  colours: string[];
  /** Partitions only: chain positions in each. */
  widths: number[];
  /** Levels: the accidental given colours[0]. Partitions: where partition 0 starts (F = 0). */
  start: number;
  /** Fold the chain into this window before colouring, or null. */
  wrap: { period: number; origin: number } | null;
  /** Letters to lighten, a bit each, counted from the reference's as Xentonal counts them. */
  lighten: number;
  lightenPct: number;
  brightness: number;
}

export function colourScheme(generator: GeneratorParams, pitchGen: PitchGenerator): ColourScheme {
  const shape = chainShape(pitchGen.tuning);
  let p = expandSymmetric(generator);
  if (p.scheme === "piano") {
    p = {
      ...p,
      scheme: "partitions",
      partitions: pianoPartitions(p.piano ?? DEFAULT_GENERATOR.piano, pianoRuns(pitchGen.tuning)),
      anchorLetter: 0,
      anchorPartition: 0,
    };
  }
  const common = {
    lighten: lightenMask(p, pitchGen.layout, shape.notes),
    lightenPct: Math.round(lightenPercent(p, pitchGen.layout)),
    brightness: Math.round(p.brightness),
  };
  if (usesPartitions(p)) {
    return {
      ...common,
      kind: "partitions",
      colours: p.partitions.map((part) => part.color),
      widths: p.partitions.map((part) => part.width),
      start: partitionStarts(p, shape.notes)[0],
      wrap: null,
    };
  }
  const period = wrapPeriod(p, pitchGen);
  return {
    ...common,
    kind: "levels",
    colours: p.palette,
    widths: [],
    start: p.startAccidental,
    wrap: period === null ? null : { period, origin: edoWrap(period, shape).origin },
  };
}

/** Round to nearest on non-negative integers, as the firmware's round_pct. */
function roundPct(num: number, den: number): number {
  return Math.min(255, Math.floor((num + Math.floor(den / 2)) / den));
}

/** A key's colour under a scheme, as the board lights it. Black where Xentonal refuses. */
export function schemeColourAt(s: ColourScheme, geo: XtGeometry, x: number, y: number): [number, number, number] {
  const black: [number, number, number] = [0, 0, 0];
  const l = geo.layout;
  const u = l.pitch({ x, y });
  if (u === null || s.colours.length === 0) return black;
  const at = geo.mos.chainPosition(u, l.den);
  if (at === null) return black;
  let pos: number | null = at.position;
  if (s.wrap) pos = chainWrap(pos, s.wrap.origin, s.wrap.period);
  if (pos === null) return black;

  let index: number | null;
  if (s.kind === "partitions") {
    index = chainPartition(pos, s.start, s.widths);
  } else {
    const level = geo.mos.level(pos);
    index = level === null ? null : mod(level - s.start, s.colours.length);
  }
  if (index === null) return black;

  let lighten = false;
  if (s.lighten) {
    const letter = geo.mos.letter(u, l.den);
    if (letter !== null && letter % l.den === 0) {
      const n = letter / l.den;
      lighten = n < 32 && ((s.lighten >>> n) & 1) === 1;
    }
  }
  return parseHex(s.colours[index]).map((c) => {
    const v = lighten ? roundPct(c * (100 - s.lightenPct) + 255 * s.lightenPct, 100) : c;
    return roundPct(v * s.brightness, 100);
  }) as [number, number, number];
}

/**
 * Colour for one coordinate under a procedural scheme: the colour of the slice
 * of the chain that the note `pitchGen` puts on that key falls in,
 * lightened if its letter is a landmark, at the generator's brightness.
 */
export function generateColorAt(
  generator: GeneratorParams,
  pitchGen: PitchGenerator,
  x: number,
  y: number,
): string {
  const geo = xtGeometry(pitchGen);
  if (geo === null) return "#000000";
  return toHex(schemeColourAt(colourScheme(generator, pitchGen), geo, x, y));
}
/**
 * Colour of a coordinate under a mapping. Generated schemes are evaluated
 * lazily rather than materialised, so attaching another board needs no
 * regeneration — its keys simply resolve.
 */
export function colorAt(m: ColorLayer, pitchGen: PitchGenerator, x: number, y: number): string {
  const explicit = m.colors[cellKey(x, y)];
  if (explicit !== undefined) return explicit;
  return generateColorAt(m.generator, pitchGen, x, y);
}

/** An LED-indexed array from the old storage format is a board at the origin. */
export function coloursFromLedArray(arr: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  arr.forEach((hex, led) => {
    const pos = LED_POS[led];
    if (pos) out[cellKey(pos[0], pos[1])] = String(hex);
  });
  return out;
}

/** 93 RGB bytes for one board, in LED-chain order, from absolute coordinates. */
export function rgbForBoard(
  m: ColorLayer,
  pitchGen: PitchGenerator,
  ox: number,
  oy: number,
  into: Uint8Array,
  at: number,
): void {
  LED_POS.forEach(([lx, ly], led) => {
    const [r, g, b] = parseHex(colorAt(m, pitchGen, lx + ox, ly + oy));
    into[at + led * 3] = r;
    into[at + led * 3 + 1] = g;
    into[at + led * 3 + 2] = b;
  });
}

// --- The `Y` wire frame ------------------------------------------------------

/** Colours one frame can carry: the palette rows, or the partitions. */
export const COLORGEN_PAL_MAX = 8;
export const COLORGEN_PART_MAX = 8;

export const COLOUR_FRAME_LEN = 87; // 'Y' + 86 payload bytes

const fitsInt16 = (n: number) => Number.isInteger(n) && n >= -32768 && n <= 32767;

/**
 * The colour scheme, as the board takes it: 'Y', the pitch map's geometry, then
 * the scheme (Core/Inc/xtmap.h has the byte layout).
 *
 * One frame colours every board in the mesh, including one attached later: the
 * board relays it down the tree, and each evaluates its own keys at their
 * absolute coordinates. The palette travels at full brightness, because the
 * board lightens a landmark before it scales, rounding at both steps.
 *
 * Null when the scheme does not fit a frame (more than eight colours, a
 * partition wider than 255, or a brightness outside 1..100%), or for an
 * unusable tuning. The caller then sends
 * every board a rendered table (`L`) instead.
 */
export function colourFrame(generator: GeneratorParams, pitchGen: PitchGenerator): Uint8Array | null {
  const geo = xtGeometry(pitchGen);
  if (geo === null || geometryBoardError(geo) !== null) return null;
  const s = colourScheme(generator, pitchGen);
  const max = s.kind === "partitions" ? COLORGEN_PART_MAX : COLORGEN_PAL_MAX;
  if (s.colours.length < 1 || s.colours.length > max) return null;
  if (s.widths.some((w) => !Number.isInteger(w) || w < 1 || w > 255)) return null;
  if (!fitsInt16(s.start)) return null;
  // The board takes 1..100% brightness and 0..100% lightening; an imported
  // preset might hold anything.
  if (!(s.brightness >= 1 && s.brightness <= 100)) return null;
  if (!(s.lightenPct >= 0 && s.lightenPct <= 100)) return null;
  if (s.wrap && (!fitsInt16(s.wrap.origin) || s.wrap.period < 1 || s.wrap.period > 0xffff)) return null;

  const frame = new Uint8Array(COLOUR_FRAME_LEN);
  frame[0] = 0x59; // 'Y'
  const dv = new DataView(frame.buffer);
  writeGeometry(dv, 1, geo);
  const at = 1 + XT_GEOMETRY_LEN;
  dv.setUint8(at, s.kind === "partitions" ? 1 : 0);
  dv.setUint8(at + 1, 0); // origin rule: named, so level 0 is the naturals
  dv.setUint8(at + 2, s.colours.length);
  dv.setUint8(at + 3, s.brightness);
  dv.setInt16(at + 4, s.start, true);
  dv.setUint16(at + 6, s.wrap?.period ?? 0, true);
  dv.setInt16(at + 8, s.wrap?.origin ?? 0, true);
  dv.setUint32(at + 10, s.lighten >>> 0, true);
  dv.setUint8(at + 14, s.lightenPct);
  s.colours.forEach((hex, i) => frame.set(parseHex(hex), at + 16 + i * 3));
  s.widths.forEach((w, i) => dv.setUint8(at + 16 + COLORGEN_PART_MAX * 3 + i, w));
  return frame;
}
