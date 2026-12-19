<script lang="ts">
  // The scale playing, drawn as the period cut into its steps, each as wide as
  // it sounds, from the reference at the left edge up: the chain of the
  // generator as given (`scaleSteps`).
  //
  // The steps take the MOS tree's colours, and move between them with the
  // generator. A scale xLys has a soft child, (x+y)L xs, and a hard child,
  // xL (x+y)s, which has the tree's colour for xLys itself. Where L = s both
  // steps are the soft child's colour; as the generator crosses the box, the
  // large step turns evenly into the hard child's colour and the small step
  // into that colour's complement (its hue turned half round), so the two
  // part as the small step collapses. An equal-stepped scale of N notes is
  // the colour of NL, the soft child it is the limit of from either side.

  import { onMount } from "svelte";
  import { hardness, mosBoxes, scaleSteps } from "../lib/mosTree";
  import { boxFill, boxText, hardnessFill, hueOfLarge, isLightTheme, onThemeChange } from "../lib/mosColours";

  interface Props {
    /** The period, in cents. */
    period: number;
    /** The generator, in cents. */
    generator: number;
    /** Notes in the scale: the MOS at the depth heard. */
    notes: number;
    /** The depth heard. */
    depth: number;
    /**
     * How many periods the bar spans: the period's steps drawn again in each,
     * to line up with a ruler of the whole octave cut into equal periods.
     */
    repeat?: number;
    /** Margins to line the bar up with the ruler underneath, in px. */
    left?: number;
    right?: number;
  }
  let { period, generator, notes, depth, repeat = 1, left = 0, right = 0 }: Props = $props();

  let light = $state(false);
  onMount(() => {
    light = isLightTheme();
    return onThemeChange(() => (light = isLightTheme()));
  });

  const steps = $derived(scaleSteps(period, generator, notes));
  const largeStep = $derived(steps.find((s) => s.large)?.cents ?? null);
  const smallStep = $derived(steps.find((s) => !s.large)?.cents ?? null);

  // The box of the tree the scale is in, at the depth heard.
  const box = $derived.by(() => {
    if (largeStep === null || depth < 1) return null;
    const f = generator / period;
    const held = mosBoxes(depth, f, f).filter((b) => b.depth === depth && b.lo <= f && f <= b.hi);
    return held.find((b) => b.large + b.small === notes) ?? null;
  });

  const colours = $derived.by(() => {
    if (!box) {
      const c = boxFill(hueOfLarge(notes), light);
      return { large: c, small: c };
    }
    const soft = boxFill(hueOfLarge(box.large + box.small), light);
    const opposite = boxFill((hueOfLarge(box.large) + 180) % 360, light);
    const t = hardness(box, generator / period);
    // Round the hue circle, so the colours on the way stay as vivid as the
    // ends. The large step is the colour the selected box in the tree takes.
    return {
      large: hardnessFill(box.large, box.small, t, light),
      small: `color-mix(in oklch, ${opposite} ${(t * 100).toFixed(2)}%, ${soft})`,
    };
  });

  // Labels only where there is room: a step under about 2.2% of the period is
  // left blank (at 500px, 11px).
  const labelled = (s: { cents: number }) => s.cents / (period * repeat) > 0.022;
  const shown = $derived(repeat > 1 ? Array.from({ length: repeat }, () => steps).flat() : steps);
</script>

<div style="padding-left: {left}px; padding-right: {right}px">
  <div
    class="bar"
    role="img"
    aria-label="{notes}-note scale, steps {steps.map((s) => (s.large ? 'L' : 's')).join('')}"
  >
    {#each shown as s, i (i)}
      <div
        class="step"
        style="flex: {s.cents} 0 0; background: {s.large ? colours.large : colours.small}; color: {boxText(light)}"
        title="{s.large ? 'Large' : 'Small'} step: {s.cents.toFixed(2)}¢"
      >
        {#if labelled(s)}<span>{largeStep === null ? "" : s.large ? "L" : "s"}</span>{/if}
      </div>
    {/each}
  </div>
</div>
<p class="m-0 mt-1 mono text-xs" style="color: var(--text-dim); padding-left: {left}px">
  {#if largeStep !== null && smallStep !== null}
    L {largeStep.toFixed(1)}¢ · s {smallStep.toFixed(1)}¢ · L:s {(largeStep / smallStep).toFixed(3)}
  {:else if steps.length > 1}
    {notes} equal steps of {(period / notes).toFixed(1)}¢
  {:else}
    One note: the period
  {/if}
</p>

<style>
  .bar {
    display: flex;
    height: 26px;
    border: 1px solid var(--line);
    border-radius: 4px;
    overflow: hidden;
    background: var(--panel-2);
  }
  .step {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    border-right: 1px solid var(--panel);
    font: 600 11px "IBM Plex Mono", ui-monospace, monospace;
  }
  .step:last-child {
    border-right: none;
  }
  .step span {
    overflow: hidden;
    white-space: nowrap;
  }
</style>
