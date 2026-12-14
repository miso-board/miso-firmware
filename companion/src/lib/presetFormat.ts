// Presets as data: what one is, the default, and reading one stored or
// imported in either format. Pure, with no reactive state or storage, which
// live in presets.svelte.ts, so the checks can run it.

import {
  DEFAULT_PITCH_GENERATOR,
  LAYOUTS,
  REFERENCE_HZ_MAX,
  REFERENCE_HZ_MIN,
  defaultPitchMap,
  effectiveDepth,
  normaliseTuning,
  pitchOfName,
  pitchOk,
  customFromIntervals,
  type CustomLayout,
  type PG,
  type PitchMap,
  type Tuning,
} from "./tuning";
import {
  PARTITIONS_MAX,
  PARTITION_WIDTH_MAX,
  defaultGenerator,
  normaliseLandmarks,
  type ColorLayer,
  type GeneratorParams,
} from "./colorMaps";

/**
 * One way of setting the instrument up.
 *
 * `settings` is a deliberate hold for preset-scoped options that do not exist
 * yet; unknown keys survive a load/save round trip rather than being dropped.
 */
export interface Preset {
  name: string;
  colors: ColorLayer;
  pitch: PitchMap;
  settings?: Record<string, unknown>;
}

/**
 * The out-of-the-box preset.
 *
 * Its colours are the GENERATOR. This used to be a frozen 31-entry layer
 * mirroring the firmware's boot pattern by LED index; the two agree byte for byte
 * on a board at the origin — `DEFAULT_GENERATOR` was chosen so they would, and
 * `check-firmware-xt.mjs` holds both sides to it — but a table keyed by the
 * origin board's coordinates paints the origin's rows onto every board in a tiled
 * grid rather than each board's own. The generator is also what lets the whole
 * scheme go out as one `Y` frame and keep working after this app is closed.
 */
export function defaultPreset(): Preset {
  return {
    name: "Bosanquet",
    colors: { colors: {}, generator: defaultGenerator() },
    pitch: defaultPitchMap(),
  };
}

/** What an exported preset says it is; one saying anything else is format 1. */
export const PRESET_SCHEMA = "miso-preset-2";

export type Format = 1 | 2;

/**
 * Read one stored or imported preset, in format 2, or in format 1 converted:
 * its tuning (`normaliseTuning`), landmarks (`normaliseLandmarks`) and note
 * names (`notePitch`) are read the old way. Null for anything that is not a
 * preset.
 */
export function readPreset(raw: any, format: Format): Preset | null {
  if (!raw || typeof raw !== "object" || !raw.colors || typeof raw.colors !== "object") return null;
  const painted = raw.colors.colors;
  const colours =
    painted && typeof painted === "object" && !Array.isArray(painted)
      ? Object.fromEntries(Object.entries(painted).map(([k, v]) => [k, String(v)]))
      : {};
  return {
    name: String(raw.name ?? "Preset"),
    colors: { colors: colours, generator: normaliseColorGenerator(raw.colors.generator) },
    pitch: normalisePitch(raw.pitch, format),
    ...(raw.settings && typeof raw.settings === "object" ? { settings: raw.settings } : {}),
  };
}

/** A stored colour generator, in the current shape; anything unreadable is the default. */
function normaliseColorGenerator(raw: any): GeneratorParams {
  const d = defaultGenerator();
  if (!raw || typeof raw !== "object") return d;
  const palette = Array.isArray(raw.palette)
    ? raw.palette.filter((c: unknown) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))
    : [];
  const isHex = (c: unknown): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
  const partitions = (Array.isArray(raw.partitions) ? raw.partitions : [])
    .filter((p: any) => p && isHex(p.color) && Number.isFinite(p.width))
    .slice(0, PARTITIONS_MAX)
    .map((p: any) => ({
      width: Math.min(PARTITION_WIDTH_MAX, Math.max(1, Math.round(p.width))),
      color: p.color as string,
    }));
  const letter = Math.round(Number(raw.anchorLetter));
  const anchorPartition = Math.round(Number(raw.anchorPartition));
  return {
    autoColors: raw.autoColors === true,
    wrapEdo: raw.wrapEdo === true,
    symmetricRows: raw.symmetricRows === true,
    symmetricPartitions: raw.symmetricPartitions === true,
    // A partition scheme with no partitions has nothing to draw with.
    scheme:
      raw.scheme === "partitions" && partitions.length
        ? "partitions"
        : raw.scheme === "piano"
          ? "piano"
          : "accidental",
    piano: {
      natural: isHex(raw.piano?.natural) ? raw.piano.natural : d.piano.natural,
      accidental: isHex(raw.piano?.accidental) ? raw.piano.accidental : d.piano.accidental,
      centres: raw.piano?.centres === true,
      centreNatural: isHex(raw.piano?.centreNatural) ? raw.piano.centreNatural : d.piano.centreNatural,
      centreAccidental: isHex(raw.piano?.centreAccidental)
        ? raw.piano.centreAccidental
        : d.piano.centreAccidental,
    },
    partitions,
    // Any natural of any scale: it is taken modulo the scale's size.
    anchorLetter: letter >= 0 && letter < 1000 ? letter : 0,
    anchorPartition:
      anchorPartition >= 0 && anchorPartition < partitions.length ? anchorPartition : 0,
    palette: palette.length ? palette : d.palette,
    startAccidental: Number.isFinite(raw.startAccidental) ? Number(raw.startAccidental) : d.startAccidental,
    brightness: Number.isFinite(raw.brightness) ? Number(raw.brightness) : d.brightness,
    landmarks: normaliseLandmarks(raw),
  };
}


/**
 * A note stored as a pitch (format 2), or as a name (format 1). A name is read
 * in the tuning's names as they are now, which is how every meantone preset
 * was written; failing that, as the scale played named itself for a while
 * (plain letters, A4 at the reference); failing that, the default.
 */
function notePitch(raw: any, format: Format, tuning: Tuning, fallback: PG): PG {
  if (format === 2) {
    const u = raw && typeof raw === "object" ? { p: Number(raw.p), g: Number(raw.g) } : null;
    return u && pitchOk(u) ? u : fallback;
  }
  if (typeof raw !== "string") return fallback;
  const depth = effectiveDepth(tuning);
  const u = pitchOfName(tuning, raw) ?? (depth === null ? null : pitchOfName({ ...tuning, nameDepth: depth }, raw));
  return u ? { p: u.p, g: u.g } : fallback;
}

/**
 * A stored custom layout: two key vectors and the step vectors they play.
 * Only coerced here; `customLayoutError` judges it, and the layout panel says
 * why. One stored as intervals for the east and up-right keys, as custom
 * layouts were at first, is put in the steps of the tuning's scale.
 */
function readCustomLayout(raw: any, tuning: Tuning): CustomLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const pair = <T>(v: any, read: (e: any) => T): [T, T] | null =>
    Array.isArray(v) && v.length === 2 && v.every((e) => e && typeof e === "object") ? [read(v[0]), read(v[1])] : null;
  const keys = pair(raw.keys, (k) => ({ x: Number(k.x), y: Number(k.y) }));
  const steps = pair(raw.steps, (v) => ({ large: Number(v.large), small: Number(v.small) }));
  if (keys && steps) return { keys, steps };
  const pg = (v: any) => (v && typeof v === "object" ? { p: Number(v.p), g: Number(v.g) } : null);
  const east = pg(raw.east), upRight = pg(raw.upRight);
  return east && upRight && [east.p, east.g, upRight.p, upRight.g].every(Number.isInteger)
    ? customFromIntervals(tuning, east, upRight)
    : null;
}

function normalisePitch(raw: any, format: Format): PitchMap {
  const m = defaultPitchMap();
  if (!raw || typeof raw !== "object") return m;

  const g = raw.generator;
  if (g && typeof g === "object") {
    const layout = g.layout in LAYOUTS ? g.layout : DEFAULT_PITCH_GENERATOR.layout;
    const tuning = normaliseTuning(g.tuning);
    const key = Array.isArray(g.anchorKey) ? g.anchorKey.map(Number) : null;
    const customLayout = readCustomLayout(g.customLayout, tuning);
    m.generator = {
      layout,
      ...(customLayout ? { customLayout } : {}),
      tuning,
      anchorPitch: notePitch(format === 2 ? g.anchorPitch : g.anchorNote, format, tuning, DEFAULT_PITCH_GENERATOR.anchorPitch),
      anchorKey:
        key && key.length === 2 && key.every(Number.isFinite)
          ? ([key[0], key[1]] as [number, number])
          : ([...DEFAULT_PITCH_GENERATOR.anchorKey] as [number, number]),
      bendSemitones: Number.isFinite(g.bendSemitones)
        ? Number(g.bendSemitones)
        : DEFAULT_PITCH_GENERATOR.bendSemitones,
      rotation: Number.isInteger(g.rotation) ? (((g.rotation % 6) + 6) % 6) : 0,
      // Absent from presets saved before concert pitch existed, which played
      // with every C on a 12-TET C — exactly what the default says.
      referencePitch: notePitch(format === 2 ? g.referencePitch : g.referenceNote, format, tuning,
                                DEFAULT_PITCH_GENERATOR.referencePitch),
      referenceHz:
        Number.isFinite(g.referenceHz) && g.referenceHz >= REFERENCE_HZ_MIN && g.referenceHz <= REFERENCE_HZ_MAX
          ? Number(g.referenceHz)
          : DEFAULT_PITCH_GENERATOR.referenceHz,
    };
  }
  return m;
}

