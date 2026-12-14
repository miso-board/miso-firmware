// Xentonal: pitch, layouts, colouring and names for rank-2 temperaments and
// their MOS scales. A TypeScript port of the C library in ../c, with the same
// numbers: 32-bit integers that refuse overflow (null here, false there) and
// single-precision cents. The maths is in ../docs/mos-math.md.

export { Interval, Pitch, FineInterval, FinePitch } from "./interval.ts";
export { Tuning } from "./tuning.ts";
export { Mos } from "./mos.ts";
export { Layout } from "./layout.ts";
export { chainOf, chainPartition, chainWrap } from "./colour.ts";
export { DESCENT_TOLERANCE, MAX_DEPTH } from "./types.ts";
export type {
    Chain, Descent, ExplicitOrigin, Keep, Key, Map2D, Name, OriginRule, Origins, Steps,
} from "./types.ts";
