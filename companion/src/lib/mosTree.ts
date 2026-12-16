// The MOS scales of every depth, laid out by generator: the Stern–Brocot tree
// of docs/mos-math.md §1, cut into boxes.
//
// A node at depth d is M = [a b; c d'] (Xentonal's Mos.m), whose generators
// g/p lie between b/d' and a/c. Its mediant (a+b)/(c+d') splits that range in
// two: below it the descent's next move is L (step y large), above it R (step
// x large). Each half is one box: the scale at depth d for every generator in
// it, with c+d' notes. At the mediant itself the scale is equal-stepped.
//
// Pure, so the checks can hold it against Xentonal's own descent.

import catalog from "../data/mos-catalog.json" with { type: "json" };

/** One scale's box: the generators (as fractions of the period) that give it at its depth. */
export interface MosBox {
  depth: number;
  /** Lower and upper generator bound, as fractions of the period. */
  lo: number;
  hi: number;
  large: number;
  small: number;
  /** The descent's next move: R where step x is large, L where step y is. */
  next: "L" | "R";
  /**
   * The node, M = [a b; c d] (Xentonal's Mos.m): the generator is a·x + b·y
   * and the period c·x + d·y, x and y the two steps.
   */
  m: { a: number; b: number; c: number; d: number };
}

/** What the catalogue knows of a scale, keyed by its signature ("5L 2s"). */
export interface MosInfo {
  name?: string;
}

const CATALOG = catalog as Record<string, MosInfo>;

export function signatureOf(b: Pick<MosBox, "large" | "small">): string {
  return `${b.large}L ${b.small}s`;
}

/** The catalogue entry for a scale, if it has one. */
export function mosInfo(b: Pick<MosBox, "large" | "small">): MosInfo | null {
  return CATALOG[signatureOf(b)] ?? null;
}

/**
 * Every box from depth 1 to `maxDepth` that overlaps [from, to] (fractions of
 * the period) and is at least `minWidth` wide: the tree is walked only where a
 * box would show, so a narrow view of a deep tree stays cheap.
 *
 * Given `edo`, only the boxes some generator k\\edo lies strictly inside: the
 * scales that EDO's own generators make, both steps a whole number of its
 * steps and neither of them nothing. A box's ends are left out, as there the
 * scale is equal-stepped (the EDO itself, or a smaller one) or a step is gone.
 * Where a node's whole range holds no k\\edo, nothing under it does either, so
 * the walk stops there.
 */
export function mosBoxes(maxDepth: number, from = 0, to = 1, minWidth = 0, edo?: number): MosBox[] {
  const out: MosBox[] = [];
  // Depth 0 is the identity: generators from 0/1 to 1/0, the first step always L.
  const walk = (a: number, b: number, c: number, d: number, depth: number) => {
    if (depth > maxDepth) return;
    const lo = b / d, hi = c === 0 ? 1 : Math.min(1, a / c), mid = (a + b) / (c + d);
    if (hi < from || lo > to || hi - lo < minWidth) return;
    if (edo !== undefined && edoStepsBetween(b, d, a, c, edo) === null) return;
    if (depth > 0) {
      // Below the mediant the next move is L, and step y (d of them) is large.
      const m = { a, b, c, d };
      const boxes: MosBox[] = [
        { depth, lo, hi: mid, large: d, small: c, next: "L", m },
        { depth, lo: mid, hi, large: c, small: d, next: "R", m },
      ];
      for (const box of boxes) if (edo === undefined || edoSupport(box, edo) !== null) out.push(box);
    }
    walk(a + b, b, c + d, d, depth + 1); // M·L
    if (depth > 0) walk(a, a + b, c, c + d, depth + 1); // M·R; from the identity, g < p rules it out
  };
  walk(1, 0, 0, 1, 0);
  return out;
}

/**
 * The k with pn/pd < k/n < qn/qd, and 0 < k < n, as a range; null if there
 * are none. A qd of 0 is the top of the period.
 */
function edoStepsBetween(pn: number, pd: number, qn: number, qd: number, n: number): { min: number; max: number } | null {
  const min = Math.max(1, Math.floor((pn * n) / pd) + 1);
  const max = qd === 0 ? n - 1 : Math.min(n - 1, Math.ceil((qn * n) / qd) - 1);
  return min <= max ? { min, max } : null;
}

/**
 * The generators k\\n strictly inside a box, as a range of k: those whose
 * scale at the box's depth is the box's, both steps at least one step of n.
 * Null if there are none. (Xentonal's Mos.edoSupport, unnormalised: both
 * halves of the period.)
 */
export function edoSupport(box: MosBox, n: number): { min: number; max: number } | null {
  const { a, b, c, d } = box.m;
  return box.next === "L"
    ? edoStepsBetween(b, d, a + b, c + d, n)
    : edoStepsBetween(a + b, c + d, a, c, n);
}

/** The deepest depth, up to `cap`, at which some generator of `n`-EDO makes a box. */
export function edoDepth(n: number, cap: number): number {
  let deepest = 0;
  for (const b of mosBoxes(cap, 0, 1, 0, n)) deepest = Math.max(deepest, b.depth);
  return deepest;
}

export function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** A generator of k steps of n equal divisions of the period: k\n. */
export interface EdoGenerator {
  steps: number;
  edo: number;
}

/**
 * The EDO generators k\n, n up to `maxEdo`, from `from` to `to` (fractions of
 * the period, both ends included: a box's ends are its equal-stepped scales),
 * smallest EDO first. Each generator once, in its smallest EDO: 14\24 is 7\12.
 */
export function edoGenerators(from: number, to: number, maxEdo: number): EdoGenerator[] {
  const out: EdoGenerator[] = [];
  const eps = 1e-12;
  for (let n = 2; n <= maxEdo; n++) {
    const k0 = Math.max(1, Math.ceil(from * n - eps)), k1 = Math.min(n - 1, Math.floor(to * n + eps));
    for (let k = k0; k <= k1; k++) if (gcd(k, n) === 1) out.push({ steps: k, edo: n });
  }
  return out;
}

/**
 * The sizes of a box's large and small steps, in steps of the EDO, when its
 * generator is k\\n: 2 and 1 for 7\\12 in 5L 2s. The generator and period are
 * a·x + b·y = k and c·x + d·y = n; M is unimodular, so x = d·k − b·n and
 * y = a·n − c·k. At the box's ends one is the other (1:1, equal-stepped) or
 * the small step is nothing (1:0).
 */
export function stepSizes(box: MosBox, g: EdoGenerator): { large: number; small: number } {
  const { a, b, c, d } = box.m;
  const x = d * g.steps - b * g.edo, y = a * g.edo - c * g.steps;
  return box.next === "R" ? { large: x, small: y } : { large: y, small: x };
}

/** A metallic mean: the root of r² = n·r + 1 above 1, (n + √(n² + 4))/2. */
export interface MetallicMean {
  name: "gold" | "silver" | "bronze";
  symbol: string;
  value: number;
}

export const METALLIC_MEANS: readonly MetallicMean[] = [1, 2, 3].map((n, i) => ({
  name: (["gold", "silver", "bronze"] as const)[i],
  symbol: ["φ", "σ", "β"][i],
  value: (n + Math.sqrt(n * n + 4)) / 2,
}));

/**
 * The generator, as a fraction of the period, at which a box's large step is
 * `ratio` times its small one. With M = [a b; c d], the generator is a·x + b·y
 * and the period c·x + d·y; put x = r·y where x is the large step (y = r·x
 * where y is) and the step size cancels: (a·r + b)/(c·r + d), or
 * (a + b·r)/(c + d·r). For 5L 2s and the golden mean, (3φ + 1)/(5φ + 2).
 */
export function generatorForRatio(box: MosBox, ratio: number): number {
  const { a, b, c, d } = box.m;
  return box.next === "R" ? (a * ratio + b) / (c * ratio + d) : (a + b * ratio) / (c + d * ratio);
}

/** One step of a scale: its width in cents, and whether it is a large one. */
export interface ScaleStep {
  cents: number;
  large: boolean;
}

/**
 * The steps of the `notes`-note scale a generator of `generator` cents makes
 * in a period of `period`, from the reference up: the notes are the chain 0,
 * g, 2g, … (notes − 1)·g, each taken within the period, with g as given (a
 * fifth gives LLLsLLs, a fourth sLLsLLL). Where every step is the same size,
 * none is large.
 */
export function scaleSteps(period: number, generator: number, notes: number): ScaleStep[] {
  if (!(period > 0) || !(notes >= 1)) return [];
  const d: number[] = [];
  for (let k = 0; k < notes; k++) d.push(((k * generator) % period + period) % period);
  d.sort((a, b) => a - b);
  const widths = d.map((v, i) => (i + 1 < d.length ? d[i + 1] : period) - v);
  const lo = Math.min(...widths), hi = Math.max(...widths);
  const tol = 1e-6 * period;
  return widths.map((cents) => ({ cents, large: hi - lo > tol && cents > (lo + hi) / 2 }));
}

/**
 * How hard a box's scale is at a generator (a fraction of the period): 0 at
 * its equal-stepped end, where L = s, rising evenly with the generator to 1 at
 * its other end, where the small step is gone.
 */
export function hardness(box: MosBox, f: number): number {
  const soft = generatorForRatio(box, 1);
  const hard = box.next === "R" ? box.m.a / box.m.c : box.m.b / box.m.d;
  const t = (f - soft) / (hard - soft);
  return Math.min(1, Math.max(0, t));
}
