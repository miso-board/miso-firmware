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
// pitch generator — its layout and its anchor — so a key is always coloured by
// the accidental of the note it actually plays. There is deliberately no way to
// colour by one layout while sounding another.

import { LED_POS, cellKey } from "./layout";
import {
  accidentalLabel, edoOf, hasDiatonicLetters, xtGeometry, writeGeometry, geometryBoardError, XT_GEOMETRY_LEN,
  type LayoutId, type PitchGenerator, type Tuning, type XtGeometry,
} from "./tuning";
import { chainPartition, chainWrap } from "./xentonal/index.ts";
import { parseHex, toHex } from "./ledColor";

/**
 * One slice of the chain of fifths, and the colour of every note inside it.
 *
 * Colouring is a partition of the chain of fifths: … B♭ F C G D A E B F♯ …
 * is cut into consecutive runs, and a key takes the colour of the run its note
 * falls in. The partitions repeat end to end, so a scheme of total width P
 * colours two notes alike whenever they are P fifths apart.
 */
export interface Partition {
  /** How many adjacent fifths it spans. */
  width: number;
  /** Colour at full brightness. */
  color: string;
}

export const PARTITION_WIDTH_MAX = 31;
export const PARTITIONS_MAX = 12;

/** The naturals in chain-of-fifths order; the index is the note's fifths position. */
export const FIFTHS_LETTERS = ["F", "C", "G", "D", "A", "E", "B"] as const;

/**
 * Parameters of a procedurally generated (row-coloured) scheme.
 *
 * Only what the rows LOOK like. Where they fall comes from the pitch generator.
 *
 * Two ways of saying how the chain of fifths is cut up, chosen by `scheme`.
 * Both sets of fields are kept whichever is active, so switching back and forth
 * loses nothing:
 *
 *  - "accidental": equal slices of seven fifths starting on F — the naturals,
 *    the sharps, the flats and so on — one `palette` entry each.
 *  - "piano": seven then five, repeating every twelve fifths — the naturals
 *    one colour and the sharps and flats another, as on a piano. Optionally the
 *    middle key of each run of three gets a colour of its own.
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
   * "accidental" scheme, in an EDO: wrap the chain of fifths at the EDO's size,
   * so each of its notes is coloured once rather than the rows running on into
   * ever more remote accidentals that only repeat notes already coloured. See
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
   * is then centre-first, the partitions above it in rising fifths; the same
   * ones are laid out below it in reverse.
   */
  symmetricPartitions: boolean;
  /** "piano" scheme. */
  piano: PianoColors;
  /** "partitions" scheme: the slices, in rising fifths order. */
  partitions: Partition[];
  /** "partitions" scheme: the natural that starts a partition, as an index into FIFTHS_LETTERS. */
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
   * Which one applies depends on the layout (`landmarkFor`), and each keeps its
   * own setting so switching layouts does not lose the other.
   *
   * Wicki-Hayden: lighten C, D and E — the left half of each row.
   */
  lightenCDE: boolean;
  /** How far toward white those go: 0 unchanged, 100 white. */
  lightenCDEAmount: number;
  /** Bosanquet: lighten every key of one letter. */
  lightenLetter: boolean;
  /** Which letter, as an index into LANDMARK_LETTERS (C = 0 … B = 6). */
  lightenLetterIndex: number;
  /** How far toward white that letter goes. Separate from Wicki-Hayden's amount. */
  lightenLetterAmount: number;
}

/** The colours of the "piano" scheme, at full brightness. */
export interface PianoColors {
  /** The seven naturals. */
  natural: string;
  /** The five sharps, and the five flats. */
  accidental: string;
  /** Give the middle key of each run of three its own colour. */
  centres: boolean;
  /** D — the middle of C D E, and of the naturals as a whole. */
  centreNatural: string;
  /** G♯ / A♭ — the middle of the three sharps or flats that sit together. */
  centreAccidental: string;
}

/** The letters in scale order, which is the order of a pitch's `pc7`. */
export const LANDMARK_LETTERS = ["C", "D", "E", "F", "G", "A", "B"] as const;

/** Which kind of landmark a layout uses, if any. */
export function landmarkFor(layout: LayoutId): "cde" | "letter" | "none" {
  return layout === "wicki-hayden" ? "cde" : layout === "bosanquet" ? "letter" : "none";
}

/**
 * The letters a generator lightens under a layout, as a bit per `pc7` (C = bit
 * 0 … B = bit 6). Zero means no landmark. This is the form the firmware takes.
 */
export function lightenMask(p: GeneratorParams, layout: LayoutId): number {
  const kind = landmarkFor(layout);
  if (kind === "none") return 0;
  if (kind === "cde") return p.lightenCDE ? 0b0000111 : 0;
  if (!p.lightenLetter) return 0;
  const i = Math.round(p.lightenLetterIndex ?? 0);
  return i >= 0 && i < 7 ? 1 << i : 0;
}

/**
 * The lighten amount under a layout, as the whole percent that is drawn and
 * sent. Each landmark has its own, so tuning one layout's does not move another's.
 */
export function lightenPercent(p: GeneratorParams, layout: LayoutId): number {
  const raw = landmarkFor(layout) === "cde" ? p.lightenCDEAmount : p.lightenLetterAmount;
  const v = Number.isFinite(raw) ? raw : LIGHTEN_DEFAULT;
  return Math.min(100, Math.max(0, Math.round(v)));
}

/** The default lighten amount.
 *  Paler, not brighter, so it stays distinct from the firmware's velocity glow
 *  (which brightens a key's own colour while held). */
export const LIGHTEN_DEFAULT = 35;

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
  lightenCDE: false,
  lightenCDEAmount: LIGHTEN_DEFAULT,
  lightenLetter: false,
  lightenLetterIndex: 0,
  lightenLetterAmount: LIGHTEN_DEFAULT,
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
  };
}

const mod = (v: number, m: number): number => ((v % m) + m) % m;

/** A note's position on the chain of fifths, with F natural at 0, C at 1, F♯ at 7. */
export function fifthsOf(pitch: { chroma: number }): number {
  return pitch.chroma + 1;
}

/** Name of a chain-of-fifths position, without an octave: 0 → F, 7 → F♯, −1 → B♭. */
export function fifthsName(i: number): string {
  const acc = Math.floor(i / 7);
  return FIFTHS_LETTERS[mod(i, 7)] + (acc === 0 ? "" : accidentalLabel(acc));
}

/**
 * The accidental scheme, said as partitions: one slice of seven per palette
 * row, with F starting the naturals' slice. Colours every key identically.
 */
export function partitionsFromAccidentals(
  p: Pick<GeneratorParams, "palette" | "startAccidental">,
): Pick<GeneratorParams, "partitions" | "anchorLetter" | "anchorPartition"> {
  const n = Math.max(1, p.palette.length);
  return {
    partitions: p.palette.map((color) => ({ width: 7, color })),
    anchorLetter: 0,
    anchorPartition: mod(-p.startAccidental, n),
  };
}

/**
 * The piano scheme, said as partitions starting on F.
 *
 * Seven naturals then five sharps, repeating every twelve fifths — so the five
 * flats take the sharps' colour, and E♯ wraps round to the naturals'.
 *
 * With the centre keys on, each run of three alike gets its middle picked out:
 * D among the naturals (F C G · D · A E B along the fifths, and the middle of
 * C D E on the keys) and G♯ among the sharps (F♯ C♯ · G♯ · D♯ A♯). That is six
 * partitions, which is exactly what the firmware's frame carries.
 */
export function pianoPartitions(c: PianoColors): Partition[] {
  if (!c.centres) {
    return [
      { width: 7, color: c.natural },
      { width: 5, color: c.accidental },
    ];
  }
  return [
    { width: 3, color: c.natural }, // F C G
    { width: 1, color: c.centreNatural }, // D
    { width: 3, color: c.natural }, // A E B
    { width: 2, color: c.accidental }, // F♯ C♯
    { width: 1, color: c.centreAccidental }, // G♯
    { width: 2, color: c.accidental }, // D♯ A♯
  ];
}

/**
 * Accidental rows wrapped to an EDO of `period` notes: how wide each run along
 * the chain of fifths is, which accidental each stands for, and which run the
 * naturals are.
 *
 * The naturals sit in the middle with whole accidentals of seven either side —
 * as many as fit, always the same number each side — and the remainder is
 * split between a partial row at each end, the sharp side taking the odd one:
 *
 *   12-EDO   2 7 3            E♭ B♭ · F…B · F♯ C♯ G♯
 *   19-EDO   6 7 6
 *   31-EDO   5 7 7 7 5
 *
 * Both ends are at most seven: the remainder is under fourteen, so the flat
 * end is at most six and the sharp end at most seven (a whole row, only when
 * the remainder is 13 — 90-EDO). An EDO smaller than seven is a single run
 * centred on D.
 *
 * The flat end is never the larger, because the sharp end takes the odd one.
 */
export function edoWrap(period: number): {
  widths: number[];
  accidentals: number[];
  naturals: number;
  /** Where the window starts on the chain of fifths (F = 0): what the board is sent. */
  origin: number;
} {
  if (period <= 7) {
    return { widths: [period], accidentals: [0], naturals: 0, origin: 3 - Math.floor((period - 1) / 2) };
  }
  let k = 0; // whole accidentals each side of the naturals
  while (period - 7 * (2 * k + 3) >= 0) k++;
  const rest = period - 7 * (2 * k + 1);
  const flat = Math.floor(rest / 2);
  const sharp = rest - flat;
  const widths: number[] = [];
  const accidentals: number[] = [];
  if (flat > 0) {
    widths.push(flat);
    accidentals.push(-(k + 1));
  }
  for (let a = -k; a <= k; a++) {
    widths.push(7);
    accidentals.push(a);
  }
  if (sharp > 0) {
    widths.push(sharp);
    accidentals.push(k + 1);
  }
  return { widths, accidentals, naturals: (flat > 0 ? 1 : 0) + k, origin: -(flat + 7 * k) };
}

/**
 * The EDO a tuning's colour rows can be wrapped to, or null: an EDO of the
 * octave, with a seven-note scale, since the wrap's window is laid out in rows
 * of seven (see `edoWrap`).
 */
export function wrapEdoOf(t: Tuning): number | null {
  return hasDiatonicLetters(t) ? edoOf(t) : null;
}

/** The EDO a generator wraps its colours to under a tuning, or null if it does not. */
export function wrapPeriod(g: GeneratorParams, pitchGen?: Pick<PitchGenerator, "tuning">): number | null {
  if (g.scheme !== "accidental" || !g.wrapEdo || !pitchGen) return null;
  return wrapEdoOf(pitchGen.tuning);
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
 * The chain-of-fifths position where each partition starts, for the cycle that
 * contains the anchor. Add or subtract the total width for the other cycles.
 */
export function partitionStarts(p: GeneratorParams): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const part of p.partitions) {
    starts.push(at);
    at += part.width;
  }
  const k = mod(p.anchorPartition ?? 0, Math.max(1, starts.length));
  const shift = (p.anchorLetter ?? 0) - (starts[k] ?? 0);
  return starts.map((s) => s + shift);
}

/** Which partition a chain-of-fifths position falls in. */
export function partitionIndexAt(p: GeneratorParams, fifths: number): number {
  const starts = partitionStarts(p);
  const total = p.partitions.reduce((sum, part) => sum + part.width, 0);
  const pos = mod(fifths - starts[0], total);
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
 * the chain of fifths, with any symmetry written out, the piano scheme spelled
 * as partitions and wrapped rows as a wrap window. Not limited to what one
 * frame holds: `colourFrame` checks that.
 */
export interface ColourScheme {
  kind: "levels" | "partitions";
  /** At full brightness. Levels cycle through them; each partition has one. */
  colours: string[];
  /** Partitions only: fifths in each. */
  widths: number[];
  /** Levels: the accidental given colours[0]. Partitions: where partition 0 starts (F = 0). */
  start: number;
  /** Fold the chain into this window before colouring, or null. */
  wrap: { period: number; origin: number } | null;
  /** Letters to lighten, a bit each, counted from F as Xentonal counts them. */
  lighten: number;
  lightenPct: number;
  brightness: number;
}

/** A mask over C D E F G A B (bit 0 = C) as one over F G A B C D E (bit 0 = F). */
function lettersFromF(pc7Mask: number): number {
  let out = 0;
  for (let i = 0; i < 7; i++) if ((pc7Mask >> i) & 1) out |= 1 << ((i + 4) % 7);
  return out;
}

export function colourScheme(generator: GeneratorParams, pitchGen: PitchGenerator): ColourScheme {
  let p = expandSymmetric(generator);
  if (p.scheme === "piano") {
    p = {
      ...p,
      scheme: "partitions",
      partitions: pianoPartitions(p.piano ?? DEFAULT_GENERATOR.piano),
      anchorLetter: 0,
      anchorPartition: 0,
    };
  }
  // Landmarks name letters of the diatonic, so a scale of any other size gets none.
  const common = {
    lighten: hasDiatonicLetters(pitchGen.tuning) ? lettersFromF(lightenMask(p, pitchGen.layout)) : 0,
    lightenPct: Math.round(lightenPercent(p, pitchGen.layout)),
    brightness: Math.round(p.brightness),
  };
  if (usesPartitions(p)) {
    return {
      ...common,
      kind: "partitions",
      colours: p.partitions.map((part) => part.color),
      widths: p.partitions.map((part) => part.width),
      start: partitionStarts(p)[0],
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
    wrap: period === null ? null : { period, origin: edoWrap(period).origin },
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
 * of the chain of fifths that the note `pitchGen` puts on that key falls in,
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
