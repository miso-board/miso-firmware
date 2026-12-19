<script lang="ts">
  // The tuning: a period, a generator, how deep a scale to hear it through,
  // and where concert pitch sits.
  //
  // Three tabs set it, over the one tuning the preset holds. Quick start is
  // where to start: a few equal divisions of the octave, each its diatonic
  // with sharps and flats, a button apiece. EDO starts from any equal division
  // of the octave: the generator is one of its steps, picked on a ruler of
  // them, and the tree under it holds only the scales its own steps make;
  // where the EDO divides evenly, the octave can be cut into equal periods
  // too, each a tree of its own drawn again across the octave. MOS
  // is everything else: the period, the generator on the ruler or in cents,
  // the whole tree of scales under it. None is a mode: all show and write the
  // same tuning, so a fifth dragged onto 31-EDO's in MOS lights the 31 button
  // in Quick start. A tab's ruler and tree are only built while it is open,
  // and cost nothing otherwise. Concert pitch is under all three.
  //
  // The layout is chosen separately (LayoutPicker), below this — a tuning comes
  // first, because a layout only says which interval each direction is, and the
  // tuning is what makes those intervals a size.

  import {
    PERIODS, DEFAULT_REFERENCE, OCTAVE,
    REFERENCE_HZ_MIN, REFERENCE_HZ_MAX,
    edoOfTuning, effectiveDepth, deepestDepth, generatorCents, isOctave,
    periodCents, periodName, pitchMapError, referenceOf, referenceError, referenceOffsetCents,
    samePeriod, scaleOf, scaleSignature, tuningError, customLayoutError, customLayoutOf,
    nameOf, C4_PITCH, A4_PITCH, noteNameError, pitchOfName, type PG, namesDepth, namesScaleOf, withNamesDepth,
    xtTuning, EDO_LIMIT, type Period, type Tuning,
  } from "../lib/tuning";
  import { untrack } from "svelte";
  import { edoDepth, edoSupport, gcd, type MosBox } from "../lib/mosTree";
  import {
    activePreset, updatePitchGenerator,
  } from "../lib/presets.svelte";
  import GeneratorRuler from "./GeneratorRuler.svelte";
  import ScaleBar from "./ScaleBar.svelte";

  // The tunings worth a button of their own, from the narrowest fifth to the
  // widest.
  const FEATURED_EDOS = [7, 26, 19, 31, 12, 53, 41, 17, 22] as const;
  const fifthSteps = (edo: number) => Math.round(Math.log2(1.5) * edo);
  const edoFifth = (edo: number) => (fifthSteps(edo) * 1200) / edo;
  // Depths of MOS scales shown under the ruler: 10 for now, scales of up to 144 notes.
  const MOS_DEPTHS = 10;

  const gen = $derived(activePreset().pitch.generator);
  const tuning = $derived(gen.tuning);
  const octave = $derived(isOctave(tuning.period));
  const period = $derived(periodCents(tuning.period));
  const generator = $derived(generatorCents(tuning));
  // A custom layout's own trouble is the Layout panel's to say.
  const error = $derived(
    tuningError(tuning) ??
      (gen.layout === "custom" && customLayoutError(customLayoutOf(gen)) ? null : pitchMapError(gen)),
  );
  const scale = $derived(scaleOf(tuning));
  const depth = $derived(effectiveDepth(tuning));
  const deepest = $derived(deepestDepth(tuning));
  const names = $derived(namesDepth(tuning));
  const namesScale = $derived(namesScaleOf(tuning));

  /**
   * The EDO this generator is the best fifth of, if it is one. Asked of the
   * generator rather than of how it was set, so the ruler and the cents box
   * light the buttons too.
   */
  const matchedEdo = $derived.by<number | null>(() => {
    if (!octave) return null;
    const e = edoOfTuning(tuning);
    return e !== null && e.steps === fifthSteps(e.edo) ? e.edo : null;
  });
  const onAButton = $derived(matchedEdo !== null && (FEATURED_EDOS as readonly number[]).includes(matchedEdo));

  // Which tab is open, remembered on this computer. Quick start until another is chosen.
  const TAB_KEY = "miso-tuning-tab-v2";
  type TuningTab = "quick" | "edo" | "mos";
  let tab = $state<TuningTab>(
    (() => {
      try {
        const t = localStorage.getItem(TAB_KEY);
        return t === "edo" || t === "mos" ? t : "quick";
      } catch {
        return "quick";
      }
    })(),
  );
  function openTab(t: TuningTab) {
    tab = t;
    try {
      localStorage.setItem(TAB_KEY, t);
    } catch {
      // Not remembered: private browsing, or storage full. It still opens.
    }
  }
  const TABS: [TuningTab, string, string][] = [
    ["quick", "Quick start", "A few equal divisions of the octave, each its familiar diatonic"],
    ["edo", "EDO", "Any equal division of the octave, and the scales its steps make"],
    ["mos", "MOS", "Any period and generator, and the tree of scales they make"],
  ];

  let centsDraft = $state("");
  // Re-seed the draft whenever the stored tuning changes from elsewhere (a
  // button, the ruler, a preset switch), but leave it alone while being typed.
  let lastSeeded = $state("");
  $effect(() => {
    const v = generator.toFixed(3);
    if (v !== lastSeeded) {
      lastSeeded = v;
      centsDraft = v;
    }
  });

  /**
   * A scale's signature across `periods` periods: 2L 2s for 1L 1s in each half
   * of the octave, as the EDO tab's tree says it.
   */
  function signatureAcross(mos: NonNullable<typeof scale>, periods: number): string {
    if (periods === 1) return scaleSignature(mos);
    const s = mos.signature;
    return s ? `${s.large * periods}L ${s.small * periods}s` : `${mos.notes * periods} notes, equal`;
  }

  function setTuning(t: Partial<Tuning>) {
    updatePitchGenerator({ tuning: { ...tuning, ...t } });
  }

  /** An EDO of the octave, its best fifth as the generator; the depth stays. */
  function setEdo(edo: number) {
    setTuning({ period: OCTAVE, generator: { kind: "edo", steps: fifthSteps(edo), edo } });
  }

  /**
   * A generator of exactly `steps` of `edo` equal divisions of the period, as
   * an EDO marker gives; and the depth, where a box in the tree was picked.
   */
  function setEdoGenerator(steps: number, edo: number, d?: number) {
    aim = (steps / edo) * period;
    setTuning({ generator: { kind: "edo", steps, edo }, ...(d === undefined ? {} : { depth: d }) });
  }

  // --- the EDO tab ---

  // The tuning's EDO of the octave, as it was given (14\24 stays 24 here),
  // and the equal periods the octave is cut into: a generator of k steps of
  // a period of m, the period 1\D of the octave, is k steps of D·m-EDO. The
  // generator is a step of the first period, so k is under m.
  const tuningEdo = $derived.by(() => {
    const g = tuning.generator, p = tuning.period;
    const periods = isOctave(p) ? 1 : p.kind === "division" ? p.parts : 0;
    if (g.kind !== "edo" || periods === 0) return null;
    return { edo: g.edo * periods, steps: g.steps, periods, perPeriod: g.edo };
  });
  // Rows of the tree: as deep as the period's own scales go, up to the MOS tab's ten.
  const edoRows = $derived(tuningEdo ? Math.max(1, edoDepth(tuningEdo.perPeriod, MOS_DEPTHS)) : 0);
  // Where the generator does not reach every step of its period: it shares a factor with its steps.
  const edoFactor = $derived(tuningEdo ? gcd(tuningEdo.steps, tuningEdo.perPeriod) : 1);

  // The most equal periods the octave is cut into, and the fewest steps one
  // may have: a period of two steps or one has no scales worth a tree.
  const MAX_PERIODS = 10;
  const MIN_PERIOD_STEPS = 3;
  /** The ways to cut n-EDO's octave into equal periods: the octave itself first, then 2, 3, … periods. */
  function periodChoices(n: number): number[] {
    const out = [1];
    for (let d = 2; d <= MAX_PERIODS; d++) if (n % d === 0 && n / d >= MIN_PERIOD_STEPS) out.push(d);
    return out;
  }
  const periodOptions = $derived(tuningEdo ? periodChoices(tuningEdo.edo) : [1]);
  // The periods last chosen, kept through EDOs that cannot be cut so (13
  // between 12 and 14 has only the octave) and taken up again by the next
  // that can.
  let wantPeriods = $state(1);
  $effect(() => {
    const d = tuningEdo?.periods ?? 1;
    if (d > 1) untrack(() => (wantPeriods = d));
  });
  const periodOf = (d: number): Period => (d === 1 ? OCTAVE : { kind: "division", parts: d });
  const mod = (a: number, b: number) => ((a % b) + b) % b;

  /**
   * The generator to aim at, in cents: the one last picked by hand while it
   * still stands (a scale is selected, or the generator is still a step of
   * the EDO nearest it, a whole number of periods aside), else the generator.
   */
  function aimed(): number {
    if (aim === null) return generator;
    if (edoSelection) return aim;
    const half = tuningEdo ? 1200 / (2 * tuningEdo.edo) : 0;
    const r = mod(aim - generator, period);
    return Math.min(r, period - r) <= half + 1e-6 ? aim : generator;
  }

  /**
   * The octave cut into `d` equal periods of the same EDO, the generator the
   * step of one nearest the aim, taken within the period: 12's 7\12 is 1\12
   * of a 600¢ period, and 7\12 again back on the octave. The aim stays as
   * it was, so cycling through the periods comes back to where it began.
   */
  function setPeriods(d: number) {
    if (!tuningEdo) return;
    wantPeriods = d;
    // The generator as it is becomes the aim, if no other stands, so the
    // octave's 7\12 is still the aim three periods on.
    aim = aimed();
    const n = tuningEdo.edo, m = n / d, p = 1200 / d;
    const k = Math.min(m - 1, Math.max(1, Math.round((mod(aim, p) / p) * m)));
    setTuning({ period: periodOf(d), generator: { kind: "edo", steps: k, edo: m } });
  }

  function cyclePeriods(dir: -1 | 1) {
    if (!tuningEdo) return;
    const i = periodOptions.indexOf(tuningEdo.periods);
    const len = periodOptions.length;
    setPeriods(periodOptions[i < 0 ? 0 : (i + dir + len) % len]);
  }

  // The scale selected in the EDO tab's tree, kept through EDOs without it.
  let edoSelection = $state<MosBox | null>(null);
  // The generator, in cents, last picked by hand. Stepping through EDOs aims
  // at this rather than at the last EDO's step, so the generator does not
  // drift from EDO to EDO as each rounds the one before.
  let aim: number | null = null;

  let edoDraft = $state("");
  let lastEdo: number | null | undefined = undefined;
  $effect(() => {
    const n = tuningEdo?.edo ?? null;
    if (n !== lastEdo) {
      lastEdo = n;
      edoDraft = String(n ?? 12);
    }
  });
  let stepDraft = $state("");
  $effect(() => {
    stepDraft = tuningEdo ? String(tuningEdo.steps) : "";
  });

  /**
   * An EDO of the octave, the generator one of its steps, cut into the
   * periods last chosen where it can be (else the octave is the period):
   *
   * - with a scale selected in the tree, the step nearest the aimed-for
   *   generator inside that scale's box, at its depth, where the EDO has one
   *   (5L 2s keeps 5L 2s from 12 to 31); where it has none, the step nearest
   *   the aim, and the selection is kept for the next EDO that has it;
   * - otherwise the nearest step that keeps the scale played, where one does
   *   (31's 18\31 from 12's 7\12), else the nearest of any, on the same side
   *   of half the period as it was, so a fourth stays a fourth.
   */
  function chooseEdo(raw: string) {
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 2 || n > EDO_LIMIT) {
      edoDraft = String(tuningEdo?.edo ?? 12);
      return;
    }
    if (tuningEdo?.edo === n) return;
    const d = periodChoices(n).includes(wantPeriods) ? wantPeriods : 1;
    const m = n / d, p = 1200 / d;
    // The same period as now: the selected scale, and the scale played, still mean what they did.
    const samePer = Math.abs(period - p) < 1e-6;
    const box = samePer ? edoSelection : null;
    const target = mod(aimed(), p);
    const nearest = Math.min(m - 1, Math.max(1, Math.round((target / p) * m)));
    if (box) {
      const r = edoSupport(box, m);
      const k = r ? Math.min(r.max, Math.max(r.min, nearest)) : nearest;
      setTuning({ period: periodOf(d), generator: { kind: "edo", steps: k, edo: m }, ...(r ? { depth: box.depth } : {}) });
      return;
    }
    let k: number | null = null;
    const xt = samePer ? xtTuning({ ...tuning, period: periodOf(d), generator: { kind: "cents", cents: target } }) : null;
    if (xt && target > 0) {
      const near = (scale && xt.nearestInEdo(m, "mos", scale)) ?? xt.nearestInEdo(m);
      if (near) k = target < p / 2 ? m - near.steps : near.steps;
    }
    k ??= nearest;
    k = Math.min(m - 1, Math.max(1, k));
    setTuning({ period: periodOf(d), generator: { kind: "edo", steps: k, edo: m } });
  }

  /**
   * One division more or fewer; with the octave cut into periods, as many as
   * there are periods, to the next EDO cut the same way (12, 14, 16 for two),
   * so a scale selected in the tree is kept from one to the next.
   */
  const edoStride = $derived(tuningEdo?.periods ?? 1);
  function stepEdo(dir: -1 | 1) {
    const n = (tuningEdo?.edo ?? (Number(edoDraft) || 12)) + dir * edoStride;
    edoDraft = String(n);
    chooseEdo(edoDraft);
  }

  function commitStep(raw: string) {
    const k = Math.round(Number(raw));
    if (!tuningEdo || !Number.isFinite(k) || k < 1 || k >= tuningEdo.perPeriod) {
      stepDraft = tuningEdo ? String(tuningEdo.steps) : "";
      return;
    }
    setEdoGenerator(k, tuningEdo.perPeriod);
  }

  /** A generator in cents, kept strictly inside the period. */
  function setGenerator(cents: number) {
    setTuning({ generator: centsGenerator(cents) });
  }

  function centsGenerator(cents: number) {
    const hi = Math.floor(period * 1000 - 1) / 1000;
    return { kind: "cents" as const, cents: Math.min(hi, Math.max(0.001, cents)) };
  }

  /** A box picked under the ruler: its generator where it was clicked, and its depth. */
  function selectScale(cents: number, d: number) {
    setTuning({ generator: centsGenerator(cents), depth: d });
  }

  /**
   * A new period, with the generator at the same fraction of it: an EDO
   * generator is steps of the period already, and one in cents is scaled.
   */
  function setPeriod(p: Period) {
    if (samePeriod(p, tuning.period)) return;
    const g = tuning.generator;
    const scaled = g.kind === "edo" ? g
      : { kind: "cents" as const, cents: Math.round(((g.cents * periodCents(p)) / period) * 1000) / 1000 };
    setTuning({ period: p, generator: scaled });
  }

  function commitCents(raw: string) {
    const v = Number(raw);
    if (Number.isFinite(v)) setGenerator(v);
    else centsDraft = generator.toFixed(3);
  }

  /** One step shallower or deeper than the scale heard, not the depth stored. */
  function stepDepth(dir: -1 | 1) {
    if (depth === null) return;
    setTuning({ depth: depth + dir });
  }

  /**
   * Name the notes by a scale one step shallower or deeper: the parent's
   * letters or a child's. Only the names change (and the colours counted in
   * them); the notes played do not.
   */
  function stepNames(dir: -1 | 1) {
    if (names === null) return;
    updatePitchGenerator({ tuning: withNamesDepth(tuning, names + dir) });
  }

  function autoNames() {
    const { nameDepth: _, ...rest } = tuning;
    updatePitchGenerator({ tuning: rest });
  }

  // --- concert pitch ---

  const reference = $derived(referenceOf(gen));
  const refError = $derived(referenceError(reference));
  // Notes are named in the scale, so the two usual concert pitches are said in
  // its names: C4 and A4 in the diatonic, whatever those pitches are called otherwise.
  const c4 = $derived(nameOf(tuning, C4_PITCH, "C4"));
  const a4 = $derived(nameOf(tuning, A4_PITCH, "A4"));
  const refOffset = $derived(tuningError(tuning) ? 0 : referenceOffsetCents(tuning, reference));

  let hzDraft = $state("");
  let lastHz = $state("");
  $effect(() => {
    const v = reference.hz.toFixed(2);
    if (v !== lastHz) {
      lastHz = v;
      hzDraft = v;
    }
  });

  function commitHz(raw: string) {
    const v = Number(raw);
    // Typing the two decimals already shown must not nudge the stored value.
    if (!Number.isFinite(v) || raw.trim() === reference.hz.toFixed(2)) {
      hzDraft = reference.hz.toFixed(2);
      return;
    }
    updatePitchGenerator({
      referenceHz: Math.min(REFERENCE_HZ_MAX, Math.max(REFERENCE_HZ_MIN, v)),
    });
  }

  function setReference(pitch: PG, hz: number) {
    noteError = null;
    updatePitchGenerator({ referencePitch: pitch, referenceHz: hz });
  }

  // The note is stored as a pitch and typed as a name, as the anchor is (see
  // LayoutPicker): a name the scale doesn't have is reported and changes nothing.
  const refName = $derived(nameOf(tuning, reference.pitch, ""));
  let noteDraft = $state("");
  let noteError = $state<string | null>(null);
  let lastRefName = $state<string | null>(null);
  $effect(() => {
    if (refName !== lastRefName) {
      lastRefName = refName;
      noteDraft = refName;
      noteError = null;
    }
  });
  function commitNote(raw: string) {
    const name = raw.trim() || c4;
    const u = pitchOfName(tuning, name);
    noteDraft = name;
    noteError = u ? null : noteNameError(tuning, name);
    if (u) updatePitchGenerator({ referencePitch: { p: u.p, g: u.g } });
  }
</script>

<section
  class="mb-3.5 rounded-lg border p-4"
  style="background: var(--panel); border-color: var(--line); box-shadow: var(--shadow)"
>
  <h2 class="m-0 mb-2 text-[11px] font-semibold uppercase tracking-[0.14em]" style="color: var(--text-dim)">
    Tuning
  </h2>

  <div class="tabs" role="tablist" aria-label="Ways to set the tuning">
    {#each TABS as [id, label, tip]}
      <button
        id="tuning-tab-{id}"
        class="tab"
        class:active={tab === id}
        role="tab"
        aria-selected={tab === id}
        aria-controls="tuning-panel-{id}"
        title={tip}
        onclick={() => openTab(id)}
      >{label}</button>
    {/each}
  </div>

  {#snippet depthField(periods: number)}
    <div class="field">
      Depth
      <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
        <button
          class="btn"
          aria-label="Shallower: a scale with fewer notes"
          disabled={depth === null || depth <= 0}
          onclick={() => stepDepth(-1)}
        >−</button>
        <span class="mono depth" aria-live="polite">
          {#if depth !== null && scale}
            {depth} · {signatureAcross(scale, periods)}
          {:else}
            —
          {/if}
        </span>
        <button
          class="btn"
          aria-label="Deeper: a scale with more notes"
          disabled={depth === null || deepest === null || depth >= deepest}
          onclick={() => stepDepth(1)}
        >+</button>
      </div>
    </div>
  {/snippet}

  {#snippet namesField(periods: number)}
    <div
      class="field"
      title="The scale whose letters name the notes. The diatonic, where the tuning has one, so a pentatonic or a 12-note scale is spelled C D E … with sharps and flats; otherwise the scale played. Step it to read the scale in its parent's or a child's letters. Only the names change: the colours still follow the scale played."
    >
      Names
      <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
        <button
          class="btn"
          aria-label="Name the notes by a scale with fewer notes"
          disabled={names === null || names <= 0}
          onclick={() => stepNames(-1)}
        >−</button>
        <span class="mono depth" aria-live="polite">
          {#if names !== null && namesScale}
            {names} · {signatureAcross(namesScale, periods)}
          {:else}
            —
          {/if}
        </span>
        <button
          class="btn"
          aria-label="Name the notes by a scale with more notes"
          disabled={names === null || deepest === null || names >= deepest}
          onclick={() => stepNames(1)}
        >+</button>
        {#if tuning.nameDepth !== undefined}
          <button class="btn" title="Name the notes as the diatonic where there is one, else as the scale played" onclick={autoNames}>Auto</button>
        {/if}
      </div>
    </div>
  {/snippet}

  {#if tab === "quick"}
  <div id="tuning-panel-quick" role="tabpanel" aria-labelledby="tuning-tab-quick">
  <p class="m-0 mb-3 text-xs" style="color: var(--text-dim)">
    Pick an equal division of the octave. Each plays the familiar notes, C D E F G A B with
    sharps and flats; 12 is the tuning most music is in, and the others shade every interval a
    little differently, some with notes between 12's. Under each is the size of its fifth.
  </p>

  <div class="edos" role="radiogroup" aria-label="Equal division of the octave">
    {#each FEATURED_EDOS as edo}
      {@const selected = matchedEdo === edo}
      <button
        class="edo"
        class:selected
        role="radio"
        aria-checked={selected}
        aria-label="{edo}-EDO"
        onclick={() => setEdo(edo)}
      >
        <span class="n">{edo}</span>
        <span class="unit">EDO</span>
        <span class="mono cents">{edoFifth(edo).toFixed(1)}¢</span>
      </button>
    {/each}
  </div>

  {#if !onAButton}
    <p class="note" style="border-color: var(--line); color: var(--text-dim)">
      This preset's tuning, {periodName(tuning.period)} with a {generator.toFixed(3)}¢
      generator{#if scale}, playing {scaleSignature(scale)}{/if}, is none of these.
      Pick one to switch to it, or see it in <button class="link" onclick={() => openTab("mos")}>MOS</button>.
    </p>
  {/if}
  </div>
  {:else if tab === "edo"}
  <div id="tuning-panel-edo" role="tabpanel" aria-labelledby="tuning-tab-edo">
  <p class="m-0 mb-3 text-xs" style="color: var(--text-dim)">
    Choose an equal division of the octave, then a scale in it: one of its steps as the generator,
    on the ruler, or a scale in the tree under it, which holds only the scales this EDO's own steps
    make. Depth chooses which of them you play.
  </p>

  <div class="mb-3 flex flex-wrap items-end gap-x-6 gap-y-3">
    <div class="field">
      EDO
      <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
        <button
          class="btn"
          aria-label={edoStride > 1 ? `${edoStride} fewer divisions, keeping ${edoStride} periods` : "One fewer division"}
          disabled={(tuningEdo?.edo ?? 3) - edoStride < (edoStride > 1 ? edoStride * MIN_PERIOD_STEPS : 2)}
          onclick={() => stepEdo(-1)}
        >−</button>
        <input
          class="btn mono"
          style="width: 72px"
          type="number"
          min="2"
          max={EDO_LIMIT}
          step="1"
          bind:value={edoDraft}
          onchange={() => chooseEdo(String(edoDraft))}
          aria-label="Equal divisions of the octave"
        />
        <button
          class="btn"
          aria-label={edoStride > 1 ? `${edoStride} more divisions, keeping ${edoStride} periods` : "One more division"}
          disabled={(tuningEdo?.edo ?? 0) + edoStride > EDO_LIMIT}
          onclick={() => stepEdo(1)}
        >+</button>
      </div>
    </div>

    {#if tuningEdo}
      <div class="field">
        Generator
        <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
          <input
            class="btn mono"
            style="width: 72px"
            type="number"
            min="1"
            max={tuningEdo.perPeriod - 1}
            step="1"
            bind:value={stepDraft}
            onchange={() => commitStep(String(stepDraft))}
            aria-label="Generator in steps of the EDO"
          />
          <span class="mono gen-size" style="color: var(--text-dim)">\{tuningEdo.edo} · {generator.toFixed(3)}¢</span>
        </div>
      </div>
      {@const m = tuningEdo.perPeriod}
      {@const each = tuningEdo.periods > 1 ? " of each period" : ""}
      <div
        class="field"
        title={tuningEdo.periods === 1
          ? "The octave as one period, or cut into equal periods of the EDO's steps (up to 10, each at least 3 steps): the tree is then a period's, drawn again in each across the octave."
          : `The octave cut into ${tuningEdo.periods} periods of ${m} steps, ${period.toFixed(3)}¢ each: the generator is a step of one, and the tree is a period's, drawn again in each.`}
      >
        Periods
        <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
          <button class="btn" aria-label="Fewer periods" disabled={periodOptions.length < 2} onclick={() => cyclePeriods(-1)}>‹</button>
          <span class="mono periods" aria-live="polite">{tuningEdo.periods} × {m} steps</span>
          <button class="btn" aria-label="More periods" disabled={periodOptions.length < 2} onclick={() => cyclePeriods(1)}>›</button>
        </div>
      </div>
      <div
        class="field"
        title={edoFactor === 1
          ? `${tuningEdo.steps}\\${tuningEdo.edo}: stacked, the generator reaches all ${m} notes${each}.`
          : `${tuningEdo.steps}\\${tuningEdo.edo} shares a factor of ${edoFactor} with the ${m} steps${each}: stacked, it reaches ${m / edoFactor} of those ${m} notes, the same as ${tuningEdo.steps / edoFactor}\\${m / edoFactor} of the period. The keys play those; the other ${m - m / edoFactor} lie on ${edoFactor - 1} other chain${edoFactor > 2 ? "s" : ""} like it, a step along, and reaching them is still to come.`}
      >
        Coprime
        <span class="coprime mono text-sm normal-case tracking-normal" class:no={edoFactor > 1} aria-live="polite">
          <span class="dot" aria-hidden="true"></span>
          {edoFactor === 1 ? "yes" : `no · gcd ${edoFactor}`}
        </span>
      </div>
      {@render depthField(tuningEdo.periods)}
      {@render namesField(tuningEdo.periods)}
    {/if}
  </div>

  {#if tuningEdo}
    {#if scale}
      <div class="mt-3">
        <ScaleBar {period} {generator} notes={scale.notes} depth={depth ?? 0} repeat={tuningEdo.periods} left={26} right={10} />
      </div>
    {/if}
    <!-- A new tree for new periods: the old one's view and selection were of another period. -->
    {#key tuningEdo.periods}
      <div class="mt-3">
        <GeneratorRuler value={generator} max={1200} periods={tuningEdo.periods} depths={edoRows} {depth} edo={tuningEdo.edo}
          onchange={setGenerator} onedo={setEdoGenerator} onselection={(b) => (edoSelection = b)} />
      </div>
    {/key}
  {:else}
    <p class="note" style="border-color: var(--line); color: var(--text-dim)">
      This preset's tuning, {periodName(tuning.period)} with a {generator.toFixed(3)}¢ generator, is not
      a step of an equal division of the octave. Choose an EDO above to put it on that EDO's nearest step.
    </p>
  {/if}
  </div>
  {:else}
  <div id="tuning-panel-mos" role="tabpanel" aria-labelledby="tuning-tab-mos">
  <p class="m-0 mb-3 text-xs" style="color: var(--text-dim)">
    A tuning is a period and a generator: stack generators, fold them into the period, and you
    have a scale. Set the generator on the ruler or in cents, or pick a scale in the tree under it.
    Depth chooses which of the scales it makes you play.
  </p>

  <div class="mb-3 flex flex-wrap items-end gap-x-6 gap-y-3">
    <label class="field">
      Period
      <select
        class="btn mono text-sm normal-case tracking-normal"
        value={PERIODS.findIndex((p) => samePeriod(p, tuning.period))}
        onchange={(e) => setPeriod(PERIODS[+e.currentTarget.value])}
      >
        {#each PERIODS as p, i}
          <option value={i}>{periodName(p)} · {periodCents(p).toFixed(3)}¢</option>
        {/each}
      </select>
    </label>

    {@render depthField(1)}
    {@render namesField(1)}
  </div>

  {#if scale}
    <!-- Lined up with the ruler's period: its left margin holds the depth numbers. -->
    <div class="mt-3">
      <ScaleBar {period} {generator} notes={scale.notes} depth={depth ?? 0} left={26} right={10} />
    </div>
  {/if}

  <div class="mt-3">
    <GeneratorRuler value={generator} max={period} depths={MOS_DEPTHS} {depth}
      onchange={setGenerator} onedo={setEdoGenerator} onselect={selectScale} />
  </div>

  <div class="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
    <label class="field">
      Generator in cents
      <input
        class="btn mono text-sm normal-case tracking-normal"
        style="width: 112px"
        type="number"
        step="0.001"
        min="0.001"
        max={(Math.floor(period * 1000 - 1) / 1000).toFixed(3)}
        bind:value={centsDraft}
        onchange={() => commitCents(centsDraft)}
      />
    </label>
  </div>
  </div>
  {/if}

  <div class="mt-3 flex flex-wrap items-end gap-x-6 gap-y-3">
    <div class="field">
      Concert pitch
      <div class="flex items-center gap-1.5 text-sm normal-case tracking-normal">
        <input
          class="btn mono"
          style="width: 72px"
          bind:value={noteDraft}
          style:border-color={noteError ? "var(--crit)" : undefined}
          onchange={(e) => commitNote(e.currentTarget.value)}
          aria-label="Concert pitch note, named in the scale"
          title="A note of the scale: C4, A4, F#3 in the diatonic; A4, C#3 … in any other"
        />
        <span style="color: var(--text-dim)">=</span>
        <input
          class="btn mono"
          style="width: 104px"
          type="number"
          step="0.01"
          min={REFERENCE_HZ_MIN}
          max={REFERENCE_HZ_MAX}
          bind:value={hzDraft}
          onchange={() => commitHz(hzDraft)}
          aria-label="Concert pitch frequency in hertz"
        />
        <span style="color: var(--text-dim)">Hz</span>
      </div>
    </div>

    <div class="field">
      Set to
      <div class="flex items-center gap-1 text-xs normal-case tracking-normal">
        <button class="btn" onclick={() => setReference(C4_PITCH, DEFAULT_REFERENCE.hz)}
          title="Every C on its 12-TET pitch">
          {c4} = 261.63
        </button>
        <button class="btn" onclick={() => setReference(A4_PITCH, 440)}
          title={a4 === "A4" ? undefined : "The note a diatonic would call A4"}>{a4} = 440</button>
      </div>
    </div>
  </div>

  {#if error}
    <p class="note" style="border-color: var(--crit); color: var(--crit)">
      {error} The last usable tuning is still in effect.
    </p>
  {/if}

  {#if noteError}
    <p class="note" style="border-color: var(--crit); color: var(--crit)">
      {noteError} Concert pitch is still {refName}.
    </p>
  {/if}
  {#if refError}
    <p class="note" style="border-color: var(--crit); color: var(--crit)">
      {refError} Until it is fixed, {c4} = 261.63 Hz is used.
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
  .btn:disabled { opacity: 0.45; cursor: default; }

  .edos {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .edo {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1px;
    flex: 1 1 74px;
    min-width: 0;
    min-height: 76px;
    font: inherit;
    color: var(--text-dim);
    background: var(--panel-2);
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 8px 6px;
    cursor: pointer;
  }
  .edo:hover:not(:disabled) { border-color: var(--accent-dim); }
  .edo:disabled { opacity: 0.45; cursor: default; }
  /* Fixed widths, so a readout that changes moves nothing beside it. */
  .depth { width: 12em; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .gen-size { display: inline-block; width: 15ch; white-space: nowrap; }
  .periods { display: inline-block; width: 15ch; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .edo.selected { border-color: var(--accent); color: var(--text); }
  .edo .n { font-size: 24px; font-weight: 700; line-height: 1.1; color: var(--text); }
  .edo.selected .n { color: var(--accent); }
  .edo .unit { font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; }
  .edo .cents { font-size: 11px; margin-top: 3px; }

  .tabs {
    display: flex;
    gap: 2px;
    margin-bottom: 12px;
    border-bottom: 1px solid var(--line);
  }
  .tab {
    font: inherit;
    font-size: 13px;
    font-weight: 600;
    color: var(--text-dim);
    background: none;
    border: none;
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
    padding: 6px 12px;
    cursor: pointer;
  }
  .tab:hover { color: var(--text); }
  .tab.active { color: var(--text); border-bottom-color: var(--accent); }
  /* Always the same size, so a generator or EDO that changes it moves nothing. */
  .coprime {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    box-sizing: border-box;
    width: 9.5em;
    height: 34px;
    padding: 0 10px;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: var(--panel-2);
    color: var(--good);
    white-space: nowrap;
  }
  .coprime.no { color: var(--warn); }
  .coprime .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; flex: none; }
  .link {
    font: inherit;
    color: var(--accent);
    background: none;
    border: none;
    padding: 0;
    text-decoration: underline;
    cursor: pointer;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    font-size: 10px;
    letter-spacing: 0.1em;
    text-transform: uppercase;
    color: var(--text-dim);
  }
  .note {
    margin: 12px 0 0;
    border-left: 3px solid;
    border-radius: 6px;
    padding: 8px 12px;
    font-size: 12px;
    background: var(--panel-2);
  }
</style>
