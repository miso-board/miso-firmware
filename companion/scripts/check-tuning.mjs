// Checks the pitch and colour pipeline. Run with `npm run check:tuning`.
//
// Node 24 strips TypeScript types natively, so this imports src/lib/tuning.ts
// directly rather than needing a build step or a test runner.
//
// The app speaks meantone (note names, the chain of fifths, three layouts) and
// computes with Xentonal. The point of this script is that the two say the same
// thing: every key's pitch, worked out by Xentonal in float32 the way the board
// does, is checked against the plain meantone formula in float64,
//
//   cents(w, h) = fifth·(2w − 5h) + 1200·(3h − w)
//
// from meantonal's own (w, h) for that key. scripts/check-firmware-xt.mjs then
// holds the board to the app, bit for bit.

import { Pitch, SPN } from "meantonal";
import {
  LAYOUTS,
  VALID_EDOS,
  anchorVec,
  fifthCents,
  generatePitchAt,
  keyCents,
  keyMidi,
  noteName,
  pitchFrame,
  tuningError,
  edoTuning,
  fifthTuning,
  normaliseTuning,
  scaleOf,
  scaleSignature,
  effectiveDepth,
  deepestDepth,
  pitchMapError,
  geometryBoardError,
  generatorCents,
  periodCents,
  PERIODS,
  OCTAVE,
  MAX_DEPTH,
  bendLsbCents,
  centsFromBend,
  defaultPitchMap,
  referenceOf,
  referenceOffsetCents,
  referenceCents,
  xtGeometry,
  xtPitch,
  FIFTH_MIN,
  FIFTH_MAX,
  MPE_BEND_SEMITONES,
} from "../src/lib/tuning.ts";
import { LED_POS } from "../src/lib/layout.ts";

let failures = 0;
let checks = 0;

function ok(cond, what, detail = "") {
  checks++;
  if (!cond) {
    failures++;
    console.log(`  FAIL  ${what}${detail ? " — " + detail : ""}`);
  }
}

function section(name) {
  console.log(`\n${name}`);
}

// --- the meantone formula, and the old firmware's integers ---------------------

/** C truncates toward zero; the firmware before 0.14.0 rounded to nearest. */
function divRound(num, den) {
  return num >= 0
    ? Math.floor((num + Math.floor(den / 2)) / den)
    : -Math.floor((-num + Math.floor(den / 2)) / den);
}

/**
 * Cents above MIDI note 0 that a key should sound, in float64 from meantonal's
 * (w, h) for it and the width of the fifth: the meantone formula, plus the
 * concert-pitch shift. Nothing here goes through Xentonal.
 */
function meantoneCents(g, x, y) {
  const p = generatePitchAt(g, x, y);
  const f = fifthCents(g.tuning);
  return f * (2 * p.w - 5 * p.h) + 1200 * (3 * p.h - p.w) + referenceOffsetCents(g.tuning, referenceOf(g));
}

/** A MIDI note and bend as one pitch in cents, for comparing across a note boundary. */
const midiAsCents = (m, bendSemitones = MPE_BEND_SEMITONES) => m.note * 100 + centsFromBend(m.bend, bendSemitones);

/** Every key of a `boards`-wide horizontal chain, in absolute coordinates. */
function gridCoords(boards = 1) {
  const out = [];
  for (let b = 0; b < boards; b++) {
    for (const [lx, ly] of LED_POS) out.push([lx + 5 * b, ly + 2 * b]); // right = (5,2)
  }
  return out;
}

// The three layouts as they were before they were worked out from the scale:
// fixed (w, h) matrices from grid to pitch, and the anchors that put D4 on the
// centre key. In meantone at the diatonic depth the new layouts must be
// exactly these, so they are kept here as the reference.
const LEGACY = {
  bosanquet: { matrix: [1, 0, 0, 1], anchor: { w: 23, h: 7 } },
  "wicki-hayden": { matrix: [1, -2, 0, -1], anchor: { w: 29, h: 13 } },
  "harmonic-table": { matrix: [2, -1, 0, -1], anchor: { w: 23, h: 13 } },
};
const pitchAt = (l, x, y) => {
  const [a, b, c, d] = l.matrix;
  return new Pitch(a * x + b * y + l.anchor.w, c * x + d * y + l.anchor.h);
};

const pitchMapFor = (patch) => {
  const m = defaultPitchMap();
  m.generator = { ...m.generator, ...patch };
  return m;
};

// --- 1. golden regression against the pre-change implementation -------------
//
// The old tuning.ts computed note+bend from a hardcoded 31-EDO step lattice:
//   step = 5w + 3h ; note = round(step·12/31) ; bend from the remainder.
// Both layouts must still produce exactly that.

section("1. golden: 31-EDO output is unchanged from the pre-change code");
{
  const oldMidi = (p) => {
    const totalCents = ((5 * p.w + 3 * p.h) * 1200) / 31;
    const note = Math.round(totalCents / 100);
    const cents = totalCents - note * 100;
    return { note, bend: 8192 + Math.round((cents / 4800) * 8192) };
  };
  for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    const m = pitchMapFor({ layout: id });
    for (const [x, y] of gridCoords(1)) {
      const p = generatePitchAt(m.generator, x, y);
      const legacy = pitchAt(LEGACY[id], x, y); // the original fixed matrices
      ok(p.w === legacy.w && p.h === legacy.h, `${id} pitch vector at ${x},${y}`,
         `got (${p.w},${p.h}) want (${legacy.w},${legacy.h})`);
      const got = keyMidi(m.generator, x, y); // the default tuning is 31-EDO
      const want = oldMidi(p);
      ok(got.note === want.note, `${id} note at ${x},${y}`, `${got.note} vs ${want.note}`);
      ok(Math.abs(got.bend - want.bend) <= 1, `${id} bend at ${x},${y}`,
         `${got.bend} vs ${want.bend}`);
    }
  }
}

// --- 2. the anchor convention reproduces the firmware's constants -----------

section("2. anchor: SPN note on a key reproduces the compiled-in anchors");
{
  const b = anchorVec(pitchMapFor({ layout: "bosanquet" }).generator);
  ok(b.w === 23 && b.h === 7, "Bosanquet D4 on (3,3) is (23,7)", `got (${b.w},${b.h})`);
  const wh = anchorVec(pitchMapFor({ layout: "wicki-hayden" }).generator);
  ok(wh.w === 29 && wh.h === 13, "Wicki-Hayden D4 on (3,3) is (29,13)", `got (${wh.w},${wh.h})`);
  const ht = anchorVec(pitchMapFor({ layout: "harmonic-table" }).generator);
  ok(ht.w === 23 && ht.h === 13, "Harmonic Table D4 on (3,3) is (23,13)", `got (${ht.w},${ht.h})`);
  for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    const a = anchorVec(pitchMapFor({ layout: id }).generator);
    ok(a.w === LEGACY[id].anchor.w && a.h === LEGACY[id].anchor.h,
       `${id} derived anchor matches the legacy literal`);
  }
  // The anchor note must land on the anchor key, whatever the layout or note.
  for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    for (const note of ["C4", "D4", "F#3", "Bb5"]) {
      for (const key of [[3, 3], [0, 0], [6, 4]]) {
        const g = pitchMapFor({ layout: id, anchorNote: note, anchorKey: key }).generator;
        const p = generatePitchAt(g, key[0], key[1]);
        const want = SPN.toPitch(note);
        ok(p.w === want.w && p.h === want.h,
           `${id}: ${note} lands on key ${key}`, `got ${noteName(p)}`);
      }
    }
  }
}

// --- 3. matrix extraction into the wire frame ------------------------------

section("3. the X frame: the default preset, field by field");
{
  const f = pitchFrame(defaultPitchMap());
  const dv = new DataView(f.buffer);
  ok(f.length === 43 && f[0] === 0x58, "'X' and 42 bytes", String(f.length));
  ok(dv.getUint16(1, true) === 31 && dv.getUint16(3, true) === 18, "tuning 18\\31: the fifth is 18 steps of 31");
  ok(dv.getFloat32(5, true) === 1200, "period 1200¢");
  ok(dv.getFloat32(9, true) === Math.fround(18 * 1200 / 31), "generator: the 31-EDO fifth, in float32");
  ok(dv.getUint8(13) === 4 && dv.getUint8(14) === 0, "depth 4, the seven-note diatonic, then a zero byte");
  const i16 = (k) => dv.getInt16(15 + 2 * k, true);
  ok([0, 1, 2, 3].map(i16).join() === "1,0,0,1", "K is the identity: keys are grid coordinates");
  ok([8, 9].map(i16).join() === "3,3", "the anchor key is the centre, (3, 3)");
  const d4 = xtPitch(SPN.toPitch("D4"));
  ok(i16(10) === d4.p && i16(11) === d4.g && d4.p === -2 && d4.g === 3,
     "the anchor pitch is D4: (p, g) = (−2, 3) from F4, three fifths up and two octaves down", `${i16(10)},${i16(11)}`);
  ok(dv.getFloat32(39, true) === Math.fround(7200 - 18 * 1200 / 31),
     "reference: F4 at C4 = 261.63 Hz is 7200¢ less a fifth above MIDI note 0");

  // The harmonic table's three hex directions are a major third, a fifth and a minor third.
  const g = pitchMapFor({ layout: "harmonic-table" }).generator;
  const step = (dx, dy) => {
    const a = generatePitchAt(g, 3, 3), b = generatePitchAt(g, 3 + dx, 3 + dy);
    return `${b.w - a.w},${b.h - a.h}`;
  };
  ok(step(1, 0) === "2,0", "Harmonic Table +x is a major third", step(1, 0));
  ok(step(1, -1) === "3,1", "Harmonic Table up-right is a fifth", step(1, -1));
  ok(step(0, -1) === "1,1", "Harmonic Table up-left is a minor third", step(0, -1));
}

// --- 4. byte-identical to today's firmware at the 31-EDO default -----------

section("4. the default preset plays what the board played before Xentonal");
{
  // What Core/Src/main.c computed before Xentonal, from its compiled-in defaults:
  //   w = x + 23 ; h = y + 7 ; step = 5w + 3h
  //   note = div_round(step·12, 31)
  //   bend = 8192 + div_round((step·1200 − note·100·31)·8192, 4800·31)
  const todayFirmware = (x, y) => {
    const w = x + 23, h = y + 7;
    const step = 5 * w + 3 * h;
    const note = divRound(step * 12, 31);
    const off31 = step * 1200 - note * 100 * 31;
    return { note, bend: 8192 + divRound(off31 * 8192, 4800 * 31) };
  };
  // The two round in different places (integers then, float32 now), so a bend
  // may differ by its last step.
  const g = defaultPitchMap().generator;
  for (const [x, y] of gridCoords(4)) {
    const got = keyMidi(g, x, y);
    const want = todayFirmware(x, y);
    ok(got !== null && got.note === want.note && Math.abs(got.bend - want.bend) <= 1,
       `key ${x},${y} unchanged`, `got ${got?.note}/${got?.bend} want ${want.note}/${want.bend}`);
  }
}

// --- 5. app and firmware agree across tunings, layouts and a 4-board grid ---

section("5. Xentonal (float32) vs the meantone formula (float64) across tunings and layouts");
{
  let worstCents = 0, worstMidi = 0, silent = 0;
  const tunings = [
    edoTuning(12), edoTuning(19), edoTuning(31),
    edoTuning(41), edoTuning(53), edoTuning(72),
    fifthTuning(696.578),        // 1/4-comma meantone
    fifthTuning(FIFTH_MIN),      // both ends of the legal range
    fifthTuning(FIFTH_MAX - 0.01),
  ];
  for (const tuning of tunings) {
    ok(tuningError(tuning) === null, `tuning ${JSON.stringify(tuning)} is accepted`,
       String(tuningError(tuning)));
    for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
      for (const rotation of [0, 1, 4]) {
        const g = pitchMapFor({ layout: id, tuning, rotation });
        for (const [x, y] of gridCoords(4)) {
          const want = meantoneCents(g.generator, x, y);
          const got = keyCents(g.generator, x, y);
          const d = Math.abs(got - want);
          worstCents = Math.max(worstCents, d);
          ok(d < 0.01, `${id} r${rotation} ${JSON.stringify(tuning)} cents at ${x},${y}`,
             `${got} vs ${want}`);
          const m = keyMidi(g.generator, x, y);
          if (m === null) {
            silent++;
            ok(want < -49.9 || want > 12749.9, `${id} ${JSON.stringify(tuning)}: ${x},${y} silent only out of range`,
               String(want));
            continue;
          }
          // Note and bend, read back as one pitch: within half a bend step.
          const dm = Math.abs(midiAsCents(m) - want);
          worstMidi = Math.max(worstMidi, dm);
          ok(dm <= bendLsbCents() / 2 + 0.01, `${id} ${JSON.stringify(tuning)} note+bend at ${x},${y}`,
             `${dm.toFixed(4)}¢ off`);
        }
      }
    }
  }
  console.log(`  worst cents ${worstCents.toFixed(5)}¢, worst note+bend ${worstMidi.toFixed(4)}¢ ` +
              `(one bend step is ${bendLsbCents().toFixed(4)}¢); ${silent} keys out of MIDI's range`);
}

// --- 6. the 12-TET self-check ----------------------------------------------
//
// At a 700¢ fifth every key must land on a whole MIDI note with a centred bend.
// This catches a wrong coefficient (it would not collapse to 12-TET), a wrong
// anchor (note names would not match meantonal's own `midi` accessor) and a
// rounding bias (bend would drift off 8192).

section("6. 12-TET self-check: whole notes, centred bends");
{
  const tuning = fifthTuning(700);
  for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    const m = pitchMapFor({ layout: id, tuning });
    for (const [x, y] of gridCoords(4)) {
      const p = generatePitchAt(m.generator, x, y);
      const got = keyMidi(m.generator, x, y);
      if (p.midi < 0 || p.midi > 127) { ok(got === null, `${id}: ${x},${y} out of range is silent`); continue; }
      ok(got?.note === p.midi, `${id} note == Pitch.midi at ${x},${y}`, `${got?.note} vs ${p.midi}`);
      ok(got?.bend === 8192, `${id} bend centred at ${x},${y}`, String(got?.bend));
    }
  }
}

// --- 7. tuning validation and the degenerate families ----------------------

section("7. validation: what a tuning may be, and the scales it gives");
{
  for (const edo of [6, 8, 9, 11, 13, 16, 18, 23]) {
    ok(!VALID_EDOS.includes(edo), `${edo}-EDO has no diatonic fifth, so no EDO button`);
  }
  for (const edo of [7, 12, 19, 31, 41, 53, 72]) {
    ok(tuningError(edoTuning(edo)) === null, `${edo}-EDO is accepted`);
  }
  // Any generator strictly inside the period is a tuning; the scale is what
  // changes. 7-EDO's fifth gives seven equal steps at the diatonic depth, and a
  // 720¢ fifth gives five: the descent stops there, so the depth plays as that.
  const sig = (t) => { const m = scaleOf(t); return m && scaleSignature(m); };
  ok(sig(edoTuning(31)) === "5L 2s" && sig(fifthTuning(696.578)) === "5L 2s", "meantone at depth 4 is 5L 2s");
  ok(sig(edoTuning(7)) === "7 notes, equal", "7-EDO at depth 4 is seven equal notes", String(sig(edoTuning(7))));
  ok(sig(fifthTuning(720)) === "5 notes, equal" && effectiveDepth(fifthTuning(720)) === 3,
     "a 720¢ fifth stops at five equal notes, depth 3", `${sig(fifthTuning(720))} ${effectiveDepth(fifthTuning(720))}`);
  ok(sig(fifthTuning(719.999)) !== null && tuningError(fifthTuning(719.999)) === null,
     "719.999¢ is a tuning too", String(sig(fifthTuning(719.999))));
  ok(sig({ ...edoTuning(31), depth: 5 }) === "7L 5s" && sig({ ...edoTuning(31), depth: 6 }) === "12L 7s" &&
     sig({ ...edoTuning(31), depth: 7 }) === "31 notes, equal", "31-EDO deeper: 7L 5s, 12L 7s, then all 31",
     [5, 6, 7].map((depth) => sig({ ...edoTuning(31), depth })).join(", "));
  ok(sig({ ...edoTuning(31), depth: 20 }) === "31 notes, equal" && effectiveDepth({ ...edoTuning(31), depth: 20 }) === 7 &&
     deepestDepth(edoTuning(31)) === 7, "past the halt the depth plays as the halt");
  ok([0, 1, 2, 3].map((depth) => sig({ ...fifthTuning(700), depth })).join(", ") === "1 note, 1L 1s, 2L 1s, 2L 3s",
     "shallower: 1 note, 1L 1s, 2L 1s, 2L 3s", [0, 1, 2, 3].map((depth) => sig({ ...fifthTuning(700), depth })).join(", "));
  ok(sig(fifthTuning(500)) === "5L 2s" && sig(fifthTuning(1200 - 696.578)) === sig(fifthTuning(696.578)),
     "a fourth makes the same scale as the fifth it inverts");

  const bad = [
    [fifthTuning(0), "a 0¢ generator"], [fifthTuning(1200), "a generator of the whole period"],
    [fifthTuning(-5), "a negative generator"], [fifthTuning(NaN), "NaN"],
    [edoTuning(31.5), "a fractional EDO"], [edoTuning(1), "1-EDO"],
    [{ ...edoTuning(31), generator: { kind: "edo", steps: 0, edo: 31 } }, "0 steps"],
    [{ ...edoTuning(31), generator: { kind: "edo", steps: 31, edo: 31 } }, "a whole period of steps"],
    [{ ...edoTuning(31), generator: { kind: "edo", steps: 18.5, edo: 31 } }, "half a step"],
    [{ ...edoTuning(31), depth: -1 }, "depth −1"], [{ ...edoTuning(31), depth: MAX_DEPTH + 1 }, "depth past Xentonal's"],
    [{ ...edoTuning(31), depth: 2.5 }, "a fractional depth"],
    [{ ...edoTuning(31), period: { kind: "ratio", ratio: 9 } }, "a 9/1 period"],
    [{ ...edoTuning(31), period: { kind: "division", parts: 1 } }, "1\\1 of the octave"],
    [{ period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 1902 }, depth: 4 }, "a generator wider than 3/1"],
  ];
  for (const [t, what] of bad) ok(tuningError(t) !== null, `${what} is rejected`);

  // Every period on offer, at every depth to the halt, lays out and is sent.
  for (const period of PERIODS) {
    const p = periodCents(period);
    for (const frac of [0.13, 0.31, 0.58, 0.77]) {
      const t0 = { period, generator: { kind: "cents", cents: Math.round(p * frac * 1000) / 1000 }, depth: 0 };
      const deepest = Math.min(deepestDepth(t0), 8);
      for (let depth = 0; depth <= deepest; depth++) {
        const g = pitchMapFor({ tuning: { ...t0, depth } }).generator;
        ok(pitchMapError(g) === null && pitchFrame({ generator: g }) !== null,
           `period ${p.toFixed(1)}¢, generator ${(frac * 100).toFixed(0)}%, depth ${depth} is laid out and sent`,
           String(pitchMapError(g)));
      }
    }
  }

  // A geometry past what a frame carries is refused with a reason, rather than
  // sent for the board to refuse. No tuning found reaches it — the descent's
  // tolerance halts a tuning in cents long before, and a 10000-EDO's deepest
  // scale has steps per key in the hundreds — so it is tried on a doctored one.
  {
    const geo = xtGeometry(pitchMapFor({ tuning: { ...fifthTuning(701.955), depth: 16 } }).generator);
    ok(geo !== null && geometryBoardError(geo) === null, "a deep Pythagorean scale is within the board's bounds");
    const v = geo.layout.steps;
    const past = (steps) => geometryBoardError({ ...geo, layout: Object.assign(Object.create(Object.getPrototypeOf(geo.layout)),
      geo.layout, { steps }) });
    ok(past({ ...v, m00: 4097 }) !== null && past({ ...v, m11: -4097 }) !== null && past({ ...v, m00: 4096 }) === null,
       "steps per key past ±4096 are refused, and 4096 is not");
  }

  // Presets from before periods and depths load as a fifth of the octave at
  // the diatonic depth, and the new shape round-trips.
  ok(JSON.stringify(normaliseTuning({ kind: "edo", edo: 31 })) === JSON.stringify(edoTuning(31)), "an old EDO tuning loads");
  ok(JSON.stringify(normaliseTuning({ kind: "fifth", cents: 697 })) === JSON.stringify(fifthTuning(697)), "an old fifth loads");
  for (const t of [edoTuning(19), { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 },
                   { period: { kind: "division", parts: 4 }, generator: { kind: "edo", steps: 2, edo: 7 }, depth: 2 }]) {
    ok(JSON.stringify(normaliseTuning(JSON.parse(JSON.stringify(t)))) === JSON.stringify(t), `${JSON.stringify(t)} round-trips`);
  }
  ok(JSON.stringify(normaliseTuning({ nonsense: 1 })) === JSON.stringify(edoTuning(31)) &&
     JSON.stringify(normaliseTuning(null)) === JSON.stringify(edoTuning(31)), "anything unreadable is the default");
  ok(normaliseTuning({ period: OCTAVE, generator: { kind: "cents", cents: 700 } }).depth === 4, "a missing depth is the diatonic's");
  ok(Math.abs(generatorCents({ period: { kind: "ratio", ratio: 3 }, generator: { kind: "edo", steps: 7, edo: 13 }, depth: 0 }) -
     (7 * 1200 * Math.log2(3)) / 13) < 1e-9, "an EDO generator is steps of its own period");

  // Anything tuningError accepts, meantonal must accept too.
  // The selectable list drops EDOs whose fifth cannot reach all their steps.
  {
    const { SELECTABLE_EDOS, effectiveEdo } = await import("../src/lib/tuning.ts");
    for (const edo of [24, 36, 48, 72, 14, 34, 38]) {
      ok(!SELECTABLE_EDOS.includes(edo) && VALID_EDOS.includes(edo),
         `${edo}-EDO is not offered, but still loads`);
    }
    ok(effectiveEdo(24) === 12 && effectiveEdo(72) === 12 && effectiveEdo(34) === 17 &&
       effectiveEdo(14) === 7, "…because they play as 12, 12, 17 and 7");
    for (const edo of [7, 12, 17, 19, 22, 31, 43, 50, 53, 55]) {
      ok(SELECTABLE_EDOS.includes(edo), `${edo}-EDO is offered`);
    }
    ok(SELECTABLE_EDOS.every((e) => SELECTABLE_EDOS.every((m) => m >= e || e % m !== 0 ||
       effectiveEdo(e) === e)), "every offered EDO reaches all of its own steps");
  }

  // Anything tuningError accepts, Xentonal can lay out.
  for (const edo of VALID_EDOS) {
    const g = pitchMapFor({ tuning: edoTuning(edo) }).generator;
    ok(xtGeometry(g) !== null && pitchFrame({ generator: g }) !== null, `Xentonal lays out ${edo}-EDO`);
  }
  for (const cents of [FIFTH_MIN, 690, 696.578, 700, 705, 719.99]) {
    const g = pitchMapFor({ tuning: fifthTuning(cents) }).generator;
    ok(xtGeometry(g) !== null, `Xentonal lays out a ${cents}¢ fifth`);
  }
}

// --- 8. 1/4-comma meantone has a pure major third -------------------------

section("8. the cents form buys something no EDO can: a pure 5:4");
{
  const tuning = fifthTuning(696.5784285); // 1/4-comma meantone
  const c4 = SPN.toPitch("C4");
  const e4 = SPN.toPitch("E4");
  const { hzAt } = await import("../src/lib/tuning.ts");
  const ratio = hzAt(tuning, e4) / hzAt(tuning, c4);
  ok(Math.abs(ratio - 1.25) < 1e-6, "E4/C4 is exactly 5:4", `got ${ratio.toFixed(9)}`);
  // And on the keys, through the float32 path the board uses: under Bosanquet
  // two whole tones up is two keys to the right.
  const g = pitchMapFor({ tuning }).generator;
  const third = keyCents(g, 5, 3) - keyCents(g, 3, 3);
  ok(Math.abs(third - 1200 * Math.log2(1.25)) < 0.002, "…and two keys a major third apart sound it",
     `${third.toFixed(4)}¢`);
}

// --- 9. Xentonal's diatonic is meantone's ------------------------------------

section("9. Xentonal's scale is the diatonic: seven notes, and the same note on every key");
{
  for (const tuning of [edoTuning(12), edoTuning(31), fifthTuning(696.578), edoTuning(7)]) {
    for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
      const g = pitchMapFor({ layout: id, tuning }).generator;
      const geo = xtGeometry(g);
      ok(geo !== null && geo.mos.notes === 7, `${id} ${JSON.stringify(tuning)}: a seven-note MOS`);
      if (!geo) continue;
      // The key's pitch as Xentonal places it, against meantonal's pitch for the
      // key converted on its own: the same note, so the same cents.
      let same = true;
      for (const [x, y] of gridCoords(4)) {
        const c = geo.layout.cents({ x, y }, geo.tuning);
        const want = xtPitch(generatePitchAt(g, x, y)).cents(geo.tuning);
        if (c === null || Math.abs(c - want) > 1e-9) same = false;
      }
      ok(same, `${id} ${JSON.stringify(tuning)}: Xentonal puts meantonal's note on every key`);
    }
  }
  ok(referenceCents(edoTuning(12)) === 6500, "in 12-TET, F4 is MIDI note 65 exactly");
}

// --- 10. colour partitions --------------------------------------------------

section("10. colour partitions: accidental rows are a special case; 7 + 5 repeats every 12");
{
  const {
    defaultGenerator, generateColorAt, partitionsFromAccidentals, partitionIndexAt,
    colourFrame, fifthsOf, fifthsName,
  } = await import("../src/lib/colorMaps.ts");

  ok(fifthsOf(SPN.toPitch("F4")) === 0 && fifthsOf(SPN.toPitch("F#4")) === 7 &&
     fifthsOf(SPN.toPitch("Bb4")) === -1, "fifths position: F = 0, F♯ = 7, B♭ = −1");
  ok(fifthsName(0) === "F" && fifthsName(6) === "B" && fifthsName(7) === "F♯" &&
     fifthsName(-1) === "B♭", "fifths positions are named correctly");

  // Saying the accidental scheme as partitions must not move a single colour,
  // and must still be something one frame can carry.
  for (const startAccidental of [-2, 0, 1, -7]) {
    for (const palette of [["#fa1414"], ["#fa1414", "#32fa32"], defaultGenerator().palette]) {
      const acc = { ...defaultGenerator(), palette, startAccidental, lightenCDE: true };
      const part = { ...acc, scheme: "partitions", ...partitionsFromAccidentals(acc) };
      for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
        const g = pitchMapFor({ layout: id }).generator;
        let same = true;
        for (const [x, y] of gridCoords(4)) {
          if (generateColorAt(acc, g, x, y) !== generateColorAt(part, g, x, y)) same = false;
        }
        ok(same, `partitions of 7 colour like accidentals (${id}, start ${startAccidental}, ${palette.length} rows)`);
        ok(colourFrame(part, g) !== null && colourFrame(acc, g) !== null,
           `…and both fit a Y frame (${id}, start ${startAccidental})`);
      }
    }
  }

  // Seven then five, F starting the sevens.
  const sevenFive = {
    ...defaultGenerator(), scheme: "partitions",
    partitions: [{ width: 7, color: "#ffffff" }, { width: 5, color: "#000001" }],
    anchorLetter: 0, anchorPartition: 0,
  };
  const at = (note) => partitionIndexAt(sevenFive, fifthsOf(SPN.toPitch(note)));
  ok(["F4", "C4", "G4", "D4", "A4", "E4", "B4"].every((n) => at(n) === 0), "7 + 5: the naturals are partition 1");
  ok(["F#4", "C#4", "G#4", "D#4", "A#4"].every((n) => at(n) === 1), "7 + 5: the five sharps are partition 2");
  ok(at("E#4") === 0 && at("B#4") === 0, "7 + 5: E♯ and B♯ wrap round to the naturals' colour");
  ok(["Bb4", "Eb4", "Ab4", "Db4", "Gb4"].every((n) => at(n) === 1), "7 + 5: the five flats share the sharps' colour");
  ok(at("Cb4") === 0, "7 + 5: C♭ wraps round to the naturals' colour");
  {
    // The scheme half of the Y frame starts at byte 39 (Core/Inc/xtmap.h).
    const f = colourFrame(sevenFive, defaultPitchMap().generator);
    const dv = f && new DataView(f.buffer);
    ok(f !== null && f.length === 87 && f[0] === 0x59 && f[39] === 1 && f[41] === 2 &&
       dv.getInt16(43, true) === 0 && f[79] === 7 && f[80] === 5 && f[81] === 0,
       "7 + 5 goes as 'Y': partitions, two of them from F, widths 7 and 5");
    const many = (n) => ({ ...sevenFive, partitions: Array.from({ length: n }, () => ({ width: 3, color: "#010101" })) });
    ok(colourFrame(many(8), defaultPitchMap().generator) !== null &&
       colourFrame(many(9), defaultPitchMap().generator) === null,
       "eight partitions fit the frame, nine do not");
  }

  // The landmark tint: a set of letters and how far toward white.
  {
    const { lightenMask } = await import("../src/lib/colorMaps.ts");
    const bos = defaultPitchMap().generator;
    const wh = pitchMapFor({ layout: "wicki-hayden" }).generator;
    const g = { ...defaultGenerator(), lightenCDE: true, lightenLetter: true, lightenLetterIndex: 4,
                lightenCDEAmount: 60, lightenLetterAmount: 60 };
    ok(lightenMask(g, "wicki-hayden") === 0b0000111, "Wicki-Hayden's landmark is C D E");
    ok(lightenMask(g, "bosanquet") === 0b0010000, "Bosanquet's is the one chosen letter (G)");
    ok(lightenMask(g, "harmonic-table") === 0, "the Harmonic Table has none");
    {
      const { lightenPercent } = await import("../src/lib/colorMaps.ts");
      const two = { ...g, lightenCDEAmount: 20, lightenLetterAmount: 80 };
      ok(lightenPercent(two, "wicki-hayden") === 20 && lightenPercent(two, "bosanquet") === 80,
         "each landmark keeps its own amount");
    }
    ok(lightenMask({ ...g, lightenCDE: false }, "wicki-hayden") === 0 &&
       lightenMask({ ...g, lightenLetter: false }, "bosanquet") === 0,
       "each landmark has its own switch");
    // In the frame the letters are counted from F, as Xentonal counts them:
    // F G A B C D E = bits 0..6.
    const mask = (f) => new DataView(f.buffer).getUint32(49, true);
    const f = colourFrame(g, bos), w = colourFrame(g, wh);
    ok(f !== null && mask(f) === 0b0000010 && f[53] === 60, "Bosanquet's G goes as bit 1 from F, at 60%",
       f ? mask(f).toString(2) : "no frame");
    ok(w !== null && mask(w) === 0b1110000 && w[53] === 60, "Wicki-Hayden's C D E go as bits 4–6 from F",
       w ? mask(w).toString(2) : "no frame");
    ok(mask(colourFrame({ ...g, lightenLetter: false }, bos)) === 0, "no landmark is an empty mask");
  }

  // The piano scheme is seven-then-five on F; with the centre keys on, D and
  // G♯ / A♭ are picked out, and it is still few enough partitions for the board.
  {
    const { pianoPartitions } = await import("../src/lib/colorMaps.ts");
    const colours = { natural: "#000001", accidental: "#000002", centres: false,
                      centreNatural: "#000003", centreAccidental: "#000004" };
    const piano = { ...defaultGenerator(), brightness: 100, scheme: "piano", piano: colours };
    const marked = { ...piano, piano: { ...colours, centres: true } };
    const asParts = { ...sevenFive, brightness: 100, partitions: pianoPartitions(colours) };
    // Find a key playing each note under Bosanquet and ask what colour it gets.
    const g = defaultPitchMap().generator;
    const colourOf = (gen, note) => {
      const want = SPN.toPitch(note);
      for (let x = -40; x <= 40; x++) for (let y = -40; y <= 40; y++) {
        const p = generatePitchAt(g, x, y);
        if (p.w === want.w && p.h === want.h) return generateColorAt(gen, g, x, y);
      }
      return "not found";
    };
    let same = true;
    for (const [x, y] of gridCoords(4)) {
      if (generateColorAt(piano, g, x, y) !== generateColorAt(asParts, g, x, y)) same = false;
    }
    ok(same, "piano colours every key as seven-then-five partitions on F do");
    ok(["C4", "D4", "E4", "F4", "G4", "A4", "B4"].every((n) => colourOf(piano, n) === "#000001"),
       "piano: the naturals take one colour");
    ok(["F#4", "C#4", "G#4", "D#4", "A#4", "Bb4", "Eb4", "Ab4", "Db4", "Gb4"]
         .every((n) => colourOf(piano, n) === "#000002"), "piano: sharps and flats take the other");
    ok(colourOf(marked, "D4") === "#000003" && colourOf(marked, "D5") === "#000003",
       "centre keys: D is picked out among the naturals");
    ok(colourOf(marked, "G#4") === "#000004" && colourOf(marked, "Ab4") === "#000004",
       "centre keys: G♯ and A♭ are picked out among the sharps and flats");
    ok(["C4", "E4", "F4", "G4", "A4", "B4"].every((n) => colourOf(marked, n) === "#000001") &&
       ["F#4", "C#4", "D#4", "A#4", "Bb4", "Eb4", "Db4", "Gb4"].every((n) => colourOf(marked, n) === "#000002"),
       "…and nothing else changes colour");
    ok(pianoPartitions({ ...colours, centres: true }).length === 6 &&
       colourFrame(marked, g) !== null,
       "with the centre keys it is six partitions, which the board can generate");
  }

  // Moving the anchor slides the whole pattern.
  const fromC = { ...sevenFive, anchorLetter: 1 };
  const atC = (note) => partitionIndexAt(fromC, fifthsOf(SPN.toPitch(note)));
  ok(atC("C4") === 0 && atC("F#4") === 0 && atC("F4") === 1 && atC("C#4") === 1,
     "anchoring on C starts the sevens at C: C…F♯, then C♯…");
  const onSecond = { ...sevenFive, anchorPartition: 1 };
  const at2 = (note) => partitionIndexAt(onSecond, fifthsOf(SPN.toPitch(note)));
  ok(at2("F4") === 1 && at2("A4") === 1 && at2("E4") === 0 && at2("Bb4") === 0,
     "anchoring F on the second partition starts the fives at F");
}

// --- 11. concert pitch -------------------------------------------------------

section("11. concert pitch: the reference note lands on its frequency, here and on the board");
{
  const {
    DEFAULT_REFERENCE, hzAt, referenceError,
  } = await import("../src/lib/tuning.ts");

  const def = defaultPitchMap();
  ok(referenceOffsetCents(def.generator.tuning, referenceOf(def.generator)) === 0, "the default reference moves nothing");
  ok(DEFAULT_REFERENCE.hz.toFixed(2) === "261.63", "…and reads as C4 = 261.63 Hz");
  ok(referenceOffsetCents(edoTuning(12), { note: "A4", hz: 440 }) === 0,
     "A4 = 440 in 12-TET is the same statement as the default");
  ok(Math.abs(referenceOffsetCents(edoTuning(31), { note: "A4", hz: 440 })) > 1,
     "…but in 31-EDO it is a different one");
  ok(referenceError({ note: "H4", hz: 440 }) !== null && referenceError({ note: "A4", hz: 0 }) !== null,
     "a bad note name or frequency is refused");
  ok(referenceOffsetCents(edoTuning(31), { note: "H4", hz: 440 }) === 0,
     "…and changes nothing");

  // The X frame's last four bytes carry it: F4's cents above MIDI note 0, shifted.
  {
    const m = pitchMapFor({ referenceNote: "A4", referenceHz: 440 });
    const f = pitchFrame(m);
    const shift = referenceOffsetCents(m.generator.tuning, referenceOf(m.generator));
    ok(new DataView(f.buffer).getFloat32(39, true) === Math.fround(7200 - 18 * 1200 / 31 + shift),
       "the X frame's reference is F4 moved by the concert-pitch shift");
  }

  // Half a bend step, which rounding to the bend can cost, and a little for float32.
  const TOLERANCE_CENTS = bendLsbCents() / 2 + 0.01;
  const references = [
    { note: "C4", hz: DEFAULT_REFERENCE.hz }, { note: "A4", hz: 440 }, { note: "A4", hz: 415 },
    { note: "C4", hz: 256 }, { note: "F#3", hz: 180 }, { note: "Bb4", hz: 466.16 },
  ];
  const tunings = [
    edoTuning(12), edoTuning(19), edoTuning(31),
    edoTuning(53), fifthTuning(696.578),
    fifthTuning(FIFTH_MIN), fifthTuning(FIFTH_MAX - 0.01),
  ];
  let worst = 0;
  for (const ref of references) {
    for (const tuning of tunings) {
      // Xentonal works in float32, as the board does, which costs up to ~0.0005¢.
      const got = hzAt(tuning, SPN.toPitch(ref.note), ref);
      ok(Math.abs(1200 * Math.log2(got / ref.hz)) < 0.002,
         `${ref.note} sounds at ${ref.hz} Hz in ${JSON.stringify(tuning)}`, `${got}`);
      for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
        const m = pitchMapFor({ layout: id, tuning, referenceNote: ref.note, referenceHz: ref.hz });
        let agree = true;
        for (const [x, y] of gridCoords(4)) {
          const got = keyMidi(m.generator, x, y);
          if (got === null) continue;
          // As one pitch: the note and bend against the meantone formula.
          const d = midiAsCents(got) - meantoneCents(m.generator, x, y);
          worst = Math.max(worst, Math.abs(d));
          if (Math.abs(d) >= TOLERANCE_CENTS) agree = false;
        }
        ok(agree, `${id} at ${ref.note} = ${ref.hz} Hz, ${JSON.stringify(tuning)}: every key where it should be`);
      }
    }
  }
  console.log(`  worst note+bend against the formula, with a concert pitch: ${worst.toFixed(4)}¢`);
}

// --- 12. colours from the tuning ---------------------------------------------

section("12. colours from the tuning: a hue per fifth, a colour per row, always the same");
{
  const { tuningHue, autoColor, autoColorsFor, hueOf, rowSpacing, colourDifference, ledDifference } =
    await import("../src/lib/autoColors.ts");
  const { defaultGenerator, pianoPartitions } = await import("../src/lib/colorMaps.ts");
  const fifthOf = (edo) => fifthCents(edoTuning(edo));
  const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;

  ok(near(tuningHue(fifthOf(7)), 0), "7-EDO is red");
  ok(near(tuningHue(fifthOf(19)), 22), "19-EDO is deep orange");
  ok(near(tuningHue(fifthOf(31)), 45), "31-EDO is gold");
  ok(near(tuningHue(1200 * Math.log2(1.5)), 120), "a pure fifth is green");
  ok(tuningHue(fifthOf(53)) > 110 && tuningHue(fifthOf(41)) < 150, "53- and 41-EDO are green too");
  ok(near(tuningHue(fifthOf(22)), 225), "22-EDO is blue");
  ok(near(tuningHue(fifthOf(5)), 310), "5-EDO is magenta");
  ok(tuningHue(600) === 0 && tuningHue(800) === 310, "outside the range it holds the end colour");
  {
    let rising = true, last = -1;
    for (let c = FIFTH_MIN; c <= FIFTH_MAX; c += 0.05) {
      const h = tuningHue(c);
      if (h < last) rising = false;
      last = h;
    }
    ok(rising, "the hue only ever moves one way as the fifth widens");
  }

  // The home row wears the tuning's own hue, and is the same whatever the count.
  for (const edo of [7, 19, 31, 12, 53, 22]) {
    const f = fifthOf(edo);
    ok(near(hueOf(autoColor(f, 0, 5)), tuningHue(f), 1.5) && autoColor(f, 0, 2) === autoColor(f, 0, 12),
       `${edo}-EDO: the home row is the tuning's hue`);
  }

  // Any number of rows: every row gets a colour, all different, and asking
  // twice gives the same answer.
  for (const rows of [1, 2, 3, 5, 8, 12]) {
    const g = { ...defaultGenerator(), palette: Array(rows).fill("#000000"), startAccidental: -Math.floor(rows / 2),
                partitions: Array.from({ length: rows }, () => ({ width: 3, color: "#000000" })),
                anchorPartition: Math.floor(rows / 3) };
    const a = autoColorsFor(g, fifthOf(31)), b = autoColorsFor(g, fifthOf(31));
    ok(JSON.stringify(a) === JSON.stringify(b), `${rows} rows: the same tuning gives the same colours`);
    ok(a.palette.length === rows && new Set(a.palette).size === rows, `${rows} rows: each accidental row its own colour`);
    ok(a.partitions.length === rows && new Set(a.partitions.map((p) => p.color)).size === rows &&
       a.partitions.every((p) => p.width === 3), `${rows} partitions: each its own colour, widths untouched`);
    ok(near(hueOf(a.partitions[g.anchorPartition].color), 45, 1.5), `${rows} partitions: the anchored one is home`);
  }

  // The point of all the measuring: at EVERY tuning, neighbouring rows are far
  // enough apart to tell — on a screen, and as LED light, where it is hue that
  // separates two keys and the greens, cyans and purples need far wider steps.
  for (const rows of [2, 5, 8, 12]) {
    const want = rowSpacing(rows);
    let screen = Infinity, led = Infinity, ledHue = Infinity, closest = Infinity;
    for (let c = FIFTH_MIN; c <= FIFTH_MAX; c += 0.25) {
      const below = Math.floor((rows - 1) / 2);
      const all = Array.from({ length: rows }, (_, i) => autoColor(c, i - below, rows));
      for (let i = 1; i < rows; i++) {
        const d = ledDifference(all[i - 1], all[i]);
        screen = Math.min(screen, colourDifference(all[i - 1], all[i]));
        led = Math.min(led, d.distance);
        ledHue = Math.min(ledHue, d.hue);
      }
      for (let i = 0; i < rows; i++) for (let j = i + 1; j < rows; j++) {
        closest = Math.min(closest, colourDifference(all[i], all[j]));
      }
    }
    console.log(`  ${rows} rows, least over every fifth: screen ${screen.toFixed(3)} (want ${want.screen.toFixed(3)}), ` +
                `LED ${led.toFixed(3)} (${want.led.toFixed(3)}), LED hue ${ledHue.toFixed(1)}° (${want.ledHue.toFixed(1)}°)`);
    // Give or take rounding a colour to eight bits a channel.
    ok(screen >= want.screen * 0.95, `${rows} rows: neighbours differ enough on a screen at every tuning`, screen.toFixed(3));
    ok(led >= want.led * 0.95, `${rows} rows: …and as LED light`, led.toFixed(3));
    ok(ledHue >= want.ledHue * 0.95, `${rows} rows: …and in hue as LED light`, ledHue.toFixed(1));
    // Rows that are not neighbours must not come back round to meet each other.
    ok(closest >= want.screen * 0.95, `${rows} rows: no two rows anywhere are closer than neighbours`,
       closest.toFixed(3));
  }

  // The naturals' row of an accidental scheme is home, wherever it sits.
  {
    const g = { ...defaultGenerator(), startAccidental: -2 };
    ok(near(hueOf(autoColorsFor(g, fifthOf(22)).palette[2]), 225, 1.5), "the naturals take the tuning's hue");
  }
  // Two colours on their own sit as far apart as a five-row scheme's flats and
  // sharps, not as close as two neighbouring rows — in every scheme.
  for (const edo of [7, 19, 31, 53, 41, 17, 22, 5]) {
    const f = fifthOf(edo);
    const g = { ...defaultGenerator(), palette: ["#000000", "#000000"], startAccidental: 0,
                partitions: [{ width: 7, color: "#000000" }, { width: 5, color: "#000000" }] };
    const a = autoColorsFor(g, f);
    const pair = [autoColor(f, 0, 5), autoColor(f, -2, 5)];
    // Piano and a pair of partitions put the second colour to the FLAT side of
    // home — the same two colours as accidental rows of just ♭ and ♮.
    const flatNatural = autoColorsFor({ ...g, startAccidental: -1 }, f).palette;
    ok(a.piano.natural === pair[0] && a.piano.accidental === pair[1] &&
       a.partitions[0].color === pair[0] && a.partitions[1].color === pair[1] &&
       flatNatural[1] === pair[0] && flatNatural[0] === pair[1],
       `${edo}-EDO: piano and a pair of partitions match accidental rows of ♭ and ♮`);
    // Accidental rows of ♮ and ♯ still go the sharp way, as their names say.
    ok(a.palette[0] === pair[0] && a.palette[1] === autoColor(f, 2, 5),
       `${edo}-EDO: accidental rows of ♮ and ♯ are home and two steps sharp`);
    const flatSharp = colourDifference(autoColor(f, -1, 5), autoColor(f, 1, 5));
    const two = colourDifference(pair[0], pair[1]);
    ok(two >= rowSpacing(5).screen * 1.4 && two >= flatSharp * 0.6,
       `${edo}-EDO: …which is about a flat-to-sharp difference`, `${two.toFixed(3)} vs ${flatSharp.toFixed(3)}`);
    const on = autoColorsFor({ ...g, piano: { ...g.piano, centres: true } }, f).piano;
    ok(on.natural === a.piano.natural && on.accidental === a.piano.accidental,
       `${edo}-EDO: switching the centre keys on leaves the two main colours alone`);
  }

  // Piano: four colours, all different, with the naturals at home.
  {
    const p = autoColorsFor(defaultGenerator(), fifthOf(19)).piano;
    ok(new Set([p.natural, p.accidental, p.centreNatural, p.centreAccidental]).size === 4 &&
       near(hueOf(p.natural), 22, 1.5), "piano: naturals at home, and four distinct colours");
    ok(pianoPartitions({ ...p, centres: true }).length === 6, "…still six partitions");
  }
}

// --- 13. rotation --------------------------------------------------------------

section("13. rotation: a mapping turns in sixths about its anchor, and the board follows");
{
  const { layoutMatrix, rotateStep, stepIntervalName } = await import("../src/lib/tuning.ts");

  ok(String(rotateStep(1, 0)) === "0,1" && String(rotateStep(0, 1)) === "-1,1" &&
     String(rotateStep(1, -1)) === "1,0", "one turn clockwise takes each edge direction to the next");
  ok(String(rotateStep(1, 0, 6)) === "1,0" && String(rotateStep(1, 0, -1)) === "1,-1",
     "six turns come back round, and a negative turn goes the other way");

  // Bosanquet turned 120° clockwise, as asked for: the whole tone, the diatonic
  // semitone and the chromatic semitone each move two edges round.
  {
    const g = pitchMapFor({ rotation: 2 }).generator;
    const m = layoutMatrix(g);
    ok(stepIntervalName(m, -1, 1) === "whole tone", "120°: (−1, 1) is the ascending whole tone");
    ok(stepIntervalName(m, -1, 0) === "diatonic semitone", "120°: (−1, 0) is the ascending diatonic semitone");
    ok(stepIntervalName(m, 0, 1) === "chromatic semitone", "120°: (0, 1) is the chromatic semitone");
  }

  for (const id of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    const base = pitchMapFor({ layout: id, anchorNote: "F#3", anchorKey: [1, 5] }).generator;
    const names = [[1, 0], [0, 1], [1, -1]].map(([x, y]) => stepIntervalName(layoutMatrix(base), x, y));
    for (let r = 0; r < 6; r++) {
      const g = { ...base, rotation: r };
      // Each interval is found one edge further round per turn.
      ok([[1, 0], [0, 1], [1, -1]].every(([x, y], i) =>
           stepIntervalName(layoutMatrix(g), ...rotateStep(x, y, r)) === names[i]),
         `${id} at ${r * 60}°: the three intervals have turned with it`);
      // The anchor note stays on the anchor key.
      ok(noteName(generatePitchAt(g, 1, 5)) === "F♯3", `${id} at ${r * 60}°: the anchor note stays put`,
         noteName(generatePitchAt(g, 1, 5)));
      // A key and the same key turned about the anchor play the same note.
      let same = true;
      for (const [x, y] of gridCoords(2)) {
        const [dx, dy] = rotateStep(x - 1, y - 5, r);
        const a = generatePitchAt(base, x, y), b = generatePitchAt(g, 1 + dx, 5 + dy);
        if (a.w !== b.w || a.h !== b.h) same = false;
      }
      ok(same, `${id} at ${r * 60}°: every key has turned about the anchor`);
      // And Xentonal, which the board uses, turns with it.
      let agree = true;
      for (const [x, y] of gridCoords(4)) {
        if (Math.abs(keyCents(g, x, y) - meantoneCents(g, x, y)) > 0.01) agree = false;
      }
      ok(agree, `${id} at ${r * 60}°: Xentonal puts every key on the same pitch`);
    }
    const back = { ...base, rotation: 6 };
    ok(String(Object.values(layoutMatrix(back))) === String(Object.values(layoutMatrix(base))),
       `${id}: six turns is no turn`);
  }
}

// --- 14. accidental rows wrapped to the EDO ---------------------------------

section("14. wrapping accidental rows to an EDO: each note coloured once, naturals in the middle");
{
  const { edoWrap, generateColorAt, defaultGenerator, colourFrame } =
    await import("../src/lib/colorMaps.ts");
  const { SELECTABLE_EDOS, edoOf } = await import("../src/lib/tuning.ts");

  ok(edoWrap(12).widths.join(" ") === "2 7 3", "12-EDO wraps as 2 7 3", edoWrap(12).widths.join(" "));
  ok(edoWrap(31).widths.join(" ") === "5 7 7 7 5", "31-EDO wraps as 5 7 7 7 5", edoWrap(31).widths.join(" "));
  ok(edoWrap(19).widths.join(" ") === "6 7 6", "19-EDO wraps as 6 7 6");
  ok(edoWrap(7).widths.join(" ") === "7" && edoWrap(5).widths.join(" ") === "5",
     "7- and 5-EDO are a single run");

  for (const edo of SELECTABLE_EDOS) {
    const { widths, accidentals, naturals } = edoWrap(edo);
    const shape = widths.join(" ");
    ok(widths.reduce((a, b) => a + b, 0) === edo, `${edo}-EDO: the runs add up to the EDO`, shape);
    ok(accidentals.every((a, i) => i === 0 || a === accidentals[i - 1] + 1) &&
       accidentals[naturals] === 0 && (edo < 7 || widths[naturals] === 7),
       `${edo}-EDO: one run per accidental in order, the naturals a whole one`, shape);
    ok(widths.slice(1, -1).every((w) => w === 7), `${edo}-EDO: every run but the two ends is a whole seven`, shape);
    if (edo < 7 || edo === 90) continue; // 90 is the one shape whose sharp end has to be whole
    const below = widths.slice(0, naturals).filter((w) => w === 7).length;
    const above = widths.slice(naturals + 1).filter((w) => w === 7).length;
    const flatEnd = naturals > 0 && widths[0] !== 7 ? widths[0] : 0;
    const sharpEnd = naturals < widths.length - 1 && widths[widths.length - 1] !== 7 ? widths[widths.length - 1] : 0;
    ok(below === above, `${edo}-EDO: as many whole rows each side of the naturals`, shape);
    ok(flatEnd < 7 && sharpEnd < 7 && sharpEnd >= flatEnd && sharpEnd - flatEnd <= 1,
       `${edo}-EDO: both ends under seven, the sharp end larger by at most one`, shape);
  }

  // Through the real colouring path: under Bosanquet a key's fifths position is
  // 2w − 5h + 1, so find a key for each position wanted.
  const palette = ["#000001", "#000002", "#000003", "#000004", "#000005"]; // ♭♭ ♭ ♮ ♯ ♯♯
  const colourAt = (edo, wrapEdo, positions) => {
    const pitch = pitchMapFor({ tuning: edoTuning(edo) }).generator;
    const gen = { ...defaultGenerator(), palette, startAccidental: -2, brightness: 100, wrapEdo };
    const out = new Map();
    for (let x = -60; x <= 60 && out.size < positions.length; x++) for (let y = -60; y <= 60; y++) {
      const p = generatePitchAt(pitch, x, y);
      const f = 2 * p.w - 5 * p.h + 1;
      if (positions.includes(f) && !out.has(f)) out.set(f, generateColorAt(gen, pitch, x, y));
    }
    return out;
  };
  {
    const names = { "E♭": -2, "B♭": -1, F: 0, B: 6, "F♯": 7, "C♯": 8, "G♯": 9, "D♭": -4, "A♭": -3, "D♯": 10, "E♯": 12, "C♭": -6 };
    const c = colourAt(12, true, Object.values(names));
    const of = (n) => c.get(names[n]);
    ok(of("E♭") === "#000002" && of("B♭") === "#000002", "12-EDO wrapped: E♭ and B♭ are flats");
    ok(of("F") === "#000003" && of("B") === "#000003", "…F to B are naturals");
    ok(of("F♯") === "#000004" && of("C♯") === "#000004" && of("G♯") === "#000004", "…F♯ C♯ G♯ are sharps");
    ok(of("D♭") === of("C♯") && of("A♭") === of("G♯") && of("D♯") === of("E♭") &&
       of("E♯") === of("F") && of("C♭") === of("B"),
       "…and a note spelled further out takes the colour of the note it is the same as");
    const plain = colourAt(12, false, [names["D♭"], names["C♯"]]);
    ok(plain.get(names["D♭"]) !== plain.get(names["C♯"]), "unwrapped, D♭ and C♯ still differ");
  }
  for (const edo of [12, 19, 22, 31, 41, 53]) {
    const positions = Array.from({ length: 2 * edo }, (_, i) => i - edo);
    const c = colourAt(edo, true, positions);
    ok(positions.slice(0, edo).every((p) => c.get(p) === c.get(p + edo)),
       `${edo}-EDO wrapped: the colours repeat every ${edo} fifths`);
  }

  // Only in an EDO, and only for accidental rows.
  {
    const meantone = pitchMapFor({ tuning: fifthTuning(696.578) }).generator;
    const gen = { ...defaultGenerator(), wrapEdo: true };
    let same = true;
    for (const [x, y] of gridCoords(2)) {
      if (generateColorAt(gen, meantone, x, y) !== generateColorAt({ ...gen, wrapEdo: false }, meantone, x, y)) same = false;
    }
    ok(same, "a tuning that is not an EDO is not wrapped");
    ok(edoOf(fifthTuning(21600 / 31)) === 31 && edoOf(edoTuning(24)) === 12,
       "a fifth set exactly to 31-EDO's counts as 31-EDO, and 24-EDO wraps as the 12 it plays");
    const piano = { ...gen, scheme: "piano" };
    const p31 = pitchMapFor({ tuning: edoTuning(31) }).generator;
    ok(gridCoords(1).every(([x, y]) => generateColorAt(piano, p31, x, y) ===
                                    generateColorAt({ ...piano, wrapEdo: false }, p31, x, y)),
       "the toggle does nothing to the piano scheme");
  }

  // What the boards can be sent.
  {
    const gen = { ...defaultGenerator(), wrapEdo: true };
    const frame = (edo) => colourFrame(gen, pitchMapFor({ tuning: edoTuning(edo) }).generator);
    for (const edo of [7, 12, 31, 41, 53, 72]) {
      const f = frame(edo);
      const dv = f && new DataView(f.buffer);
      const period = edoOf(edoTuning(edo)); // 72-EDO plays, and wraps, as 12
      ok(f !== null && f[39] === 0 && f[41] === 5 && dv.getUint16(45, true) === period &&
         dv.getInt16(47, true) === edoWrap(period).origin,
         `${edo}-EDO wrapped goes as five rows, with the EDO and the window's start`,
         f ? `${f[41]} ${dv.getUint16(45, true)} ${dv.getInt16(47, true)}` : "no frame");
    }
    ok(edoWrap(12).origin === -2 && edoWrap(31).origin === -12 && edoWrap(5).origin === 1,
       "the window starts at E♭ in 12-EDO, at 12 fifths flat of F in 31, and at C in 5");
  }
}

// --- 15. symmetric rows and partitions -----------------------------------------

section("15. symmetric rows and partitions: mirrored about the centre, then repeating");
{
  const {
    expandSymmetric, symmetricFromRows, symmetricFromPartitions, generateColorAt, defaultGenerator,
    colourFrame, edoWrap,
  } = await import("../src/lib/colorMaps.ts");
  const { autoColorsFor } = await import("../src/lib/autoColors.ts");
  const fifthOf = (edo) => fifthCents(edoTuning(edo));

  const rows = { ...defaultGenerator(), symmetricRows: true, palette: ["#000001", "#000002", "#000003"], brightness: 100 };
  const full = expandSymmetric(rows);
  ok(full.palette.join(" ") === "#000003 #000002 #000001 #000002 #000003" && full.startAccidental === -2 &&
     !full.symmetricRows, "rows ♮ ♯ ♯♯ write out as ♯♯ ♯ ♮ ♯ ♯♯ from ♭♭");

  // Through the real colouring path, finding a key for each fifths position.
  const colours = (gen, pitch, positions) => {
    const out = new Map();
    for (let x = -70; x <= 70 && out.size < positions.length; x++) for (let y = -70; y <= 70; y++) {
      const p = generatePitchAt(pitch, x, y);
      const f = 2 * p.w - 5 * p.h + 1;
      if (positions.includes(f) && !out.has(f)) out.set(f, generateColorAt(gen, pitch, x, y));
    }
    return out;
  };
  {
    // Mirror point of the chain of fifths about the naturals: F…B is 0…6, so
    // position p mirrors to 6 − p (B ↔ F, F♯ ↔ B♭, C♯ ↔ E♭ …).
    const pitch = defaultPitchMap().generator;
    const positions = Array.from({ length: 71 }, (_, i) => i - 32);
    const c = colours(rows, pitch, positions);
    ok(positions.every((p) => !c.has(6 - p) || c.get(p) === c.get(6 - p)),
       "every note and its mirror image about the naturals share a colour, however far out");
    ok(c.get(0) === "#000001" && c.get(7) === "#000002" && c.get(-1) === "#000002" &&
       c.get(14) === "#000003" && c.get(-8) === "#000003", "♮ ♯ ♯♯ as set, ♭ and ♭♭ mirroring them");
    ok(c.get(21) === "#000003" && c.get(28) === "#000002", "past the end, the whole mirrored pattern repeats");
  }
  {
    // Turning it on keeps the naturals and sharps; turning it off changes nothing on the keys.
    const plain = { ...defaultGenerator(), startAccidental: -2 };
    const on = { ...plain, symmetricRows: true, ...symmetricFromRows(plain) };
    ok(on.palette.join(" ") === plain.palette.slice(2).join(" "), "symmetric rows start from ♮ and the sharps as they were");
    const off = { ...on, ...expandSymmetric(on), symmetricRows: false };
    ok(gridCoords(4).every(([x, y]) => generateColorAt(on, defaultPitchMap().generator, x, y) ===
                                      generateColorAt(off, defaultPitchMap().generator, x, y)),
       "turning symmetry off writes the mirror out, so no key changes colour");
  }
  {
    // Partitions: the centre and those above, mirrored below.
    const parts = { ...defaultGenerator(), scheme: "partitions", symmetricPartitions: true, brightness: 100,
      partitions: [{ width: 7, color: "#00000a" }, { width: 3, color: "#00000b" }, { width: 2, color: "#00000c" }],
      anchorLetter: 0, anchorPartition: 0 };
    const f = expandSymmetric(parts);
    ok(f.partitions.map((p) => p.width).join(" ") === "2 3 7 3 2" && f.anchorPartition === 2,
       "partitions 7 | 3 2 write out as 2 3 7 3 2, the anchor on the centre");
    const pitch = defaultPitchMap().generator;
    const positions = Array.from({ length: 60 }, (_, i) => i - 27);
    const c = colours(parts, pitch, positions);
    ok(positions.every((p) => !c.has(6 - p) || c.get(p) === c.get(6 - p)),
       "every note and its mirror image about the centre partition share a colour");
    ok(c.get(0) === "#00000a" && c.get(7) === "#00000b" && c.get(-1) === "#00000b" && c.get(10) === "#00000c" &&
       c.get(-4) === "#00000c" && c.get(12) === "#00000c", "centre F…B, then 3 and 2 above it and below it");
    const from = symmetricFromPartitions({ partitions: [{ width: 5, color: "#1" }, { width: 7, color: "#2" }, { width: 5, color: "#3" }], anchorPartition: 1 });
    ok(from.partitions.length === 2 && from.partitions[0].color === "#2" && from.anchorPartition === 0,
       "making partitions symmetric centres them on the anchored one");
  }
  {
    // With the EDO wrap: still symmetric, still repeating every EDO fifths.
    const pitch = pitchMapFor({ tuning: edoTuning(31) }).generator;
    const gen = { ...rows, wrapEdo: true };
    const positions = Array.from({ length: 62 }, (_, i) => i - 31);
    const c = colours(gen, pitch, positions);
    ok(positions.slice(0, 31).every((p) => c.get(p) === c.get(p + 31)), "wrapped to 31-EDO: repeats every 31 fifths");
    ok(positions.every((p) => !c.has(6 - p) || c.get(p) === c.get(6 - p)), "…and is still symmetric");
    const fr = colourFrame(gen, pitch);
    const dv = fr && new DataView(fr.buffer);
    ok(fr !== null && fr[41] === 5 && dv.getUint16(45, true) === 31 && dv.getInt16(47, true) === edoWrap(31).origin,
       "…and goes to the board as five rows wrapped to 31");
  }
  {
    // Automatic colours treat the centre as home and step outward.
    const a = autoColorsFor(rows, fifthOf(31));
    const plain = autoColorsFor({ ...defaultGenerator(), palette: Array(5).fill("#000000"), startAccidental: -2 }, fifthOf(31));
    ok(a.palette.join(" ") === plain.palette.slice(2).join(" "),
       "automatic: symmetric ♮ ♯ ♯♯ take the colours five plain rows give them");
  }
}

// --- 16. the default palette, extended ------------------------------------------

section("16. the default palette extended: nine hues to ♭⁴ and ♯⁴, paler beyond, and grown for a wrap");
{
  const { defaultRowColor, rowsForWrap, colourDifference, hueOf } = await import("../src/lib/autoColors.ts");
  const { defaultGenerator, edoWrap, colourFrame } = await import("../src/lib/colorMaps.ts");

  const def = defaultGenerator();
  ok([-2, -1, 0, 1, 2].every((a, i) => defaultRowColor(a) === def.palette[i]), "♭♭ to ♯♯ are the default palette");
  const nine = Array.from({ length: 9 }, (_, i) => defaultRowColor(i - 4));
  ok(new Set(nine).size === 9, "♭⁴ to ♯⁴ are nine different colours");
  let closest = Infinity;
  for (let i = 0; i < 9; i++) for (let j = i + 1; j < 9; j++) closest = Math.min(closest, colourDifference(nine[i], nine[j]));
  ok(closest >= colourDifference(def.palette[0], def.palette[1]) - 1e-9,
     "no two of the nine are closer than the default's own ♭♭ and ♭", closest.toFixed(3));
  ok(hueOf(defaultRowColor(3)) > 240 && hueOf(defaultRowColor(3)) < hueOf(defaultRowColor(4)) &&
     hueOf(defaultRowColor(-3)) > hueOf(defaultRowColor(-4)), "♯♯♯ and ♯⁴ go on past blue, ♭♭♭ and ♭⁴ back from red");
  // Further out: the nine again, paler each lap.
  const lightness = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return r + g + b; };
  ok([5, 6, 7, 8, 9, 10, 11, 12, 13].every((a, i) => hueOf(defaultRowColor(a)) === hueOf(nine[i]) ||
       Math.abs(hueOf(defaultRowColor(a)) - hueOf(nine[i])) < 2) &&
     lightness(defaultRowColor(5)) > lightness(nine[0]) && lightness(defaultRowColor(-5)) > lightness(nine[8]),
     "♯⁵ onward repeat the nine's hues, paler");
  ok(defaultRowColor(3) === defaultRowColor(3), "the same accidental always gets the same colour");

  // Grown for a wrap: every accidental the EDO uses gets a row, nothing is lost.
  const grow = (edo, g = def) => rowsForWrap(g, edoWrap(edo).accidentals);
  ok(grow(12) === null && grow(31) === null, "12- and 31-EDO need no more than the default five");
  {
    const g41 = grow(41);
    ok(g41 !== null && g41.startAccidental === -3 && g41.palette.length === 7 &&
       g41.palette.slice(1, 6).join(" ") === def.palette.join(" ") &&
       g41.palette[0] === defaultRowColor(-3) && g41.palette[6] === defaultRowColor(3),
       "41-EDO grows to ♭♭♭ … ♯♯♯, the five kept in the middle");
    const g53 = grow(53);
    ok(g53 !== null && g53.palette.length === 8 && g53.startAccidental === -3,
       "53-EDO needs nine but gets the eight the boards can carry, the flat side giving way");
    const pitch53 = pitchMapFor({ tuning: edoTuning(53) }).generator;
    ok(colourFrame({ ...def, wrapEdo: true, ...g53 }, pitch53) !== null,
       "…so it still goes to the board as rows");
    const sym = grow(41, { ...def, symmetricRows: true, palette: def.palette.slice(2), startAccidental: 0 });
    ok(sym !== null && sym.palette.length === 4 && sym.palette[3] === defaultRowColor(3),
       "symmetric rows grow to ♮ … ♯♯♯ for 41-EDO");
    const custom = { ...def, palette: ["#111111", "#222222", "#333333", "#444444", "#555555"] };
    const kept = grow(41, custom);
    ok(kept.palette.slice(1, 6).join(" ") === custom.palette.join(" "), "the user's own colours are never changed");
  }
}

// --- 17. Scala output ------------------------------------------------------------

section("17. Scala output: each key's channel and note, and the .scl/.kbm files that tune it");
{
  const {
    scalaMap, scalaNote, scalaValue, channelOfBank, bankOfChannel, sclFile, kbmFile, outputFrame, banksFor,
  } = await import("../src/lib/scala.ts");
  const { hzAt, referenceOf } = await import("../src/lib/tuning.ts");

  ok([0, 1, -1, 2, -2, 7, -7, 8].every((b) => bankOfChannel(channelOfBank(b)) === b) &&
     channelOfBank(0) === 1 && channelOfBank(1) === 2 && channelOfBank(-1) === 3 &&
     channelOfBank(8) === 16 && channelOfBank(-8) === null, "banks 0, +1, −1 … go to channels 1, 2, 3 … 16");
  ok(scalaMap(pitchMapFor({ tuning: fifthTuning(696.578) }).generator) === null,
     "a tuning that is not an EDO has no Scala mapping");

  // 12-EDO is ordinary MIDI: the anchor D4 is note 62.
  {
    const g = pitchMapFor({ tuning: edoTuning(12) }).generator;
    const n = scalaNote(scalaMap(g), 3, 3);
    ok(n.channel === 1 && n.note === 62, "12-EDO, Bosanquet: the centre key, D4, is note 62 on channel 1");
  }

  // Read the files back the way a synth would, and check every key of a big grid
  // sounds at the frequency the app says it should.
  const parseScl = (text) => {
    const lines = text.split("\n").filter((l) => !l.startsWith("!"));
    const count = Number(lines[1].trim());
    const pitches = lines.slice(2, 2 + count).map((l) => l.trim());
    return { count, pitches };
  };
  const parseKbm = (text) => {
    const nums = text.split("\n").filter((l) => l && !l.startsWith("!")).map(Number);
    const [size, first, last, middle, refNote, refHz, octave] = nums;
    return { size, first, last, middle, refNote, refHz, octave };
  };
  let worst = 0;
  for (const edo of [7, 12, 17, 19, 22, 26, 31, 41, 53, 72]) {
    for (const layout of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
      for (const [rotation, ref] of [[0, { note: "C4", hz: 440 * 2 ** (-9 / 12) }], [2, { note: "A4", hz: 440 }], [5, { note: "F#3", hz: 180 }]]) {
        const g = pitchMapFor({ layout, rotation, tuning: edoTuning(edo), referenceNote: ref.note, referenceHz: ref.hz }).generator;
        const map = scalaMap(g);
        const scl = parseScl(sclFile(map));
        const tag = `${edo}-EDO ${layout} at ${rotation * 60}°, ${ref.note} = ${ref.hz.toFixed(2)}`;
        if (rotation === 0 && layout === "bosanquet") {
          ok(scl.count === map.edo && scl.pitches[scl.count - 1] === "2/1" &&
             scl.pitches.slice(0, -1).every((p, i) => p.includes(".") &&
               Math.abs(Number(p) - (1200 * (i + 1)) / map.edo) < 1e-5),
             `${edo}-EDO: the .scl has ${map.edo} equal steps in cents, ending 2/1`);
        }
        const keys = gridCoords(4).map(([x, y]) => ({ x, y }));
        const kbms = new Map(banksFor(map, keys).map((b) => [channelOfBank(b), parseKbm(kbmFile(map, g, b))]));
        let right = true, sane = true;
        for (const { x, y } of keys) {
          const n = scalaNote(map, x, y);
          if (!n) continue;
          const k = kbms.get(n.channel);
          if (!k) { right = false; continue; }
          // Linear mapping in an EDO: each note one step from the middle note.
          const fromFiles = k.refHz * 2 ** ((n.note - k.refNote) / map.edo);
          const want = hzAt(g.tuning, generatePitchAt(g, x, y), referenceOf(g));
          const cents = Math.abs(1200 * Math.log2(fromFiles / want));
          worst = Math.max(worst, cents);
          if (cents > 0.002) right = false; // the app's float32, as on the board; the files are exact
          if (k.size !== 0 || k.first !== 0 || k.last !== 127 || k.octave !== 0 ||
              k.middle < 0 || k.middle > 127 || k.refNote !== k.middle ||
              (128 * bankOfChannel(n.channel) + k.middle - 60) % map.edo !== 0) sane = false;
        }
        ok(right, `${tag}: every key sounds where the app says, by the files`);
        ok(sane, `${tag}: each .kbm is linear, its middle note a C, within 0–127`);
      }
    }
  }
  console.log(`  worst difference between the files and the app: ${worst.toExponential(1)}¢`);

  // The 'O' frame.
  {
    const g = pitchMapFor({ tuning: edoTuning(31) }).generator;
    const map = scalaMap(g);
    const f = outputFrame(map), dv = new DataView(f.buffer);
    ok(f.length === 8 && f[0] === 0x4f && f[1] === 1 && dv.getInt16(2, true) === map.a &&
       dv.getInt16(4, true) === map.b && dv.getInt16(6, true) === map.c, "'O' carries the mode and a, b, c");
    ok(outputFrame(null).every((byte, i) => (i === 0 ? byte === 0x4f : byte === 0)), "MPE is 'O' with mode 0");
    ok(scalaValue(map, 3, 3) === 60 + 5 && map.a === 5 && map.b === 3,
       "31-EDO Bosanquet: a whole tone is 5 steps, a diatonic semitone 3, and D4 is C4 + 5");
  }
}

// --- 18. layouts from the scale ------------------------------------------------

section("18. layouts: worked out from the scale, the Harmonic Table where it means it, custom intervals");
{
  const { wickiOffset, harmonicTableAvailable, layoutAsCustom, customLayoutError, layoutMatrix, stepName,
          DEFAULT_CUSTOM_LAYOUT, rotateStep } = await import("../src/lib/tuning.ts");
  const { Interval: XtInterval } = await import("../src/lib/xentonal/index.ts");

  ok(wickiOffset(5, 2) === -2 && wickiOffset(7, 5) === -1 && wickiOffset(12, 7) === -1 && wickiOffset(2, 3) === 0,
     "Wicki-Hayden's other key: round(½ − more/less)", [wickiOffset(5, 2), wickiOffset(7, 5), wickiOffset(12, 7), wickiOffset(2, 3)].join());
  ok(wickiOffset(2, 1) === -2 && wickiOffset(3, 1) === -3 && wickiOffset(1, 1) === -1,
     "…a tie, when the less common step comes once, goes to −more");

  // Across tunings and depths: what each layout puts where, in the scale's steps.
  const TUNINGS = [
    edoTuning(31), edoTuning(12), edoTuning(22), fifthTuning(696.578), fifthTuning(710),
    { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 0 },
    { period: OCTAVE, generator: { kind: "cents", cents: 234.5 }, depth: 0 },
    { period: { kind: "division", parts: 2 }, generator: { kind: "cents", cents: 105 }, depth: 0 },
  ];
  let cases = 0;
  for (const t0 of TUNINGS) {
    for (let depth = 0; depth <= Math.min(deepestDepth(t0), 7); depth++) {
      const tuning = { ...t0, depth };
      const mos = scaleOf(tuning);
      const c = mos.m.m10, d = mos.m.m11;
      const xMore = c > d || (c === d && mos.sigma >= 0);
      const [nMore, nLess] = xMore ? [c, d] : [d, c];
      const more = xMore ? "1,0" : "0,1", less = xMore ? "0,1" : "1,0";
      const tag = `${JSON.stringify(tuning.generator)} on ${JSON.stringify(tuning.period)} depth ${depth} (${scaleSignature(mos)})`;
      const stepsAt = (layout, x, y, rotation = 0) => {
        const g = pitchMapFor({ tuning, layout, rotation, anchorNote: "F4", anchorKey: [0, 0] }).generator;
        const geo = xtGeometry(g);
        const u = geo.layout.pitch({ x, y });
        const st = geo.mos.toSteps(new XtInterval(u.p, u.g));
        return `${st.x},${st.y}`;
      };
      ok(stepsAt("bosanquet", 1, 0) === more && stepsAt("bosanquet", 0, 1) === less,
         `${tag}: Bosanquet has the more common step east and the other down-right`);
      const k = wickiOffset(nMore, nLess);
      ok(stepsAt("wicki-hayden", 1, 0) === more && stepsAt("wicki-hayden", k, -1) === less,
         `${tag}: Wicki-Hayden has it east and the other on (${k}, −1)`);
      if (nLess === 1) {
        const g = pitchMapFor({ tuning, layout: "wicki-hayden", anchorNote: "F4", anchorKey: [0, 0] }).generator;
        const u = xtGeometry(g).layout.pitch({ x: 0, y: -1 });
        ok(u.p === 1 && u.g === 0, `${tag}: Wicki-Hayden puts the period up-left`, `${u.p},${u.g}`);
      }
      // Turned, each layout plays at the turned key what it played unturned.
      for (const layout of ["bosanquet", "wicki-hayden"]) for (let r = 1; r < 6; r++) {
        ok([[1, 0], [0, 1], [1, -1]].every(([x, y]) => stepsAt(layout, ...rotateStep(x, y, r), r) === stepsAt(layout, x, y)),
           `${tag}: ${layout} turned ${r * 60}° keeps its steps`);
      }
      // Names and sounds agree on every key, in any tuning: meantonal's
      // spelling, converted to (p, g), is the pitch Xentonal plays there.
      for (const layout of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
        const g = pitchMapFor({ tuning, layout, rotation: depth % 6 }).generator;
        const geo = xtGeometry(g);
        ok(gridCoords(1).every(([x, y]) => {
          const a = xtPitch(generatePitchAt(g, x, y)), b = geo.layout.pitch({ x, y });
          return a.p === b.p && a.g === b.g;
        }), `${tag}: ${layout} spells every key as the pitch it plays`);
      }
      cases++;
    }
  }
  console.log(`  ${cases} tuning-and-depth cases`);

  ok(harmonicTableAvailable(edoTuning(31)) && harmonicTableAvailable(edoTuning(12)) &&
     harmonicTableAvailable(fifthTuning(500)) && harmonicTableAvailable(edoTuning(7)),
     "the Harmonic Table is offered for meantone-range generators on 2/1, a fourth included");
  ok(!harmonicTableAvailable(fifthTuning(720)) && !harmonicTableAvailable(fifthTuning(680)) &&
     !harmonicTableAvailable({ ...edoTuning(31), period: { kind: "ratio", ratio: 3 } }),
     "…and not at 720¢, below 4\\7, or on another period");

  // Custom: choosing it starts from the layout showing, and plays the same.
  for (const layout of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
    for (const tuning of [edoTuning(31), { ...fifthTuning(700), depth: 6 }]) {
      const g = pitchMapFor({ tuning, layout, rotation: 2 }).generator;
      const c = layoutAsCustom(g);
      const gc = { ...g, layout: "custom", customLayout: c };
      ok(gridCoords(1).every(([x, y]) => keyCents(g, x, y) === keyCents(gc, x, y)),
         `${layout} in ${JSON.stringify(tuning.generator)} depth ${tuning.depth}, as custom, plays the same`, JSON.stringify(c));
    }
  }
  ok(JSON.stringify(layoutAsCustom(pitchMapFor({ layout: "wicki-hayden" }).generator)) === JSON.stringify(DEFAULT_CUSTOM_LAYOUT),
     "meantone Wicki-Hayden as custom is a whole tone east and a fifth up-right, the default");
  ok(JSON.stringify(layoutAsCustom(pitchMapFor({ layout: "harmonic-table" }).generator)) ===
     JSON.stringify({ east: { p: -2, g: 4 }, upRight: { p: 0, g: 1 } }), "…and the Harmonic Table a third and a fifth");
  ok(customLayoutError({ east: { p: 1, g: 2 }, upRight: { p: 2, g: 4 } }) !== null, "two intervals on one line are refused");
  ok(customLayoutError({ east: { p: 65, g: 0 }, upRight: { p: 0, g: 1 } }) !== null &&
     customLayoutError({ east: { p: 0.5, g: 0 }, upRight: { p: 0, g: 1 } }) !== null, "…and so are ones too large or fractional");
  {
    const g = pitchMapFor({ layout: "custom", customLayout: { east: { p: 1, g: 2 }, upRight: { p: 2, g: 4 } } }).generator;
    ok(pitchMapError(g) !== null && pitchFrame({ generator: g }) === null && keyCents(g, 3, 3) === null,
       "a refused custom layout sends nothing and plays nothing, with a reason", String(pitchMapError(g)));
    const ok2 = pitchMapFor({ layout: "custom", customLayout: { east: { p: 1, g: 0 }, upRight: { p: 0, g: 1 } } }).generator;
    ok(pitchMapError(ok2) === null && pitchFrame({ generator: ok2 }) !== null, "a period east and a generator up-right is fine");
    ok(stepName(ok2, 1, 0) === "perfect octave" && noteName(generatePitchAt(ok2, 3, 3)) === "D4",
       "…its step east is an octave, D4 still on the centre", stepName(ok2, 1, 0));
    const bp = { ...ok2, tuning: { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 } };
    ok(stepName(bp, 1, 0) === "period · 1902.0¢", "…and on 3/1 it is named as the period", stepName(bp, 1, 0));
  }

  // Step names outside the diatonic come from the scale itself.
  {
    const g = pitchMapFor({ tuning: { ...edoTuning(31), depth: 5 } }).generator;
    ok(/^1L · /.test(stepName(g, 1, 0)) && /^1s · /.test(stepName(g, 0, 1)) && /^1L − 1s · /.test(stepName(g, 1, -1)),
       "7L 5s Bosanquet: east a large step, down-right a small one, up-right their difference",
       `${stepName(g, 1, 0)} / ${stepName(g, 0, 1)} / ${stepName(g, 1, -1)}`);
    const w = pitchMapFor({ tuning: { ...edoTuning(12), depth: 5 } }).generator;
    ok(/^1 step · 100\.0¢$/.test(stepName(w, 1, 0)), "12 equal notes: east is one step of 100¢", stepName(w, 1, 0));
    ok(stepName(pitchMapFor({}).generator, 1, 0) === "whole tone", "the diatonic keeps meantonal's names");
  }
}

// --- summary ---------------------------------------------------------------

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} — ${checks - failures}/${checks} checks passed`,
);
process.exit(failures === 0 ? 0 : 1);
