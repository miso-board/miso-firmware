// Presets: reactive state, localStorage persistence, and the wire frames that
// push one to the boards.
//
// A PRESET is how the instrument is set up: an LED mapping and a pitch mapping,
// with room for further preset-scoped settings. Both are generators, evaluated
// lazily at absolute grid coordinates, so a board attached later simply
// resolves. Only the colours can also be painted key by key, on top.
//
// The colour generator has no geometry of its own: its rows follow the pitch
// generator, so keys are coloured by the accidental of the note they play.
// Both go to the boards as parameters, worked out there by Xentonal: the pitch
// map as one `X` frame, the colours as one `Y` frame.
// Painting a key adds an override and makes the colours "custom";
// `resetColors` drops the overrides and returns to the generated scheme. The
// generator is never removed by painting, which is what makes that reset
// possible.
//

import { NUM_KEYS } from "./layout";
import {
  fifthCents,
  tuningError,
  defaultPitchMap,
  pitchFrame,
  scaleOf,
  hasDiatonicLetters,
  type PitchGenerator,
  type Tuning,
  type PitchMap,
} from "./tuning";
import {
  colourFrame,
  chainShape,
  edoWrap,
  wrapPeriod,
  wrapSizeOf,
  defaultGenerator,
  rgbForBoard,
  type ColorLayer,
  type GeneratorParams,
} from "./colorMaps";
import { autoColorsFor, rowsForWrap } from "./autoColors";
import { outputFrame, scalaMap, type ScalaMap } from "./scala";
import { sendBytes } from "./serial";
import { ui, toast, fwAtLeast } from "./ui.svelte";
import { mesh, gridCells, cellKey } from "./mesh.svelte";
import { PRESET_SCHEMA, defaultPreset, readPreset, type Format, type Preset } from "./presetFormat";

export type { Preset };

/**
 * Firmware with Xentonal's `X` (pitch) and `Y` (colour) frames. Nothing older
 * is sent a pitch map or a colour scheme: an older board would read the
 * payload bytes as commands.
 */
export const XT_FW = [0, 13, 0] as const;

/** Firmware with the `O` frame: Scala output, notes mapped for a Scala-tuned synth. */
export const OUTPUT_FW = [0, 12, 0] as const;

export const presetState = $state({
  /** The presets as they are being edited. */
  presets: [defaultPreset()] as Preset[],
  /**
   * Each preset as it was last SAVED, as JSON, index for index with `presets`.
   *
   * Editing a preset changes only the working copy above; nothing reaches
   * storage until `savePreset`. Keeping the saved form alongside is what lets
   * the list be written out (when a preset is added, removed or selected)
   * without sweeping another preset's unsaved edits along with it, and what
   * `isDirty` compares against.
   */
  saved: [JSON.stringify(defaultPreset())] as string[],
  active: 0,
  /**
   * The pitch frame the board is believed to be running, as hex.
   *
   * The board's tuning is now whatever we last pushed, so an edited-but-unpushed
   * preset makes every MIDI monitor row disagree. Tracking this lets the UI say
   * so instead of looking broken.
   */
  pushedPitch: null as string | null,
  /**
   * What the boards' colours were last brought up to date with — everything a
   * colour push depends on, as one string (see `colorsSignature`). Null until
   * the first push of a connection.
   */
  pushedColors: null as string | null,
});

export function activePreset(): Preset {
  return presetState.presets[presetState.active] ?? presetState.presets[0];
}

/** Convenience for the many call sites that only want the colour layer. */
export function activeColors(): ColorLayer {
  return activePreset().colors;
}

export function activePitch(): PitchMap {
  return activePreset().pitch;
}

// --- storage ----------------------------------------------------------------

/**
 * Presets are stored in format 2: notes as pitches, (p, g) from the reference
 * F4 (`anchorPitch`, `referencePitch`), so they mean the same however notes
 * are named. Format 1 held them as names, and older tunings and landmarks
 * besides; it is read once and converted (`normalise`), and left in place as
 * a backup.
 */
const STORAGE_KEY = "miso-presets-v2";
const STORAGE_KEY_V1 = "miso-presets-v1";

/**
 * Load from storage: format 2, or else format 1, converted and written back as
 * format 2. The format 1 key is left in place as a backup.
 */
export function load(): void {
  try {
    const v2 = localStorage.getItem(STORAGE_KEY);
    const raw = v2 ?? localStorage.getItem(STORAGE_KEY_V1);
    if (!raw) return;
    const format: Format = v2 !== null ? 2 : 1;
    const data = JSON.parse(raw);
    const list = Array.isArray(data.presets) ? data.presets : null;
    if (!list || list.length === 0) return;
    const presets = list
      .map((p: any) => readPreset(p, format))
      .filter((p: Preset | null): p is Preset => p !== null);
    presetState.presets = presets.length ? presets : [defaultPreset()];
    presetState.saved = presetState.presets.map((p) => JSON.stringify(p));
    presetState.active = Math.min(Math.max(0, data.active | 0), presetState.presets.length - 1);
    persist(); // format 1 is written back as format 2
  } catch {}
}

/** Write the SAVED presets and the selection to storage. Never the working copies. */
function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        presets: presetState.saved.map((json) => JSON.parse(json)),
        active: presetState.active,
      }),
    );
  } catch {}
}

/** True when a preset has edits that have not been saved. */
export function isDirty(index: number = presetState.active): boolean {
  const p = presetState.presets[index];
  return p !== undefined && JSON.stringify(p) !== presetState.saved[index];
}

/** True when any preset has unsaved edits. */
export function anyDirty(): boolean {
  return presetState.presets.some((_, i) => isDirty(i));
}

/** Save the active preset's edits. */
export function savePreset(): void {
  presetState.saved[presetState.active] = JSON.stringify(activePreset());
  persist();
}

/** Throw the active preset's unsaved edits away, returning to what was saved. */
export function revertPreset(): void {
  const json = presetState.saved[presetState.active];
  if (json === undefined) return;
  presetState.presets[presetState.active] = JSON.parse(json);
  schedulePush({ colors: true, pitch: true });
}

// --- editing the colour layer ----------------------------------------------

/** Paint one key by hand. The generator stays underneath for the rest. */
export function paint(x: number, y: number, hex: string): void {
  activeColors().colors[cellKey(x, y)] = hex;
  schedulePush({ colors: true });
}

/** Paint every key in the current grid. */
export function fillAll(hex: string): void {
  const colors: Record<string, string> = {};
  for (const c of gridCells()) colors[c.key] = hex;
  activeColors().colors = colors;
  schedulePush({ colors: true });
}

/** How many keys have been painted by hand; zero means purely procedural. */
export function paintedCount(): number {
  return Object.keys(activeColors().colors).length;
}

/** Discard every hand-painted key, returning to the generated colours. */
export function resetColors(): void {
  activeColors().colors = {};
  schedulePush({ colors: true });
}

/** Update the active preset's colour generator parameters. */
export function updateColorGenerator(patch: Partial<GeneratorParams>): void {
  const m = activeColors();
  m.generator = { ...m.generator, ...patch };
  growRowsForWrap();
  recolourFromTuning();
  schedulePush({ colors: true });
}

// --- editing the pitch map -------------------------------------------------

/**
 * Update the active preset's pitch generator.
 *
 * The colour rows follow the layout and the anchor, so changing either re-pushes
 * the colours too. The tuning does not move a single accidental, and dragging it
 * must not drag the LEDs along (see `schedulePush`), so it pushes pitch alone.
 */
export function updatePitchGenerator(patch: Partial<PitchGenerator>): void {
  const m = activePitch();
  const movesRows =
    "layout" in patch || "rotation" in patch || "anchorPitch" in patch || "anchorKey" in patch ||
    // Colours follow the scale's chain and letters, so a new scale recolours.
    ("tuning" in patch && scaleShape(m.generator.tuning) !== scaleShape(patch.tuning!));
  m.generator = { ...m.generator, ...patch };
  // A scheme that follows the tuning changes colour with it — the one case
  // where retuning does have to reach the LEDs.
  const grown = "tuning" in patch && growRowsForWrap();
  const recoloured = "tuning" in patch && recolourFromTuning();
  schedulePush({ pitch: true, colors: movesRows || recoloured || grown });
}

/** What a tuning's scale is, as far as colours are concerned: its steps, and whether it is the diatonic. */
function scaleShape(t: Tuning): string {
  const mos = scaleOf(t);
  return JSON.stringify([mos?.m ?? null, hasDiatonicLetters(t), wrapSizeOf(t)]);
}

/**
 * Give every accidental the active EDO wraps to a row of its own, adding rows
 * from the default sequence where the palette falls short (`rowsForWrap`).
 * Returns whether rows were added.
 */
function growRowsForWrap(): boolean {
  const g = activeColors().generator;
  const period = wrapPeriod(g, activePitch().generator);
  if (period === null) return false;
  const grown = rowsForWrap(g, edoWrap(period, chainShape(activePitch().generator.tuning)).accidentals);
  if (!grown) return false;
  activeColors().generator = { ...g, ...grown };
  return true;
}

/**
 * Rewrite the active preset's colours from its tuning, if it asks for that.
 *
 * Called after anything that could change the answer: the tuning, or the rows
 * themselves (how many, which scheme, where the anchor is). Returns whether the
 * colours are generated, so a caller knows the LEDs need them.
 */
function recolourFromTuning(): boolean {
  const g = activeColors().generator;
  const tuning = activePitch().generator.tuning;
  if (!g.autoColors || tuningError(tuning) !== null) return false;
  activeColors().generator = { ...g, ...autoColorsFor(g, fifthCents(tuning)) };
  return true;
}

// --- managing the list -----------------------------------------------------

/**
 * Add a preset to the list, saved as it stands, and select it.
 *
 * Adding one is an explicit act, so unlike an edit it is written straight away
 * — a preset that vanished on reload because nobody pressed Save would be a
 * surprise. The same goes for removing and selecting.
 */
function addPreset(p: Preset): void {
  presetState.presets.push(p);
  presetState.saved.push(JSON.stringify(p));
  presetState.active = presetState.presets.length - 1;
  persist();
  schedulePush({ colors: true, pitch: true });
}

export function newPreset(): void {
  addPreset({
    name: `Preset ${presetState.presets.length + 1}`,
    colors: { colors: {}, generator: defaultGenerator() },
    pitch: defaultPitchMap(),
  });
}

/** Copy the active preset as it is on screen, unsaved edits included. */
export function duplicatePreset(): void {
  const src = $state.snapshot(activePreset()) as Preset;
  addPreset({ ...structuredClone(src), name: `${src.name} copy` });
}

/** Rename the active preset. An edit like any other: it needs saving. */
export function renamePreset(name: string): void {
  activePreset().name = name;
}

export function deletePreset(): void {
  if (presetState.presets.length <= 1) {
    const fresh = defaultPreset();
    presetState.presets = [fresh];
    presetState.saved = [JSON.stringify(fresh)];
    presetState.active = 0;
  } else {
    presetState.presets.splice(presetState.active, 1);
    presetState.saved.splice(presetState.active, 1);
    presetState.active = Math.min(presetState.active, presetState.presets.length - 1);
  }
  persist();
  schedulePush({ colors: true, pitch: true });
}

export function selectPreset(index: number): void {
  if (index < 0 || index >= presetState.presets.length) return;
  presetState.active = index;
  persist();
  schedulePush({ colors: true, pitch: true });
}

// --- pushing to the boards -------------------------------------------------

/**
 * Push the active preset's colours.
 *
 * Two routes, and which one is taken matters for more than bandwidth.
 *
 * `Y` sends the GENERATOR — 86 bytes the firmware evaluates per key at
 * absolute coordinates, propagated down the mesh tree. It is preferred whenever
 * the mapping is procedural, because it is the only route that keeps working
 * once we are gone: a board hot-plugged or power-cycled later learns its colours
 * from its parent, at its own grid offset, with no host in the loop.
 *
 * `L` sends a rendered 93-byte table per board, which is the only way to express
 * hand-painted keys. It is sent for boards carrying explicit colours, AFTER the
 * `Y` frame so it lands on top of the generated base rather than under it.
 *
 * Firmware predating the mesh has neither `L` nor `T`, so when no topology has
 * been seen we fall back to the original `C` frame for the attached board.
 */
export async function pushColors(): Promise<void> {
  if (!ui.connected) return;
  // Taken before anything is sent: if the preset changes while frames are
  // going out, the boards hold THIS state, and the difference is noticed.
  const signature = colorsSignature();
  try {
    await sendColors();
  } finally {
    presetState.pushedColors = signature;
  }
}

/**
 * Everything a colour push depends on, as one string: the colours themselves,
 * the geometry they follow, what the attached firmware can be sent, and — only
 * when the boards cannot generate the scheme themselves — which boards there
 * are, since each then needs a table of its own.
 */
function colorsSignature(): string {
  const g = activePitch().generator;
  return JSON.stringify({
    colors: activeColors(),
    // The tuning too: which steps a layout puts where follows the scale.
    geometry: [g.layout, g.customLayout ?? null, g.tuning, g.rotation ?? 0, g.anchorPitch, g.anchorKey],
    wrap: wrapPeriod(activeColors().generator, g),
    canGenerate: canPushColorgen(),
    seen: mesh.seen,
    grid: colorsAreSelfSufficient() ? null : mesh.boards.map((b) => [b.ox, b.oy]),
  });
}

/** True when the boards' colours are behind the active preset. */
export function colorsAreStale(): boolean {
  return ui.connected && presetState.pushedColors !== colorsSignature();
}

async function sendColors(): Promise<void> {
  const m = activeColors();
  const pitchGen = activePitch().generator;

  if (!mesh.seen) {
    const frame = new Uint8Array(1 + NUM_KEYS * 3);
    frame[0] = 0x43; // 'C'
    rgbForBoard(m, pitchGen, 0, 0, frame, 1);
    await sendBytes(frame);
    return;
  }

  const gen = canPushColorgen() ? colourFrame(m.generator, pitchGen) : null;
  if (gen) await sendBytes(gen);

  // With the generator pushed and nothing painted over it, the boards have
  // everything they need — including the ones not attached yet.
  if (gen && Object.keys(m.colors).length === 0) return;

  for (const board of mesh.boards) {
    const frame = new Uint8Array(1 + 4 + NUM_KEYS * 3);
    frame[0] = 0x4c; // 'L'
    const dv = new DataView(frame.buffer);
    dv.setInt16(1, board.ox, true);
    dv.setInt16(3, board.oy, true);
    rgbForBoard(m, pitchGen, board.ox, board.oy, frame, 5);
    await sendBytes(frame);
  }
}

/**
 * True when every board's colours follow from parameters the boards themselves
 * hold, so a board arriving later needs nothing from us.
 *
 * What the grid-change watcher in App.svelte keys off: a hand-painted or mixed
 * layer still has to be re-pushed when the topology changes.
 */
export function colorsAreSelfSufficient(): boolean {
  const m = activeColors();
  return (
    canPushColorgen() &&
    Object.keys(m.colors).length === 0 &&
    colourFrame(m.generator, activePitch().generator) !== null
  );
}

/** True when the attached firmware understands `Y`. */
export function canPushColorgen(): boolean {
  return ui.connected && fwAtLeast(...XT_FW);
}

/**
 * Whether the boards can generate the active colour scheme themselves, and if
 * not, why — which decides whether it survives the app being closed.
 *
 * With no board attached the answer is for current firmware, since there is no
 * version to ask.
 */
export function colorGenerationLimit(): "none" | "firmware" | "too-many" {
  if (colourFrame(activeColors().generator, activePitch().generator) === null) return "too-many";
  return ui.connected && !canPushColorgen() ? "firmware" : "none";
}

/** True when the attached firmware understands `X`. */
export function canPushPitch(): boolean {
  return ui.connected && fwAtLeast(...XT_FW);
}

/**
 * Push the active preset's tuning parameters.
 *
 * One unaddressed frame, not one per board: MIDI is generated only by the
 * USB-connected board, which plays every key in the grid from absolute
 * coordinates, so the master is the only board that needs a tuning at all.
 *
 * Gated on firmware version, and that gate is load-bearing rather than polite.
 * An older board ignores the unknown `X` command byte but then reads the 42
 * PAYLOAD bytes as commands — and 0x43 ('C') or 0x4C ('L') are entirely
 * reachable values in a float or a signed vector entry, either of which would
 * drop that board into a 97-byte colour collect and swallow the rest of the
 * stream.
 */
export async function pushPitch(): Promise<void> {
  if (!canPushPitch()) return;
  const frames = pitchFrames();
  for (const f of frames) await sendBytes(f);
  presetState.pushedPitch = frames.map(frameHex).join("");
}

/** What a pitch push sends: the tuning, and the output mode where the firmware has it. */
function pitchFrames(): Uint8Array[] {
  const frames: Uint8Array[] = [];
  const pitch = pitchFrame(activePitch());
  if (pitch) frames.push(pitch);
  if (canPushOutput()) frames.push(outputFrame(activeScalaMap()));
  return frames;
}

// --- output mode --------------------------------------------------------------
//
// How the board sends notes: MPE (each key its own channel, with a bend), or
// Scala (plain note numbers for a synth tuned by .scl/.kbm files). A setting of
// the app, not of a preset — it describes the synth on the other end of the
// cable, which does not change when the preset does.

const OUTPUT_KEY = "miso-output-v1";

export const output = $state({
  mode: (() => {
    try {
      return localStorage.getItem(OUTPUT_KEY) === "scala" ? "scala" : "mpe";
    } catch {
      return "mpe";
    }
  })() as "mpe" | "scala",
});

export function setOutputMode(mode: "mpe" | "scala"): void {
  output.mode = mode;
  try {
    localStorage.setItem(OUTPUT_KEY, mode);
  } catch {}
}

/**
 * The Scala mapping in effect, or null when the board should send MPE: either
 * because MPE is chosen, or because the tuning is not an EDO, which Scala mode
 * cannot express.
 */
export function activeScalaMap(): ScalaMap | null {
  return output.mode === "scala" ? scalaMap(activePitch().generator) : null;
}

/** True when the attached firmware can be switched to Scala output. */
export function canPushOutput(): boolean {
  return ui.connected && fwAtLeast(...OUTPUT_FW);
}

const frameHex = (f: Uint8Array): string =>
  [...f].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * True when the board is running a different tuning from the active preset.
 *
 * Never for long: `keepBoardsInSync` pushes as soon as this is so. It is still
 * exported for the MIDI monitor, which would otherwise report every note as
 * wrong for the instant in between.
 */
export function pitchIsStale(): boolean {
  if (!canPushPitch()) return false;
  return presetState.pushedPitch !== pitchFrames().map(frameHex).join("");
}

/**
 * Bring the boards up to date with the active preset, if they are not.
 *
 * The boards showing and playing what the app shows is an invariant, not
 * something to ask the user to restore. This is called from an effect
 * (App.svelte) that re-runs whenever anything either side of the comparison
 * changes — an edit, a preset switch, a board being attached, the firmware
 * version arriving after connecting — so no caller has to remember to push.
 * The pushes themselves stay debounced.
 */
export function keepBoardsInSync(): void {
  if (!ui.connected) return;
  schedulePush({ pitch: pitchIsStale(), colors: colorsAreStale() });
}

/** Everything, for connect time. */
export async function pushAll(): Promise<void> {
  await pushPitch();
  await pushColors();
}

// Separate timers on purpose. A colour push is one 98-byte frame PER BOARD, and
// streaming the LED chain is what makes it flicker (the data line has no
// voltage margin — see the README), so dragging a tuning control must not drag
// the LEDs along with it.
let colorTimer: ReturnType<typeof setTimeout> | null = null;
let pitchTimer: ReturnType<typeof setTimeout> | null = null;

export function schedulePush(what: { colors?: boolean; pitch?: boolean }): void {
  if (!ui.connected) return;
  if (what.colors) {
    if (colorTimer) clearTimeout(colorTimer);
    colorTimer = setTimeout(() => void pushColors(), 100);
  }
  if (what.pitch) {
    if (pitchTimer) clearTimeout(pitchTimer);
    pitchTimer = setTimeout(() => void pushPitch(), 100);
  }
}

/** Forget what the board is running — on disconnect, where it may change. */
export function resetPushed(): void {
  presetState.pushedPitch = null;
  presetState.pushedColors = null;
}

// --- interchange -----------------------------------------------------------

export async function copyPresetJson(): Promise<void> {
  const text = JSON.stringify({ schema: PRESET_SCHEMA, ...activePreset() }, null, 2);
  try {
    await navigator.clipboard.writeText(text);
    toast("Preset JSON copied.");
  } catch {
    window.prompt("Copy the preset JSON:", text);
  }
}

/** Accepts a preset in format 2, or in format 1 (any other schema), converted. */
export function importPresetJson(text: string): boolean {
  try {
    const raw = JSON.parse(text);
    const p = readPreset(raw, raw?.schema === PRESET_SCHEMA ? 2 : 1);
    if (!p) return false;
    addPreset(p);
    return true;
  } catch {
    return false;
  }
}
