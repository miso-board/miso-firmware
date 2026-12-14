<script lang="ts">
  // Which layout the keys are in, chosen from a row of pictures.
  //
  // Each icon is a 2x2 tiling of boards coloured by the active preset's own
  // colour generator, as that layout would colour it — so the icons are a live
  // preview rather than fixed artwork: edit the palette and all of them follow.
  // Picking a layout changes only the layout. The palette, the tuning and the
  // anchor all stay as they are.
  //
  // Bosanquet and Wicki-Hayden are worked out from the tuning's scale, so they
  // follow the depth; the Harmonic Table is offered only for a meantone-range
  // generator on the octave; Custom takes two intervals, in periods and
  // generators, and starts from whatever layout was showing.

  import {
    LAYOUTS, CENTRE_KEY, CUSTOM_LIMIT, keyName, keyCents, hzOfMidiCents, nameOf, D4_PITCH, tuningError, stepName,
    noteNameError, pitchOfName,
    rotateStep, harmonicTableAvailable, customLayoutOf, customLayoutError, layoutAsCustom, xtGeometry, scaleOf,
    edoOf, xtTuning, type LayoutId, type CustomLayout, type KeyVec, type StepVec,
  } from "../lib/tuning";
  import { generateColorAt } from "../lib/colorMaps";
  import { scalaMap } from "../lib/scala";
  import { ledColor } from "../lib/ledColor";
  import { ICON_SHIFT } from "../lib/tilingIcon";
  import { axialToPixel, hexPoints } from "../lib/layout";
  import { activeColors, activePitch, updatePitchGenerator } from "../lib/presets.svelte";
  import TilingIcon from "./TilingIcon.svelte";

  const pitchGen = $derived(activePitch().generator);

  // What the anchor key sounds, and its frequency.
  const anchorActual = $derived.by(() => {
    if (tuningError(pitchGen.tuning)) return null;
    const [x, y] = pitchGen.anchorKey;
    const cents = keyCents(pitchGen, x, y);
    return cents === null ? null : { name: keyName(pitchGen, x, y), hz: hzOfMidiCents(cents) };
  });
  // D4's pitch, named in this scale: the default anchor.
  const homeNote = $derived(nameOf(pitchGen.tuning, D4_PITCH, "D4"));

  // The anchor is stored as a pitch and typed as a name. The box holds what is
  // being typed; a name that isn't a note of the scale is reported and changes
  // nothing. When the stored note's name changes from elsewhere (a preset, the
  // naming depth, Re-centre), the box follows it.
  const anchorName = $derived(nameOf(pitchGen.tuning, pitchGen.anchorPitch, ""));
  let anchorDraft = $state("");
  let anchorError = $state<string | null>(null);
  let lastAnchorName = $state<string | null>(null);
  $effect(() => {
    if (anchorName !== lastAnchorName) {
      lastAnchorName = anchorName;
      anchorDraft = anchorName;
      anchorError = null;
    }
  });
  function commitAnchor(raw: string) {
    const name = raw.trim() || homeNote;
    const u = pitchOfName(pitchGen.tuning, name);
    anchorDraft = name;
    anchorError = u ? null : noteNameError(pitchGen.tuning, name);
    if (u) updatePitchGenerator({ anchorPitch: { p: u.p, g: u.g } });
  }

  function nudgeAnchorKey(axis: 0 | 1, delta: number) {
    const key: [number, number] = [pitchGen.anchorKey[0], pitchGen.anchorKey[1]];
    key[axis] += delta;
    updatePitchGenerator({ anchorKey: key });
  }

  const colorGen = $derived(activeColors().generator);

  // The three directions through a hexagon's edges, each drawn as a key with an
  // arrow leaving it — tilted as the board is tilted — beside the interval that
  // step makes under the selected layout.
  const HEX_R = 7;
  const HEX_POINTS = hexPoints(0, 0, HEX_R);
  /** A key with an arrow leaving it toward the neighbour at grid offset (dx, dy). */
  function arrow(dx: number, dy: number) {
    const [px, py] = axialToPixel(dx, dy);
    const len = Math.hypot(px, py);
    const ux = px / len, uy = py / len;
    const tip = 14.5, back = 10.5, half = 3; // arrow length and head, in icon units
    return {
      line: `M0 0L${(ux * back).toFixed(2)} ${(uy * back).toFixed(2)}`,
      head: [
        [ux * tip, uy * tip],
        [ux * back - uy * half, uy * back + ux * half],
        [ux * back + uy * half, uy * back - ux * half],
      ].map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(" "),
    };
  }

  // The icons follow the layout's three intervals, not three fixed directions:
  // turn the mapping and each arrow turns with it, still beside the same name.
  const BASE_DIRECTIONS = [[1, 0], [0, 1], [1, -1]] as const;
  const rotation = $derived(pitchGen.rotation ?? 0);
  const steps = $derived(
    BASE_DIRECTIONS.map(([bx, by]) => {
      const [dx, dy] = rotateStep(bx, by, rotation);
      return { ...arrow(dx, dy), dx, dy, name: stepName(pitchGen, dx, dy) };
    }),
  );

  function rotate(turns: number) {
    updatePitchGenerator({ rotation: (((rotation + turns) % 6) + 6) % 6 });
  }

  const htAvailable = $derived(harmonicTableAvailable(pitchGen.tuning));

  function choose(layout: LayoutId) {
    if (layout === pitchGen.layout) return;
    if (layout !== "custom") {
      updatePitchGenerator({ layout });
      return;
    }
    // Custom keeps the vectors it was last given; the first time, it starts
    // from the layout on the keys now, so choosing it changes nothing audible.
    const customLayout = pitchGen.customLayout ?? layoutAsCustom(pitchGen) ?? customLayoutOf(pitchGen);
    updatePitchGenerator({ layout, customLayout });
  }

  // Custom: two key vectors, and the step vector of the scale each one plays.
  const custom = $derived(customLayoutOf(pitchGen));
  const customError = $derived(pitchGen.layout === "custom" ? customLayoutError(custom) : null);
  const scale = $derived(scaleOf(pitchGen.tuning));

  function setKey(i: 0 | 1, field: keyof KeyVec, raw: string) {
    const v = Number(raw);
    if (!Number.isFinite(v)) return;
    const keys: [KeyVec, KeyVec] = [{ ...custom.keys[0] }, { ...custom.keys[1] }];
    keys[i][field] = Math.trunc(v);
    updatePitchGenerator({ customLayout: { ...custom, keys } });
  }

  function setStep(i: 0 | 1, field: keyof StepVec, raw: string) {
    const v = Number(raw);
    if (!Number.isFinite(v)) return;
    const steps: [StepVec, StepVec] = [{ ...custom.steps[0] }, { ...custom.steps[1] }];
    steps[i][field] = Math.trunc(v);
    updatePitchGenerator({ customLayout: { ...custom, steps } });
  }

  /** A step vector's width in the scale played, for beside the inputs. */
  function widthOf(v: StepVec): string {
    const t = xtTuning(pitchGen.tuning);
    if (!t || !scale || !Number.isInteger(v.large) || !Number.isInteger(v.small)) return "—";
    const [x, y] = scale.sigma >= 0 ? [v.large, v.small] : [v.small, v.large];
    return `${(x * scale.stepX.cents(t) + y * scale.stepY.cents(t)).toFixed(1)}¢`;
  }

  // What the custom keys play, as a whole: a finer lattice than the tuning's
  // where the key vectors span more than one key, a single line where the two
  // step vectors are in line.
  const customNotes = $derived.by(() => {
    if (pitchGen.layout !== "custom" || customError) return [];
    const geo = xtGeometry(pitchGen);
    if (!geo) return [];
    const out: string[] = [];
    const [v1, v2] = custom.steps;
    if (v1.large * v2.small - v1.small * v2.large === 0) {
      out.push("The two step vectors are in line, so the keys play one line of the scale's pitches.");
    }
    const den = geo.layout.den;
    if (den > 1) {
      const edo = edoOf(pitchGen.tuning);
      const played = scalaMap(pitchGen)?.edo ?? null;
      out.push(`The keys play pitches between the scale's: ${den} to every one${
        edo !== null && played !== null ? `, so ${edo}-EDO plays as ${played}-EDO` : ""}.`);
    }
    return out;
  });

  /** How the live colour generator would fill an icon key under a layout. */
  function fillFor(layout: LayoutId): (x: number, y: number) => string {
    const asLayout = { ...pitchGen, layout };
    const [dx, dy] = ICON_SHIFT[layout] ?? [0, 0];
    return (x, y) => {
      const c = ledColor(generateColorAt(colorGen, asLayout, x + dx, y + dy));
      return c.off ? "var(--panel-2)" : c.flat;
    };
  }
</script>

<section
  class="mb-3.5 rounded-lg border p-4"
  style="background: var(--panel); border-color: var(--line); box-shadow: var(--shadow)"
>
  <h2 class="m-0 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em]" style="color: var(--text-dim)">
    Layout
  </h2>
  <p class="m-0 mb-3 text-xs" style="color: var(--text-dim)">
    Choose how notes are mapped onto the keyboard.
  </p>

  <div class="grid grid-cols-2 gap-2.5 min-[720px]:grid-cols-4" role="radiogroup" aria-label="Layout">
    {#each Object.values(LAYOUTS) as l}
      {@const selected = pitchGen.layout === l.id}
      {@const unavailable = l.id === "harmonic-table" && !htAvailable}
      <button
        class="option"
        class:selected
        role="radio"
        aria-checked={selected}
        disabled={unavailable && !selected}
        title={unavailable ? "The Harmonic Table needs a 2/1 period and a generator from 4\\7 up to 3\\5 of it (685.7¢ to 720¢)." : undefined}
        onclick={() => choose(l.id)}
      >
        <span class="icon"><TilingIcon fill={fillFor(l.id)} /></span>
        <span class="name">{l.name}</span>
      </button>
    {/each}
  </div>

  {#if pitchGen.layout === "harmonic-table" && !htAvailable}
    <p class="note" style="border-color: var(--warn); color: var(--warn)">
      The Harmonic Table is a pattern of major thirds and fifths, which this tuning doesn't have: it
      needs a 2/1 period and a generator from 4\7 up to 3\5 of it. The keys still play its pattern of
      periods and generators.
    </p>
  {/if}

  {#if pitchGen.layout === "custom"}
    <p class="m-0 mt-3 text-xs" style="color: var(--text-dim)">
      Two key vectors, and what each plays in the scale's steps. Keys count east (1, 0) and down-right
      (0, 1), so up-right is (1, −1); the keys must not be in line.
    </p>
    <div class="mt-2 flex flex-wrap items-end gap-x-8 gap-y-3" role="group" aria-label="Custom layout vectors">
      {#each [0, 1] as const as i}
        <div class="field">
          Vector {i + 1}: key (x, y) plays (L, s)
          <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
            {#each ["x", "y"] as const as field}
              <input
                class="btn mono"
                style="width: 56px"
                type="number"
                step="1"
                min={-CUSTOM_LIMIT}
                max={CUSTOM_LIMIT}
                value={custom.keys[i][field]}
                aria-label="Key vector {i + 1}: {field}"
                onchange={(e) => setKey(i, field, e.currentTarget.value)}
              />
            {/each}
            <span style="color: var(--text-dim)" aria-hidden="true">→</span>
            {#each ["large", "small"] as const as field}
              <input
                class="btn mono"
                style="width: 56px"
                type="number"
                step="1"
                min={-CUSTOM_LIMIT}
                max={CUSTOM_LIMIT}
                value={custom.steps[i][field]}
                aria-label="Step vector {i + 1}: {field} steps"
                title={field === "large" ? "Large steps" : "Small steps"}
                onchange={(e) => setStep(i, field, e.currentTarget.value)}
              />
            {/each}
            <span class="mono text-xs" style="color: var(--text-dim)">{widthOf(custom.steps[i])}</span>
          </div>
        </div>
      {/each}
    </div>
    {#each customNotes as n}
      <p class="note">{n}</p>
    {/each}
    {#if customError}
      <p class="note" style="border-color: var(--crit); color: var(--crit)">{customError}</p>
    {/if}
  {/if}

  <div class="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2">
    <ul class="steps" aria-label="Interval in each direction">
      {#each steps as s}
        <li title="Grid direction ({s.dx}, {s.dy})">
          <svg viewBox="-16 -16 32 32" width="38" height="38" aria-hidden="true">
            <polygon points={HEX_POINTS} fill="var(--panel-2)" stroke="var(--text-dim)" stroke-width="1.2" />
            <path d={s.line} stroke="var(--accent)" stroke-width="1.8" stroke-linecap="round" fill="none" />
            <polygon points={s.head} fill="var(--accent)" />
          </svg>
          {s.name}
        </li>
      {/each}
    </ul>
    <div class="flex-1"></div>
    <div class="flex items-center gap-1.5" role="group" aria-label="Rotate the layout">
      <span class="text-[10px] uppercase tracking-widest" style="color: var(--text-dim)">Rotate</span>
      <button class="btn turn" aria-label="Rotate 60° anticlockwise" title="Rotate 60° anticlockwise" onclick={() => rotate(-1)}>
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"
             stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3.2 8a4.8 4.8 0 1 0 1.5-3.5M3 2.5v2.4h2.4" />
        </svg>
      </button>
      <span class="mono w-12 text-center text-sm" style="color: var(--text)" aria-live="polite">{rotation * 60}°</span>
      <button class="btn turn" aria-label="Rotate 60° clockwise" title="Rotate 60° clockwise" onclick={() => rotate(1)}>
        <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor"
             stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12.8 8a4.8 4.8 0 1 1-1.5-3.5M13 2.5v2.4h-2.4" />
        </svg>
      </button>
    </div>
  </div>

  <!-- Where the layout sits on the keys: one note pinned to one key, and every
       other key follows from the layout. -->
  <div class="mt-4 flex flex-wrap items-end gap-x-6 gap-y-3">
    <label class="field">
      Anchor note
      <input
        class="btn mono text-sm normal-case tracking-normal"
        style="width: 72px"
        bind:value={anchorDraft}
        style:border-color={anchorError ? "var(--crit)" : undefined}
        onchange={(e) => commitAnchor(e.currentTarget.value)}
        aria-label="Anchor note, named in the scale"
        title={anchorError ?? "A note of the scale: D4, F#3, Bb5 in the diatonic; A4, C#3 … in any other"}
      />
    </label>

    <div class="field">
      on key
      <div class="flex items-center gap-1">
        {#each [0, 1] as axis}
          <span class="mono ml-1 text-xs normal-case" style="color: var(--text-dim)">{axis === 0 ? "x" : "y"}</span>
          <button class="btn px-2 py-1" aria-label="decrease {axis === 0 ? 'x' : 'y'}" onclick={() => nudgeAnchorKey(axis as 0 | 1, -1)}>−</button>
          <span class="mono w-6 text-center text-sm" style="color: var(--text)">{pitchGen.anchorKey[axis]}</span>
          <button class="btn px-2 py-1" aria-label="increase {axis === 0 ? 'x' : 'y'}" onclick={() => nudgeAnchorKey(axis as 0 | 1, 1)}>+</button>
        {/each}
      </div>
    </div>

    <div class="field">
      Sounds
      <span class="mono text-base normal-case tracking-normal" style="color: var(--accent)">
        {anchorActual ? `${anchorActual.name} · ${anchorActual.hz.toFixed(2)} Hz` : "—"}
      </span>
    </div>

    <button
      class="btn text-sm"
      onclick={() => { anchorError = null; updatePitchGenerator({ anchorKey: [CENTRE_KEY[0], CENTRE_KEY[1]], anchorPitch: D4_PITCH }); }}
    >Re-centre on {homeNote}</button>
  </div>
  {#if anchorError}
    <p class="note" style="border-color: var(--crit); color: var(--crit)">
      {anchorError} The anchor is still {anchorName}.
    </p>
  {/if}
</section>

<style>
  .btn {
    font: inherit;
    color: var(--text);
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 6px;
    padding: 6px 12px;
    cursor: pointer;
  }
  .btn:hover:not(:disabled) { border-color: var(--accent-dim); }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 10px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--text-dim);
  }
  .turn {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 6px 8px;
  }
  .steps {
    display: flex;
    flex-wrap: wrap;
    gap: 6px 22px;
    margin: 0;
    padding: 0;
    list-style: none;
    font-size: 13px;
    color: var(--text);
  }
  .steps li {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .option {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    font: inherit;
    color: var(--text-dim);
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 10px 10px 8px;
    cursor: pointer;
  }
  .option:hover:not(:disabled) {
    border-color: var(--accent-dim);
  }
  .option.selected {
    border-color: var(--accent);
    color: var(--text);
  }
  .note {
    margin: 12px 0 0;
    border-left: 3px solid;
    border-radius: 6px;
    padding: 8px 12px;
    font-size: 12px;
    background: var(--panel-2);
  }
  .option:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .icon {
    display: block;
    width: 100%;
    height: 84px;
  }
  .name {
    font-size: 13px;
    font-weight: 600;
  }
</style>
