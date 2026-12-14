// Names (c/src/notation.c; mos-math.md §5.3). Internal: these throw FAIL,
// and Mos's methods turn that into null.

import { FinePitch, Pitch } from "./interval.ts";
import { add, dot, fail, floorDiv, floorMod, modInverse, mul, mulMod, sub, truncDiv } from "./num.ts";
import type { Mos } from "./mos.ts";
import type { Name } from "./types.ts";

type PitchLike = { readonly p: number; readonly g: number };

/** σ with the halt taken as +1 (§5.2). */
export function orientation(m: Mos): number {
    return m.sigma === 0 ? 1 : m.sigma;
}

/** The large-step count of (up, ug): n_x if σ = +1, else n_y. */
function largeCount(m: Mos, sigma: number, up: number, ug: number): number {
    return sigma > 0 ? dot(m.m.m10, up, m.m.m00, ug) : dot(m.m.m11, up, m.m.m01, ug);
}

export function natural(m: Mos, letterSpan: number): Pitch {
    const n = m.notes, s = m.m.m00 + m.m.m01;
    const e = mulMod(floorMod(letterSpan, n), modInverse(floorMod(s, n), n), n);
    const rest = sub(letterSpan, mul(s, e));
    return new Pitch(truncDiv(rest, n), e);
}

export function name(m: Mos, den: number, u: PitchLike): Name {
    const n = m.notes, s = m.m.m00 + m.m.m01, sigma = orientation(m);
    if (den <= 0) fail();
    const span = dot(n, u.p, s, u.g);
    const letterSpan = floorDiv(span, den);
    const nat = natural(m, letterSpan);
    const k = largeCount(m, sigma, u.p, u.g);
    const kNat = largeCount(m, sigma, nat.p, nat.g);
    const chroma = sub(k, mul(den, kNat));
    return {
        letter: floorMod(letterSpan, n),
        period: floorDiv(letterSpan, n),
        fraction: floorMod(span, den),
        chroma,
    };
}

export function fromName(m: Mos, den: number, nm: Name): FinePitch {
    const n = m.notes, s = m.m.m00 + m.m.m01, sigma = orientation(m);
    for (const v of [nm.letter, nm.period, nm.fraction, nm.chroma])
        if (!Number.isInteger(v)) throw new RangeError("xentonal: name fields must be integers");
    if (den <= 0 || nm.letter < 0 || nm.letter >= n || nm.fraction < 0 || nm.fraction >= den) fail();
    const letterSpan = add(mul(nm.period, n), nm.letter);
    const nat = natural(m, letterSpan);
    const small = sigma > 0 ? m.stepY : m.stepX;
    let bp = mul(den, nat.p), bg = mul(den, nat.g);
    const fp = mul(nm.fraction, small.p), fg = mul(nm.fraction, small.g);
    const cp = mul(nm.chroma, -sigma * s), cg = mul(nm.chroma, sigma * n);
    bp = add(add(bp, fp), cp);
    bg = add(add(bg, fg), cg);
    return new FinePitch(bp, bg);
}
