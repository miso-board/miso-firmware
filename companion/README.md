# Miso companion

The authoring and diagnostic front end for [Miso](../README.md), talking to a
board over its USB CDC port with [Web Serial](https://developer.mozilla.org/docs/Web/API/Web_Serial_API)
and listening to its MIDI output over [Web MIDI](https://developer.mozilla.org/docs/Web/API/Web_MIDI_API).

Svelte 5 + TypeScript + Tailwind, built with Vite into a single HTML file.
**Xentonal** owns the music: every key's pitch, colour and name is worked out by its
TypeScript port, in `src/lib/xentonal/`, which is the same library the board
runs in C (`../Core/Inc/xentonal.h`), in the same float32 steps. The app never
reimplements the firmware's arithmetic; it runs the same arithmetic, which is
what makes the cross-checks exact. [meantonal](https://meantonal.org/) is kept
for the diatonic's interval names ("perfect fifth") and as the independent
speller the checks compare against.

It lives in the firmware repository on purpose; see
[Why this is not its own repository](#why-this-is-not-its-own-repository).

## Running it

```sh
npm install
npm run dev     # → http://localhost:5173, connects to the board
npm run build   # dist/miso-companion.html (single file)
npm run check:all
```

**Chrome or Edge, and it must be the top-level page.** Web Serial is not
delegated into iframes, so an embedded copy cannot talk to hardware. The app
detects that case and reports it rather than failing silently
(`ui.serialBlocked`). Without a board the Mapping tab still works — presets are
edited and saved in the browser — and the Calibrate tab simply waits for one.

Requirements beyond a browser:

| For | Needs |
|---|---|
| `dev`, `build`, `check`, `check:tuning` | Node 24 — `check-tuning.mjs` relies on native TypeScript type-stripping, and `scripts/ts-resolve.mjs` on `node:module`'s `registerHooks` |
| `check:firmware`, `check:scala` | additionally a C compiler (`cc`; `check:scala` also needs `python3` and `clang`), plus this being inside a firmware checkout |

## The four tabs

**Calibrate** shows live per-key levels with min/max watermarks, per-key
statistics (rest / min / max / noise σ), and auto-triggered press-waveform
capture with 20→70% transit times. It is the only tab that consumes scan frames,
and streaming them is expensive, so the app sends `s` on entering it and `x` on
leaving.

It is also **master-only**: the firmware forwards key *events* between boards,
not raw scans, and remote sensor data at full rate would be 93 kB/s against a
46 kB/s link. Live levels, stats and press capture therefore show the
USB-connected board's own keys only.

**Mapping**, the first tab, sets up a preset. At the top the presets are a row of
icons — each a 2×2 tiling of boards in that preset's own colours and layout —
with *Create new* at the end, a bin on the selected one, and Save, Duplicate,
Copy JSON, Import and Send to board beneath.
Below that, in the order each depends on the last: the **tuning**, in three
tabs over the one tuning the preset holds. **Quick start**, open first, is
where to start: a button for each of nine common equal divisions of the octave
(7, 26, 19, 31, 12, 53, 41, 17, 22, narrowest fifth first), each its diatonic
with sharps and flats, and a word when the preset's tuning is none of them.
**EDO** starts from any equal division of the octave (2 to 10000, typed or
stepped with − and +; a new one takes its step nearest the generator that
keeps the scale played, so 12's 7\12 becomes 31's 18\31): the generator is
one of its steps, typed as k or picked on the ruler, which then has a tick on
every step, snaps every pick to the nearest, and moves a step at a time with
the arrow keys; and the MOS tree under it holds only the scales the EDO's own
steps make (a box shows where some k\n lies strictly inside it, so both steps
are whole steps of the EDO and neither is nothing; `mosBoxes(…, edo)` in
`src/lib/mosTree.ts`), as deep as they go, up to 10. Clicking a box takes the
step nearest the click inside it. A new EDO keeps the ruler's zoom and the
selected scale, so a scale can be followed from EDO to EDO: the generator
becomes the new EDO's step inside its box nearest the one last picked by hand
(not the last EDO's, so it doesn't drift), and in an EDO without it the box is
a gap in its row, still selected, the rest faded, until an EDO with it comes
back round. A fixed-size **Coprime** indicator says whether the generator
reaches every step: a generator that shares a factor with the EDO (14\24) is
kept as given, "no · gcd 2", its tooltip saying it reaches only some of the
notes (12 of 24) and that reaching the rest is still to come. The readouts
beside it keep their widths, so nothing moves as the numbers change.
**Periods** (‹ and ›) cuts the octave into equal periods of the EDO's steps:
each way it divides into at most 10, each of at least 3 steps (12: 1 × 12,
2 × 6, 3 × 4, 4 × 3; not 6 × 2), the octave first. The generator is then a
step of one period (k under its m steps, still written k\n of the octave),
the tree is that period's, drawn again in each across the whole 0–1200¢
ruler, and the boxes say their steps across the octave (2L 4s for 1L 2s a
period; the catalogue's names are of one-period scales, so these have none).
The marker, the step bar and the EDO's step labels repeat in every period;
a step or box picked in any of them is the same generator, a box framing the
copy clicked. Cycling keeps the generator last aimed at (7\12 is 1\12 in a
600¢ period, and 7\12 again back on the octave). While cut, − and + step by
the number of periods, to the next EDO cut the same way (12, 14, 16 for
two), so a selected scale is kept as above; a typed EDO that cannot be cut
so has the octave as its period, and the next that can takes the periods up
again. A new number of periods starts the tree afresh, as its scales are
another period's. **MOS** is the
rest: a period (2/1, 1\2 to 1\10 of the octave, or 3/1 to 8/1), a generator on
a ruler over the whole period or in cents, the step bar and the **MOS tree**
around the ruler (below), a depth with − and + that names the scale it gives
("5L 2s", "12 notes, equal"), and the names. All three show and write the
same tuning, so a generator set in MOS on 31-EDO's fifth lights 31 in Quick
start; a tab's ruler and tree are built only while it is open, and stop when
it closes, any glide with them. The tab open is remembered on the computer
(`miso-tuning-tab-v2`). Under any is concert pitch, as a note and a
frequency; the **layout**, picked from live icons — 2×2 board tilings drawn in
the preset's own colour rows — with the interval each direction makes, the
key and step vectors to type for a custom layout, buttons to turn it in 60° steps, and the
anchor note that places it on the keys;
and the **colour rows**. Last, because it is used least, comes the keyboard
itself: every key in its LED colour, labelled by what it sounds (note name, MIDI
number, bend or frequency, worked out as the board does), with a brush for painting individual keys over the
generated colours and a button to reset them. Keys are drawn
in a single flat colour derived from the LED value (hue kept legible, washed
toward white with brightness). **MIDI** monitors the board's MPE output and
checks each received note against what that key should sound (`keyMidi`), at
its *absolute* coordinate, so a note from a neighbouring board is verified like
any other.

## How it talks to the board

The [firmware README](../README.md#sensor-streaming-and-the-cdc-command-set) carries
the authoritative command table and frame formats. This is the client's half.

**Connecting.** `navigator.serial.requestPort()` filters on
`usbVendorId: 0x0483` (STMicroelectronics) — **the VID only, not the PID**, so
the picker also lists a board sitting in the ROM bootloader rather than hiding
it. The baud rate passed to `open()` is nominal; CDC ignores it.

**Receiving.** One byte stream carries two interleaved things, and `feed()` in
`src/lib/serial.ts` demultiplexes them: a run beginning `A5` is a 69-byte binary
scan frame, and any other printable run is an ASCII status line. A frame failing
its checksum is counted and the parser resyncs a byte at a time rather than
discarding the buffer, so a corrupted frame costs one frame.

Status lines the app parses:

| Line | Parsed in | For |
|---|---|---|
| `INFO fw=miso X.Y.Z scan_hz=… …` | `App.svelte` | the scan rate readout, and the version gate below |
| `EV <n> DOWN vel=… dt_us=… x=… y=…` | `App.svelte` | key events; `x`/`y` are optional, falling back to `SENSOR_POS` for firmware before 0.6.0 |
| `MESH self=… \| port=… \| board=… \| stat …` | `src/lib/mesh.svelte.ts` | the grid model |

**Sending.** The app uses a deliberately small subset: `i`, `s`, `x`, `d<N>`,
`T`, and the push commands `X` (pitch), `Y` (colours), `C`, `L` and `O`. Everything else in the
firmware's table — `l`, `M`, `e`, `r`, `k`, `f`, `F`, `n`, `p<N>`, `B!` — is a
manual diagnostic, driven from a serial terminal or the flashing scripts.

## MIDI output: MPE or Scala

The **MIDI output** section at the foot of the Mapping tab chooses how the board
sends notes. It is a setting of the app (`output` in `presets.svelte.ts`, kept
in `localStorage`), not of a preset, because it describes the synth on the other
end of the cable.

- **MPE** tunes every note with its own pitch bend, in any tuning.
- **Scala** sends plain notes, one per EDO step, for synths that load .scl and
  .kbm files. EDOs only: in any other tuning the board sends MPE until an EDO is
  chosen. `src/lib/scala.ts` works out the three integers the firmware needs
  (`scalaMap`), and writes the files: one .scl, and one .kbm per channel the grid
  uses (`sclFile`, `kbmFile`). The convention is fixed — C4 is note 60 on channel
  1 — so the files depend only on the tuning and concert pitch, never on which
  boards are attached. Keys past MIDI's 128 notes go to further channels, each
  for its own synth instance with its own .kbm, and the panel says how many the
  grid needs. It also says when the tuning has changed since the files were last
  downloaded. Each .kbm is a linear mapping whose middle and reference note is a
  C within 0–127, at the frequency the tuning and concert pitch give it.

The MIDI monitor checks Scala output by channel and note instead of note and bend.

## Firmware version gating

The board reports `fw=miso X.Y.Z` on its `INFO` line, from `FW_VERSION` in
[`../Core/Src/main.c`](../Core/Src/main.c). `fwAtLeast()` in
`src/lib/ui.svelte.ts` compares against two constants in
`src/lib/presets.svelte.ts`:

```ts
export const XT_FW     = [0, 13, 0] as const;   // 'X' and 'Y': pitch and colours, by Xentonal
export const OUTPUT_FW = [0, 12, 0] as const;   // 'O': MPE or Scala output
```

**These gates are load-bearing, not polite.** A board that predates `X` does not
ignore it — it ignores the `X` byte and then reads the following 42 payload bytes
*as commands*. `0x43` (`C`) and `0x4C` (`L`) are entirely reachable values in a
float, a signed vector entry or a palette channel, so an ungated push can drop
an old board into a 97-byte colour collect that swallows the stream. Older
firmware is otherwise left alone: the app tells you to update it, and sends it
neither tuning nor colour parameters. With no topology seen the app falls back
to a single board at the origin and the original `C` colour frame.

The app speaks only `X` and `Y`. Firmware 0.14.0 removed the meantone frames
that came before them (`P`, `Q`, `K`, `G`, `J`), and the app stopped sending
them at the same time.

When changing either side of a wire format, bump `FW_VERSION` and add the gate
here in the same commit. Nothing enforces this pairing.

## Presets

A **preset** is how the instrument is set up: an LED mapping *and* a pitch
mapping, with room for further preset-scoped settings. One selector serves both
tabs, because switching preset changes what the instrument looks like and what it
plays together. A layout can be **rotated** in sixths of a turn about the anchor key
(`rotation` in `tuning.ts`): its two key vectors are turned, and Xentonal turns
the rest, so the firmware needs nothing new, and the colours turn with the notes
because both take their geometry from the same place.

Both halves are keyed by **absolute grid coordinate**, not LED
index, so one scheme covers however many boards are attached and survives them
being added, removed or rearranged.

Both halves are a **generator that is always present**. A pitch generator has to
be permanent — a coordinate with no pitch is a silent key, and `X` carries
parameters rather than a table. Colours can also be painted key by key, on top
of their generator; pitches cannot. (Per-key pitch overrides were modelled once,
never had an editor, and never reached the board; they are gone, and an older
preset carrying them loads without them.)

The colour generator holds only what the rows *look like* — palette, first
accidental, brightness, the landmarks. A landmark lightens every key spelled
with chosen letters toward white by a chosen amount, whatever the accidental,
and each layout has its own (`landmarks`, `lightenMask`): C, D and E under
Wicki-Hayden and C under the others to start with, off. Letters are counted from
the reference's, so a landmark can name any of the scale's letters, up to the
32 the `Y` frame's mask holds. *Where* the rows fall is the pitch generator's
tuning, layout and anchor, so a key is always coloured by the note it plays;
there is no way to colour by one layout while sounding another.

How the rows are cut is a **partition of the scale's chain of generators** — the
chain of fifths, … B♭ F C G D A E B F♯ …, in the diatonic — consecutive runs,
each with a colour, repeating end to end. A scale of N notes has its naturals at
chain positions 0 … N−1 (Xentonal's named origin), and each N further is one
chroma more or less (`chainShape`, `chainLevel`); which way is sharp is the
scale's σ, so in 7L 5s in 31-EDO the sharps lie *down* the chain. There are three
ways to say it. *Accidental* is equal runs of N starting on the reference's
letter — naturals, sharps, flats — one palette row each. *Piano* is the naturals,
then the notes the next scale up adds, repeating: seven then five in the
diatonic, twelve then seven in 7L 5s, the naturals alone where the scale has gone
as deep as it goes (`pianoRuns`). It can pick out the middle note of each run in
two more colours, where a run has one (D and G♯/A♭ in the diatonic;
`pianoMiddles`). *Partitions* is a list of runs of any widths, pinned by naming
the natural that starts one of them. The first two are special cases of the third
(`partitionsFromAccidentals`, `pianoPartitions`), kept as modes of their own
because they are what people mean; Piano with its centres is at most six
partitions, which the firmware's frame carries.

In an EDO, accidental rows can be **wrapped** to it (`wrapEdo`, `edoWrap`,
`wrapSizeOf`): the chain is cut into runs that add up to the EDO (per period),
the naturals in the middle with as many whole rows of N either side as fit, and
the remainder split between a partial row at each end, the sharp end taking the
odd one — 2 7 3 in 12-EDO, 5 7 7 7 5 in 31, and 10 12 9 for 7L 5s in 31 (the
sharps first, as they lie down its chain). The pattern then repeats every
EDO-many generators, so a note spelled further out takes the colour of the note
it is the same as. The boards do the wrapping themselves: the app sends the EDO
and where its window starts in the `Y` frame, so any EDO is generated on the
board.

Accidental rows and partitions can each be **symmetrical** (`symmetricRows`,
`symmetricPartitions`): only the centre — the naturals, or the first partition —
and what lies above it are set, and the same are laid out below it in reverse.
The full mirrored list then repeats as any other does. `expandSymmetric` writes
it out before anything draws or sends a scheme, so the boards see ordinary rows
or partitions and nothing else needs to know.

The **default palette extends** past its five rows (`defaultRowColor` in
`autoColors.ts`). It is already a walk round the colour wheel, red ♭♭ to blue
♯♯; more accidentals continue that walk from both ends — violet past blue, rose
back from red — spaced evenly by how different they look until the two sides
meet in magenta. That is nine hues, ♭⁴ to ♯⁴; further out the nine come round
again, paler each lap. New rows and partitions take the next colour in that
sequence instead of grey, and wrapping to an EDO that uses more accidentals than
the palette has adds the missing rows (`rowsForWrap`) — never changing or
removing one, and stopping at the eight the boards' frame carries, so in 53-EDO
the outermost flat shares the outermost sharp's colour.
`colourFrame` sends any scheme of up to eight rows or partitions as one `Y`
frame, which every board generates from. Anything bigger is rendered here and
sent as `L` frames, so it needs the app connected.

The colours themselves can **follow the tuning** (`autoColors`, off by default so
a new preset matches a board's boot colours). `src/lib/autoColors.ts` maps the
width of the fifth to a base hue through fixed points — red at 7-EDO, deep orange
at 19, gold at 31, green at a pure fifth, blue at 22, magenta at 5 — and spreads a
scheme's rows around it, the naturals (or the anchored partition) taking the hue
itself. Rows are spaced by how different they *look*, not by hue angle, and by
how they look in two places: on a screen (Oklab distance), and as LED light,
which is linear in the number sent and has purer primaries, so colours bunch
around yellow, cyan and magenta and it is hue that separates two keys. Each row
sits at the first point far enough from the last by all three measures
(`rowSpacing`), which is what widens the steps through the greens, cyans and
purples. The LED primaries are approximate (`LED_PRIMARIES`), not measured. It is a pure function of the fifth and the row, so any number of rows gets
the same colours every time. The preset store writes the result into the stored
palette whenever the tuning or the rows change, so drawing and the wire frames
read plain colours and know nothing of it; editing a swatch by hand turns it off.

A preset starts procedural. Painting a key adds a colour override and
makes it **custom**; **Reset to generated colours** drops the overrides.

Edits are **not saved as they are made**. They show on screen and stream to the
boards at once, but a preset is written to storage only by *Save changes*; the
store keeps each preset's saved form alongside its working copy
(`presetState.saved`), which is what lets adding, deleting or selecting a preset
be written immediately without sweeping another preset's unsaved edits along, and
what `isDirty` compares against. Leaving the page with unsaved edits prompts.

### Preset format

Presets are stored in **format 2**, in `localStorage` under `miso-presets-v2`,
and exported by *Copy JSON* with `"schema": "miso-preset-2"`. Notes are kept as
**pitches**, `(p, g)` from the reference F4: `anchorPitch` and `referencePitch`
(D4 is `{ "p": -2, "g": 3 }`, C4 `{ "p": -1, "g": 1 }`). Names are only for
showing and typing them, so a preset means the same notes however they are
named, now or after the naming rules change.

**Format 1** (`miso-presets-v1`, and `"schema": "miso-preset-1"` or none on
import) held them as names, the tuning as `{ kind: "edo" }` or
`{ kind: "fifth" }`, and the landmarks as `lightenCDE` and `lightenLetter`. It
is read once and converted (`readPreset` in `src/lib/presetFormat.ts`), and
the format 1 key is left in place as a backup. A name is read in the tuning's
names, then in the scale played's own letters (as presets were named for a
while), and is the default note if neither knows it. The colour-map documents
from before presets existed are no longer read.

### Where a colour scheme is evaluated

This is the part worth understanding before changing `pushColors()`.

A **purely procedural** layer goes to the board as one 86-byte `Y` frame and is
evaluated *there*, per key, on every board in the grid — so the app can be closed
and a board attached later still comes up right. A **hand-painted or mixed**
layer cannot be expressed in parameters, so it is rendered here and sent as a
93-byte `L` frame per board, after the `Y`, so paint lands on top of the
generated base.

### Tunings

A tuning (`Tuning` in `src/lib/tuning.ts`) is `{ period, generator, depth }`.
The generator is exactly `steps\edo` of the period, or a width in cents, anywhere
strictly inside the period: g and the period less g make the same scale, and
Xentonal normalises one to the other. The depth is how far down Xentonal's
descent the scale is taken (the diatonic is 4). A depth past where the descent
stops — the scale is then equal-stepped — plays as that last depth
(`effectiveDepth`) and is kept, so moving the generator back finds it again.
Presets saved before periods and depths held `{ kind: "edo" }` or
`{ kind: "fifth" }`; `normaliseTuning` reads them as a fifth of the octave at
depth 4.

**The step bar.** Over the generator ruler, the scale at the depth heard is
drawn as the period cut into its steps, each as wide as it sounds, from the
reference at the left edge up: the chain 0, g, 2g, … of the generator as given,
so a fifth gives LLLsLLs and a fourth sLLsLLL (`scaleSteps` in
`src/lib/mosTree.ts`). Sizes and L:s are beneath, and it follows the generator
as it moves (`ScaleBar.svelte`).

The steps take the MOS tree's colours (`src/lib/mosColours.ts`). A scale xLys
has a soft child, (x+y)L xs, and a hard child, xL (x+y)s, which has the tree's
colour for xLys itself. Where L = s both steps are the soft child's colour. As
the generator crosses the box, the large step turns evenly into the hard
child's colour and the small step into that colour's complement, its hue
turned half round, so the two part as the small step collapses (`hardness`;
mixed in OKLCH, round the hue circle, so they stay vivid on the way). The
selected box in the tree is filled with the large step's colour, one solid
colour that moves from the soft child's to the hard child's as the generator
crosses it (`hardnessFill` in `src/lib/mosColours.ts`).
An equal-stepped scale of N notes is the colour of NL, the soft child it is the
limit of from either side.

**The MOS tree.** Under the generator ruler is a row for each depth from 1 to
10, cut into boxes: each box covers the generators that give one scale at that
depth (`mosBoxes` in `src/lib/mosTree.ts`). A node of the descent covers the
generators between its two Stern–Brocot bounds, and its mediant splits that
range in two, one half for each next move. That gives 2^d boxes at depth d. The
red marker runs down through every row, so the scale at each depth sits under
it. A box labels itself as far as it has room: first its steps ("5L 2s"), then
the name from `src/data/mos-catalog.json` ("5L 2s (Diatonic)"), then on a
second line the generators it spans. The names are TAMNAMS's, keyed by
signature, and are meant to be edited and grown. Scrolling zooms the ruler and
the rows together about the pointer, down to half a cent across. Scrolling
sideways pans; + and − zoom about the marker, and 0 or **Whole period** goes
back to the whole period. Hovering outlines a box and its tooltip gives the
box in full.

**Selecting a scale.** The selected box and the depth heard are kept in step:

- **Clicking a box** sets the generator where you clicked, as the ruler does,
  and the depth to the box's row, and selects that scale. The view glides to
  centre the box at 85% of the width. The box slides to the middle first and
  the zoom does most of its work after; the view never reaches past an end of
  the period, so a box near an end slides only as fast as the zoom lets it. The
  other boxes fade, and the rows drop to open a gap under the ruler, kept for
  controls to come.
- **Changing the depth** with − and + (or putting the generator on an EDO,
  where the scale stops early) selects the box at the new depth that holds the
  generator, as a click would. At the depth where the scale is equal-stepped,
  the generator sits on the line between two boxes, and the one nearer the
  last selection is taken. Depth 0 has no row, and lets go.
- **Moving the generator** past either end of the selected box, by dragging the
  ruler or otherwise, selects the box at the same depth that now holds it,
  without a glide.
- **Letting go:** clicking the gap lets go of the scale, goes back to the whole
  period and closes the gap. Escape lets go and closes the gap but keeps the
  zoom.

Under the ruler go markers of EDO generators, just ratios or metallic means:
**Mark EDOs / Ratios / Metallic** chooses which. Each is a tick up from the
ruler's bottom edge with labels beneath. While a scale is selected they mark
only inside its box; with none selected, EDOs and metallic means are not
marked at all but ratios are, across the whole period.

**EDOs.** The ruler marks the EDO generators inside the box,
ends included, as k\n: k steps of n equal divisions of the period (18\31 in
5L 2s). Each is marked once, in its smallest EDO (7\12, not 14\24), from
EDOs up to the slider beside the toggle (5 to 350, 53 to begin with; `edoGenerators` in `src/lib/mosTree.ts`). Where two markers would
overlap at the zoom shown, the smaller EDO keeps its place. Under each, in the
gap, are the scale's step sizes there as L:s (`stepSizes`): 2:1 for 7\12 in
5L 2s, 5:3 for 18\31, and at the box's ends 1:1 (equal-stepped) and 1:0 (the
small step gone). Clicking one sets the generator to exactly that,
`{ kind: "edo", steps, edo }`, rather than to cents.

**Ratios.** In green, every just ratio p/q in lowest terms with p and q up to
15 inside the box, or the period with no box selected (`justRatios` in
`src/lib/ratios.ts`, simplest first by p·q, which also settles overlaps).
With a box selected, under each is L:s at that generator, rarely
a whole ratio, so to two places: 2.26:1 for 3/2 in 5L 2s. Clicking one sets the
generator to its width in cents (3/2, 701.955¢).

**Metallic.** The generators at which the box's large step is a metallic mean
times its small one: the golden φ = (1+√5)/2 in gold, the silver σ = 1+√2 in
silver and the bronze β = (3+√13)/2 in bronze (`METALLIC_MEANS`). With the
box's node M = [a b; c d], the generator is a·x + b·y and the period c·x + d·y;
setting the large step to r times the small, the step size cancels, giving
(a·r + b)/(c·r + d) of the period where step x is large and (a + b·r)/(c + d·r)
where y is (`generatorForRatio`). For 5L 2s that is 1200·(3φ+1)/(5φ+2) =
696.214¢, then 702.944¢ silver and 707.037¢ bronze. Under each is its L:s.
Clicking one sets the generator there, in cents.

**Named temperaments.** Under the markers, in the gap a selection opens, is a
band of named temperaments whose generator ranges meet the box: for 5L 2s,
Deeptone, Flattone, Meantone, Pythagorean, Parapyth, Superpyth and Ultrapyth,
from 4\7 to 3\5. Each is a bar in its own colour, named where it has room;
ranges that overlap go in lanes one under another, and the gap opens as far as
the lanes need. A temperament of fifths is one of fourths too, so a range shows
mirrored about half the period as well (Meantone, 11\19 to 7\12, is 5\12 to
8\19 on the side of fourths). Hovering one gives its range and the commas it
tempers out; clicking one sets the generator there and glides its range to
the middle of the view, filling most of it, as clicking a box does. The box
stays selected: the bar only moves where you look.

The ranges are where the line is drawn between one temperament and the next,
which is a matter of judgement, not arithmetic. They, the names and the colours
come from pailiaq's [MOS Temperament
Explorer](https://www.pailiaq.com/xen/mos-explorer), credited in
`src/data/temperaments.json`, which is plain data to edit: a name, a period in
cents (1200 if left out), a range `from` and `to` as an EDO step `"k\\n"` of
the period or as cents, a colour, the commas, and a xen.wiki page. Bounds that
were an EDO step rounded to the places written are that step exactly, and
Meantone starts at 11\19 (694.77¢ there, a little above, which put 19-EDO
itself in Flattone). Only temperaments of the period in use are shown
(`temperamentsIn` in `src/lib/temperaments.ts`).

### Layouts

A layout is two keys and what each plays (`layoutKeys` in `tuning.ts`), handed
to Xentonal as key vectors K and step vectors V; the rotation turns K.

- **Bosanquet** puts the scale's more common step east (the larger, if there are
  as many of each) and the other down-right.
- **Wicki-Hayden** puts the more common step east and the other on key (k, −1),
  k = round(½ − more/less) (`wickiOffset`); where that is a tie — the less
  common step comes once a period — k = −more, which puts the period up-left.
- **Harmonic Table** is fixed in periods and generators: four generators less
  two periods east (a major third) and a generator up-right. It is offered only
  on 2/1 with a generator from 4\7 to under 3\5 (`harmonicTableAvailable`); a
  preset already in it keeps playing its pattern elsewhere, with a note.
- **Custom** is four vectors: two **key vectors** (grid steps, (1, 0) east and
  (0, 1) down-right) and the **step vector** each plays, in MOS coordinates:
  so many of the scale's large steps and so many small (`CustomLayout`). Each
  entry is within ±64, and the key vectors must not be in line, or only one
  line of keys would sound (`customLayoutError`). The step vectors may be
  anything, in line or not:
  - In line, the keys play one line of the scale's pitches (1L and 2L give
    whole tones only).
  - Key vectors spanning more than one key put pitches **between** the
    scale's: Xentonal's `den`, `layoutDen` here. In 12-EDO a chromatic
    semitone on (0, 2) puts a 50¢ step on (0, 1), so the keys play 24-EDO.
    Such keys are named with part of a chroma (D½♯4), steps in fractions of
    one ("1/2L − 1/2s"), and Scala output maps them in the finer EDO
    (`scalaMap`, now worked out from Xentonal rather than meantonal).

  Step vectors are read at the depth played, as Bosanquet's and
  Wicki-Hayden's are, so a custom layout follows the depth. Choosing Custom
  starts from the layout on the keys (`layoutAsCustom`), and it keeps its
  vectors in `customLayout` when another layout is chosen. One stored as
  intervals for the east and up-right keys, as custom layouts first were, is
  read into the scale's steps (`customFromIntervals`).

Bosanquet and Wicki-Hayden therefore follow the depth: in 31-EDO at depth 5
(7L 5s) Bosanquet's east key is the 3-step semitone, not the whole tone. In
meantone at depth 4 all three named layouts are exactly the fixed (w, h)
matrices they used to be, and `check:tuning` keeps those as its reference.

In the diatonic the interval each direction makes has its usual name, from
meantonal: a (p, g) interval is (5p + 3g, 2p + g) in (w, h), exactly both ways,
so `layoutMatrix` derives meantonal's matrix from the Xentonal geometry. In any
other scale it is named in the scale's own steps ("1L", "1L − 1s", "period")
with its width in cents (`stepName`). Scala files need an EDO of the octave.

### Note names

Every note is named by a scale, through Xentonal (`pitchName`, `pitchOfName`):
a letter, sharps or flats counted in that scale's chroma, and a register.

**Which scale names the notes** is a depth of its own (`namesDepth`), set
beside the depth played under Tuning:

- **Automatically**, the diatonic wherever the tuning has one (`diatonicDepth`:
  a fifth from 7-EDO's up to 720¢, on the octave), whatever depth is played.
  So a pentatonic reads C D E G A and a 12-note chromatic C C♯ D … B, as anyone
  used to Western notation would write them. Where the tuning has no diatonic,
  the scale played names itself.
- **Asked for**, any other depth of the same tuning (`Tuning.nameDepth`, the
  − and + beside Names): to read a scale in its parent's letters or a child's.
  A depth that is the automatic one is stored as automatic (`withNamesDepth`),
  so it goes on following the depth played; Auto clears it.

**Names are only names.** The naming depth changes nothing the board is sent:
the colours, rows, piano runs and landmarks are always the scale played's, so
a pentatonic is coloured as a pentatonic. Its landmark letters are shown in the
naming letters (`scaleLetterName`): the pentatonic's read C D F G A.

- **The diatonic** — 5L 2s on the octave, and 7-EDO where its two steps meet
  (`hasDiatonicLetters`) — is named as everyone names it: F G A B C D E, octave
  numbers that change at C. Xentonal's reference is F4, so this is exactly
  scientific pitch notation, and `check:tuning` holds every key to meantonal's
  own spelling, at the diatonic's depth and the pentatonic's and chromatic's.
  Its intervals take meantonal's names as well ("whole tone").
- **Any other naming scale** is lettered A, B, C … up from the reference, which
  is A4, the number counting periods: in 7L 5s the letters run A to L, and D4
  of the diatonic is J3. Past Z they go on AA, AB …

Four or more sharps are written with a superscript count (F♯⁴4), so a name reads
back unambiguously; names are typed with # b x as well as ♯ ♭ 𝄪.

The anchor note and the concert pitch are stored as pitches (see [Preset
format](#preset-format)) and shown and typed in the naming scale's names, so
they follow it: naming 31-EDO by 7L 5s rather than 5L 2s shows D4 as J3 and C4
as H3, the same pitches. A typed name the scale does not have is reported
(`noteNameError`) and changes nothing. The "C4" and "A4" buttons are said in
the scale's names.

A geometry past what a frame carries (`geometryBoardError`: key vectors past
±64, steps per key past ±4096, and so on, as `xtmap.h` bounds them) is refused
with a reason rather than sent; no tuning on offer has been found to reach it.

`colourFrame` in `src/lib/colorMaps.ts` is the one place that folds a colour
scheme into wire bytes. The `Y` frame starts with the same geometry as `X` —
tuning, MOS, key and step vectors, anchor — so changing the tuning, layout or
anchor re-pushes colours as well as pitch. It returns `null` for more than eight
rows or partitions, a partition wider than 255, or a brightness outside 1–100%,
and `pushColors()` then falls back to `L` frames. Because only that case needs
the host at all, a change of grid re-pushes colours *only* when
`colorsAreSelfSufficient()` is false.

**The boards reflecting the app is an invariant, not a chore.** One effect in
`App.svelte` calls `keepBoardsInSync()`, which compares what was last pushed with
what the active preset now asks for — `pitchIsStale()` for the tuning,
`colorsAreStale()` for the colours — and pushes whichever is behind, debounced.
It re-runs whenever either side of those comparisons changes, which covers edits,
preset switches, a board being attached, and the firmware version or topology
arriving a moment after connecting (the push made at connect time happens before
either is known, so it used to be able to send less than the board could take).
*Send to board* remains as a way to force a push.

One rounding detail constrains the split: the landmark tint is applied per key
*before* brightness scaling and rounds on the way, so brightness cannot be folded
into the palette here. The palette travels at full brightness and the board
scales it.

## Grid awareness

The app polls `T` once a second and models the discovered mesh in
`src/lib/mesh.svelte.ts`, so a tiled set of boards renders as the single
continuous instrument it is — one SVG, every key placed by its absolute
coordinate, each board captioned by UID when there is more than one. The header
shows a live board count.

## Cross-checks

Four checks, because the pitch, colour and Scala pipelines each span two
languages and a wire format:

| Command | What it proves |
|---------|----------------|
| `npm run check` | `svelte-check`: types across the app |
| `npm run check:tuning` | that Xentonal says what meantonal, an independent speller, means. Every key's pitch against the plain meantone formula in float64 from meantonal's own spelling of the key — nine tunings × three layouts × three rotations × a four-board grid, within 0.005¢ — plus the golden 31-EDO regression, the anchor convention, the `X` and `Y` frames field by field, validation (every period at every depth to 8 laid out and sent, the scale each depth names, old presets' tunings read in), the 12-TET self-check (every bend exactly 8192), colour schemes, rotation, wrapping, Scala files, layouts across tunings and depths (which step each key plays, Wicki-Hayden's tie, names agreeing with sounds, custom layouts, including finer and smaller lattices), note names (every key in the diatonic as meantonal spells it, every name in eight scales reading back to its pitch, one pitch named in several scales, concert pitch named in any scale), colours in any scale (rows as chroma levels either way the chain runs, piano runs, wrapping in rows of any size, landmarks on any letter) and the naming depth (the diatonic found at any depth played, pentatonic and chromatic keys spelled as meantonal spells them, depths asked for, and colours and frames unchanged by any of it) and presets (format 2 read back exactly, format 1's names, tunings and landmarks converted, custom layouts stored as intervals read as vectors) and the MOS tree (every depth to 10 tiling the period, the box each of 19,983 generators and depths falls in is Xentonal's scale, and the EDO generators marked in a box with their step sizes, against Xentonal's; the just ratios inside the period; and the metallic generators of every box to depth 8 inside it, with L/s the mean; the step bar's mode from the reference, its step sizes against Xentonal's, and a box's hardness from soft to hard; the named temperaments, each range inside its period, 5L 2s's seven in order on either side, and no overlapping two in one lane in any box to depth 10). 24,048 assertions |
| `npm run check:firmware` | compiles `../Core/Src/xtmap.c` and `xentonal.h` **untouched** into a host program, feeds it the app's own `X` and `Y` frames — every offered EDO and historical meantones, meantone at other depths, and tunings on 3/1, 5/1, 8/1, 1\2 and 1\7 of the octave; three layouts and four custom ones (one playing pitches between the scale's, one with its step vectors in line), six rotations, three anchors and concert pitches, two bend ranges, ten colour schemes with landmarks on letters up to the mask's 32nd — and requires every key to agree **bit for bit**: the float32 cents, the note, the bend and the colour. 5,827,500 keys of pitch and 10,479,140 of colour, plus the board's built-in defaults byte for byte against the app's default preset |
| `npm run check:scala` | extracts `mapped_for_xy` and its helpers **verbatim** from `../Core/Src/main.c`, compiles them with clang, and checks every key of a four-board grid gets the channel and note the app expects over EDOs 7 to 72, three layouts and a custom one that plays pitches between the EDO's, six rotations and two anchors — 53,568 keys — plus four validation cases |

The 12-TET case is the one to keep: at a 700¢ fifth a wrong coefficient would not
collapse to equal temperament, a wrong anchor would disagree with meantonal's own
`midi` accessor, and any rounding bias would show as a bend off 8192.

`check:firmware` is exact rather than within a tolerance because both sides run
the same library in float32, in the same order, with no fused multiply-adds
(`-ffp-contract=off` here, a pragma in `xtmap.c` on the board). A difference in
the last bit of one key's cents is a failure. The scripts locate the firmware
relative to this directory, and run from here rather than from the firmware side
because what they compare against is this app's live code, imported directly,
not transcribed. The firmware's own host test, `../tools/test_xtmap.c`, checks
`xtmap.c` against the meantone maps it replaced.

**One duplication nothing checks:** `LED_FOR_SENSOR` in `src/lib/layout.ts` and
`led_for_sensor[]` in `../Core/Src/main.c` are the same physical fact, traced
from the board by hand on 2026-09-08 and written down twice. Change one and you
must change the other; nothing will tell you if you don't, and the symptom is lit
keys in the wrong places rather than an error.

## Module map

| Module | Owns |
|---|---|
| `src/lib/serial.ts` | Web Serial transport, frame parsing, resync |
| `src/lib/engine.ts` | frame ingestion, per-key stats, press capture |
| `src/lib/tuning.ts` | tunings (period, generator, depth, naming depth) and their validation, the layouts (`layoutKeys`, `layoutMatrix`, `stepName`), note names in any scale (`namesDepth`, `pitchName`, `pitchOfName`, `keyName`), the Xentonal geometry (`xtGeometry`), each key's pitch (`keyCents`, `keyMidi`), `pitchFrame` (`X`) |
| `src/lib/colorMaps.ts` | colour semantics along the scale's chain (rows, piano, partitions, wrap, landmarks), `generateColorAt`, `colourFrame` (`Y`) |
| `src/lib/xentonal/` | Xentonal's TypeScript port, copied in by `../tools/sync-xentonal.sh`; not edited here |
| `src/lib/autoColors.ts` | colours worked out from the width of the fifth |
| `src/lib/mosTree.ts` | the MOS tree under the generator ruler: each depth's scales as boxes over the generators that give them (`mosBoxes`), their catalogue entries (`mosInfo`), and the EDO generators k\n in a range (`edoGenerators`) |
| `src/components/ScaleBar.svelte` | the step bar over the generator ruler: the scale heard, its steps to scale |
| `src/lib/mosColours.ts` | the MOS tree's colours, shared by the tree and the step bar; which palette is showing |
| `src/lib/ratios.ts` | the just ratios a selected scale's box can mark, simplest first (`justRatios`) |
| `src/lib/temperaments.ts` | the named temperaments read from their data, and those whose ranges meet a box, placed in lanes (`temperamentsIn`) |
| `src/data/temperaments.json` | named temperaments as generator ranges, with colours and commas; from pailiaq's MOS Temperament Explorer, credited there |
| `src/data/mos-catalog.json` | names of scales by signature (`"5L 2s": { "name": "Diatonic" }`), to grow into a catalogue of more about each |
| `src/lib/presetFormat.ts` | what a preset is, the default one, and reading one in format 2 or converting format 1 (`readPreset`) |
| `src/lib/presets.svelte.ts` | the preset store, persistence, push orchestration, version gates |
| `src/lib/mesh.svelte.ts` | `T`/`MESH` parsing, the grid model |
| `src/lib/layout.ts` | the physical board: LED order, sensor positions, screen projection |
| `src/lib/ledColor.ts` | hex/RGB helpers, brightness scaling, white mixing |
| `src/lib/ui.svelte.ts` | connection state, toasts, `fwAtLeast` |

`webserial.d.ts` and `webmidi.d.ts` are hand-written typings; neither API ships
with TypeScript's DOM lib.

## Why this is not its own repository

It was extracted once, in `3db6f26`, and the split was reverted. Two reasons:

1. **The work is genuinely joint.** Of the eight commits that had ever touched
   the companion, six also touched firmware source — and the two that didn't were
   still one side of a conversation with it.
2. **It broke the cross-checks**, which read the firmware's source from a
   relative path, and which are the main automated test of firmware
   correctness.

The runtime decoupling is real and stays: the version gates above exist precisely
because a board in the field may be older than the app driving it. That is a
property of the protocol, not an argument about source control.
