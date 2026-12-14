// Number helpers, matching the C library exactly (c/src/internal.h).
//
// Integers are C ints: 32-bit, and overflow is refused, never wrapped. Inside
// the library a refused operation throws FAIL, and every public method catches
// it at its boundary and returns null, which plays the part of the C
// functions' false return. Arguments that aren't 32-bit integers at all are a
// programming error and throw a RangeError instead.
//
// Floats are C floats: every operation is rounded to single precision with
// Math.fround, one operation at a time (no fused multiply-adds), so results
// match the C built with -ffp-contract=off bit for bit.

export const INT_MIN = -2147483648;
export const INT_MAX = 2147483647;
const SAFE = Number.MAX_SAFE_INTEGER;

/** Thrown inside the library for a refused operation; never escapes it. */
export const FAIL: unique symbol = Symbol("xentonal: refused");

export function fail(): never {
    throw FAIL;
}

/** Runs f, turning a refusal into null. */
export function attempt<T>(f: () => T): T | null {
    try {
        return f();
    } catch (e) {
        if (e === FAIL) return null;
        throw e;
    }
}

/** Single-precision rounding. */
export const f32 = Math.fround;

export function isInt(v: number): boolean {
    return Number.isInteger(v) && v >= INT_MIN && v <= INT_MAX;
}

/** Validates an argument that must be a 32-bit integer. */
export function int(v: number, what = "value"): number {
    if (!isInt(v)) throw new RangeError(`xentonal: ${what} must be a 32-bit integer, got ${v}`);
    return v;
}

/** Validates an argument that must be a finite or infinite float; NaN is allowed through as C would. */
export function float(v: number, what = "value"): number {
    if (typeof v !== "number") throw new TypeError(`xentonal: ${what} must be a number`);
    return f32(v);
}

/** v if it fits an int, else refuse. v must be exact (|v| <= 2^53) or already out of range. */
export function ck(v: number): number {
    if (v < INT_MIN || v > INT_MAX) fail();
    return v + 0; // + 0 turns −0 (e.g. −1 · 0) into 0
}

export const add = (a: number, b: number): number => ck(a + b);
export const sub = (a: number, b: number): number => ck(a - b);
export const neg = (a: number): number => ck(-a);
// A product of two ints is exact below 2^53 and otherwise certainly out of range.
export const mul = (a: number, b: number): number => ck(a * b);

/** a·b + c·d, exactly, refused unless it fits an int (C: xt_dot). */
export function dot(a: number, b: number, c: number, d: number): number {
    const p = a * b, q = c * d;
    if (Math.abs(p) <= SAFE && Math.abs(q) <= SAFE) return ck(p + q);
    const s = BigInt(a) * BigInt(b) + BigInt(c) * BigInt(d);
    if (s < BigInt(INT_MIN) || s > BigInt(INT_MAX)) fail();
    return Number(s);
}

/** Floor division for b > 0, exact for ints. */
export function floorDiv(a: number, b: number): number {
    const r = a % b;
    const q = (a - r) / b;
    return r < 0 ? q - 1 : q + 0;
}

/** The remainder of floorDiv, in [0, b). */
export function floorMod(a: number, b: number): number {
    const r = a % b;
    return r < 0 ? r + b : r + 0; // + 0 turns −0 into 0
}

/** Truncating division, as C's `/` on ints. */
export function truncDiv(a: number, b: number): number {
    return (a - (a % b)) / b + 0; // JS % truncates like C's; + 0 turns −0 into 0
}

/** gcd >= 0, gcd(0, 0) = 0. Inputs must be above INT_MIN. */
export function gcd(a: number, b: number): number {
    let x = Math.abs(a), y = Math.abs(b);
    while (y !== 0) [x, y] = [y, x % y];
    return x;
}

/** b⁻¹ mod m for gcd(b, m) = 1, 0 <= b < m; 0 when m == 1. */
export function modInverse(b: number, m: number): number {
    let t = 0, nt = 1, r = m, nr = b;
    while (nr !== 0) {
        const q = (r - (r % nr)) / nr;
        [t, nt] = [nt, t - q * nt];
        [r, nr] = [nr, r - q * nr];
    }
    return t < 0 ? t + m : t;
}

/** a·b mod m for 0 <= a, b < m. */
export function mulMod(a: number, b: number, m: number): number {
    const p = a * b;
    if (p <= SAFE) return p % m;
    return Number((BigInt(a) * BigInt(b)) % BigInt(m));
}

/** Exact comparison of a·b with c·d: −1, 0 or 1. */
export function compareProducts(a: number, b: number, c: number, d: number): number {
    const p = a * b, q = c * d;
    if (Math.abs(p) <= SAFE && Math.abs(q) <= SAFE) return p < q ? -1 : p > q ? 1 : 0;
    const bp = BigInt(a) * BigInt(b), bq = BigInt(c) * BigInt(d);
    return bp < bq ? -1 : bp > bq ? 1 : 0;
}
