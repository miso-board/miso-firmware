// Tunings (c/include/tuning.h, and the tuning half of c/include/edo.h).
//
// A Tuning is exact (steps\edo of the period) or in cents. Either way it is
// normalised on construction to p/2 <= g < p (§7.4), so g and p − g give the
// same coordinates. Cents are single-precision floats, as in the C.

import { attempt, add, dot, f32, fail, float, floorDiv, gcd, int, mul } from "./num.ts";
import type { Mos } from "./mos.ts";
import type { Keep } from "./types.ts";

const FLT_MAX = 3.4028234663852886e38;

export class Tuning {
    /** Cents. */
    readonly period: number;
    /** Cents; derived from steps\edo when exact. */
    readonly generator: number;
    /** Exact only: the generator is steps\edo of the period; 0 in cents. */
    readonly steps: number;
    /** > 0: exact; 0: in cents. */
    readonly edo: number;

    private constructor(period: number, generator: number, steps: number, edo: number) {
        this.period = period;
        this.generator = generator;
        this.steps = steps;
        this.edo = edo;
    }

    /** Validates and normalises, as the C's xt_tuning_normalise. */
    private static normalise(period: number, generator: number, steps: number, edo: number): Tuning | null {
        if (!(period > 0 && period <= FLT_MAX)) return null;
        if (edo > 0) {
            if (steps <= 0 || steps >= edo) return null;
            if (steps < edo - steps) steps = edo - steps;
            generator = f32(f32(period * f32(steps)) / f32(edo));
        } else {
            if (edo < 0 || !(generator > 0 && generator < period)) return null;
            if (generator < f32(period - generator)) generator = f32(period - generator);
            steps = 0;
        }
        if (!(generator > 0 && generator < period)) return null;
        return new Tuning(period, generator, steps, edo);
    }

    /** A tuning in cents. Null unless 0 < generator < period and the period is finite. */
    static fromCents(period: number, generator: number): Tuning | null {
        return Tuning.normalise(float(period, "period"), float(generator, "generator"), 0, 0);
    }

    /** The exact tuning steps\edo of the period. Null unless 0 < steps < edo. */
    static fromEdo(steps: number, edo: number, period = 1200): Tuning | null {
        return Tuning.normalise(float(period, "period"), 0, int(steps, "steps"), int(edo, "edo"));
    }

    get isExact(): boolean {
        return this.edo > 0;
    }

    /** An interval or pitch (p, g) in edosteps: n·p + k·g (C25). Null in cents. */
    edoSteps(i: { readonly p: number; readonly g: number }): number | null {
        int(i.p, "p");
        int(i.g, "g");
        if (this.edo <= 0) return null;
        return attempt(() => dot(this.edo, i.p, this.steps, i.g));
    }

    /** A fine pitch or interval u/den in steps of (n·den)-edo (C25). */
    fineEdoSteps(u: { readonly p: number; readonly g: number }, den: number): number | null {
        int(u.p, "p");
        int(u.g, "g");
        if (int(den, "den") <= 0 || this.edo <= 0) return null;
        return attempt(() => dot(this.edo, u.p, this.steps, u.g));
    }

    /** Positions along a chain repeat pitch class every edo / gcd(steps, edo) (C33). */
    get wrapPeriod(): number | null {
        return this.edo > 0 ? this.edo / gcd(this.steps, this.edo) : null;
    }

    /**
     * The nearest generator of `edo`-edo (C24), as an exact tuning with this
     * period. Ties round up. "mos" keeps `mos` (the MOS this tuning plays);
     * "large-step" also keeps which step is large. Null if nothing qualifies.
     */
    nearestInEdo(edo: number, keep: Keep = "none", mos?: Mos): Tuning | null {
        int(edo, "edo");
        if (keep !== "none" && mos === undefined)
            throw new TypeError("xentonal: nearestInEdo needs the MOS to keep");
        if (edo < 2) return null;
        return attempt(() => {
            let k: number;
            if (this.edo > 0) {
                const num = add(mul(2, mul(this.steps, edo)), this.edo);
                k = floorDiv(num, mul(2, this.edo));
            } else {
                const x = f32(f32(this.generator / this.period) * f32(edo));
                if (!(x < f32(2.0e9))) fail();
                k = Math.trunc(f32(x + f32(0.5)));
            }
            let lo: number, hi: number;
            if (keep === "none") {
                lo = Math.floor(edo / 2) + (edo % 2);
                hi = edo - 1;
            } else {
                const m = mos as Mos;
                const range = m.edoSupport(edo);
                if (range === null) fail();
                [lo, hi] = [range.min, range.max];
                const sigma = m.sigma;
                if (keep === "large-step" && sigma !== 0) {
                    const ns = mul(edo, m.m.m00 + m.m.m01);
                    if (sigma > 0) lo = Math.max(lo, floorDiv(ns, m.notes) + 1);
                    else hi = Math.min(hi, -floorDiv(-ns, m.notes) - 1);
                    if (lo > hi) fail();
                }
            }
            k = Math.min(Math.max(k, lo), hi);
            return Tuning.fromEdo(k, edo, this.period) ?? fail();
        });
    }
}
