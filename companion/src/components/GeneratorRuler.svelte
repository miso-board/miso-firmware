<script lang="ts">
  // A ruler for picking the generator by eye: click anywhere on it to put the
  // marker there, or hold and drag to sweep the tuning continuously. It spans
  // the whole period, 0 to `max`, neither end included: a generator of g and
  // one of the period less g give the same scale, so both halves are offered.
  //
  // Under it, the MOS scales of every depth to `depths`, one row a depth: each
  // a box over the generators that give it (src/lib/mosTree.ts), so the marker,
  // drawn down through every row, shows the scale at each depth at a glance.
  // A box says what it is as far as it has room: its steps ("5L 2s"), then its
  // name from the catalogue, then the generators it spans.
  //
  // The wheel (or a trackpad's scroll) zooms in and out about the pointer;
  // sideways scroll pans. Clicking a box sets the generator where it was
  // clicked, as on the ruler, and selects that scale: the view glides to frame
  // it, the other boxes fade back, and the rows move down to open a gap under
  // the ruler (for what will go there). Moving the generator out of the box
  // passes the selection to the next box at that depth. Clicking a box sets
  // the depth too, and a change of depth selects that depth's box (`depth`).
  // Escape lets it go; a click in the gap
  // lets it go and goes back to the whole period. The ruler is a second view of the same number as the
  // "generator in cents" box, not a second source of truth: it draws whatever
  // `value` it is given and reports changes through `onchange`.
  //
  // Given an `edo`, it is that EDO's ruler: a tick on each of its steps, every
  // pick snapped to the nearest (reported through `onedo`), the arrow keys a
  // step at a time, and only the scales its own generators make in the rows.
  // A new `edo` keeps the view and the selected scale as they are, so a scale
  // can be watched from EDO to EDO; in an EDO without it, its box is a gap in
  // its row (it is not drawn) but stays selected, the rest still faded, until
  // another is picked or it is let go.
  //
  // Given `periods` too, the octave is cut into that many equal periods of
  // the EDO, each edo/periods steps: the generator is a step of one period,
  // the tree is that period's, and it is drawn again in every period across
  // the ruler, as the scale repeats. The marker shows in each, and a step or
  // box picked in any period is the same generator, a step of the first.

  import { onMount, untrack } from "svelte";
  import {
    edoGenerators, edoSupport, generatorForRatio, hardness, METALLIC_MEANS, mosBoxes, mosInfo, signatureOf, stepSizes, type MosBox,
  } from "../lib/mosTree";
  import { justRatios } from "../lib/ratios";
  import { laneCount, temperamentsIn, type PlacedTemperament } from "../lib/temperaments";
  import { boxFill, boxStroke, boxText, hardnessFill, hueOfLarge, isLightTheme, onThemeChange } from "../lib/mosColours";

  interface Props {
    /** The generator, in cents. */
    value: number;
    /** The period, in cents: the ruler's right-hand end. */
    max: number;
    onchange: (cents: number) => void;
    /**
     * Called with k and n when an EDO marker, k\n, is clicked; on an EDO's
     * ruler, for every pick, with the depth too where a box was clicked.
     */
    onedo?: (steps: number, edo: number, depth?: number) => void;
    /** The depth of the scale heard, kept in step with the selected box. */
    depth?: number | null;
    /** Called when a box is clicked: the generator where it was clicked, and the box's depth. */
    onselect?: (cents: number, depth: number) => void;
    /** How many depths of MOS scales to show under the ruler; 0 for none. */
    depths?: number;
    /** An EDO of the period, to make this its ruler (above); none for any generator. */
    edo?: number | null;
    /** Told the selected scale's box whenever it changes, null when none is. */
    onselection?: (box: MosBox | null) => void;
    /**
     * With an `edo`, how many equal periods `max` is cut into (above): the
     * generator, `value`, is then a step of one, and `onedo` is told steps of
     * edo/periods. 1, the whole of `max` one period, unless given.
     */
    periods?: number;
  }
  let { value, max, onchange, onedo, depth = null, onselect, depths = 0, edo = null, onselection, periods = 1 }: Props = $props();
  // The period, in cents, and its steps: the whole ruler and the EDO, unless cut.
  const per = $derived(max / periods);
  const perSteps = $derived(edo ? edo / periods : 0);
  // The EDO as mosBoxes takes it: the period's steps.
  const only = $derived(edo ? perSteps : undefined);

  /**
   * The step of the period nearest `cents`, never 0 or the period: the EDO's
   * nearest step, taken within its period. On a period's edge itself, the
   * step next to it on the side `cents` is.
   */
  function edoStep(cents: number): number {
    const n = edo!, m = perSteps;
    const s = Math.round((cents / max) * n);
    const k = ((s % m) + m) % m;
    if (k !== 0) return k;
    return (cents / max) * n < s ? m - 1 : 1;
  }

  /** A generator picked at `cents`: as it is, or on an EDO's ruler at the nearest step. */
  function pick(cents: number) {
    if (edo) onedo?.(edoStep(cents), perSteps);
    else onchange(cents);
  }

  /** The generator's step of the period. */
  const nowStep = () => Math.round((value / per) * perSteps);

  const MARKS_H = 15; // room under the ruler for the EDO markers' labels
  const MAX_EDO_DEFAULT = 53;
  const RATIO_Y = 24; // below the ruler: the baseline of a marker's L:s, in the gap a selection opens
  const LABEL_Y = 10; // baseline row for the cent numbers
  const RULER_TOP = 26; // the marker's tip touches this edge
  const RULER_BOTTOM = 58;
  const ROW_H = 28; // one depth of the tree
  const ROW_GAP = 3;
  const TREE_GAP = 8; // between the ruler (and its markers' row) and the first row
  const MIN_TICK_GAP = 8; // CSS px between the finest gradations
  const MIN_LABEL_GAP = 46; // CSS px between labelled gradations
  const STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];
  const MIN_SPAN = 0.5; // the narrowest view, in cents
  const MONO = '"IBM Plex Mono", ui-monospace, monospace';

  // Left margin: room for the depth numbers beside the rows; right margin, so
  // the marker is not clipped at the period.
  const LEFT = $derived(depths > 0 ? 26 : 10);
  const RIGHT = 10;
  const marksH = $derived(depths > 0 ? MARKS_H : 0);
  const SELECTED_GAP = 36; // extra room opened above the rows while a scale is selected, at the least
  const TEMP_Y = 31; // below the ruler: the top of the band of named temperaments, in that room
  const LANE_H = 18; // one lane of the band
  const FRAME = 0.85; // how much of the width a selected box is zoomed to fill
  const GLIDE_MS = 420;
  const SELECT_MS = 650; // the glide to a selected scale: centring, then zooming
  const FADED = 0.16; // opacity of the boxes not selected
  let gap = $state(0); // the extra room as it opens and closes
  const treeTop = $derived(RULER_BOTTOM + marksH + TREE_GAP + gap);
  const HEIGHT = $derived(depths > 0 ? treeTop + depths * (ROW_H + ROW_GAP) : RULER_BOTTOM + 4 + marksH);

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let dragging = $state(false);
  // Bumped when the colour scheme changes, to redraw with the new tokens.
  let themeTick = $state(0);
  // The cents in view: the whole period until zoomed, and again whenever the
  // period changes.
  let view = $state({ lo: 0, hi: 1200 });
  let viewOf = 0;
  let hovered = $state<MosBox | null>(null);
  let selected = $state<MosBox | null>(null);
  let overGap = $state(false); // the pointer is over the gap, where a click lets go
  // The largest EDO whose generators are marked in a selected scale's box.
  let maxEdo = $state(MAX_EDO_DEFAULT);
  // Which markers a selected scale's box shows: EDO generators or just ratios.
  let markerKind = $state<"edo" | "ratio" | "metal">("edo");
  // The metallic means' marker colours, for a dark panel and a light one.
  const METAL_COLOUR: Record<string, [string, string]> = {
    gold: ["#e3b94b", "#a47a12"],
    silver: ["#c9d0d8", "#737c86"],
    bronze: ["#d08a4c", "#985624"],
  };
  // The named temperaments whose ranges meet the selected scale's box, each in
  // a lane of the band under the markers; and those as last drawn, for the
  // pointer.
  const temps = $derived(selected ? placedIn(selected) : []);
  let drawnTemps: { t: PlacedTemperament; x0: number; x1: number; y: number }[] = [];
  let overTemp = $state<PlacedTemperament | null>(null);
  function placedIn(b: MosBox) {
    // The named temperaments are all of the octave.
    return periods > 1 ? [] : temperamentsIn(max, b.lo * max, b.hi * max);
  }
  /** The room to open over the rows for a box: enough for its band's lanes. */
  function gapFor(b: MosBox) {
    const lanes = laneCount(placedIn(b));
    return Math.max(SELECTED_GAP, TEMP_Y + lanes * LANE_H + 5 - MARKS_H - TREE_GAP);
  }

  // The just ratios inside the period, simplest first.
  const ratios = $derived(justRatios(max));
  // The markers as last drawn, for clicking; and whether one is under the pointer.
  let drawnMarks: { x: number; left: number; w: number; label: string; sub: string; pick: () => void; colour?: string }[] = [];
  let overMark = $state(false);

  /**
   * A box's large step over its small one at a generator of `cents`, to two
   * places: the steps x = d·g − b·p and y = a·p − c·g, as for an EDO's.
   */
  function stepRatio(b: MosBox, cents: number): string {
    const { a, b: bb, c, d } = b.m;
    const x = d * cents - bb * max, y = a * max - c * cents;
    const [large, small] = b.next === "R" ? [x, y] : [y, x];
    if (small <= 1e-9) return "1:0";
    const r = large / small;
    return Math.abs(r - Math.round(r)) < 0.005 ? `${Math.round(r)}:1` : `${r.toFixed(2)}:1`;
  }
  // The pending frames of the view's glide and the gap's (below), if running.
  const viewGlide = { id: 0 }, gapGlide = { id: 0 };
  // The boxes as last drawn, for finding the one under the pointer.
  let drawn: { box: MosBox; tile: number; x0: number; x1: number; y: number }[] = [];

  $effect.pre(() => {
    if (viewOf !== max) {
      stopGlide();
      view = { lo: 0, hi: max };
      viewOf = max;
      selected = null;
      if (gapGlide.id) cancelAnimationFrame(gapGlide.id);
      gapGlide.id = 0;
      gap = 0;
    }
  });

  $effect(() => {
    onselection?.(selected);
  });

  // A selected scale follows the generator: moved past either end of its box
  // (by dragging the ruler, the arrow keys or the cents box), the selection
  // passes to the box at the same depth that now holds it, with no glide. On
  // a boundary itself, the equal-stepped scale between two, it stays. Not
  // when the EDO changes with it: the selection is kept through EDOs (above).
  let followEdo = untrack(() => edo);
  $effect.pre(() => {
    const b = selected;
    const e = edo;
    if (e !== followEdo) {
      followEdo = e;
      return;
    }
    if (!b || !(max > 0)) return;
    const f = value / per;
    if (f >= b.lo && f <= b.hi) return;
    const next = mosBoxes(b.depth, f, f, 0, only).find((n) => n.depth === b.depth && n.lo <= f && f <= n.hi);
    if (next) {
      selected = next;
      untrack(() => moveGap(gapFor(next), GLIDE_MS));
    } else if (edo) {
      // On an EDO's ruler a step can be where no scale of this depth is: the
      // descent stopped short of it, at the EDO or a smaller one.
      untrack(deselect);
    }
  });

  // The selection and the depth heard keep in step. A change of depth (the
  // − and + buttons, or a generator on an EDO, where the scale stops early)
  // selects the box at the new depth that holds the generator, as a click
  // would, gliding to it; while the ruler is being dragged it changes without
  // a glide, and selects nothing if nothing was. A depth with no row lets go.
  let depthSeen: number | null | undefined = undefined;
  let depthEdo = untrack(() => edo);
  $effect.pre(() => {
    const d = depth;
    const e = edo;
    // A depth that changes with the EDO (its scale stops sooner, or the
    // selected scale's depth is taken up again) leaves the selection be.
    if (e !== depthEdo) {
      depthEdo = e;
      depthSeen = d;
      return;
    }
    if (depthSeen === undefined || d === depthSeen) {
      depthSeen = d; // the first depth is only noted: nothing is selected on load
      return;
    }
    depthSeen = d;
    untrack(() => followDepth(d));
  });

  function followDepth(d: number | null) {
    if (d === null || d < 1 || d > depths || !(max > 0)) {
      deselect();
      return;
    }
    if (dragging && !selected) return;
    const b = boxHolding(d, value / per);
    if (!b && edo) {
      deselect(); // an EDO's generator at a depth its scale stopped short of
      return;
    }
    if (!b || (selected && same(b, selected))) return;
    if (dragging) {
      selected = b;
      moveGap(gapFor(b), GLIDE_MS);
    } else select(b);
  }

  /**
   * The box at `depth` holding the generator `f` (a fraction of the period).
   * On the line between two, where the scale is equal-stepped, the one nearer
   * the box selected now; with none selected, the lower.
   */
  function boxHolding(depth: number, f: number): MosBox | null {
    const eps = 1e-12;
    const held = mosBoxes(depth, f, f, 0, only).filter((b) => b.depth === depth && b.lo <= f + eps && f - eps <= b.hi);
    if (held.length < 2 || !selected) return held[0] ?? null;
    const c = (selected.lo + selected.hi) / 2;
    const dist = (b: MosBox) => Math.abs((b.lo + b.hi) / 2 - c);
    return held.reduce((best, b) => (dist(b) < dist(best) ? b : best));
  }

  const plotW = () => width - LEFT - RIGHT;
  const xOf = (cents: number) => LEFT + ((cents - view.lo) / (view.hi - view.lo)) * plotW();
  const centsOfX = (x: number) => view.lo + ((x - LEFT) / plotW()) * (view.hi - view.lo);
  const rowY = (depth: number) => treeTop + (depth - 1) * (ROW_H + ROW_GAP);
  const same = (a: MosBox, b: MosBox) => a.depth === b.depth && a.lo === b.lo && a.hi === b.hi;

  /** To the millicent, which is what the box shows; never 0 or the period. */
  function clamp(cents: number): number {
    const lo = 0.001, hi = Math.floor(max * 1000 - 1) / 1000;
    return Math.min(hi, Math.max(lo, Math.round(cents * 1000) / 1000));
  }

  const localX = (clientX: number) => clientX - canvas.getBoundingClientRect().left;
  const localY = (clientY: number) => clientY - canvas.getBoundingClientRect().top;

  function centsAt(clientX: number): number {
    const x = Math.min(LEFT + plotW(), Math.max(LEFT, localX(clientX)));
    return clamp(centsOfX(x));
  }

  /** Cents to as many decimals as a step of `step` needs. */
  function fmt(cents: number, step: number): string {
    const places = Math.max(0, Math.min(3, Math.ceil(-Math.log10(step) - 1e-9)));
    return `${cents.toFixed(places)}¢`;
  }

  // Box colours by how many large steps: the 1L scales down the edges in one
  // colour, the 2L in another, and so on.
  const hueOf = (b: MosBox) => hueOfLarge(b.large);

  // A box's steps across the whole ruler: its period's, once a period. The
  // catalogue's names are of scales with one period to the octave, so a
  // scale of several has none.
  const sigOf = (b: MosBox) => signatureOf({ large: b.large * periods, small: b.small * periods });
  const nameOf = (b: MosBox) => (periods > 1 ? undefined : mosInfo(b)?.name);

  function draw() {
    const ctx = canvas?.getContext("2d");
    if (!ctx || width <= 0 || !(max > 0)) return;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(HEIGHT * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);

    const css = getComputedStyle(canvas);
    const token = (name: string) => css.getPropertyValue(name).trim();
    const line = token("--line");
    const dim = token("--text-dim");
    const text = token("--text");
    const marker = token("--crit");
    const light = isLightTheme();

    // The ruler body.
    ctx.fillStyle = token("--panel-2");
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    // Only over the period, should the view ever reach past its ends.
    const bodyL = Math.max(LEFT, xOf(0)), bodyR = Math.min(LEFT + plotW(), xOf(max));
    ctx.rect(Math.round(bodyL) + 0.5, RULER_TOP + 0.5, Math.max(0, Math.round(bodyR - bodyL) - 1), RULER_BOTTOM - RULER_TOP - 1);
    ctx.fill();
    ctx.stroke();

    // Gradations: the finest round step that still leaves room to see, and a
    // coarser one, labelled, that leaves room to read. Counted in whole
    // multiples of the finest step, so fractions of a cent add up exactly.
    const span = view.hi - view.lo;
    const pxPerCent = plotW() / span;
    const step = STEPS.find((s) => s * pxPerCent >= MIN_TICK_GAP) ?? 1000;
    const divides = (big: number, small: number) => Math.abs(big / small - Math.round(big / small)) < 1e-9;
    const labelStep = STEPS.find((s) => s >= step && divides(s, step) && s * pxPerCent >= MIN_LABEL_GAP) ?? 1000;
    const midStep = STEPS.find((s) => s > step && s < labelStep && divides(labelStep, s) && divides(s, step));
    const labelEvery = Math.round(labelStep / step);
    const midEvery = midStep === undefined ? 0 : Math.round(midStep / step);
    const bodyH = RULER_BOTTOM - RULER_TOP;
    const tick = (cents: number, len: number, colour: string) => {
      const x = Math.round(xOf(cents)) + 0.5;
      ctx.strokeStyle = colour;
      ctx.beginPath();
      ctx.moveTo(x, RULER_TOP);
      ctx.lineTo(x, RULER_TOP + len);
      ctx.stroke();
    };
    const first = Math.ceil(Math.max(0, view.lo) / step - 1e-9), last = Math.floor(Math.min(view.hi, max) / step + 1e-9);
    for (let k = first; k <= last; k++) {
      if (k % labelEvery === 0) tick(k * step, bodyH * 0.62, text);
      else if (midEvery && k % midEvery === 0) tick(k * step, bodyH * 0.42, dim);
      else tick(k * step, bodyH * 0.24, dim);
    }
    // The period is not always a round number, so it gets a tick of its own.
    if (view.hi >= max) tick(max, bodyH * 0.62, text);

    // Cent numbers over the labelled gradations, kept inside the canvas.
    ctx.font = `10px ${MONO}`;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillStyle = dim;
    const GAP = 5;
    let taken = -Infinity; // right edge of the last label drawn
    let endLeft = Infinity;
    if (view.hi >= max) {
      const endLabel = `${Number.isInteger(max) ? max : max.toFixed(1)}¢`;
      const endW = ctx.measureText(endLabel).width;
      endLeft = Math.min(xOf(max) - endW / 2, width - endW - 1);
      ctx.fillText(endLabel, endLeft, LABEL_Y);
    }
    for (let k = Math.ceil(first / labelEvery) * labelEvery; k <= last; k += labelEvery) {
      const c = k * step;
      if (c >= max) break;
      const label = fmt(c, labelStep);
      const w = ctx.measureText(label).width;
      const left = Math.min(Math.max(xOf(c) - w / 2, 0), width - w - 1);
      if (left < taken || left + w + GAP > endLeft) continue; // no room
      ctx.fillText(label, left, LABEL_Y);
      taken = left + w + GAP;
    }

    // Inside the selected scale's box, markers for EDO generators, k\n, in
    // the accent colour; just ratios, p/q with p and q up to 15, in green; or
    // the generators whose large step is a metallic mean times the small, φ
    // in gold, σ in silver and β in bronze: a tick up from the bottom edge and a label underneath, and under
    // that the scale's step sizes there, L:s (2:1 for 7\12 in 5L 2s; for a
    // ratio, rarely whole, to two places). Where two would overlap, the
    // smaller EDO or the simpler ratio keeps its place and the other is left out.
    // Ratios show with no scale selected too, across the whole view, without
    // step sizes.
    drawnMarks = [];
    if (edo) drawEdoTicks(ctx, edo, bodyH, token("--accent"), text);
    if (selected || (markerKind === "ratio" && depths > 0) || edo) {
      const sel = selected;
      ctx.font = `10px ${MONO}`;
      const charW = ctx.measureText("0").width;
      const right = LEFT + plotW();
      const taken = new Uint8Array(Math.ceil(width) + 1);
      // On an EDO's ruler, its steps across the whole view; otherwise only in the box.
      const from = Math.max(sel && !edo ? sel.lo : 0, view.lo / max), to = Math.min(sel && !edo ? sel.hi : 1, view.hi / max);
      const eps = 1e-9;
      const candidates: { cents: number; label: string; sub: string; pick: () => void; colour?: string }[] =
        from > to ? []
        : edo ? edoMarks(from, to, sel)
        : markerKind === "metal"
          ? (sel ? METALLIC_MEANS : []).map((mean) => {
              const cents = generatorForRatio(sel!, mean.value) * max;
              return {
                cents,
                label: mean.symbol,
                sub: `${mean.value.toFixed(3)}:1`,
                pick: () => onchange(cents),
                colour: METAL_COLOUR[mean.name][light ? 1 : 0],
              };
            }).filter((m) => m.cents >= from * max && m.cents <= to * max)
        : markerKind === "edo" && sel
          ? edoGenerators(from, to, maxEdo).map((e) => {
              const sizes = stepSizes(sel, e);
              return {
                cents: (e.steps / e.edo) * max,
                label: `${e.steps}\\${e.edo}`,
                sub: `${sizes.large}:${sizes.small}`,
                pick: () => onedo?.(e.steps, e.edo),
              };
            })
          : ratios
              .filter((r) => r.cents >= from * max - eps && r.cents <= to * max + eps)
              .map((r) => ({
                cents: r.cents,
                label: `${r.p}/${r.q}`,
                sub: sel ? stepRatio(sel, r.cents) : "",
                pick: () => onchange(r.cents),
              }));
      for (const c of candidates) {
        const x = xOf(c.cents);
        if (x < LEFT || x > right) continue;
        const w = Math.max(c.label.length, c.sub.length) * charW;
        const left = Math.min(Math.max(x - w / 2, 0), width - w);
        const l = Math.max(0, Math.floor(left - 3)), r = Math.min(taken.length - 1, Math.ceil(left + w + 3));
        if (taken.subarray(l, r + 1).some((v) => v)) continue;
        taken.fill(1, l, r + 1);
        drawnMarks.push({ x, left, w, label: c.label, sub: c.sub, pick: c.pick, colour: c.colour });
      }
      const colour = token(markerKind === "edo" || edo ? "--accent" : "--good");
      ctx.lineWidth = 1.5;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      for (const m of drawnMarks) {
        ctx.strokeStyle = m.colour ?? colour;
        ctx.fillStyle = m.colour ?? colour;
        ctx.beginPath();
        ctx.moveTo(m.x, RULER_BOTTOM);
        ctx.lineTo(m.x, RULER_BOTTOM - bodyH * 0.3);
        ctx.stroke();
        ctx.fillText(m.label, m.left + m.w / 2, RULER_BOTTOM + 12);
      }
      // The step sizes sit in the gap, so they come in as it opens.
      ctx.fillStyle = dim;
      ctx.globalAlpha = Math.max(0, Math.min(1, (gap - (RATIO_Y - MARKS_H)) / (SELECTED_GAP - (RATIO_Y - MARKS_H))));
      for (const m of drawnMarks) ctx.fillText(m.sub, m.left + m.w / 2, RULER_BOTTOM + RATIO_Y);
      ctx.globalAlpha = 1;
      ctx.textAlign = "left";
      ctx.lineWidth = 1;
    }

    drawTemperaments(ctx, light);
    if (depths > 0) drawTree(ctx, dim, text, light);

    // The marker: a triangle whose tip rests on the ruler's top edge, and a
    // line from that tip down across the ruler and every row of scales.
    for (let j = 0; j < periods; j++) {
      const at = value + j * per;
      if (at < view.lo || at > view.hi) continue;
      const mx = xOf(at);
      ctx.fillStyle = marker;
      ctx.strokeStyle = marker;
      ctx.beginPath();
      ctx.moveTo(mx, RULER_TOP);
      ctx.lineTo(mx - 5.5, RULER_TOP - 9);
      ctx.lineTo(mx + 5.5, RULER_TOP - 9);
      ctx.closePath();
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(mx, RULER_TOP);
      ctx.lineTo(mx, HEIGHT);
      ctx.stroke();
    }
  }

  /**
   * An EDO's steps in view, as markers: the generator's own first, then those
   * inside the selected scale's box (with its steps there, L:s), then the
   * rest, so where labels would overlap the ones that matter keep theirs.
   */
  function edoMarks(from: number, to: number, sel: MosBox | null) {
    const n = edo!, m = perSteps;
    const s0 = Math.max(1, Math.ceil(from * n - 1e-9)), s1 = Math.min(n - 1, Math.floor(to * n + 1e-9));
    const inBox = sel ? edoSupport(sel, m) : null;
    const now = nowStep();
    const marks: { cents: number; label: string; sub: string; pick: () => void; rank: number }[] = [];
    for (let s = s0; s <= s1; s++) {
      // A step of the EDO, and the generator it is: the same step of the
      // first period. A period's edge is none.
      const k = s % m;
      if (k === 0) continue;
      const inside = inBox !== null && k >= inBox.min && k <= inBox.max;
      const sizes = inside ? stepSizes(sel!, { steps: k, edo: m }) : null;
      marks.push({
        cents: (s / n) * max,
        label: `${s}\\${n}`,
        sub: sizes ? `${sizes.large}:${sizes.small}` : "",
        pick: () => onedo?.(k, m),
        rank: k === now ? 0 : inside ? 1 : 2,
      });
    }
    return marks.sort((a, b) => a.rank - b.rank);
  }

  /** A short tick up from the ruler's bottom edge on every step of the EDO in view, where they are far enough apart to see. */
  function drawEdoTicks(ctx: CanvasRenderingContext2D, n: number, bodyH: number, colour: string, edge: string) {
    // The periods' edges, where there are several: a tick down from the top
    // edge, as long as the labelled gradations'.
    if (periods > 1) {
      ctx.save();
      ctx.strokeStyle = edge;
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (let j = 1; j < periods; j++) {
        const c = j * per;
        if (c < view.lo || c > view.hi) continue;
        const x = Math.round(xOf(c));
        ctx.moveTo(x, RULER_TOP);
        ctx.lineTo(x, RULER_BOTTOM);
      }
      ctx.stroke();
      ctx.restore();
    }
    const pxPerStep = (plotW() / (view.hi - view.lo)) * (max / n);
    if (pxPerStep < 3) return;
    const k0 = Math.max(1, Math.ceil((view.lo / max) * n)), k1 = Math.min(n - 1, Math.floor((view.hi / max) * n));
    ctx.save();
    ctx.strokeStyle = colour;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let k = k0; k <= k1; k++) {
      const x = Math.round(xOf((k / n) * max)) + 0.5;
      ctx.moveTo(x, RULER_BOTTOM);
      ctx.lineTo(x, RULER_BOTTOM - bodyH * 0.18);
    }
    ctx.stroke();
    ctx.restore();
  }

  /**
   * The band of named temperaments under a selected scale's markers: each a
   * bar over its generator range in its own colour, named where it has room,
   * in lanes where ranges overlap. It comes in as the gap opens.
   */
  function drawTemperaments(ctx: CanvasRenderingContext2D, light: boolean) {
    drawnTemps = [];
    if (!selected || temps.length === 0) return;
    const right = LEFT + plotW();
    const alpha = Math.max(0, Math.min(1, (gap - (TEMP_Y - MARKS_H - TREE_GAP)) / (SELECTED_GAP - (TEMP_Y - MARKS_H - TREE_GAP))));
    if (alpha <= 0) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, RULER_BOTTOM + TEMP_Y - 1, right - LEFT, temps.length * LANE_H + 2);
    ctx.clip();
    ctx.globalAlpha = alpha;
    ctx.font = `600 10px ${MONO}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    for (const t of temps) {
      const x0 = Math.max(LEFT - 1, xOf(t.lo)), x1 = Math.min(right + 1, xOf(t.hi));
      if (x1 - x0 < 0.5) continue;
      const y = RULER_BOTTOM + TEMP_Y + t.lane * LANE_H, h = LANE_H - 3;
      drawnTemps.push({ t, x0, x1, y });
      const hover = overTemp !== null && overTemp.name === t.name && overTemp.mirrored === t.mirrored;
      ctx.fillStyle = `color-mix(in oklab, ${t.colour} ${hover ? 90 : light ? 60 : 55}%, ${light ? "#ffffff" : "#000000"})`;
      ctx.fillRect(x0, y, x1 - x0, h);
      ctx.strokeStyle = t.colour;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, y + 0.5, Math.max(0, x1 - x0 - 1), h - 1);
      // The name, or as much of it as fits with an ellipsis (three letters at least).
      let name = t.name;
      for (let n = name.length; n >= 3 && ctx.measureText(name).width + 8 > x1 - x0; n--) name = `${t.name.slice(0, n - 1).trimEnd()}…`;
      if (ctx.measureText(name).width + 8 <= x1 - x0) {
        ctx.fillStyle = light ? "#11161c" : "#f2f4f7";
        ctx.fillText(name, (x0 + x1) / 2, y + h / 2 + 0.5);
      }
    }
    ctx.restore();
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  /** The named temperament under a point, if any. */
  function tempAt(x: number, y: number): PlacedTemperament | null {
    return drawnTemps.find((d) => x >= d.x0 && x < d.x1 && y >= d.y && y < d.y + LANE_H - 3)?.t ?? null;
  }

  function drawTree(ctx: CanvasRenderingContext2D, dim: string, text: string, light: boolean) {
    const span = view.hi - view.lo;
    const right = LEFT + plotW();
    // Only boxes at least half a pixel wide are walked to: in each period in
    // view, the period's tree, in that period's part of the view.
    const minWidth = (0.5 * span) / plotW() / per;
    const tiles: { box: MosBox; tile: number }[] = [];
    for (let j = Math.max(0, Math.floor(view.lo / per)); j < periods && j * per <= view.hi; j++) {
      const from = Math.max(0, view.lo / per - j), to = Math.min(1, view.hi / per - j);
      if (from > to) continue;
      for (const box of mosBoxes(depths, from, to, minWidth, only)) tiles.push({ box, tile: j });
    }
    drawn = [];

    // Depth numbers in the left margin.
    ctx.font = `10px ${MONO}`;
    ctx.fillStyle = dim;
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let d = 1; d <= depths; d++) ctx.fillText(String(d), LEFT - 6, rowY(d) + ROW_H / 2);

    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT, treeTop - 1, right - LEFT, HEIGHT - treeTop + 1);
    ctx.clip();
    // A box's range to a tenth of a cent, or finer as the view narrows.
    const rangeStep = Math.max(Math.min(0.1, span / 1000), 0.001);
    for (const { box: b, tile } of tiles) {
      const x0 = xOf((tile + b.lo) * per), x1 = xOf((tile + b.hi) * per);
      if (x1 - x0 < 0.5 || x1 < LEFT || x0 > right) continue;
      const y = rowY(b.depth);
      drawn.push({ box: b, tile, x0, x1, y });
      ctx.globalAlpha = selected && !same(b, selected) ? FADED : 1;
      const h = hueOf(b);
      // The selected box is one colour from its soft child's to its hard
      // child's, by where the generator is across it; the step bar's large
      // step is the same.
      ctx.fillStyle = selected && same(b, selected)
        ? hardnessFill(b.large, b.small, hardness(b, value / per), light)
        : boxFill(h, light);
      ctx.fillRect(x0, y, x1 - x0, ROW_H);
      if (x1 - x0 >= 3) {
        ctx.strokeStyle = boxStroke(h, light);
        ctx.lineWidth = 1;
        ctx.strokeRect(Math.round(x0) + 0.5, y + 0.5, Math.max(0, Math.round(x1) - Math.round(x0) - 1), ROW_H - 1);
      }
      label(ctx, b, tile, x0, x1, y, light, rangeStep);
    }
    ctx.globalAlpha = 1;
    if (selected) {
      for (const hit of drawn.filter((d) => same(d.box, selected!))) {
        ctx.strokeStyle = text;
        ctx.lineWidth = 2;
        ctx.strokeRect(hit.x0 + 1, hit.y + 1, Math.max(1, hit.x1 - hit.x0 - 2), ROW_H - 2);
      }
    }
    if (hovered && !(selected && same(hovered, selected))) {
      for (const hit of drawn.filter((d) => same(d.box, hovered!))) {
        ctx.strokeStyle = selected ? dim : text;
        ctx.lineWidth = 2;
        ctx.strokeRect(hit.x0 + 1, hit.y + 1, Math.max(1, hit.x1 - hit.x0 - 2), ROW_H - 2);
      }
    }
    ctx.restore();
  }

  /** Steps, then name, then the generators spanned: as much as the box has room for. */
  function label(
    ctx: CanvasRenderingContext2D, b: MosBox, tile: number, x0: number, x1: number, y: number, light: boolean, rangeStep: number,
  ) {
    // Centred in the part of the box that is in view.
    const vx0 = Math.max(x0, LEFT), vx1 = Math.min(x1, LEFT + plotW());
    const room = vx1 - vx0 - 6;
    if (room < 10) return;
    const sig = sigOf(b);
    const name = nameOf(b);
    const full = name ? `${sig} (${name})` : sig;
    const range = `${fmt((tile + b.lo) * per, rangeStep)}–${fmt((tile + b.hi) * per, rangeStep)}`;
    const cx = (vx0 + vx1) / 2;
    ctx.fillStyle = boxText(light);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const fits = (s: string, px: number, weight = "") => {
      ctx.font = `${weight}${px}px ${MONO}`;
      return ctx.measureText(s).width <= room;
    };
    if (fits(full, 11, "600 ") && fits(range, 9)) {
      ctx.font = `600 11px ${MONO}`;
      ctx.fillText(full, cx, y + 9.5);
      ctx.font = `9px ${MONO}`;
      const alpha = ctx.globalAlpha;
      ctx.globalAlpha = alpha * 0.8;
      ctx.fillText(range, cx, y + 21);
      ctx.globalAlpha = alpha;
      return;
    }
    for (const [s, px, weight] of [[full, 11, "600 "], [sig, 11, "600 "], [sig, 9, "600 "], [sig, 7, ""]] as const) {
      if (fits(s, px, weight)) {
        ctx.fillText(s, cx, y + ROW_H / 2);
        return;
      }
    }
  }

  $effect(() => {
    // Named so the effect tracks them; draw() reads the rest from the DOM.
    void value;
    void max;
    void maxEdo;
    void markerKind;
    void edo;
    void periods;
    void width;
    void themeTick;
    void depths;
    void view;
    void hovered;
    void selected;
    void gap;
    draw();
  });

  onMount(() => {
    const ro = new ResizeObserver(() => (width = canvas.clientWidth));
    ro.observe(canvas);
    width = canvas.clientWidth;
    const stopTheme = onThemeChange(() => themeTick++);
    // The label font may arrive after the first paint.
    void document.fonts?.ready.then(() => themeTick++);
    // Not passive: the wheel zooms the ruler, not the page.
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro.disconnect();
      stopTheme();
      canvas.removeEventListener("wheel", onWheel);
      // Closed mid-glide (the tuning panel's MOS tab left): no frames run on.
      for (const slot of [viewGlide, gapGlide]) if (slot.id) cancelAnimationFrame(slot.id);
      viewGlide.id = gapGlide.id = 0;
    };
  });

  // --- Gliding: the view and the gap eased from where they are to a target. ---

  function stopGlide() {
    if (viewGlide.id) cancelAnimationFrame(viewGlide.id);
    viewGlide.id = 0;
  }

  const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const easeOut = (t: number) => 1 - (1 - t) ** 3;
  const part = (t: number, from: number, to: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));

  /**
   * Runs `step(t)` for t from 0 to 1 over `ms`, once a frame; at once where
   * the system asks for less motion. `slot` holds the pending frame, so a new
   * run in the same slot replaces the old one.
   */
  function run(slot: { id: number }, ms: number, step: (t: number) => void) {
    if (slot.id) cancelAnimationFrame(slot.id);
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const frame = (now: number) => {
      const t = reduced ? 1 : Math.min(1, (now - start) / ms);
      step(t);
      slot.id = t === 1 ? 0 : requestAnimationFrame(frame);
    };
    slot.id = requestAnimationFrame(frame);
  }

  function animate(ms: number, step: (t: number) => void) {
    stopGlide();
    run(viewGlide, ms, step);
  }

  /**
   * The gap opens and closes on its own, so zooming or panning midway (which
   * stops the view's glide) never leaves it half open.
   */
  function moveGap(to: number, ms: number) {
    const from = gap;
    run(gapGlide, ms, (t) => (gap = from + (to - from) * easeInOut(t)));
  }

  /**
   * Moves the view to [lo, hi]. The span eases in log space and the centre
   * linearly, so a deep zoom feels even.
   */
  function glide(lo: number, hi: number) {
    const from = { c: (view.lo + view.hi) / 2, s: Math.log(view.hi - view.lo) };
    const to = { c: (lo + hi) / 2, s: Math.log(hi - lo) };
    animate(GLIDE_MS, (t) => {
      const e = easeInOut(t);
      const span = Math.exp(from.s + (to.s - from.s) * e);
      const c = from.c + (to.c - from.c) * e;
      const l = Math.min(max - span, Math.max(0, c - span / 2));
      view = t === 1 ? { lo, hi } : { lo: l, hi: l + span };
    });
  }

  /**
   * Selects a scale: framed in the middle of the view, filling most of it.
   *
   * The glide moves the box on screen rather than the view: its centre slides
   * to the middle first, in the first half, and its width grows after, from a
   * little way in to the end. The view follows from where the box is, held
   * inside the period so the ends of the ruler and rows never come in from
   * the edges: a box near an end slides only as far as the zoom so far lets
   * it, and ends as near the middle as it goes.
   */
  function select(b: MosBox, tile = nearestTile(b)) {
    selected = b;
    moveGap(gapFor(b), SELECT_MS);
    frame((tile + b.lo) * per, (tile + b.hi) * per);
  }

  /** Of a box's copies, one a period, the one nearest the middle of the view. */
  function nearestTile(b: MosBox): number {
    const c = (view.lo + view.hi) / 2 / per - (b.lo + b.hi) / 2;
    return Math.min(periods - 1, Math.max(0, Math.round(c)));
  }

  /**
   * Glides the range lo–hi (cents) to the middle of the view, filling most of
   * it, as `select` does a box: a selected box, or a named temperament's
   * range clicked in the band.
   */
  function frame(rlo: number, rhi: number) {
    const bc = (rlo + rhi) / 2, bw = rhi - rlo;
    const span = Math.min(max, Math.max(MIN_SPAN, bw / FRAME));
    const lo = Math.min(max - span, Math.max(0, bc - span / 2)), hi = lo + span;
    const pw = plotW();
    // The box's centre (screen x) and width (px), now and at the end.
    const c0 = xOf(bc), w0 = (bw * pw) / (view.hi - view.lo);
    const c1 = LEFT + ((bc - lo) / span) * pw, w1 = (bw * pw) / span;
    animate(SELECT_MS, (t) => {
      const ec = easeOut(part(t, 0, 0.5)), ew = easeInOut(part(t, 0.15, 1));
      const c = c0 + (c1 - c0) * ec, w = Math.exp(Math.log(w0) + (Math.log(w1) - Math.log(w0)) * ew);
      const s = Math.min(max, (bw * pw) / w);
      const l = Math.min(max - s, Math.max(0, bc - ((c - LEFT) / pw) * s));
      view = t === 1 ? { lo, hi } : { lo: l, hi: l + s };
    });
  }

  function deselect() {
    if (!selected) return;
    selected = null;
    moveGap(0, GLIDE_MS);
  }

  function wholePeriod() {
    glide(0, max);
  }

  /** The view zoomed by `factor` about `at` cents, kept within the period. */
  function zoom(factor: number, at: number) {
    stopGlide();
    const span = Math.min(max, Math.max(MIN_SPAN, (view.hi - view.lo) * factor));
    const t = (at - view.lo) / (view.hi - view.lo);
    const lo = Math.min(max - span, Math.max(0, at - t * span));
    view = { lo, hi: lo + span };
  }

  function pan(cents: number) {
    stopGlide();
    const span = view.hi - view.lo;
    const lo = Math.min(max - span, Math.max(0, view.lo + cents));
    view = { lo, hi: lo + span };
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1; // lines, pages
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (Math.abs(dx) > Math.abs(dy)) {
      pan((dx / plotW()) * (view.hi - view.lo));
      return;
    }
    const x = Math.min(LEFT + plotW(), Math.max(LEFT, localX(e.clientX)));
    zoom(Math.exp(dy * 0.002), centsOfX(x));
  }

  /** The marker whose labels or tick are at a point, if any. */
  function markAt(x: number, y: number) {
    // The step sizes' line is only there in the gap a selection opens.
    const bottom = RULER_BOTTOM + (selected ? RATIO_Y + 4 : MARKS_H);
    if (y >= RULER_BOTTOM && y < bottom) return drawnMarks.find((m) => x >= m.left - 2 && x <= m.left + m.w + 2) ?? null;
    const bodyH = RULER_BOTTOM - RULER_TOP;
    if (y >= RULER_BOTTOM - bodyH * 0.3 && y < RULER_BOTTOM) return drawnMarks.find((m) => Math.abs(x - m.x) <= 3) ?? null;
    return null;
  }

  /** Whether a point is in the gap opened over the rows while a scale is selected. */
  const inGap = (y: number) => selected !== null && y >= RULER_BOTTOM + marksH && y < treeTop;

  /** The box under a point on the canvas, if any. */
  function boxAt(x: number, y: number): { box: MosBox; tile: number } | null {
    if (depths === 0 || y < treeTop) return null;
    return drawn.find((d) => y >= d.y && y < d.y + ROW_H && x >= d.x0 && x < d.x1) ?? null;
  }

  function onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    // The gap opened over the rows: a click there lets go of the scale and
    // goes back to the whole period.
    const mark = markAt(localX(e.clientX), localY(e.clientY));
    if (mark) {
      mark.pick();
      return;
    }
    const t = tempAt(localX(e.clientX), localY(e.clientY));
    if (t) {
      // As a box: the generator where clicked, and the range framed. The box
      // stays selected; the bar is only a place to look.
      pick(centsAt(e.clientX));
      frame(Math.max(0, t.lo), Math.min(max, t.hi));
      return;
    }
    if (inGap(localY(e.clientY))) {
      deselect();
      wholePeriod();
      return;
    }
    // In the rows of scales a click on a box sets the generator and selects
    // the scale; anywhere else there does nothing.
    if (depths > 0 && localY(e.clientY) >= treeTop - TREE_GAP / 2) {
      const hit = boxAt(localX(e.clientX), localY(e.clientY));
      if (hit) {
        const b = hit.box;
        // Selected first, so the depth this sets finds it already chosen.
        select(b, hit.tile);
        if (edo) {
          // The step nearest the click that is inside the box.
          const r = edoSupport(b, perSteps)!;
          onedo?.(Math.min(r.max, Math.max(r.min, edoStep(centsAt(e.clientX)))), perSteps, b.depth);
        } else if (onselect) onselect(centsAt(e.clientX), b.depth);
        else onchange(centsAt(e.clientX));
      }
      return;
    }
    canvas.setPointerCapture(e.pointerId);
    dragging = true;
    pick(centsAt(e.clientX));
  }
  function onMove(e: PointerEvent) {
    if (dragging) {
      pick(centsAt(e.clientX));
      return;
    }
    const t = tempAt(localX(e.clientX), localY(e.clientY));
    if (t !== overTemp) {
      overTemp = t;
      canvas.title = t
        ? `${t.name}: ${t.loLabel} to ${t.hiLabel} (${t.lo.toFixed(2)}¢ to ${t.hi.toFixed(2)}¢)` +
          `${t.mirrored ? ", as the period less the generator" : ""}` +
          `${t.commas.length ? `. Tempers out ${t.commas.join(", ")}` : ""}`
        : "";
    }
    overGap = !t && inGap(localY(e.clientY));
    overMark = markAt(localX(e.clientX), localY(e.clientY)) !== null;
    if (t) return;
    const hit = boxAt(localX(e.clientX), localY(e.clientY));
    const b = hit?.box ?? null;
    if (b === hovered || (b && hovered && same(b, hovered))) return;
    hovered = b;
    const name = b && nameOf(b);
    canvas.title = b
      ? `${sigOf(b)}${name ? ` (${name})` : ""}, depth ${b.depth}: ${(b.lo * per).toFixed(3)}¢ to ${(b.hi * per).toFixed(3)}¢` +
        `${periods > 1 ? ` of each ${per.toFixed(3)}¢ period` : ""}`
      : "";
  }
  function onUp(e: PointerEvent) {
    dragging = false;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  }
  function onLeave() {
    if (!dragging) hovered = null;
    overGap = false;
    overMark = false;
    overTemp = null;
  }

  // Arrow keys: a tenth of a cent, or a whole cent with Shift (a step, on an
  // EDO's ruler). + and − zoom
  // about the marker; 0 shows the whole period again; Escape lets go of a
  // selected scale.
  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape" && selected) {
      e.preventDefault();
      deselect();
      return;
    }
    if (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "0") {
      e.preventDefault();
      if (e.key === "0") wholePeriod();
      else zoom(e.key === "-" ? 1.5 : 1 / 1.5, value);
      return;
    }
    const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1
      : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (dir === 0) return;
    e.preventDefault();
    if (edo) onedo?.(Math.min(perSteps - 1, Math.max(1, nowStep() + dir)), perSteps);
    else onchange(clamp(value + dir * (e.shiftKey ? 1 : 0.1)));
  }

  const zoomed = $derived(view.hi - view.lo < max - 1e-9);
</script>

<canvas
  bind:this={canvas}
  class="block w-full select-none"
  style="height: {HEIGHT}px; touch-action: none; cursor: {dragging ? 'ew-resize' : hovered || overGap || overMark || overTemp ? 'pointer' : 'crosshair'}"
  role="slider"
  tabindex="0"
  aria-label="Generator in cents"
  aria-valuemin={0}
  aria-valuemax={max}
  aria-valuenow={value}
  aria-valuetext={edo ? `${nowStep()} steps of ${edo}, ${value.toFixed(3)} cents` : `${value.toFixed(3)} cents`}
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  onpointerleave={onLeave}
  onkeydown={onKey}
></canvas>
<div class="mt-1 flex min-h-6 flex-wrap items-center gap-x-3 gap-y-1 text-xs" style="color: var(--text-dim)">
  <span>Scroll to zoom about the pointer, sideways to pan.</span>
  {#if depths > 0 && !edo}
    <div class="flex items-center gap-1" role="group" aria-label="Markers in a selected scale">
      Mark
      {#each [
        ["edo", "EDOs", "EDO generators, k\\n of the period"],
        ["ratio", "Ratios", "Just ratios, p/q with p and q up to 15"],
        ["metal", "Metallic", "Where the large step is the golden (φ), silver (σ) or bronze (β) mean times the small"],
      ] as const as [kind, name, tip]}
        <button
          class="btn text-xs"
          style="padding: 1px 8px; {markerKind === kind ? 'border-color: var(--accent); color: var(--accent)' : ''}"
          aria-pressed={markerKind === kind}
          title={tip}
          onclick={() => (markerKind = kind)}
        >{name}</button>
      {/each}
    </div>
    {#if markerKind === "edo"}
      <label class="flex items-center gap-1.5" title="EDO generators are marked inside a selected scale, up to this many divisions of the period">
        to
        <input type="range" min="5" max="350" step="1" bind:value={maxEdo} aria-label="Largest EDO marked" style="width: 110px" />
        <span class="mono" style="min-width: 3ch">{maxEdo}</span>
      </label>
    {/if}
  {/if}
  {#if zoomed}
    <span class="mono">{view.lo.toFixed(2)}¢ to {view.hi.toFixed(2)}¢</span>
    <button class="btn text-xs" style="padding: 1px 8px" onclick={wholePeriod}>{periods > 1 ? "Whole octave" : "Whole period"}</button>
  {/if}
</div>
