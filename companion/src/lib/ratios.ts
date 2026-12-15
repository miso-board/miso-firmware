// Just ratios a selected scale's box can mark under the generator ruler: every p/q in lowest terms,
// p and q up to a limit, that falls strictly inside the period. Simplest
// first, by Tenney height p·q, so that where two labels would overlap the
// simpler keeps its place.

/** A just ratio p/q and its width in cents. */
export interface JustRatio {
  p: number;
  q: number;
  cents: number;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** The ratios p/q, p and q at most `limit`, wider than a unison and narrower than `period` cents. */
export function justRatios(period: number, limit = 15): JustRatio[] {
  const out: JustRatio[] = [];
  for (let q = 1; q <= limit; q++) {
    for (let p = q + 1; p <= limit; p++) {
      if (gcd(p, q) !== 1) continue;
      const cents = 1200 * Math.log2(p / q);
      if (cents < period - 1e-9) out.push({ p, q, cents });
    }
  }
  return out.sort((a, b) => a.p * a.q - b.p * b.q || a.p - b.p);
}
