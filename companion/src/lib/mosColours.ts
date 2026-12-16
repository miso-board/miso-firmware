// The MOS tree's colours, shared by the boxes under the generator ruler and
// the step bar over it: a hue for each number of large steps (1L blue, 2L
// red, 3L green, …, round again after ten), as a box's fill and outline.

const HUES = [212, 350, 150, 32, 268, 320, 176, 52, 0, 240];

/** The hue of scales with `large` large steps. */
export function hueOfLarge(large: number): number {
  return HUES[(((large - 1) % HUES.length) + HUES.length) % HUES.length];
}

/** A box's fill, for a dark panel or a light one. */
export function boxFill(hue: number, light: boolean): string {
  return light ? `hsl(${hue} 48% 66%)` : `hsl(${hue} 40% 34%)`;
}

/** A box's outline. */
export function boxStroke(hue: number, light: boolean): string {
  return light ? `hsl(${hue} 45% 42%)` : `hsl(${hue} 50% 58%)`;
}

/** Text on a box. */
export function boxText(light: boolean): string {
  return light ? "#11161c" : "#f2f4f7";
}

/**
 * Whether the light palette is showing: chosen outright (data-theme on the
 * root), or else the system's preference, as app.css decides.
 */
export function isLightTheme(): boolean {
  const chosen = document.documentElement.dataset.theme;
  if (chosen === "light") return true;
  if (chosen === "dark") return false;
  return window.matchMedia("(prefers-color-scheme: light)").matches;
}

/** Calls `f` whenever the palette may have changed; returns a function that stops it. */
export function onThemeChange(f: () => void): () => void {
  const scheme = window.matchMedia("(prefers-color-scheme: light)");
  scheme.addEventListener("change", f);
  const mo = new MutationObserver(f);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    scheme.removeEventListener("change", f);
    mo.disconnect();
  };
}

/**
 * A box's fill at hardness `t` (0 where L = s, 1 where the small step is
 * gone): its soft child's colour, (x+y)L xs, turning evenly round the hue
 * circle into its hard child's, xL (x+y)s, which is the box's own colour.
 */
export function hardnessFill(large: number, small: number, t: number, light: boolean): string {
  const soft = boxFill(hueOfLarge(large + small), light), hard = boxFill(hueOfLarge(large), light);
  return `color-mix(in oklch, ${hard} ${(Math.min(1, Math.max(0, t)) * 100).toFixed(2)}%, ${soft})`;
}
