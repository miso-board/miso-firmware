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
  pitchOfName,
  pitchName,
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

// Presets hold notes as pitches; the checks say them by name, in the tuning's
// names, and this turns them into pitches.
const pitchMapFor = ({ anchorNote, referenceNote, ...patch }) => {
  const m = defaultPitchMap();
  m.generator = { ...m.generator, ...patch };
  const pitch = (name) => {
    const u = pitchOfName(m.generator.tuning, name);
    if (!u) throw new Error(`${name} is not a note of ${JSON.stringify(m.generator.tuning)}`);
    return { p: u.p, g: u.g };
  };
  if (anchorNote !== undefined) m.generator.anchorPitch = pitch(anchorNote);
  if (referenceNote !== undefined) m.generator.referencePitch = pitch(referenceNote);
  return m;
};
/** A name in one tuning's names, said in another's: the same pitch. */
const rename = (from, to, name) => pitchName(to, pitchOfName(from, name));
/** A concert pitch said by its diatonic name. */
const refOf = (note, hz) => {
  const u = pitchOfName(edoTuning(31), note);
  return { pitch: { p: u.p, g: u.g }, hz };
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
    [{ ...edoTuning(31), period: { kind: "division", parts: 11 } }, "1\\11 of the octave"],
    [{ period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 1902 }, depth: 4 }, "a generator wider than 3/1"],
  ];
  for (const [t, what] of bad) ok(tuningError(t) !== null, `${what} is rejected`);
  // The EDO tab cuts the octave into up to 10 periods: 30-EDO's 10 × 3 steps.
  for (const parts of [8, 9, 10]) {
    const t = { period: { kind: "division", parts }, generator: { kind: "edo", steps: 1, edo: 3 }, depth: 2 };
    ok(tuningError(t) === null && PERIODS.some((p) => p.kind === "division" && p.parts === parts),
       `1\\${parts} of the octave is accepted and offered`);
  }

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
    colourFrame, chainName,
  } = await import("../src/lib/colorMaps.ts");
  const { DEFAULT_TUNING } = await import("../src/lib/tuning.ts");
  // A meantonal pitch's place on the chain of fifths, worked out independently.
  const fifthsOf = (p) => p.chroma + 1;

  ok(fifthsOf(SPN.toPitch("F4")) === 0 && fifthsOf(SPN.toPitch("F#4")) === 7 &&
     fifthsOf(SPN.toPitch("Bb4")) === -1, "fifths position: F = 0, F♯ = 7, B♭ = −1");
  const name = (i) => chainName(DEFAULT_TUNING, i);
  ok(name(0) === "F" && name(6) === "B" && name(7) === "F♯" && name(-1) === "B♭" && name(-8) === "B♭♭",
     "chain positions are named as the diatonic names them");

  // Saying the accidental scheme as partitions must not move a single colour,
  // and must still be something one frame can carry.
  for (const startAccidental of [-2, 0, 1, -7]) {
    for (const palette of [["#fa1414"], ["#fa1414", "#32fa32"], defaultGenerator().palette]) {
      const acc = { ...defaultGenerator(), palette, startAccidental };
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

  // The landmark tint: each layout's own set of letters, and how far toward white.
  {
    const { lightenMask, lightenPercent, defaultLandmarks } = await import("../src/lib/colorMaps.ts");
    const bos = defaultPitchMap().generator;
    const wh = pitchMapFor({ layout: "wicki-hayden" }).generator;
    const marks = defaultLandmarks();
    const g = { ...defaultGenerator(), landmarks: {
      ...marks,
      "wicki-hayden": { ...marks["wicki-hayden"], on: true, amount: 60 },
      bosanquet: { on: true, letters: [1], amount: 60 },
    } };
    // Letters are counted from the reference's, F: F G A B C D E = 0..6.
    ok(lightenMask(g, "wicki-hayden", 7) === 0b1110000, "Wicki-Hayden's landmark starts as C D E (bits 4–6 from F)");
    ok(lightenMask(g, "bosanquet", 7) === 0b0000010, "Bosanquet's is the letter chosen (G, bit 1)");
    ok(lightenMask(g, "harmonic-table", 7) === 0 && marks["harmonic-table"].letters.join() === "4",
       "the Harmonic Table has its own, off to start with, on C");
    const two = { ...g, landmarks: { ...g.landmarks, "wicki-hayden": { ...g.landmarks["wicki-hayden"], amount: 20 },
                                     bosanquet: { ...g.landmarks.bosanquet, amount: 80 } } };
    ok(lightenPercent(two, "wicki-hayden") === 20 && lightenPercent(two, "bosanquet") === 80,
       "each landmark keeps its own amount");
    const off = { ...g, landmarks: { ...g.landmarks, bosanquet: { ...g.landmarks.bosanquet, on: false } } };
    ok(lightenMask(off, "bosanquet", 7) === 0 && lightenMask(off, "wicki-hayden", 7) !== 0,
       "each landmark has its own switch");
    const wide = { ...g, landmarks: { ...g.landmarks, bosanquet: { on: true, letters: [0, 6, 7, 11, 31], amount: 50 } } };
    ok(lightenMask(wide, "bosanquet", 7) === 0b1000001 && lightenMask(wide, "bosanquet", 12) === 0b100011000001 &&
       lightenMask(wide, "bosanquet", 40) === 0b100011000001 + 2 ** 31,
       "letters the scale does not have are dropped; the mask runs to 32 letters");
    const mask = (f) => new DataView(f.buffer).getUint32(49, true);
    const f = colourFrame(g, bos), w = colourFrame(g, wh);
    ok(f !== null && mask(f) === 0b0000010 && f[53] === 60, "Bosanquet's G goes as bit 1 from F, at 60%",
       f ? mask(f).toString(2) : "no frame");
    ok(w !== null && mask(w) === 0b1110000 && w[53] === 60, "Wicki-Hayden's C D E go as bits 4–6 from F",
       w ? mask(w).toString(2) : "no frame");
    ok(mask(colourFrame(off, bos)) === 0, "no landmark is an empty mask");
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
    DEFAULT_REFERENCE, hzAt, referenceError, noteNameError,
  } = await import("../src/lib/tuning.ts");

  const def = defaultPitchMap();
  ok(referenceOffsetCents(def.generator.tuning, referenceOf(def.generator)) === 0, "the default reference moves nothing");
  ok(DEFAULT_REFERENCE.hz.toFixed(2) === "261.63", "…and reads as C4 = 261.63 Hz");
  ok(referenceOffsetCents(edoTuning(12), refOf("A4", 440)) === 0,
     "A4 = 440 in 12-TET is the same statement as the default");
  ok(Math.abs(referenceOffsetCents(edoTuning(31), refOf("A4", 440))) > 1,
     "…but in 31-EDO it is a different one");
  ok(noteNameError(edoTuning(31), "H4") !== null && noteNameError(edoTuning(31), "A4") === null &&
     referenceError(refOf("A4", 0)) !== null && referenceError({ pitch: { p: 0.5, g: 0 }, hz: 440 }) !== null &&
     referenceError({ pitch: { p: 0, g: 5000 }, hz: 440 }) !== null,
     "a typed name the scale lacks, a frequency out of range and a pitch that is not one are refused");
  ok(referenceOffsetCents(edoTuning(31), refOf("A4", 0)) === 0, "…and a concert pitch that is refused changes nothing");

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
      const got = hzAt(tuning, SPN.toPitch(ref.note), refOf(ref.note, ref.hz));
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
          customFromIntervals, layoutDen, keyName,
          DEFAULT_CUSTOM_LAYOUT, rotateStep, pitchName } = await import("../src/lib/tuning.ts");
  const { scalaMap, scalaValue } = await import("../src/lib/scala.ts");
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
        // The reference on the origin: F4 in the diatonic, A4 in any other scale.
        const g = pitchMapFor({ tuning, layout, rotation, anchorNote: pitchName(tuning, { p: 0, g: 0 }), anchorKey: [0, 0] }).generator;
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
        const g = pitchMapFor({ tuning, layout: "wicki-hayden", anchorNote: pitchName(tuning, { p: 0, g: 0 }), anchorKey: [0, 0] }).generator;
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
  const custom = (k1, k2, v1, v2) => ({
    keys: [{ x: k1[0], y: k1[1] }, { x: k2[0], y: k2[1] }],
    steps: [{ large: v1[0], small: v1[1] }, { large: v2[0], small: v2[1] }],
  });
  ok(JSON.stringify(layoutAsCustom(pitchMapFor({ layout: "wicki-hayden" }).generator)) === JSON.stringify(custom([1, 0], [-2, -1], [1, 0], [0, 1])),
     "meantone Wicki-Hayden as custom: a large step on (1, 0), a small one on (−2, −1)");
  ok(JSON.stringify(layoutAsCustom(pitchMapFor({ layout: "harmonic-table" }).generator)) === JSON.stringify(custom([1, 0], [1, -1], [2, 0], [3, 1])),
     "…and the Harmonic Table a third (2L) east and a fifth (3L 1s) up-right");
  ok(customLayoutError(custom([1, 0], [-2, 0], [1, 0], [0, 1])) !== null && customLayoutError(custom([0, 0], [0, 1], [1, 0], [0, 1])) !== null,
     "two key vectors in line are refused");
  ok(customLayoutError(custom([65, 0], [0, 1], [1, 0], [0, 1])) !== null && customLayoutError(custom([1, 0], [0, 1], [0.5, 0], [0, 1])) !== null,
     "…and so are vectors too large or fractional");
  ok(customLayoutError(custom([1, 0], [0, 1], [1, 0], [2, 0])) === null && customLayoutError(custom([1, 0], [0, 1], [0, 0], [0, 0])) === null,
     "…but step vectors in line, even nothing at all, are not");
  {
    const g = pitchMapFor({ layout: "custom", customLayout: custom([1, 1], [2, 2], [1, 0], [0, 1]) }).generator;
    ok(pitchMapError(g) !== null && pitchFrame({ generator: g }) === null && keyCents(g, 3, 3) === null,
       "a refused custom layout sends nothing and plays nothing, with a reason", String(pitchMapError(g)));
    const ok2 = pitchMapFor({ layout: "custom", customLayout: custom([1, 0], [1, -1], [5, 2], [3, 1]) }).generator;
    ok(pitchMapError(ok2) === null && pitchFrame({ generator: ok2 }) !== null, "5L 2s east and 3L 1s up-right is fine");
    ok(stepName(ok2, 1, 0) === "perfect octave" && stepName(ok2, 1, -1) === "perfect fifth" && noteName(generatePitchAt(ok2, 3, 3)) === "D4",
       "…its step east is an octave and up-right a fifth, D4 still on the centre", stepName(ok2, 1, 0));
    const t3 = { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 };
    const bp = { ...ok2, tuning: t3, customLayout: customFromIntervals(t3, { p: 1, g: 0 }, { p: 0, g: 1 }) };
    ok(stepName(bp, 1, 0) === "period · 1902.0¢", "…and a period east on 3/1 is named as the period", stepName(bp, 1, 0));
  }

  // The keys may play a finer lattice than the tuning's, or a smaller one.
  {
    // 12-EDO with the chromatic semitone (1L − 1s) two keys down-right: quarter tones between.
    const q = pitchMapFor({ tuning: edoTuning(12), layout: "custom", customLayout: custom([1, 0], [0, 2], [1, 0], [1, -1]) }).generator;
    ok(pitchMapError(q) === null && pitchFrame({ generator: q }) !== null && layoutDen(q) === 2,
       "a chromatic semitone on (0, 2) in 12-EDO is sent, and plays pitches halfway between");
    ok(Math.abs(keyCents(q, 3, 4) - keyCents(q, 3, 3) - 50) < 1e-3 && Math.abs(keyCents(q, 4, 3) - keyCents(q, 3, 3) - 200) < 1e-3,
       "…one key down-right is 50¢, one east a whole tone");
    ok(stepName(q, 0, 1) === "1/2L − 1/2s · 50.0¢" && stepName(q, 0, 2) === "chromatic semitone" && stepName(q, 1, 0) === "whole tone",
       "…named in fractions of a step, and whole intervals by their names", `${stepName(q, 0, 1)} / ${stepName(q, 0, 2)}`);
    ok(keyName(q, 3, 4) === "D½♯4" && keyName(q, 3, 3) === "D4", "…and the key between D4 and D♯4 is D½♯4", keyName(q, 3, 4));
    const m = scalaMap(q);
    ok(m.edo === 24 && m.a === 4 && m.b === 1 && gridCoords(1).every(([x, y]) =>
         Math.abs(scalaValue(m, x, y) - 60 - (keyCents(q, x, y) - 6000 - referenceOffsetCents(q.tuning, referenceOf(q))) / 50) < 1e-6),
       "…and Scala output maps it as 24-EDO, every key on its quarter tone", JSON.stringify(m));
    // Step vectors in line: every key a number of whole tones.
    const w = pitchMapFor({ tuning: edoTuning(12), layout: "custom", customLayout: custom([1, 0], [0, 1], [1, 0], [2, 0]) }).generator;
    ok(pitchMapError(w) === null && Math.abs(keyCents(w, 4, 3) - keyCents(w, 3, 3) - 200) < 1e-3 &&
       Math.abs(keyCents(w, 3, 4) - keyCents(w, 3, 3) - 400) < 1e-3 && scalaMap(w).edo === 12,
       "step vectors in line play one line of pitches, whole tones here, and map as 12-EDO");
  }

  // Step names outside the diatonic come from the scale itself.
  {
    const g = pitchMapFor({ tuning: { ...edoTuning(31), depth: 5, nameDepth: 5 } }).generator;
    ok(/^1L · /.test(stepName(g, 1, 0)) && /^1s · /.test(stepName(g, 0, 1)) && /^1L − 1s · /.test(stepName(g, 1, -1)),
       "7L 5s Bosanquet: east a large step, down-right a small one, up-right their difference",
       `${stepName(g, 1, 0)} / ${stepName(g, 0, 1)} / ${stepName(g, 1, -1)}`);
    const w = pitchMapFor({ tuning: { ...edoTuning(12), depth: 5, nameDepth: 5 } }).generator;
    ok(/^1 step · 100\.0¢$/.test(stepName(w, 1, 0)), "12 equal notes: east is one step of 100¢", stepName(w, 1, 0));
    // Named as the diatonic, as they are by default, the same steps get its names.
    const c = pitchMapFor({ tuning: { ...edoTuning(31), depth: 5 } }).generator;
    ok(stepName(c, 1, 0) === "diatonic semitone" && stepName(c, 0, 1) === "chromatic semitone",
       "7L 5s named as the diatonic: east a diatonic semitone, down-right a chromatic one",
       `${stepName(c, 1, 0)} / ${stepName(c, 0, 1)}`);
    ok(stepName(pitchMapFor({}).generator, 1, 0) === "whole tone", "the diatonic keeps meantonal's names");
  }
}

// --- 19. names from the scale ---------------------------------------------------

section("19. names: the diatonic as everyone names it, any other scale lettered from the reference");
{
  const { pitchName, pitchOfName, letterName, keyName, noteNameError, referenceError,
          referenceCents, xtTuning, hasDiatonicLetters, hzOfMidiCents } = await import("../src/lib/tuning.ts");

  // In the diatonic every key is named exactly as meantonal spells it.
  for (const tuning of [edoTuning(31), edoTuning(12), fifthTuning(696.578), edoTuning(7)]) {
    for (const layout of ["bosanquet", "wicki-hayden", "harmonic-table"]) {
      for (const anchorNote of ["D4", "F#3", "Bb5"]) {
        const g = pitchMapFor({ tuning, layout, anchorNote, rotation: 2 }).generator;
        let same = true, first = "";
        for (const [x, y] of gridCoords(3)) {
          const a = keyName(g, x, y), b = noteName(generatePitchAt(g, x, y));
          if (a !== b && same) { same = false; first = `${x},${y}: ${a} vs ${b}`; }
        }
        ok(same, `${JSON.stringify(tuning.generator)} ${layout} ${anchorNote}: every key named as meantonal spells it`, first);
      }
    }
  }
  ok(hasDiatonicLetters(edoTuning(7)) && !hasDiatonicLetters(fifthTuning(680)) &&
     !hasDiatonicLetters({ ...edoTuning(31), depth: 5, nameDepth: 5 }),
     "7-EDO keeps the diatonic's letters; 2L 5s, and 7L 5s named as itself, get their own");

  // Every pitch has one name, and the name gives the pitch back.
  const SCALES = [
    edoTuning(31), { ...edoTuning(31), depth: 5, nameDepth: 5 }, { ...edoTuning(12), depth: 5, nameDepth: 5 }, fifthTuning(680),
    { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 },
    { period: OCTAVE, generator: { kind: "cents", cents: 234.5 }, depth: 6 },
    { period: { kind: "division", parts: 2 }, generator: { kind: "cents", cents: 105 }, depth: 4 },
    { ...edoTuning(31), depth: 0 },
  ];
  for (const t of SCALES) {
    let round = true, first = "";
    const seen = new Set();
    for (let p = -3; p <= 3; p++) for (let g = -30; g <= 30; g++) {
      const name = pitchName(t, { p, g });
      const back = name && pitchOfName(t, name);
      if (!back || back.p !== p || back.g !== g) { if (round) first = `${p},${g} → ${name} → ${back?.p},${back?.g}`; round = false; }
      seen.add(name);
    }
    ok(round && seen.size === 7 * 61, `${JSON.stringify(t)}: every pitch has its own name, and it reads back`, first);
  }

  const t75 = { ...edoTuning(31), depth: 5, nameDepth: 5 };
  ok(pitchName(t75, { p: 0, g: 0 }) === "A4" && letterName(t75, 1) === "B" && letterName(t75, 11) === "L" &&
     pitchName(t75, { p: 1, g: 0 }) === "A5" && pitchName(t75, { p: -1, g: 0 }) === "A3",
     "7L 5s: the reference is A4, the letters run A to L, the number counts periods");
  ok(pitchName(edoTuning(31), { p: 0, g: 0 }) === "F4" && pitchName(edoTuning(31), { p: 0, g: 1 }) === "C5" &&
     pitchName(edoTuning(31), { p: 1, g: -1 }) === "B♭4",
     "the diatonic: the reference is F4, a fifth above it C5, a fourth B♭4");
  ok(letterName(t75, 25) === "Z" && letterName(t75, 26) === "AA" && letterName(t75, 27) === "AB",
     "past Z the letters go on AA, AB …");
  {
    const deep = { period: OCTAVE, generator: { kind: "cents", cents: 1200 / ((1 + Math.sqrt(5)) / 2) }, depth: 8 };
    const n = scaleOf(deep).notes;
    const aa = pitchOfName(deep, "AA4");
    ok(n > 26 && aa !== null && pitchName(deep, aa) === "AA4", `a ${n}-note scale names its 27th letter AA`);
  }

  const d = edoTuning(31);
  ok(["F#4", "F♯4", "Gb4", "G♭4", "Fx4", "F𝄪4", "Bbb3", "B𝄫3", "F♯⁴4", "B♭¹²3", "C-1"].map((n) => pitchOfName(d, n) !== null).every(Boolean),
     "names take # b x and ♯ ♭ 𝄪 𝄫, ♯ⁿ, and negative octaves");
  ok(pitchOfName(d, "Fx4").g === pitchOfName(d, "F##4").g && pitchOfName(d, "F♯⁴4").g === pitchOfName(d, "F####4").g,
     "…and they mean the same thing written either way");
  ok(["H4", "F4#", "", "F", "4", "f#x"].every((n) => pitchOfName(d, n) === null), "nonsense is refused");
  ok(pitchOfName(t75, "L4") !== null && pitchOfName(t75, "M4") === null, "a letter past the scale's is refused");

  // One pitch, named in each scale.
  for (const to of [t75, SCALES[4], SCALES[5]]) {
    for (const name of ["D4", "F#3", "Bb5"]) {
      const was = pitchOfName(edoTuning(31), name);
      const now = pitchName(to, was);
      const back = pitchOfName(to, now);
      ok(back && back.p === was.p && back.g === was.g, `${name} is ${now} in ${JSON.stringify(to.generator)}, and back`);
    }
  }
  ok(rename(edoTuning(31), t75, "D4") === "J3" && rename(t75, edoTuning(31), "J3") === "D4",
     "D4 in the diatonic is J3 in 7L 5s, and back", rename(edoTuning(31), t75, "D4"));

  ok(noteNameError(d, "H4") !== null && noteNameError(d, "D4") === null && noteNameError(t75, "L2") === null &&
     noteNameError(t75, "M2") !== null,
     "a typed note must be a note of the scale");
  {
    // The anchor is a pitch, so it is the same note named either way: D4's is J3 in 7L 5s.
    const g = pitchMapFor({ tuning: t75 }).generator;
    ok(keyName(g, 3, 3) === "J3", "the default anchor, D4's pitch, is named J3 in 7L 5s", keyName(g, 3, 3));
  }

  // Concert pitch, named in the scale, lands on its frequency.
  for (const t of [t75, SCALES[4], SCALES[5]]) {
    const name = pitchName(t, { p: 0, g: 3 });
    const u = pitchOfName(t, name);
    const ref = { pitch: { p: u.p, g: u.g }, hz: 300 };
    ok(referenceError(ref) === null, `${name} is a concert pitch of ${JSON.stringify(t.generator)}`);
    const xt = xtTuning(t);
    const hz = hzOfMidiCents(referenceCents(t, ref) + u.cents(xt));
    ok(Math.abs(hz - 300) < 0.01, `${name} = 300 Hz sounds at 300 Hz`, hz.toFixed(4));
  }
}

// --- 20. colours in any scale -----------------------------------------------------

section("20. colours: chain levels, runs, wrap and landmarks in any scale");
{
  const {
    defaultGenerator, generateColorAt, partitionsFromAccidentals, chainShape, chainLevel, chainName,
    edoWrap, pianoRuns, pianoMiddles, pianoPartitions, wrapSizeOf, colourFrame, normaliseLandmarks, defaultLandmarks,
  } = await import("../src/lib/colorMaps.ts");
  const { keyCents, pitchName } = await import("../src/lib/tuning.ts");

  const t75 = { ...edoTuning(31), depth: 5, nameDepth: 5 };
  ok(chainShape(t75).sigma === -1 && chainShape(t75).notes === 12 && chainShape(edoTuning(31)).sigma === 1,
     "7L 5s in 31-EDO runs its chain downward (σ = −1), the diatonic upward");
  ok(chainName(t75, 0) === "A" && chainName(t75, -1) === "F♯" && chainName(t75, 12) === "A♭",
     "chain positions are named in the scale's letters", `${chainName(t75, -1)} ${chainName(t75, 12)}`);

  const TUNINGS = [
    edoTuning(31), t75, { ...edoTuning(12), depth: 5 }, fifthTuning(680),
    { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 },
    { period: OCTAVE, generator: { kind: "edo", steps: 11, edo: 41 }, depth: 5 },
    { period: { kind: "division", parts: 2 }, generator: { kind: "edo", steps: 3, edo: 11 }, depth: 3 },
  ];
  const ROWS = ["#000001", "#000002", "#000003", "#000004", "#000005"];
  for (const tuning of TUNINGS) {
    const tag = JSON.stringify(tuning);
    const shape = chainShape(tuning);
    const g = pitchMapFor({ tuning, layout: "wicki-hayden" }).generator;
    const geo = xtGeometry(g);
    const posAt = (x, y) => geo.mos.chainPosition(geo.layout.pitch({ x, y }), geo.layout.den).position;

    // Accidental rows are the chain's levels, counted in the scale's chromas.
    const rows = { ...defaultGenerator(), palette: ROWS, startAccidental: -2, brightness: 100 };
    let levels = true;
    for (const [x, y] of gridCoords(3)) {
      const want = ROWS[(((chainLevel(shape, posAt(x, y)) + 2) % 5) + 5) % 5];
      if (generateColorAt(rows, g, x, y) !== want) levels = false;
    }
    ok(levels, `${tag}: each row is one chroma level of the chain`);

    // Said as partitions, the rows colour every key the same, either way the chain runs.
    const asParts = { ...rows, scheme: "partitions", ...partitionsFromAccidentals(rows, shape) };
    let same = true;
    for (const [x, y] of gridCoords(3)) if (generateColorAt(rows, g, x, y) !== generateColorAt(asParts, g, x, y)) same = false;
    ok(same && colourFrame(asParts, g) !== null, `${tag}: accidental rows as partitions of ${shape.notes} colour alike`);

    // Piano: the naturals, then what the next scale adds.
    const runs = pianoRuns(tuning);
    const next = scaleOf({ ...tuning, depth: tuning.depth + 1 });
    ok(runs.naturals === shape.notes && runs.naturals + runs.accidentals === Math.max(next.notes, shape.notes),
       `${tag}: piano runs ${runs.naturals} + ${runs.accidentals}`);
    const piano = { ...rows, scheme: "piano", piano: { ...rows.piano, natural: "#0000a0", accidental: "#0000b0" } };
    let pianoOk = true;
    for (const [x, y] of gridCoords(3)) {
      const pos = posAt(x, y);
      const total = runs.naturals + runs.accidentals;
      const want = (((pos % total) + total) % total) < runs.naturals ? "#0000a0" : "#0000b0";
      if (generateColorAt(piano, g, x, y) !== want) pianoOk = false;
    }
    ok(pianoOk, `${tag}: piano colours the naturals one colour and the added notes the other`);

    // Wrapped, every note of the EDO gets one colour however it is spelled.
    const size = wrapSizeOf(tuning);
    if (size !== null) {
      const wrapped = { ...rows, wrapEdo: true, palette: ["#000011", "#000012", "#000013", "#000014", "#000015", "#000016", "#000017"], startAccidental: -3 };
      const xt = geo.tuning;
      const byStep = new Map();
      let consistent = true;
      for (const [x, y] of gridCoords(3)) {
        const step = Math.round(xt.edoSteps(geo.layout.pitch({ x, y }).toPitch(1)));
        const cls = ((step % xt.edo) + xt.edo) % xt.edo;
        const c = generateColorAt(wrapped, g, x, y);
        if (byStep.has(cls) && byStep.get(cls) !== c) consistent = false;
        byStep.set(cls, c);
      }
      ok(consistent, `${tag}: wrapped to ${size}, a note has one colour however it is spelled`);
    }

    // Landmarks: any letters of the scale, counted from the reference's.
    const letters = [0, shape.notes - 1];
    const lit = { ...rows, landmarks: { ...defaultLandmarks(), "wicki-hayden": { on: true, letters, amount: 100 } } };
    let marks = true;
    for (const [x, y] of gridCoords(3)) {
      const letter = geo.mos.letter(geo.layout.pitch({ x, y }), 1);
      const white = generateColorAt(lit, g, x, y) === "#ffffff";
      if (white !== letters.includes(letter)) marks = false;
    }
    ok(marks, `${tag}: landmarks lighten letters ${letters.map((i) => pitchName(tuning, geo.mos.natural(i), { register: false })).join(" ")}`);
  }

  // The wrap, in rows of the scale's size, either way the chain runs.
  for (const shape of [{ notes: 7, sigma: 1 }, { notes: 12, sigma: -1 }, { notes: 5, sigma: 1 }, { notes: 8, sigma: -1 }, { notes: 2, sigma: 1 }]) {
    let good = true, first = "";
    for (let period = 1; period <= 90; period++) {
      const w = edoWrap(period, shape);
      const sum = w.widths.reduce((a, b) => a + b, 0);
      let pos = w.origin, levelsOk = true;
      w.widths.forEach((width, i) => {
        for (let k = 0; k < width; k++, pos++) if (chainLevel(shape, pos) !== w.accidentals[i]) levelsOk = false;
      });
      // Whole rows the same number each side; the partial ones differ by at
      // most one, the sharp side's the larger.
      // As many whole rows each side as leave under two rows' worth over.
      const k = Math.max(0, Math.floor((period / shape.notes - 1) / 2));
      const wid = (a) => w.widths.filter((_, i) => w.accidentals[i] === a).reduce((x, y) => x + y, 0);
      let wholeOk = true;
      for (let a = -k; a <= k; a++) if (wid(a) !== shape.notes) wholeOk = false;
      const sharp = wid(k + 1), flat = wid(-(k + 1));
      const balanced = period <= shape.notes ||
        (wholeOk && w.accidentals.length === 2 * k + 1 + (sharp > 0) + (flat > 0) && sharp - flat >= 0 && sharp - flat <= 1);
      if (sum !== period || !levelsOk || !balanced) { if (good) first = `${period}: ${w.widths.join(" ")} / ${w.accidentals.join(" ")} from ${w.origin}`; good = false; }
    }
    ok(good, `wrap in rows of ${shape.notes}, σ = ${shape.sigma}: the runs fill the EDO, each one level, the sharp end no smaller`, first);
  }
  ok(edoWrap(31, { notes: 12, sigma: -1 }).widths.join(" ") === "10 12 9" &&
     edoWrap(31, { notes: 12, sigma: -1 }).accidentals.join(" ") === "1 0 -1",
     "31-EDO in 7L 5s wraps as 10 12 9 along the chain: the sharps below (taking the odd one), the flats above",
     edoWrap(31, { notes: 12, sigma: -1 }).widths.join(" "));

  // Piano middles, by name.
  {
    const m = pianoMiddles(edoTuning(31));
    ok(m.natural === "D" && m.accidental === "G♯ / A♭", "the diatonic piano picks out D and G♯ / A♭");
    const m75 = pianoMiddles(t75);
    ok(m75.natural === null && m75.accidental !== null, "7L 5s: twelve naturals have no middle; seven added notes do",
       JSON.stringify(m75));
    const p = pianoPartitions({ natural: "#1", accidental: "#2", centres: true, centreNatural: "#3", centreAccidental: "#4" },
                              pianoRuns(t75));
    ok(p.map((x) => x.width).join(" ") === "12 3 1 3", "…so its piano with centres is 12, then 3 1 3");
    ok(pianoRuns({ ...edoTuning(12), depth: 5 }).accidentals === 0, "a scale that has gone as deep as it goes has no added notes");
  }

  // Landmarks stored before they were per layout.
  {
    const old = normaliseLandmarks({ lightenCDE: true, lightenCDEAmount: 60, lightenLetter: true, lightenLetterIndex: 4, lightenLetterAmount: 20 });
    ok(old["wicki-hayden"].on && old["wicki-hayden"].letters.join() === "4,5,6" && old["wicki-hayden"].amount === 60 &&
       old.bosanquet.on && old.bosanquet.letters.join() === "1" && old.bosanquet.amount === 20 &&
       !old["harmonic-table"].on,
       "old landmarks: C D E stays C D E, and the letter G (4 from C) becomes letter 1 from F");
    const kept = normaliseLandmarks({ landmarks: { custom: { on: true, letters: [3, 3, 40, -1, 2.5, 9], amount: 250 } } });
    ok(kept.custom.letters.join() === "3,9" && kept.custom.amount === 100 && kept.bosanquet.letters.join() === "4",
       "stored landmarks are cleaned: letters deduplicated and in range, the amount clamped");
  }
}

// --- 21. the scale that names the notes ------------------------------------------

section("21. naming depth: the diatonic by default, or any depth asked for");
{
  const { diatonicDepth, namesDepth, withNamesDepth, keyName, pitchName, normaliseTuning, tuningError,
          scaleLetterName, scaleLetterOrder } = await import("../src/lib/tuning.ts");
  const { colourFrame, defaultGenerator, generateColorAt } = await import("../src/lib/colorMaps.ts");

  ok(diatonicDepth(edoTuning(31)) === 4 && diatonicDepth(edoTuning(7)) === 4 && diatonicDepth(fifthTuning(680)) === null &&
     diatonicDepth(fifthTuning(720)) === null && diatonicDepth({ ...fifthTuning(503), depth: 2 }) === 4 &&
     diatonicDepth({ period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 }) === null,
     "the diatonic is found wherever a fifth (or the fourth) of the octave makes one, at any depth played");
  ok(namesDepth({ ...edoTuning(31), depth: 3 }) === 4 && namesDepth({ ...edoTuning(31), depth: 6 }) === 4 &&
     namesDepth({ ...fifthTuning(680), depth: 5 }) === 5 && namesDepth({ ...edoTuning(31), depth: 5, nameDepth: 6 }) === 6 &&
     namesDepth({ ...edoTuning(31), depth: 5, nameDepth: 20 }) === 7,
     "names default to the diatonic's depth, else the depth played; one asked for is kept, short of the halt");

  // A pentatonic and a chromatic, spelled as meantonal spells them.
  for (const tuning of [{ ...edoTuning(31), depth: 3 }, { ...edoTuning(31), depth: 5 }, { ...edoTuning(12), depth: 5 },
                        { ...edoTuning(19), depth: 2 }]) {
    for (const layout of ["bosanquet", "wicki-hayden"]) {
      const g = pitchMapFor({ tuning, layout }).generator;
      let same = true, first = "";
      for (const [x, y] of gridCoords(3)) {
        const a = keyName(g, x, y), b = noteName(generatePitchAt(g, x, y));
        if (a !== b && same) { same = false; first = `${x},${y}: ${a} vs ${b}`; }
      }
      ok(same, `${JSON.stringify(tuning)} ${layout}: every key spelled in the diatonic's letters, as meantonal spells it`, first);
    }
  }

  const t4 = edoTuning(31), t5 = { ...edoTuning(31), depth: 5 };
  ok(rename(t4, t5, "D4") === "D4" && rename(t4, { ...t5, nameDepth: 5 }, "D4") === "J3" &&
     rename(t4, { ...t5, nameDepth: 3 }, "C♯4") === "E♭3" && rename({ ...t5, nameDepth: 3 }, t4, "E♭3") === "C♯4",
     "a deeper scale keeps the diatonic's names; named by itself or a parent, they change (C♯4 is 2L 3s's E♭3, and back)",
     rename(t4, { ...t5, nameDepth: 3 }, "C♯4"));
  ok(pitchName({ ...t5, nameDepth: 6 }, { p: 0, g: 0 }) === "A4" && pitchName({ ...edoTuning(31), depth: 2, nameDepth: 2 }, { p: 0, g: 1 }) !== null,
     "a child's or a parent's letters are plain letters");

  ok(!("nameDepth" in withNamesDepth(t5, 4)) && withNamesDepth(t5, 5).nameDepth === 5 &&
     !("nameDepth" in withNamesDepth({ ...fifthTuning(680), depth: 5, nameDepth: 3 }, 5)),
     "a naming depth that is the automatic one is stored as automatic, so it goes on following");
  ok(normaliseTuning({ ...t5, nameDepth: 6 }).nameDepth === 6 && !("nameDepth" in normaliseTuning(t5)) &&
     tuningError({ ...t5, nameDepth: 2.5 }) !== null && tuningError({ ...t5, nameDepth: -1 }) !== null &&
     tuningError({ ...t5, nameDepth: 6 }) === null,
     "a stored naming depth is kept, and must be a whole depth");

  // Names are names only: the colours, and both frames, are the scale played's
  // whatever names it.
  const ROWS = ["#000001", "#000002", "#000003", "#000004", "#000005"];
  const schemes = [
    { ...defaultGenerator(), palette: ROWS, startAccidental: -2, brightness: 100 },
    { ...defaultGenerator(), scheme: "piano", brightness: 100 },
    { ...defaultGenerator(), brightness: 100, landmarks: { ...defaultGenerator().landmarks,
      bosanquet: { on: true, letters: [0, 2, 4], amount: 50 }, "wicki-hayden": { on: true, letters: [1, 3], amount: 50 } } },
  ];
  for (const base of [{ ...edoTuning(31), depth: 3 }, { ...edoTuning(31), depth: 5 }, { ...edoTuning(12), depth: 5 },
                      { ...fifthTuning(680), depth: 5 }]) {
    for (const nameDepth of [2, 3, 4, 5, 6]) {
      const named = { ...base, nameDepth };
      let same = true;
      for (const layout of ["bosanquet", "wicki-hayden"]) {
        const as = (tuning) => ({ tuning, layout });
        const a = pitchMapFor(as(base)).generator, b = pitchMapFor(as(named)).generator;
        for (const scheme of schemes) {
          const fa = colourFrame(scheme, a), fb = colourFrame(scheme, b);
          if (String(fa) !== String(fb)) same = false;
          for (const [x, y] of gridCoords(1)) if (generateColorAt(scheme, a, x, y) !== generateColorAt(scheme, b, x, y)) same = false;
        }
        if (String(pitchFrame(pitchMapFor(as(base)))) !== String(pitchFrame(pitchMapFor(as(named))))) same = false;
      }
      ok(same, `${JSON.stringify(base)} named at depth ${nameDepth}: the same colours and frames`);
    }
  }

  // The colours' letters are the scale played's, said in the naming letters.
  ok(scaleLetterOrder({ ...edoTuning(31), depth: 3 }).map((i) => scaleLetterName({ ...edoTuning(31), depth: 3 }, i)).join(" ") === "C D F G A" &&
     scaleLetterOrder(edoTuning(31)).map((i) => scaleLetterName(edoTuning(31), i)).join(" ") === "C D E F G A B" &&
     scaleLetterOrder({ ...fifthTuning(680), depth: 5 }).map((i) => scaleLetterName({ ...fifthTuning(680), depth: 5 }, i)).join(" ") === "A B C D E F G H I",
     "landmark letters: the pentatonic's are C D F G A, the diatonic's from C, plain letters from A");
}

// --- 22. presets: format 2, and format 1 converted ------------------------------

section("22. presets: notes stored as pitches; format 1 read and converted");
{
  const { readPreset, defaultPreset, PRESET_SCHEMA } = await import("../src/lib/presetFormat.ts");
  const { C4_PITCH, D4_PITCH } = await import("../src/lib/tuning.ts");
  const pg = (t, n) => { const u = pitchOfName(t, n); return { p: u.p, g: u.g }; };
  // Equal as data, whatever order the keys were written in.
  const canon = (v) => Array.isArray(v) ? v.map(canon)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
  const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

  // Format 1, as the app exported it: names, the old tuning and landmark fields.
  const v1 = (generator, colours = {}) => ({
    schema: "miso-preset-1", name: "Old",
    colors: { colors: { "0,0": "#123456" }, generator: { palette: ["#ff0000", "#00ff00"], lightenCDE: true, lightenCDEAmount: 60, ...colours } },
    pitch: { generator: { layout: "wicki-hayden", anchorKey: [2, 4], bendSemitones: 48, rotation: 1,
                          referenceHz: 440, tuning: { kind: "edo", edo: 31 }, anchorNote: "D3", referenceNote: "A4", ...generator } },
  });
  {
    const p = readPreset(v1({}), 1);
    const g = p.pitch.generator;
    ok(same(g.tuning, edoTuning(31)) && same(g.anchorPitch, pg(edoTuning(31), "D3")) && same(g.referencePitch, pg(edoTuning(31), "A4")) &&
       g.referenceHz === 440 && g.layout === "wicki-hayden" && same(g.anchorKey, [2, 4]) && g.rotation === 1 &&
       !("anchorNote" in g) && !("referenceNote" in g),
       "format 1: names become pitches, the old tuning a tuning", JSON.stringify(g));
    ok(p.colors.colors["0,0"] === "#123456" && p.colors.generator.landmarks["wicki-hayden"].on &&
       same(p.colors.generator.landmarks["wicki-hayden"].letters, [4, 5, 6]) && p.colors.generator.landmarks["wicki-hayden"].amount === 60,
       "format 1: painted keys kept, old landmarks converted");
  }
  {
    // Named for a while by the scale played: 7L 5s's J3 and H3 are D4 and C4.
    const t75 = { period: OCTAVE, generator: { kind: "edo", steps: 18, edo: 31 }, depth: 5 };
    const g = readPreset(v1({ tuning: t75, anchorNote: "J3", referenceNote: "H3" }), 1).pitch.generator;
    ok(same(g.anchorPitch, D4_PITCH) && same(g.referencePitch, C4_PITCH), "format 1: names in the scale played's own letters are read too");
    const bad = readPreset(v1({ anchorNote: "Q9", referenceNote: 7 }), 1).pitch.generator;
    ok(same(bad.anchorPitch, D4_PITCH) && same(bad.referencePitch, C4_PITCH), "format 1: a name that is no note is the default");
  }

  // Format 2 reads back exactly what was written.
  for (const patch of [{}, { tuning: { ...edoTuning(31), depth: 5, nameDepth: 3 }, anchorPitch: { p: 3, g: -7 }, referencePitch: { p: 0, g: 9 } },
                       { tuning: { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 }, layout: "custom",
                         customLayout: { keys: [{ x: 2, y: 1 }, { x: 0, y: 1 }], steps: [{ large: 1, small: 0 }, { large: 3, small: -1 }] } }]) {
    const p = defaultPreset();
    p.pitch.generator = { ...p.pitch.generator, ...patch };
    p.colors.colors = { "1,2": "#abcdef" };
    const back = readPreset(JSON.parse(JSON.stringify({ schema: PRESET_SCHEMA, ...p })), 2);
    ok(same(back, p), `format 2 round trip: ${JSON.stringify(patch)}`);
  }
  {
    const p = JSON.parse(JSON.stringify(defaultPreset()));
    p.pitch.generator.anchorPitch = { p: 1.5, g: 0 };
    p.pitch.generator.referencePitch = { p: 0, g: 99999 };
    p.pitch.generator.anchorNote = "C4";
    const g = readPreset(p, 2).pitch.generator;
    ok(same(g.anchorPitch, D4_PITCH) && same(g.referencePitch, C4_PITCH) && !("anchorNote" in g),
       "format 2: a pitch that is not one is the default, and names are not read");
  }
  {
    // Custom layouts were first stored as intervals for the east and up-right keys.
    const p = JSON.parse(JSON.stringify(defaultPreset()));
    p.pitch.generator.layout = "custom";
    p.pitch.generator.customLayout = { east: { p: -1, g: 2 }, upRight: { p: 0, g: 1 } };
    const g = readPreset(p, 2).pitch.generator;
    const step = (dx, dy) => keyCents(g, 3 + dx, 3 + dy) - keyCents(g, 3, 3);
    ok(same(g.customLayout, { keys: [{ x: 1, y: 0 }, { x: 1, y: -1 }], steps: [{ large: 1, small: 0 }, { large: 3, small: 1 }] }) &&
       Math.abs(step(1, 0) - 5 * 1200 / 31) < 1e-3 && Math.abs(step(1, -1) - 18 * 1200 / 31) < 1e-3,
       "a custom layout stored as intervals is read as key and step vectors: a whole tone east, a fifth up-right",
       JSON.stringify(g.customLayout));
  }
  ok(readPreset({ name: "x" }, 2) === null && readPreset(null, 1) === null && readPreset({ maps: [] }, 1) === null,
     "anything without colours is not a preset");
}

// --- 23. the MOS tree under the ruler --------------------------------------------

section("23. MOS tree: every depth's boxes agree with Xentonal's descent");
{
  const { mosBoxes, mosInfo, edoGenerators, stepSizes, METALLIC_MEANS, generatorForRatio, scaleSteps, hardness } = await import("../src/lib/mosTree.ts");
  const { Tuning: XtTuning, Mos: XtMos } = await import("../src/lib/xentonal/index.ts");
  const D = 10, boxes = mosBoxes(D);
  ok([1, 2, 5, 10].every((d) => boxes.filter((b) => b.depth === d).length === 2 ** d) &&
     [1, 2, 5, 10].every((d) => boxes.filter((b) => b.depth === d).reduce((w, b) => w + b.hi - b.lo, 0) > 1 - 1e-12),
     "each depth d is 2^d boxes tiling the whole period");
  // Xentonal folds a generator under half the period onto its complement: the
  // same scale, with L and R swapped, so the next move is held to it above half.
  let bad = 0, n = 0, example = "";
  for (let i = 1; i < 2000; i++) {
    const g = (1200 * (i + 0.37)) / 2000;
    const t = XtTuning.fromCents(1200, g);
    for (let d = 1; d <= D; d++) {
      const m = XtMos.fromTuning(t, d);
      const sig = m?.signature;
      if (!sig) continue;
      const hit = boxes.filter((b) => b.depth === d && b.lo * 1200 < g && g < b.hi * 1200);
      n++;
      if (hit.length !== 1 || hit[0].large !== sig.large || hit[0].small !== sig.small || (g > 600 && hit[0].next !== m.next)) {
        bad++;
        example ||= `${g}¢ depth ${d}`;
      }
    }
  }
  ok(bad === 0 && n > 15000, `${n} generators and depths fall in exactly one box, of Xentonal's scale`, example);
  const diatonic = boxes.find((b) => b.depth === 4 && b.large === 5 && b.small === 2 && b.lo > 0.5);
  ok(diatonic && Math.abs(diatonic.lo * 1200 - 4800 / 7) < 1e-9 && Math.abs(diatonic.hi * 1200 - 720) < 1e-9 &&
     mosInfo(diatonic)?.name === "Diatonic", "5L 2s is the box from 4\\7 to 3\\5, named Diatonic");
  {
    // The EDO markers inside 5L 2s: 4\\7 to 3\\5, ends included, smallest EDO first.
    const e = edoGenerators(4 / 7, 3 / 5, 31).map((g) => `${g.steps}\\${g.edo}`);
    ok(JSON.stringify(e) === JSON.stringify(["3\\5", "4\\7", "7\\12", "10\\17", "11\\19", "13\\22", "15\\26", "16\\27", "17\\29", "18\\31"]),
       "EDO generators in 5L 2s up to 31 are its ends and the meantone-to-superpyth EDOs, each once, smallest first", e.join(" "));
    const ratios = edoGenerators(4 / 7, 3 / 5, 31).map((g) => {
      const s = stepSizes(diatonic, g);
      return `${g.steps}\\${g.edo}=${s.large}:${s.small}`;
    }).join(" ");
    ok(ratios === "3\\5=1:0 4\\7=1:1 7\\12=2:1 10\\17=3:1 11\\19=3:2 13\\22=4:1 15\\26=4:3 16\\27=5:1 17\\29=5:2 18\\31=5:3",
       "in 5L 2s, 7\\12 has steps 2:1, 18\\31 5:3, its ends 1:1 and 1:0", ratios);
    // Against Xentonal: every EDO generator strictly inside every box to depth 6.
    let bad = 0, n = 0;
    for (const b of mosBoxes(6)) {
      for (const g of edoGenerators(b.lo, b.hi, 60)) {
        if (Math.abs(g.steps / g.edo - b.lo) < 1e-12 || Math.abs(g.steps / g.edo - b.hi) < 1e-12) continue;
        const m = XtMos.fromTuning(XtTuning.fromEdo(g.steps, g.edo), b.depth), s = stepSizes(b, g), e = m?.edoSteps(XtTuning.fromEdo(g.steps, g.edo));
        const want = m && e && (m.sigma > 0 ? { large: e.x, small: e.y } : { large: e.y, small: e.x });
        n++;
        if (!want || want.large !== s.large || want.small !== s.small) bad++;
      }
    }
    ok(bad === 0 && n > 1000, `${n} EDO generators inside boxes to depth 6 have the step sizes Xentonal gives`, String(bad));
    // Metallic means: the generator where L/s is φ, σ or β, inside every box, giving that ratio back.
    const [phi, sigma, beta] = METALLIC_MEANS.map((m) => m.value);
    ok(Math.abs(phi - (1 + Math.sqrt(5)) / 2) < 1e-15 && Math.abs(sigma - (1 + Math.SQRT2)) < 1e-15 && Math.abs(beta - (3 + Math.sqrt(13)) / 2) < 1e-15,
       "the gold, silver and bronze means are (1+√5)/2, 1+√2 and (3+√13)/2");
    ok(Math.abs(1200 * generatorForRatio(diatonic, phi) - (1200 * (3 * phi + 1)) / (5 * phi + 2)) < 1e-9,
       "golden 5L 2s is 1200·(3φ+1)/(5φ+2)", (1200 * generatorForRatio(diatonic, phi)).toFixed(3));
    let metalBad = 0, metalN = 0;
    for (const b of mosBoxes(8)) {
      const { a, b: bb, c, d } = b.m;
      for (const r of [phi, sigma, beta]) {
        const g = generatorForRatio(b, r);
        const x = d * g - bb, y = a - c * g; // step sizes for a period of 1
        const [large, small] = b.next === "R" ? [x, y] : [y, x];
        metalN++;
        if (!(g > b.lo && g < b.hi) || Math.abs(large / small - r) > 1e-9) metalBad++;
      }
    }
    ok(metalBad === 0, `${metalN} metallic generators to depth 8 lie inside their boxes with L/s the mean`, String(metalBad));
    // The step bar: the chain of the generator as given, up from the reference; its steps the sizes Xentonal gives.
    const word = (st) => st.map((x) => (x.large ? "L" : "s")).join("");
    ok(word(scaleSteps(1200, 700, 7)) === "LLLsLLs" && word(scaleSteps(1200, 500, 7)) === "sLLsLLL" &&
       word(scaleSteps(1200, 700, 5)) === "ssLsL" && word(scaleSteps(1200, 700, 12)) === "ssssssssssss" &&
       scaleSteps(1200, 700, 1).length === 1,
       "the step bar stacks the generator as given from the reference: a fifth Lydian, a fourth Locrian; equal steps all small");
    ok(hardness(diatonic, 4 / 7) === 0 && hardness(diatonic, 3 / 5) === 1 && Math.abs(hardness(diatonic, 7 / 12) - 5 / 12) < 1e-12,
       "5L 2s is soft (0) at 4\\7, hard (1) at 3\\5, and 5/12 of the way at 7\\12", String(hardness(diatonic, 7 / 12)));
    {
      const lower = mosBoxes(4).find((b) => b.large === 5 && b.small === 2 && b.lo < 0.5);
      ok(hardness(lower, 3 / 7) === 0 && hardness(lower, 2 / 5) === 1, "…and the same either side of the period's middle (3\\7 soft, 2\\5 hard)");
    }
    let barBad = 0, barN = 0;
    for (const cents of [520.3, 640, 696.578, 705, 711.7, 1010]) {
      const t = XtTuning.fromCents(1200, cents);
      for (let d = 1; d <= 9; d++) {
        const m = XtMos.fromTuning(t, d), sig = m?.signature;
        if (!sig) continue;
        const st = scaleSteps(1200, cents, m.notes);
        const L = m.sigma > 0 ? m.stepX.cents(t) : m.stepY.cents(t), sm = m.sigma > 0 ? m.stepY.cents(t) : m.stepX.cents(t);
        barN++;
        if (st.filter((x) => x.large).length !== sig.large || st.some((x) => Math.abs(x.cents - (x.large ? L : sm)) > 0.01)) barBad++; // Xentonal holds the generator as float32
      }
    }
    ok(barBad === 0 && barN > 40, `the step bar has Xentonal's step counts and sizes in ${barN} scales`, String(barBad));
    // Named temperaments: every range sound, the diatonic's seven in order, mirrored on the side of fourths.
    const { TEMPERAMENTS, temperamentsIn } = await import("../src/lib/temperaments.ts");
    const badRange = TEMPERAMENTS.filter((t) => !(t.lo >= 0 && t.lo < t.hi && t.hi <= t.period) || !/^#[0-9a-f]{6}$/.test(t.colour));
    ok(TEMPERAMENTS.length === 83 && badRange.length === 0, "83 named temperaments, each a range inside its period with a colour",
       badRange.map((t) => t.name).join(", "));
    const dia = temperamentsIn(1200, diatonic.lo * 1200, diatonic.hi * 1200);
    ok(dia.map((t) => t.name).join(" ") === "Deeptone Flattone Meantone Pythagorean Parapyth Superpyth Ultrapyth" && dia.every((t) => t.lane === 0 && !t.mirrored),
       "5L 2s's band is Deeptone to Ultrapyth in one lane", dia.map((t) => t.name).join(" "));
    ok(Math.abs(dia[2].lo - 1200 * 11 / 19) < 1e-9 && dia[2].hi === 700 && Math.abs(dia[0].lo - 1200 * 4 / 7) < 1e-9 && dia[6].hi === 720,
       "Meantone runs from 19-EDO's fifth to 12-EDO's; the band from 4\\7 to 3\\5");
    {
      const fourths = mosBoxes(4).find((b) => b.large === 5 && b.small === 2 && b.lo < 0.5);
      const f = temperamentsIn(1200, fourths.lo * 1200, fourths.hi * 1200);
      const mt = f.find((t) => t.name === "Meantone");
      ok(f.length === 7 && f.every((t) => t.mirrored) && Math.abs(mt.lo - 500) < 1e-9 && Math.abs(mt.hi - 1200 * 8 / 19) < 1e-9 && mt.loLabel === "5\\12" && mt.hiLabel === "8\\19",
         "on the side of fourths the same seven, mirrored: Meantone 5\\12 to 8\\19");
    }
    let laneBad = 0;
    for (const b of mosBoxes(10)) {
      const ts = temperamentsIn(1200, b.lo * 1200, b.hi * 1200);
      for (const t of ts) if (ts.some((u) => u !== t && u.lane === t.lane && u.lo < t.hi - 1e-6 && t.lo < u.hi - 1e-6)) laneBad++;
    }
    ok(laneBad === 0, "no two overlapping temperaments share a lane, in any box to depth 10", String(laneBad));
    const all = edoGenerators(0, 1, 350);
    ok(all.length === 37329 && all.every((g) => g.steps > 0 && g.steps < g.edo) &&
       new Set(all.map((g) => g.steps / g.edo)).size === all.length,
       "up to 350, every generator inside the period appears exactly once", String(all.length));
  }
  {
    // Just ratios a selected box can mark: p/q in lowest terms, p and q to 15, inside the period, simplest first.
    const { justRatios } = await import("../src/lib/ratios.ts");
    const r = justRatios(1200);
    ok(r.length === 35 && r.slice(0, 4).map((x) => `${x.p}/${x.q}`).join(" ") === "3/2 4/3 5/3 5/4" &&
       r.every((x) => x.cents > 0 && x.cents < 1200 && x.p <= 15 && x.q <= 15) && Math.abs(r[0].cents - 701.955) < 0.001,
       "35 just ratios inside the octave, 3/2 (701.955¢) first", r.slice(0, 6).map((x) => `${x.p}/${x.q}`).join(" "));
    ok(justRatios(1901.955).some((x) => x.p === 5 && x.q === 2) && !justRatios(1901.955).some((x) => x.p === 3 && x.q === 1),
       "…and on 3/1, those under it: 5/2 but not 3/1 itself");
  }
  {
    const narrow = mosBoxes(10, 0.58, 0.59, 0.001), key = (b) => `${b.depth} ${b.lo} ${b.hi}`;
    const got = new Set(narrow.map(key));
    const wanted = boxes.filter((b) => b.hi > 0.58 && b.lo < 0.59 && b.hi - b.lo >= 0.002);
    ok(wanted.every((b) => got.has(key(b))) && narrow.length < boxes.length / 20,
       "a narrow view walks only near the boxes that show in it, and misses none", `${narrow.length} of ${boxes.length}`);
  }
  {
    // The EDO tab's tree: only the boxes some k\\n lies strictly inside.
    const { edoSupport, edoDepth } = await import("../src/lib/mosTree.ts");
    const key = (b) => `${b.depth} ${b.lo} ${b.hi}`;
    let bad = 0, example = "";
    for (let n = 2; n <= 72; n++) {
      const got = new Set(mosBoxes(8, 0, 1, 0, n).map(key));
      for (const b of mosBoxes(8)) {
        let inside = false;
        for (let k = 1; k < n; k++) if (b.lo + 1e-12 < k / n && k / n < b.hi - 1e-12) inside = true;
        if (inside !== got.has(key(b))) {
          bad++;
          example ||= `${n}-EDO, ${b.large}L ${b.small}s at depth ${b.depth}`;
        }
      }
    }
    ok(bad === 0, "with an EDO, the tree to depth 8 is the boxes one of its steps lies strictly inside, for 2 to 72", example);

    // Against Xentonal: every k\\n, at every depth before its descent stops,
    // is in exactly one of those boxes, of its scale, and in that box's range.
    bad = 0;
    let n = 0;
    example = "";
    for (let e = 5; e <= 60; e++) {
      const filtered = mosBoxes(8, 0, 1, 0, e);
      for (let k = 1; k < e; k++) {
        const t = XtTuning.fromEdo(k, e, 1200);
        const halt = XtMos.haltDepth(t);
        for (let d = 1; d <= 8 && (halt === null || d < halt); d++) {
          const sig = XtMos.fromTuning(t, d)?.signature;
          const hit = filtered.filter((b) => b.depth === d && b.lo < k / e && k / e < b.hi);
          const r = hit.length === 1 ? edoSupport(hit[0], e) : null;
          n++;
          if (!sig || hit.length !== 1 || hit[0].large !== sig.large || hit[0].small !== sig.small || !r || k < r.min || k > r.max) {
            bad++;
            example ||= `${k}\\${e} at depth ${d}`;
          }
        }
      }
    }
    ok(bad === 0 && n > 10000, `${n} EDO generators and depths before the halt fall in one filtered box, of Xentonal's scale`, example);

    const diatonic = mosBoxes(4, 0, 1, 0, 31).find((b) => b.depth === 4 && b.large === 5 && b.small === 2 && b.lo > 0.5);
    const r31 = diatonic && edoSupport(diatonic, 31), r12 = diatonic && edoSupport(diatonic, 12);
    ok(r31?.min === 18 && r31.max === 18 && r12?.min === 7 && r12.max === 7 &&
       !mosBoxes(4, 0, 1, 0, 10).some((b) => b.depth === 4 && b.large === 5 && b.small === 2),
       "5L 2s holds 18\\31 and 7\\12 alone, and 10-EDO has no diatonic");

    bad = 0;
    example = "";
    for (let e = 2; e <= 40; e++) {
      let want = 0;
      for (let k = 1; k < e; k++) {
        const halt = XtMos.haltDepth(XtTuning.fromEdo(k, e, 1200));
        want = Math.max(want, Math.min(10, (halt ?? 11) - 1));
      }
      if (edoDepth(e, 10) !== want) {
        bad++;
        example ||= `${e}-EDO: ${edoDepth(e, 10)}, not ${want}`;
      }
    }
    ok(bad === 0, "an EDO's tree goes one depth short of its deepest halt, at most 10, for 2 to 40", example);
  }
}

// --- summary ---------------------------------------------------------------

console.log(
  `\n${failures === 0 ? "PASS" : "FAIL"} — ${checks - failures}/${checks} checks passed`,
);
process.exit(failures === 0 ? 0 : 1);
