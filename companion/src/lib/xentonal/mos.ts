// MOS scales by Stern–Brocot descent (c/include/mos.h, plus the MOS-side
// functions of c/include/colour.h, notation.h and edo.h).
//
// A Mos is the node M = [a b; c d] at some depth for a tuning, with the
// descent's next move. Methods return null where the C returns false.

import { Interval, type FinePitch, type Pitch } from "./interval.ts";
import { attempt, compareProducts, dot, f32, fail, floorDiv, floorMod, int, mul } from "./num.ts";
import type { Tuning } from "./tuning.ts";
import { DESCENT_TOLERANCE, MAX_DEPTH, type Chain, type Descent, type Map2D, type Name, type Origins, type Steps } from "./types.ts";
import * as colour from "./colour.ts";
import * as notation from "./notation.ts";

const IDENTITY: Map2D = { m00: 1, m01: 0, m10: 0, m11: 1 };

/** Compares the tuning with M's mediant without dividing (§1, C31). */
function compare(t: Tuning, m: Map2D): Descent {
    const n = m.m10 + m.m11, s = m.m00 + m.m01;
    if (t.edo > 0) {
        const c = compareProducts(t.steps, n, t.edo, s);
        return c === 0 ? "HALT" : c < 0 ? "L" : "R";
    }
    const q = f32(f32(t.generator * f32(n)) - f32(t.period * f32(s)));
    const tol = f32(f32(DESCENT_TOLERANCE * t.period) * f32(n));
    if (q <= tol && q >= -tol) return "HALT";
    return q < 0 ? "L" : "R";
}

/** M·L or M·R. */
function step(m: Map2D, next: Descent): Map2D {
    return next === "L"
        ? { m00: m.m00 + m.m01, m01: m.m01, m10: m.m10 + m.m11, m11: m.m11 }
        : { m00: m.m00, m01: m.m01 + m.m00, m10: m.m10, m11: m.m11 + m.m10 };
}

type PitchLike = { readonly p: number; readonly g: number };

/** Validates a (p, g) argument: both 32-bit integers. */
function pg<T extends PitchLike>(u: T, what = "pitch"): T {
    int(u.p, `${what}.p`);
    int(u.g, `${what}.g`);
    return u;
}

export class Mos {
    /** M = [a b; c d] = [m00 m01; m10 m11]. */
    readonly m: Map2D;
    readonly depth: number;
    /** The descent's next move: R if step x is large, L if y is, HALT if equal. */
    readonly next: Descent;

    private constructor(m: Map2D, depth: number, next: Descent) {
        this.m = m;
        this.depth = depth;
        this.next = next;
    }

    /** The MOS at `depth` of the descent for t. Null past the halt or MAX_DEPTH. */
    static fromTuning(t: Tuning, depth: number): Mos | null {
        int(depth, "depth");
        if (depth < 0 || depth > MAX_DEPTH) return null;
        let m = IDENTITY;
        let next = compare(t, m);
        for (let i = 0; i < depth; i++) {
            if (next === "HALT") return null;
            m = step(m, next);
            next = compare(t, m);
        }
        return new Mos(m, depth, next);
    }

    /** The depth at which t's descent halts (an equal-stepped MOS), or null past MAX_DEPTH. */
    static haltDepth(t: Tuning): number | null {
        let m = IDENTITY;
        for (let depth = 0; ; depth++) {
            const next = compare(t, m);
            if (next === "HALT") return depth;
            if (depth === MAX_DEPTH) return null;
            m = step(m, next);
        }
    }

    /** N = c + d: notes per period. */
    get notes(): number {
        return this.m.m10 + this.m.m11;
    }

    /** σ: +1 if step x is large, −1 if step y is, 0 if equal-stepped. */
    get sigma(): number {
        return this.next === "R" ? 1 : this.next === "L" ? -1 : 0;
    }

    /** Large and small step counts per period, e.g. 5 and 2. Null if equal-stepped. */
    get signature(): { large: number; small: number } | null {
        const s = this.sigma;
        if (s === 0) return null;
        return s > 0 ? { large: this.m.m10, small: this.m.m11 } : { large: this.m.m11, small: this.m.m10 };
    }

    /** Step x = (−b, d). */
    get stepX(): Interval {
        return new Interval(-this.m.m01 + 0, this.m.m11);
    }

    /** Step y = (a, −c). */
    get stepY(): Interval {
        return new Interval(this.m.m00, -this.m.m10 + 0);
    }

    /** The chroma L − s = (−σ·(a+b), σ·N). Null if equal-stepped. */
    get chroma(): Interval | null {
        const s = this.sigma;
        if (s === 0) return null;
        return new Interval(-s * (this.m.m00 + this.m.m01) + 0, s * this.notes + 0);
    }

    /** Canonical to step coordinates: B·i, B = [c a; d b]. */
    toSteps(i: PitchLike): Steps | null {
        pg(i, "interval");
        const { m00: a, m01: b, m10: c, m11: d } = this.m;
        return attempt(() => ({ x: dot(c, i.p, a, i.g), y: dot(d, i.p, b, i.g) }));
    }

    /** Step to canonical coordinates: B⁻¹·s, B⁻¹ = [−b a; d −c]. */
    fromSteps(s: Steps): Interval | null {
        const { m00: a, m01: b, m10: c, m11: d } = this.m;
        int(s.x, "x");
        int(s.y, "y");
        return attempt(() => new Interval(dot(-b, s.x, a, s.y), dot(d, s.x, -c, s.y)));
    }

    /** Steps of either size spanned: N·p + (a+b)·g. */
    stepspan(i: PitchLike): number | null {
        pg(i, "interval");
        return attempt(() => dot(this.notes, i.p, this.m.m00 + this.m.m01, i.g));
    }

    /** The scale degree: stepspan mod N. */
    degree(p: Pitch): number | null {
        const span = this.stepspan(p);
        return span === null ? null : floorMod(span, this.notes);
    }

    /** σ·floordiv(genspan, N), with σ = +1 when equal-stepped. */
    accidental(p: Pitch): number | null {
        const s = this.sigma === 0 ? 1 : this.sigma;
        return attempt(() => mul(s, floorDiv(p.g, this.notes)));
    }

    // ---- EDO (c/include/edo.h) ----

    /** Step sizes in edosteps of an exact tuning: x = d·k − b·n, y = a·n − c·k. */
    edoSteps(t: Tuning): { x: number; y: number } | null {
        if (t.edo <= 0) return null;
        const { m00: a, m01: b, m10: c, m11: d } = this.m;
        return attempt(() => ({ x: dot(d, t.steps, -b, t.edo), y: dot(a, t.edo, -c, t.steps) }));
    }

    /** The normalised generators of `edo`-edo that keep this MOS (C22). */
    edoSupport(edo: number): { min: number; max: number } | null {
        int(edo, "edo");
        const { m00: a, m01: b, m10: c, m11: d } = this.m;
        if (edo < 2) return null;
        return attempt(() => {
            const bn = mul(b, edo), an = mul(a, edo);
            let lo = floorDiv(bn, d) + 1;
            let hi = c === 0 ? edo - 1 : -floorDiv(-an, c) - 1;
            lo = Math.max(lo, Math.floor(edo / 2) + (edo % 2));
            hi = Math.min(hi, edo - 1);
            if (lo > hi) fail();
            return { min: lo, max: hi };
        });
    }

    // ---- colouring (c/include/colour.h) ----

    /** The letter of u/den: stepspan mod N, over den, in [0, N·den) (C17). */
    letter(u: PitchLike, den = 1): number | null {
        return attempt(() => colour.letter(this, int(den, "den"), pg(u)));
    }

    /** The origin of chain t (§5.2): explicit, or by rule; named by default (C35). */
    chainOrigin(t: Chain, den = 1, origins?: Origins): number | null {
        return attempt(() => colour.chainOrigin(this, int(den, "den"), pg(t, "chain"), origins));
    }

    /** u/den's chain, and its position (u_g − G_t)/den along it. */
    chainPosition(u: PitchLike, den = 1, origins?: Origins): { chain: Chain; position: number } | null {
        return attempt(() => colour.chainPosition(this, int(den, "den"), pg(u), origins));
    }

    /** σ·floordiv(position, N), with σ = +1 when equal-stepped (C18, C30). */
    level(position: number): number | null {
        int(position, "position");
        return attempt(() => colour.level(this, position));
    }

    // ---- names (c/include/notation.h) ----

    /** The natural with letter stepspan `letterSpan` (any int). */
    natural(letterSpan: number): Pitch | null {
        return attempt(() => notation.natural(this, int(letterSpan, "letterSpan")));
    }

    /** The name of u/den (C34); a plain pitch with den 1. */
    name(u: PitchLike, den = 1): Name | null {
        return attempt(() => notation.name(this, int(den, "den"), pg(u)));
    }

    /** The fine pitch, over den, that a name stands for. */
    pitchOf(n: Name, den = 1): FinePitch | null {
        return attempt(() => notation.fromName(this, int(den, "den"), n));
    }
}
