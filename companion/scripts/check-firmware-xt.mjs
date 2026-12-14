// Checks that the board and the app agree, to the bit, on what every key plays
// and shows. Run with `npm run check:firmware`.
//
// The board works a key out from the `X` and `Y` frames with Core/Src/xtmap.c
// (Xentonal's C library); the app works the same key out with tuning.ts and
// colorMaps.ts (Xentonal's TypeScript port). Both sides use float32 in the same
// order, so they should agree exactly, and this script holds them to that:
//
//  1. Compiles xtmap.c and xentonal.h, untouched, into a small host program.
//  2. Builds `X` and `Y` frames with the app's own code across every tuning the
//     app offers, every layout and rotation, several anchors, concert pitches
//     and bend ranges, and a spread of colour schemes.
//  3. Feeds each frame to the C, which reports every key of a wide grid: the
//     cents (as float32 bits), the MIDI note and bend, and the colour.
//  4. Compares that with what the app shows for the same keys.
//
// Also: the board must accept every frame the app sends, and its built-in
// defaults must be the frames of the app's default preset, byte for byte.
//
// -ffp-contract=off matches the board, where xtmap.c turns fusing off itself;
// fused multiply-adds would change the last bit of some cents.

import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import {
  SELECTABLE_EDOS, FIFTH_MIN, DEFAULT_PITCH_GENERATOR, defaultPitchMap,
  pitchFrame, keyCents, keyMidi, edoTuning, fifthTuning, OCTAVE, MAX_DEPTH, pitchOfName,
} from "../src/lib/tuning.ts";
import { colourFrame, defaultGenerator, generateColorAt, wrapSizeOf } from "../src/lib/colorMaps.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");

let failures = 0, checks = 0;
function ok(cond, what) {
  checks++;
  if (!cond) {
    failures++;
    if (failures <= 20) console.log(`  FAIL  ${what}`);
  }
}

// --- The C side ---------------------------------------------------------------

const HARNESS = String.raw`
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdint.h>
#include "xtmap.h"

static int unhex(const char *s, uint8_t *out, int n) {
  for (int i = 0; i < n; i++) {
    unsigned v;
    if (sscanf(s + 2 * i, "%2x", &v) != 1) return 0;
    out[i] = (uint8_t)v;
  }
  return 1;
}

static void hex(const uint8_t *b, int n) { for (int i = 0; i < n; i++) printf("%02x", b[i]); }

int main(void) {
  static char line[4096];
  if (!xtmap_init()) { puts("INIT 0"); return 1; }
  while (fgets(line, sizeof line, stdin)) {
    if (line[0] == 'D') {
      printf("D "); hex(XTMAP_DEFAULT_PITCH, XTMAP_PITCH_LEN);
      printf(" "); hex(XTMAP_DEFAULT_COLOUR, XTMAP_COLOUR_LEN); printf("\n");
    } else if (line[0] == 'X') {
      uint8_t b[XTMAP_PITCH_LEN]; int r, bend_cents;
      char h[2 * XTMAP_PITCH_LEN + 1];
      if (sscanf(line + 2, "%84s %d %d", h, &r, &bend_cents) != 3 || !unhex(h, b, XTMAP_PITCH_LEN)) return 2;
      if (!xtmap_pitch_apply(b)) { puts("X 0"); continue; }
      printf("X 1 ");
      for (int y = -r; y <= r; y++) for (int x = -r; x <= r; x++) {
        float c; uint8_t n; uint16_t bend; uint32_t u;
        if (xtmap_pitch_cents(x, y, &c)) { memcpy(&u, &c, 4); printf("%08x", u); } else printf("--------");
        if (xtmap_pitch_midi(x, y, bend_cents, &n, &bend)) printf("%02x%04x", n, bend); else printf("------");
      }
      printf("\n");
    } else if (line[0] == 'Y') {
      uint8_t b[XTMAP_COLOUR_LEN]; int r;
      char h[2 * XTMAP_COLOUR_LEN + 1];
      if (sscanf(line + 2, "%172s %d", h, &r) != 2 || !unhex(h, b, XTMAP_COLOUR_LEN)) return 2;
      if (!xtmap_colour_apply(b)) { puts("Y 0"); continue; }
      printf("Y 1 ");
      for (int y = -r; y <= r; y++) for (int x = -r; x <= r; x++) {
        uint8_t rgb[3]; xtmap_colour_for_xy(x, y, rgb); hex(rgb, 3);
      }
      printf("\n");
    }
  }
  return 0;
}
`;

const tmp = mkdtempSync(join(tmpdir(), "check-xt-"));
let run;
try {
  writeFileSync(join(tmp, "harness.c"), HARNESS);
  const bin = join(tmp, "harness");
  execFileSync("cc", [
    "-std=gnu11", "-O1", "-ffp-contract=off", "-Wall", "-Wextra", "-Werror",
    "-I", join(ROOT, "Core", "Inc"),
    "-o", bin, join(tmp, "harness.c"), join(ROOT, "Core", "Src", "xtmap.c"), "-lm",
  ], { stdio: ["ignore", "inherit", "inherit"] });
  run = (input) => execFileSync(bin, { input, maxBuffer: 1 << 30 }).toString().trimEnd().split("\n");
} catch (e) {
  rmSync(tmp, { recursive: true, force: true });
  throw e;
}

// --- The app side -------------------------------------------------------------

const hexOf = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const f32bits = (f) => {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, f, true);
  return dv.getUint32(0, true).toString(16).padStart(8, "0");
};

function expectedPitch(g, r) {
  let out = "";
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    const c = keyCents(g, x, y);
    out += c === null ? "--------" : f32bits(c);
    const m = keyMidi(g, x, y);
    out += m === null ? "------"
      : m.note.toString(16).padStart(2, "0") + m.bend.toString(16).padStart(4, "0");
  }
  return out;
}

function expectedColour(cg, g, r) {
  let out = "";
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) out += generateColorAt(cg, g, x, y).slice(1);
  return out;
}

/** Where two per-key strings first differ, as a key and the two values. */
function firstDiff(a, b, r, width) {
  for (let i = 0; i < a.length; i += width) {
    if (a.slice(i, i + width) !== b.slice(i, i + width)) {
      const k = i / width, n = 2 * r + 1;
      return `key ${(k % n) - r},${Math.floor(k / n) - r}: board ${a.slice(i, i + width)} app ${b.slice(i, i + width)}`;
    }
  }
  return a.length === b.length ? "same" : `lengths ${a.length} vs ${b.length}`;
}

// --- The cases ------------------------------------------------------------------

const TUNINGS = [
  ...SELECTABLE_EDOS.map((edo) => (edoTuning(edo))),
  edoTuning(24), edoTuning(72),          // offered only by import
  fifthTuning(696.5784285),                        // 1/4-comma
  fifthTuning(697.6476),                           // 1/6-comma
  fifthTuning(700),
  fifthTuning(FIFTH_MIN), fifthTuning(719.99), fifthTuning(720),
  fifthTuning(500),                                // a fourth: Xentonal takes the fifth
  // Other depths of meantone: fewer notes, and more.
  ...[0, 1, 2, 3, 5, 6].map((depth) => ({ ...fifthTuning(696.5784285), depth })),
  { ...edoTuning(31), depth: 7 }, { ...edoTuning(12), depth: MAX_DEPTH }, // past the halt
  { ...fifthTuning(700.4), depth: 9 },
  // Other periods, generators and depths.
  { period: { kind: "ratio", ratio: 3 }, generator: { kind: "cents", cents: 440 }, depth: 5 },
  { period: { kind: "ratio", ratio: 3 }, generator: { kind: "edo", steps: 3, edo: 13 }, depth: 4 },
  { period: { kind: "ratio", ratio: 8 }, generator: { kind: "edo", steps: 7, edo: 13 }, depth: 6 },
  { period: { kind: "ratio", ratio: 5 }, generator: { kind: "cents", cents: 2400 }, depth: 3 },
  { period: { kind: "division", parts: 2 }, generator: { kind: "cents", cents: 105 }, depth: 4 },
  { period: { kind: "division", parts: 7 }, generator: { kind: "edo", steps: 2, edo: 5 }, depth: 2 },
  { period: OCTAVE, generator: { kind: "cents", cents: 234.5 }, depth: 6 },   // slendric
  { period: OCTAVE, generator: { kind: "edo", steps: 11, edo: 41 }, depth: 5 },
];
/** A custom layout: two key vectors, and the (large, small) steps each plays. */
const custom = (k1, k2, v1, v2) => ({ layout: "custom", customLayout: {
  keys: [{ x: k1[0], y: k1[1] }, { x: k2[0], y: k2[1] }],
  steps: [{ large: v1[0], small: v1[1] }, { large: v2[0], small: v2[1] }],
} });
const LAYOUTS = [
  { layout: "bosanquet" }, { layout: "wicki-hayden" }, { layout: "harmonic-table" },
  // Custom: a large step and a small one; two that reach the pitches the long
  // way round; key vectors spanning four keys, which put pitches between the
  // scale's; and step vectors in line, which play one line of them.
  custom([1, 0], [1, -1], [1, 0], [0, 1]),
  custom([1, 0], [0, 1], [2, -1], [-1, 3]),
  custom([2, 1], [0, 2], [1, 0], [1, -1]),   // det 4: pitches between the scale's
  custom([1, 0], [-1, 3], [1, 1], [2, 2]),   // step vectors in line, det 3
];
// Notes are stored as pitches, (p, g) from F4; said here by their diatonic names.
const pitch = (name) => { const u = pitchOfName(edoTuning(31), name); return { p: u.p, g: u.g }; };
const PLACEMENTS = [
  { anchorPitch: pitch("D4"), anchorKey: [3, 3], referencePitch: pitch("C4"), referenceHz: 440 * 2 ** (-9 / 12), bendSemitones: 48 },
  { anchorPitch: pitch("F#3"), anchorKey: [0, 0], referencePitch: pitch("A4"), referenceHz: 442, bendSemitones: 48 },
  { anchorPitch: pitch("Bb5"), anchorKey: [6, 4], referencePitch: pitch("E4"), referenceHz: 333.3, bendSemitones: 2 },
];

const base = defaultGenerator();
// Landmarks on every layout: a letter or two in any scale, and in bigger ones
// letters past the seventh, up to the mask's last bit.
const marks = (letters, amount) => Object.fromEntries(
  Object.keys(base.landmarks).map((id) => [id, { on: true, letters, amount }]));
const SCHEMES = [
  base,
  { ...base, landmarks: marks([0, 3], 50), brightness: 100 },
  { ...base, landmarks: marks([1, 7, 11, 18, 31], 80) },
  { ...base, symmetricRows: true, palette: ["#102030", "#405060", "#708090", "#a0b0c0"], brightness: 37 },
  { ...base, wrapEdo: true },
  { ...base, wrapEdo: true, symmetricRows: true, palette: ["#ffa97a", "#a600ff", "#3700ff", "#7414fa"] },
  { ...base, scheme: "piano" },
  { ...base, scheme: "piano", piano: { ...base.piano, centres: true }, landmarks: marks([4, 5, 6], 70) },
  { ...base, scheme: "partitions",
    partitions: [{ width: 7, color: "#fa1414" }, { width: 2, color: "#00ff00" }, { width: 3, color: "#0000ff" }],
    anchorLetter: 2, anchorPartition: 1 },
  { ...base, scheme: "partitions", symmetricPartitions: true,
    partitions: [{ width: 5, color: "#ff8000" }, { width: 4, color: "#0080ff" }], anchorLetter: 4 },
];
const PITCH_R = 12, COLOUR_R = 8;

const pitchCases = [], colourCases = [];
for (const tuning of TUNINGS) for (const layout of LAYOUTS) for (let rotation = 0; rotation < 6; rotation++) {
  for (const [pi, place] of PLACEMENTS.entries()) {
    const g = { ...DEFAULT_PITCH_GENERATOR, ...place, ...layout, rotation, tuning };
    const f = pitchFrame({ generator: g });
    ok(f !== null, `${JSON.stringify(tuning)} ${JSON.stringify(layout)} r${rotation}: the app builds an X frame`);
    if (f) pitchCases.push({ g, frame: f });
    // Colour depends on the placement only through the geometry, so one is enough.
    if (pi === 0 || (pi === 1 && rotation === 0)) {
      for (const cg of SCHEMES) {
        const cf = colourFrame(cg, g);
        if (cf === null) {
          // Only a wrap can make a scheme too big for one frame.
          ok(cg.wrapEdo && wrapSizeOf(tuning) !== null,
             `${JSON.stringify(tuning)} ${JSON.stringify(layout)} ${cg.scheme}: the app builds a Y frame`);
          continue;
        }
        colourCases.push({ g, cg, frame: cf });
      }
    }
  }
}

// --- Run ------------------------------------------------------------------------

console.log("\n1. built-in defaults are the app's default preset");
{
  const [line] = run("D\n");
  const [, p, c] = line.split(" ");
  ok(p === hexOf(pitchFrame(defaultPitchMap()).slice(1)), "XTMAP_DEFAULT_PITCH = the default X frame");
  ok(c === hexOf(colourFrame(defaultGenerator(), DEFAULT_PITCH_GENERATOR).slice(1)),
     "XTMAP_DEFAULT_COLOUR = the default Y frame");
}

console.log("2. pitch: cents, note and bend on every key");
{
  const input = pitchCases.map(({ g, frame }) =>
    `X ${hexOf(frame.slice(1))} ${PITCH_R} ${g.bendSemitones * 100}`).join("\n") + "\n";
  const lines = run(input);
  ok(lines.length === pitchCases.length, `one answer per frame (${lines.length}/${pitchCases.length})`);
  let keys = 0, silent = 0;
  pitchCases.forEach(({ g }, i) => {
    const what = `${JSON.stringify(g.tuning)} ${g.layout} r${g.rotation} ${JSON.stringify(g.anchorPitch)}@${g.anchorKey}`;
    const [, accepted, got] = (lines[i] ?? "").split(" ");
    ok(accepted === "1", `${what}: board accepts the frame`);
    if (accepted !== "1") return;
    const want = expectedPitch(g, PITCH_R);
    keys += want.length / 14;
    silent += (want.match(/------(?=[0-9a-f-]{8}|$)/g) ?? []).length;
    ok(got === want, `${what}: ${firstDiff(got, want, PITCH_R, 14)}`);
  });
  console.log(`   ${pitchCases.length} frames, ${keys} keys (${silent} outside MIDI's range)`);
}

console.log("3. colour on every key");
{
  const input = colourCases.map(({ frame }) => `Y ${hexOf(frame.slice(1))} ${COLOUR_R}`).join("\n") + "\n";
  const lines = run(input);
  ok(lines.length === colourCases.length, `one answer per frame (${lines.length}/${colourCases.length})`);
  let keys = 0;
  colourCases.forEach(({ g, cg }, i) => {
    const what = `${JSON.stringify(g.tuning)} ${g.layout} r${g.rotation} ${cg.scheme}${cg.wrapEdo ? " wrapped" : ""}`;
    const [, accepted, got] = (lines[i] ?? "").split(" ");
    ok(accepted === "1", `${what}: board accepts the frame`);
    if (accepted !== "1") return;
    const want = expectedColour(cg, g, COLOUR_R);
    keys += want.length / 6;
    ok(got === want, `${what}: ${firstDiff(got, want, COLOUR_R, 6)}`);
  });
  console.log(`   ${colourCases.length} frames, ${keys} keys`);
}

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${failures ? "FAIL" : "PASS"}: ${checks} checks, ${failures} failed`);
process.exit(failures ? 1 : 0);
