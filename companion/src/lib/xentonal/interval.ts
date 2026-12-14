// Intervals and pitches (c/include/interval.h; mos-math.md §0).
//
// Interval and Pitch are (p, g): p periods plus g generators. A pitch is the
// interval from the reference (genspan 0, period 0), so pitch ± interval is a
// pitch and pitch − pitch is an interval. The Fine variants are numerators
// over a layout's den (§4.2); the caller keeps track of den.
//
// Values are immutable. Arithmetic returns null where the C refuses overflow.

import { add, attempt, dot, f32, int, mul, sub } from "./num.ts";
import type { Tuning } from "./tuning.ts";

/** p·period + g·generator; exactly via the step count for an exact tuning. */
export function pairCents(p: number, g: number, t: Tuning): number {
    if (t.edo > 0) {
        const steps = attempt(() => dot(t.edo, p, t.steps, g));
        if (steps !== null) return f32(f32(f32(steps) * t.period) / f32(t.edo));
    }
    return f32(f32(f32(p) * t.period) + f32(f32(g) * t.generator));
}

/** Validates den as an int; false if it isn't positive, as the C refuses. */
function positive(den: number): boolean {
    return int(den, "den") > 0;
}

export class Interval {
    readonly p: number;
    readonly g: number;

    constructor(p: number, g: number) {
        this.p = int(p, "p");
        this.g = int(g, "g");
    }

    add(b: Interval): Interval | null {
        return attempt(() => new Interval(add(this.p, b.p), add(this.g, b.g)));
    }

    sub(b: Interval): Interval | null {
        return attempt(() => new Interval(sub(this.p, b.p), sub(this.g, b.g)));
    }

    negate(): Interval | null {
        return attempt(() => new Interval(sub(0, this.p), sub(0, this.g)));
    }

    scale(k: number): Interval | null {
        int(k, "k");
        return attempt(() => new Interval(mul(this.p, k), mul(this.g, k)));
    }

    equals(b: Interval): boolean {
        return this.p === b.p && this.g === b.g;
    }

    /** The number of generators: g. */
    get genspan(): number {
        return this.g;
    }

    cents(t: Tuning): number {
        return pairCents(this.p, this.g, t);
    }

    /** The same interval as a numerator over den. */
    toFine(den: number): FineInterval | null {
        if (!positive(den)) return null;
        return attempt(() => new FineInterval(mul(this.p, den), mul(this.g, den)));
    }
}

export class Pitch {
    readonly p: number;
    readonly g: number;

    constructor(p: number, g: number) {
        this.p = int(p, "p");
        this.g = int(g, "g");
    }

    add(i: Interval): Pitch | null {
        return attempt(() => new Pitch(add(this.p, i.p), add(this.g, i.g)));
    }

    sub(i: Interval): Pitch | null {
        return attempt(() => new Pitch(sub(this.p, i.p), sub(this.g, i.g)));
    }

    /** The interval from this pitch up to `to`. */
    intervalTo(to: Pitch): Interval | null {
        return attempt(() => new Interval(sub(to.p, this.p), sub(to.g, this.g)));
    }

    equals(b: Pitch): boolean {
        return this.p === b.p && this.g === b.g;
    }

    cents(t: Tuning): number {
        return pairCents(this.p, this.g, t);
    }

    toFine(den: number): FinePitch | null {
        if (!positive(den)) return null;
        return attempt(() => new FinePitch(mul(this.p, den), mul(this.g, den)));
    }
}

export class FineInterval {
    readonly p: number;
    readonly g: number;

    constructor(p: number, g: number) {
        this.p = int(p, "p");
        this.g = int(g, "g");
    }

    add(b: FineInterval): FineInterval | null {
        return attempt(() => new FineInterval(add(this.p, b.p), add(this.g, b.g)));
    }

    sub(b: FineInterval): FineInterval | null {
        return attempt(() => new FineInterval(sub(this.p, b.p), sub(this.g, b.g)));
    }

    negate(): FineInterval | null {
        return attempt(() => new FineInterval(sub(0, this.p), sub(0, this.g)));
    }

    scale(k: number): FineInterval | null {
        int(k, "k");
        return attempt(() => new FineInterval(mul(this.p, k), mul(this.g, k)));
    }

    equals(b: FineInterval): boolean {
        return this.p === b.p && this.g === b.g;
    }

    cents(den: number, t: Tuning): number {
        return f32(pairCents(this.p, this.g, t) / f32(int(den, "den")));
    }

    /** u/den as a plain interval, if both entries are multiples of den. */
    toInterval(den: number): Interval | null {
        if (!positive(den)) return null;
        if (this.p % den !== 0 || this.g % den !== 0) return null;
        return new Interval(this.p / den + 0, this.g / den + 0);
    }
}

export class FinePitch {
    readonly p: number;
    readonly g: number;

    constructor(p: number, g: number) {
        this.p = int(p, "p");
        this.g = int(g, "g");
    }

    add(i: FineInterval): FinePitch | null {
        return attempt(() => new FinePitch(add(this.p, i.p), add(this.g, i.g)));
    }

    sub(i: FineInterval): FinePitch | null {
        return attempt(() => new FinePitch(sub(this.p, i.p), sub(this.g, i.g)));
    }

    intervalTo(to: FinePitch): FineInterval | null {
        return attempt(() => new FineInterval(sub(to.p, this.p), sub(to.g, this.g)));
    }

    equals(b: FinePitch): boolean {
        return this.p === b.p && this.g === b.g;
    }

    cents(den: number, t: Tuning): number {
        return f32(pairCents(this.p, this.g, t) / f32(int(den, "den")));
    }

    toPitch(den: number): Pitch | null {
        if (!positive(den)) return null;
        if (this.p % den !== 0 || this.g % den !== 0) return null;
        return new Pitch(this.p / den + 0, this.g / den + 0);
    }
}
