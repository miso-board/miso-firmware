// Named temperaments as ranges of generator, for the band a selected scale's
// box shows under the generator ruler. The data, and where it comes from, is
// in src/data/temperaments.json.

import data from "../data/temperaments.json" with { type: "json" };

/** A bound as the data gives it: an EDO step of the period, "k\n", or cents. */
type Bound = string | number;

export interface Temperament {
  name: string;
  /** The period it is a temperament of, in cents. */
  period: number;
  /** The generator range, in cents. */
  lo: number;
  hi: number;
  /** The bounds as written, for showing: "11\19" or "703.44¢". */
  loLabel: string;
  hiLabel: string;
  colour: string;
  /** The commas it tempers out, as ratios. */
  commas: string[];
  wiki?: string;
}

function cents(b: Bound, period: number): number {
  if (typeof b === "number") return b;
  const m = /^(\d+)\\(\d+)$/.exec(b);
  if (!m) throw new Error(`temperaments.json: a bound "${b}" is neither cents nor k\\n`);
  return (Number(m[1]) / Number(m[2])) * period;
}

const label = (b: Bound) => (typeof b === "number" ? `${b}¢` : b);

/** Every temperament in the data, in its order there. */
export const TEMPERAMENTS: readonly Temperament[] = data.temperaments.map((t) => {
  const period = "period" in t && typeof t.period === "number" ? t.period : 1200;
  return {
    name: t.name,
    period,
    lo: cents(t.from, period),
    hi: cents(t.to, period),
    loLabel: label(t.from),
    hiLabel: label(t.to),
    colour: t.colour,
    commas: t.commas,
    wiki: t.wiki,
  };
});

/** A temperament placed under a box: its range there, and its row in the band. */
export interface PlacedTemperament extends Temperament {
  /** True where this is the range mirrored about half the period: the period less the generator. */
  mirrored: boolean;
  lane: number;
}

/**
 * The temperaments of `period` whose generator range overlaps lo–hi (cents),
 * as given or mirrored about half the period (a generator g and the period
 * less g make the same scales, so a temperament of fifths is one of fourths
 * too). Each is given a lane, the lowest whose ranges it does not overlap, so
 * that overlapping ranges sit one under another.
 */
export function temperamentsIn(period: number, lo: number, hi: number): PlacedTemperament[] {
  const found: PlacedTemperament[] = [];
  for (const t of TEMPERAMENTS) {
    if (Math.abs(t.period - period) > 0.01) continue;
    const direct = t.lo < hi && t.hi > lo;
    const mlo = period - t.hi, mhi = period - t.lo;
    const mirror = mlo < hi && mhi > lo && !(Math.abs(mlo - t.lo) < 1e-9 && Math.abs(mhi - t.hi) < 1e-9);
    if (direct) found.push({ ...t, mirrored: false, lane: 0 });
    if (mirror) {
      found.push({
        ...t, lo: mlo, hi: mhi, mirrored: true, lane: 0,
        loLabel: mirrorLabel(t.hiLabel, period), hiLabel: mirrorLabel(t.loLabel, period),
      });
    }
  }
  found.sort((a, b) => a.lo - b.lo || a.hi - b.hi);
  const ends: number[] = []; // per lane, where its last range ends
  const eps = 1e-6;
  for (const t of found) {
    let lane = ends.findIndex((end) => end <= t.lo + eps);
    if (lane < 0) lane = ends.push(t.hi) - 1;
    else ends[lane] = t.hi;
    t.lane = lane;
  }
  return found;
}

/** A bound's label for the mirrored range: k\n becomes (n−k)\n, cents the period less them. */
function mirrorLabel(l: string, period: number): string {
  const m = /^(\d+)\\(\d+)$/.exec(l);
  if (m) return `${Number(m[2]) - Number(m[1])}\\${m[2]}`;
  const c = parseFloat(l);
  return `${+(period - c).toFixed(6)}¢`;
}

/** How many lanes some placed temperaments take. */
export const laneCount = (ts: readonly PlacedTemperament[]) => ts.reduce((n, t) => Math.max(n, t.lane + 1), 0);
