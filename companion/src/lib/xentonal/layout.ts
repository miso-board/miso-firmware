// Layouts (c/include/layout.h; mos-math.md §4): key vectors K and step
// vectors V give pitch(k) = (den·anchor + map·(k − anchorKey)) / den, with
// map = B⁻¹·V·adj(K) reduced over den = |det K|.

import { FinePitch, type Pitch } from "./interval.ts";
import { INT_MIN, add, attempt, dot, fail, gcd, int, mul, neg, sub, truncDiv } from "./num.ts";
import type { Mos } from "./mos.ts";
import type { Tuning } from "./tuning.ts";
import type { Key, Map2D } from "./types.ts";

function gcd3(a: number, b: number, c: number): number {
    if (a === INT_MIN || b === INT_MIN || c === INT_MIN) fail();
    return gcd(gcd(a, b), c);
}

const det = (m: Map2D): number => dot(m.m00, m.m11, -m.m01, m.m10);
const adj = (m: Map2D): Map2D => ({ m00: m.m11, m01: neg(m.m01), m10: neg(m.m10), m11: m.m00 });

function matMul(a: Map2D, b: Map2D): Map2D {
    return {
        m00: dot(a.m00, b.m00, a.m01, b.m10),
        m01: dot(a.m00, b.m01, a.m01, b.m11),
        m10: dot(a.m10, b.m00, a.m11, b.m10),
        m11: dot(a.m10, b.m01, a.m11, b.m11),
    };
}

function apply(m: Map2D, x: number, y: number): [number, number] {
    return [dot(m.m00, x, m.m01, y), dot(m.m10, x, m.m11, y)];
}

function checkMap(m: Map2D, what: string): Map2D {
    for (const v of [m.m00, m.m01, m.m10, m.m11]) int(v, what);
    return { m00: m.m00, m01: m.m01, m10: m.m10, m11: m.m11 };
}

/** map and den for keys, steps and the MOS's B⁻¹ (C12, §4.2). */
function derive(keys: Map2D, steps: Map2D, mos: Mos): { map: Map2D; den: number } {
    const binv: Map2D = { m00: -mos.m.m01 + 0, m01: mos.m.m00, m10: mos.m.m11, m11: -mos.m.m10 + 0 };
    const d = det(keys);
    if (d === 0 || d === INT_MIN) fail();
    const ac = matMul(binv, matMul(steps, adj(keys)));
    const g = gcd3(gcd3(ac.m00, ac.m01, ac.m10), ac.m11, d);
    const sign = d < 0 ? -1 : 1;
    const r = (v: number) => sign * truncDiv(v, g) + 0;
    return {
        map: { m00: r(ac.m00), m01: r(ac.m01), m10: r(ac.m10), m11: r(ac.m11) },
        den: truncDiv(sign * d, g),
    };
}

export class Layout {
    /** Key vectors: columns are the keys the two step vectors sit on. */
    readonly keys: Map2D;
    /** Step vectors, in step coordinates. */
    readonly steps: Map2D;
    /** The depth of the MOS the layout was built for. */
    readonly depth: number;
    readonly anchorKey: Key;
    readonly anchorPitch: Pitch;
    /** Derived: A_c, canonical numerators over den. */
    readonly map: Map2D;
    /** Derived: the refined lattice's denominator. */
    readonly den: number;

    private constructor(keys: Map2D, steps: Map2D, depth: number, anchorKey: Key, anchorPitch: Pitch, map: Map2D, den: number) {
        this.keys = keys;
        this.steps = steps;
        this.depth = depth;
        this.anchorKey = anchorKey;
        this.anchorPitch = anchorPitch;
        this.map = map;
        this.den = den;
    }

    /** A layout for `mos`. Null if the key vectors are collinear, or on overflow. */
    static create(keys: Map2D, steps: Map2D, anchorKey: Key, anchorPitch: Pitch, mos: Mos): Layout | null {
        const k = checkMap(keys, "keys"), v = checkMap(steps, "steps");
        const a: Key = { x: int(anchorKey.x, "anchorKey.x"), y: int(anchorKey.y, "anchorKey.y") };
        return attempt(() => {
            const { map, den } = derive(k, v, mos);
            return new Layout(k, v, mos.depth, a, anchorPitch, map, den);
        });
    }

    /** The same layout for another MOS at the same depth (e.g. a new tuning). */
    rebuild(mos: Mos): Layout | null {
        if (mos.depth !== this.depth) return null;
        return attempt(() => {
            const { map, den } = derive(this.keys, this.steps, mos);
            return new Layout(this.keys, this.steps, this.depth, this.anchorKey, this.anchorPitch, map, den);
        });
    }

    /** The fine pitch of a key: a numerator over den. */
    pitch(key: Key): FinePitch | null {
        int(key.x, "key.x");
        int(key.y, "key.y");
        return attempt(() => {
            const [mp, mg] = apply(this.map, sub(key.x, this.anchorKey.x), sub(key.y, this.anchorKey.y));
            const ap = mul(this.den, this.anchorPitch.p), ag = mul(this.den, this.anchorPitch.g);
            return new FinePitch(add(ap, mp), add(ag, mg));
        });
    }

    /** A key's pitch in cents above the reference. */
    cents(key: Key, t: Tuning): number | null {
        const u = this.pitch(key);
        return u === null ? null : u.cents(this.den, t);
    }

    /** The key that sounds a fine pitch, or null if none does exactly. */
    key(u: FinePitch): Key | null {
        return attempt(() => {
            const vp = sub(u.p, mul(this.den, this.anchorPitch.p));
            const vg = sub(u.g, mul(this.den, this.anchorPitch.g));
            let d = det(this.map);
            if (d === 0) fail();
            let [nx, ny] = apply(adj(this.map), vp, vg);
            if (d < 0) [d, nx, ny] = [neg(d), neg(nx), neg(ny)];
            if (nx % d !== 0 || ny % d !== 0) fail();
            return { x: add(this.anchorKey.x, nx / d + 0), y: add(this.anchorKey.y, ny / d + 0) };
        });
    }

    /** Whether every pitch of the original lattice is on some key. */
    get spansLattice(): boolean | null {
        return attempt(() => {
            const d = det(this.map);
            const a = adj(this.map);
            if (d === 0) return false;
            const g = gcd3(d, this.den, 0);
            const q = d < 0 ? -truncDiv(d, g) : truncDiv(d, g);
            return a.m00 % q === 0 && a.m01 % q === 0 && a.m10 % q === 0 && a.m11 % q === 0;
        });
    }

    /** The EDO this layout actually plays in an exact tuning: (n·den)/gcd(...). */
    edo(t: Tuning): number | null {
        if (t.edo <= 0) return null;
        return attempt(() => {
            const e1 = dot(t.edo, this.map.m00, t.steps, this.map.m10);
            const e2 = dot(t.edo, this.map.m01, t.steps, this.map.m11);
            const nd = mul(t.edo, this.den);
            return nd / gcd3(e1, e2, nd);
        });
    }
}
