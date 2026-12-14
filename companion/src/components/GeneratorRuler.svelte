<script lang="ts">
  // A ruler for picking the generator by eye: click anywhere to put the marker
  // there, or hold and drag to sweep the tuning continuously. It spans the
  // whole period, 0 to `max`, neither end included: a generator of g and one of
  // the period less g give the same scale, so both halves are offered.
  //
  // It is a second view of the same number as the "generator in cents" box,
  // not a second source of truth: it draws whatever `value` it is given and
  // reports changes through `onchange`, so the two can never disagree.

  import { onMount } from "svelte";

  interface Props {
    /** The generator, in cents. */
    value: number;
    /** The period, in cents: the ruler's right-hand end. */
    max: number;
    onchange: (cents: number) => void;
    /** Named generators to point out along the bottom edge, e.g. the common EDOs. */
    marks?: { cents: number; label: string }[];
  }
  let { value, max, onchange, marks = [] }: Props = $props();

  const MARKS_H = 15; // room under the ruler for the marks' labels, when there are any
  const HEIGHT = $derived(62 + (marks.length ? MARKS_H : 0)); // CSS px
  const PAD = 10; // side margin, so the marker is not clipped at the endpoints
  const LABEL_Y = 10; // baseline row for the cent numbers
  const RULER_TOP = 26; // the marker's tip touches this edge
  const RULER_BOTTOM = 58;
  const MIN_TICK_GAP = 8; // CSS px between the finest gradations
  const MIN_LABEL_GAP = 46; // CSS px between labelled gradations
  const STEPS = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let dragging = $state(false);
  // Bumped when the colour scheme changes, to redraw with the new tokens.
  let themeTick = $state(0);

  const xOf = (cents: number) => PAD + (cents / max) * (width - 2 * PAD);

  /** To the millicent, which is what the box shows; never 0 or the period. */
  function clamp(cents: number): number {
    const lo = 0.001, hi = Math.floor(max * 1000 - 1) / 1000;
    return Math.min(hi, Math.max(lo, Math.round(cents * 1000) / 1000));
  }

  function centsAt(clientX: number): number {
    const rect = canvas.getBoundingClientRect();
    const t = (clientX - rect.left - PAD) / (rect.width - 2 * PAD);
    return clamp(Math.min(1, Math.max(0, t)) * max);
  }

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

    // The ruler body.
    ctx.fillStyle = token("--panel-2");
    ctx.strokeStyle = line;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.rect(PAD + 0.5, RULER_TOP + 0.5, width - 2 * PAD - 1, RULER_BOTTOM - RULER_TOP - 1);
    ctx.fill();
    ctx.stroke();

    // Gradations: the finest round step that still leaves room to see, and a
    // coarser one, labelled, that leaves room to read.
    const pxPerCent = (width - 2 * PAD) / max;
    const step = STEPS.find((s) => s * pxPerCent >= MIN_TICK_GAP) ?? 1000;
    const labelStep = STEPS.find((s) => s >= step && s % step === 0 && s * pxPerCent >= MIN_LABEL_GAP) ?? 1000;
    const midStep = STEPS.find((s) => s > step && s < labelStep && labelStep % s === 0);
    const bodyH = RULER_BOTTOM - RULER_TOP;
    const tick = (cents: number, len: number, colour: string) => {
      const x = Math.round(xOf(cents)) + 0.5;
      ctx.strokeStyle = colour;
      ctx.beginPath();
      ctx.moveTo(x, RULER_TOP);
      ctx.lineTo(x, RULER_TOP + len);
      ctx.stroke();
    };
    for (let c = 0; c <= max; c += step) {
      if (c % labelStep === 0) tick(c, bodyH * 0.62, text);
      else if (midStep !== undefined && c % midStep === 0) tick(c, bodyH * 0.42, dim);
      else tick(c, bodyH * 0.24, dim);
    }
    // The period is not always a round number, so it gets a tick of its own.
    tick(max, bodyH * 0.62, text);

    // Cent numbers over the labelled gradations, kept inside the canvas.
    ctx.font = '10px "IBM Plex Mono", ui-monospace, monospace';
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.fillStyle = dim;
    const GAP = 5;
    let taken = -Infinity; // right edge of the last label drawn
    const endLabel = `${Number.isInteger(max) ? max : max.toFixed(1)}¢`;
    const endW = ctx.measureText(endLabel).width;
    const endLeft = width - endW - 1;
    for (let c = 0; c < max; c += labelStep) {
      const label = `${c}¢`;
      const w = ctx.measureText(label).width;
      const left = Math.min(Math.max(xOf(c) - w / 2, 0), width - w - 1);
      if (left < taken || left + w + GAP > endLeft) continue; // no room
      ctx.fillText(label, left, LABEL_Y);
      taken = left + w + GAP;
    }
    ctx.fillText(endLabel, endLeft, LABEL_Y);

    // Named generators: a tick up from the bottom edge and a label underneath,
    // in the accent colour so they read as a different kind of thing from cents.
    if (marks.length) {
      const accent = token("--accent");
      ctx.strokeStyle = accent;
      ctx.fillStyle = accent;
      ctx.lineWidth = 1.5;
      let takenTo = -Infinity;
      for (const m of [...marks].sort((a, b) => a.cents - b.cents)) {
        if (m.cents <= 0 || m.cents >= max) continue;
        const x = xOf(m.cents);
        ctx.beginPath();
        ctx.moveTo(x, RULER_BOTTOM);
        ctx.lineTo(x, RULER_BOTTOM - bodyH * 0.3);
        ctx.stroke();
        const w = ctx.measureText(m.label).width;
        const left = Math.min(Math.max(x - w / 2, 0), width - w);
        if (left < takenTo) continue; // no room beside the previous label
        ctx.fillText(m.label, left, RULER_BOTTOM + 12);
        takenTo = left + w + 3;
      }
      ctx.lineWidth = 1;
    }

    // The marker: a triangle whose tip rests on the ruler's top edge, and a
    // line from that tip across to the far side.
    const mx = xOf(Math.min(max, Math.max(0, value)));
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
    ctx.lineTo(mx, RULER_BOTTOM);
    ctx.stroke();
  }

  $effect(() => {
    // Named so the effect tracks them; draw() reads the rest from the DOM.
    void value;
    void max;
    void marks;
    void width;
    void themeTick;
    draw();
  });

  onMount(() => {
    const ro = new ResizeObserver(() => (width = canvas.clientWidth));
    ro.observe(canvas);
    width = canvas.clientWidth;
    const scheme = window.matchMedia("(prefers-color-scheme: light)");
    const onScheme = () => themeTick++;
    scheme.addEventListener("change", onScheme);
    // The label font may arrive after the first paint.
    void document.fonts?.ready.then(() => themeTick++);
    return () => {
      ro.disconnect();
      scheme.removeEventListener("change", onScheme);
    };
  });

  function onDown(e: PointerEvent) {
    if (e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    dragging = true;
    onchange(centsAt(e.clientX));
  }
  function onMove(e: PointerEvent) {
    if (dragging) onchange(centsAt(e.clientX));
  }
  function onUp(e: PointerEvent) {
    dragging = false;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
  }

  // Arrow keys: a tenth of a cent, or a whole cent with Shift.
  function onKey(e: KeyboardEvent) {
    const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1
      : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (dir === 0) return;
    e.preventDefault();
    onchange(clamp(value + dir * (e.shiftKey ? 1 : 0.1)));
  }
</script>

<canvas
  bind:this={canvas}
  class="block w-full select-none"
  style="height: {HEIGHT}px; touch-action: none; cursor: {dragging ? 'ew-resize' : 'crosshair'}"
  role="slider"
  tabindex="0"
  aria-label="Generator in cents"
  aria-valuemin={0}
  aria-valuemax={max}
  aria-valuenow={value}
  aria-valuetext="{value.toFixed(3)} cents"
  onpointerdown={onDown}
  onpointermove={onMove}
  onpointerup={onUp}
  onpointercancel={onUp}
  onkeydown={onKey}
></canvas>
