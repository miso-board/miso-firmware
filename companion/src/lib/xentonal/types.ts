// Plain value types (c/include/types.h). Pitches, intervals, tunings, MOS
// and layouts are classes; these are the small records they pass around.

/** A 2×2 integer matrix [m00 m01; m10 m11]. */
export interface Map2D {
    readonly m00: number;
    readonly m01: number;
    readonly m10: number;
    readonly m11: number;
}

/** Axial key coordinates on the hex grid. */
export interface Key {
    readonly x: number;
    readonly y: number;
}

/** Step coordinates: x large-or-small steps and y of the other (§1). */
export interface Steps {
    readonly x: number;
    readonly y: number;
}

/** The descent's next move from a node (§1). */
export type Descent = "L" | "R" | "HALT";

/** A parallel chain: residues (u_p mod den, u_g mod den) (§5.2). */
export interface Chain {
    readonly p: number;
    readonly g: number;
}

/** How a chain's origin is chosen (§5.2): named is the default (C35). */
export type OriginRule = "named" | "raised" | "lowered";

/** An explicit origin for one chain: the genspan numerator that starts level 0. */
export interface ExplicitOrigin {
    readonly chain: Chain;
    readonly origin: number;
}

/** A rule plus explicit origins for particular chains. */
export interface Origins {
    readonly rule?: OriginRule;
    readonly explicit?: readonly ExplicitOrigin[];
}

/**
 * A pitch's name (§5.3, C34): a letter, a fraction of a small step above it,
 * and a number of chromas. fraction and chroma are numerators over den.
 */
export interface Name {
    readonly letter: number;   // in [0, N): 0 is the reference's letter
    readonly period: number;   // floordiv(letter stepspan, N)
    readonly fraction: number; // small steps above the letter, over den, in [0, den)
    readonly chroma: number;   // chromas from the letter's natural, over den
}

/** What a switch to another EDO preserves (C24). */
export type Keep = "none" | "mos" | "large-step";

/** Relative tolerance for descending a tuning in cents (C31), as a float. */
export const DESCENT_TOLERANCE = Math.fround(1e-6);

/** The deepest MOS the descent will go to (sums fit an int up to here). */
export const MAX_DEPTH = 44;
