// Colouring (c/src/colour.c; mos-math.md §5.1–5.2). The MOS-dependent parts
// are reached through Mos's methods; chainOf, chainPartition and chainWrap
// don't need a MOS and are exported from the package directly.

import { add, attempt, dot, fail, floorDiv, floorMod, int, modInverse, mul, mulMod, sub, truncDiv } from "./num.ts";
import type { Mos } from "./mos.ts";
import { name, natural } from "./notation.ts";
import type { Chain, Origins } from "./types.ts";

type PitchLike = { readonly p: number; readonly g: number };

/** g mod dn, normalised into (−dn/2, dn/2], rounding a tie up. */
function normaliseOrigin(g: number, dn: number): number {
    const r = floorMod(g, dn);
    return r * 2 > dn ? r - dn : r;
}

export function letter(m: Mos, den: number, u: PitchLike): number {
    const n = m.notes, s = m.m.m00 + m.m.m01;
    if (den <= 0) fail();
    const nd = mul(n, den);
    return floorMod(dot(n, u.p, s, u.g), nd);
}

function chainOfRaw(den: number, u: PitchLike): Chain {
    if (den <= 0) fail();
    return { p: floorMod(u.p, den), g: floorMod(u.g, den) };
}

export function chainOrigin(m: Mos, den: number, t: Chain, origins?: Origins): number {
    const n = m.notes, s = m.m.m00 + m.m.m01;
    if (den <= 0 || t.p < 0 || t.p >= den || t.g < 0 || t.g >= den) fail();
    const dn = mul(den, n);
    const rule = origins?.rule ?? "named";
    for (const e of origins?.explicit ?? []) {
        if (e.chain.p !== t.p || e.chain.g !== t.g) continue;
        int(e.origin, "origin");
        if (floorMod(e.origin, den) !== t.g) fail(); // not on this chain
        return normaliseOrigin(e.origin, dn);
    }
    if (rule === "named") {
        // C35: G = t_g − den·e_0 − σ·den·N·floordiv(chroma_0, den).
        const nm = name(m, den, t);
        const nat = natural(m, nm.letter);
        const sigma = m.sigma === 0 ? 1 : m.sigma;
        const g = sub(t.g, mul(den, nat.g));
        return sub(g, mul(mul(sigma, floorDiv(nm.chroma, den)), dn));
    }
    if (rule !== "raised" && rule !== "lowered") fail();
    // C32: the raised member has stepspan numerator in [0, den).
    const span = dot(n, t.p, s, t.g);
    let j = floorMod(floorDiv(span, den), n);
    j = (n - j) % n;
    if (rule === "lowered" && floorMod(span, den) !== 0) j = j === 0 ? n - 1 : j - 1;
    const k = mulMod(j, modInverse(floorMod(s, n), n), n);
    return normaliseOrigin(t.g + den * k, dn);
}

export function chainPosition(m: Mos, den: number, u: PitchLike, origins?: Origins): { chain: Chain; position: number } {
    const chain = chainOfRaw(den, u);
    const origin = chainOrigin(m, den, chain, origins);
    return { chain, position: truncDiv(sub(u.g, origin), den) };
}

export function level(m: Mos, position: number): number {
    const sigma = m.sigma === 0 ? 1 : m.sigma;
    return mul(sigma, floorDiv(position, m.notes));
}

/** The chain u/den is on: (u_p mod den, u_g mod den). Null if den <= 0. */
export function chainOf(u: PitchLike, den = 1): Chain | null {
    int(u.p, "pitch.p");
    int(u.g, "pitch.g");
    return attempt(() => chainOfRaw(int(den, "den"), u));
}

/**
 * Which run of a partition a chain position falls in: runs of widths[0],
 * widths[1], ... generators from `origin`, repeating. Null if there are no
 * widths, a width is below 1, or on overflow.
 */
export function chainPartition(position: number, origin: number, widths: readonly number[]): number | null {
    int(position, "position");
    int(origin, "origin");
    return attempt(() => {
        if (widths.length < 1) fail();
        let total = 0;
        for (const w of widths) {
            if (int(w, "width") < 1) fail();
            total = add(total, w);
        }
        const pos = floorMod(sub(position, origin), total);
        let end = 0;
        for (let i = 0; i < widths.length; i++) {
            end += widths[i];
            if (pos < end) return i;
        }
        return fail();
    });
}

/** origin + mod(position − origin, period): wrap to EDO (C33). Null if period < 1. */
export function chainWrap(position: number, origin: number, period: number): number | null {
    int(position, "position");
    int(origin, "origin");
    int(period, "period");
    return attempt(() => {
        if (period < 1) fail();
        return add(origin, floorMod(sub(position, origin), period));
    });
}
