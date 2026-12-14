This repository is the firmware for Miso, a modular, isomorphic musical keyboard with the following features:
- An STM32G431KBU6 microcontroller as its brain.
- Two CD74HC4067 analog multiplex chips connected to the 31 Texas Instruments DRV5055 Hall effect sensors that power the velocity-sensitive key detection.
- A chain of 31 SK6812mini-e RGB LEDs that backlight the keys and allow users to see the key mapping they are currently using visually.
- Four pogo pin connectors, 2 male and 2 female, to the top, bottom, left and right sides of the device which transmit +5V power and allow for UART communication with adjacent boards when connected together. The STM32G431KBU6 only has 3 built-in UART capable pin pairs, so the fourth (top) is a timer-and-DMA software UART.

## Bringing up a new board

A new board needs **two independent things**, and flashing only does one of
them. The firmware lives in main flash; the boot configuration lives in the
option bytes, a separate area of the chip that `./flash-usb.sh` never touches.
So a board running the newest firmware can still be temperamental on USB and
pogo connection, because the fix for that is an option byte. Every chip needs it
once, and a board that has only ever been flashed does not have it.

The whole sequence is one command:

    ./provision-board.sh

It builds, flashes, then sets and verifies the option bytes, and is safe to
re-run — the option bytes are only written when they are actually wrong. What it
does, and what to do if you are working by hand instead:

1. **Get it into DFU.** A board with firmware on it: send `B!` on the CDC port
   (the scripts do this for you) or double-tap reset. A board with empty flash
   has neither route, so use the 5-pin SWD header, or check whether it already
   came up in DFU on its own — with the factory option bytes and a floating PB8
   it often does.

2. **Flash the firmware.**

        ./flash-usb.sh

   Builds and flashes in one step. See
   [Flashing firmware over USB-C](#flashing-firmware-over-usb-c-no-swd-header-needed).

3. **Set the option bytes.** The step flashing does *not* do. Put the board back
   into DFU first, then:

        STM32_Programmer_CLI -c port=usb1 -ob nSWBOOT0=0 nBOOT0=1

   See [Required option bytes](#required-option-bytes-every-board-once) for the
   polarity trap and why this is needed at all. Note the write prints alarming
   errors that are expected — that section explains them.

   **Do the firmware first, as above.** Writing the option bytes triggers an
   option-byte-load reset, and with `nSWBOOT0 = 0` in effect that reset boots
   main flash. On a board with empty flash nothing then runs: no CDC port for
   `B!`, and no double-tap either, since `bootloader_check()` is itself firmware.
   USB DFU is gone and only the SWD header can recover it. Flashing first means
   that same reset lands in a working application.

4. **Verify both.** Power-cycle the board — you will need to anyway, see
   [Flashing firmware over USB-C](#flashing-firmware-over-usb-c-no-swd-header-needed),
   as it does not reliably start the application by itself after a DFU session.
   Then power-cycle a few more times, including a pogo hot-plug, since that was
   always the worse case. It should enumerate as `Miso` every time:

        ioreg -p IOUSB -w0 -l | grep -i '"USB Product Name"'

   Read the option bytes back too (step 3's section shows how). Note that doing
   so leaves the board in DFU again.

If you skip step 3, the symptom is not an obvious failure: the board works most
of the time and randomly comes up dark and apparently dead on replug.

## Flashing firmware over USB-C (no SWD header needed)

The firmware supports entering the STM32G4's built-in ROM bootloader, which
enumerates as a USB DFU device — so updates can be flashed over the USB-C port
without opening the case.

To enter DFU mode, **double-tap the reset button** (two quick presses, within
~half a second). The LEDs will stay dark and the board shows up as
"STM32 BOOTLOADER" over USB:

    system_profiler SPUSBDataType | grep -i bootloader

Then build and flash in one step:

    ./flash-usb.sh

(Uses the ARM GCC and STM32CubeProgrammer CLI bundled inside STM32CubeIDE.app;
the `-g` flag restarts the application after flashing.)

`-g` leaves DFU by **jumping** into the application rather than resetting, so
the application starts on top of the bootloader's configuration: its PLL, which
makes `SystemClock_Config()` fail into `Error_Handler()`, and its USB interrupt,
which can fire before the driver behind the handler exists. `main()` therefore
silences the NVIC and calls `HAL_RCC_DeInit()` before configuring anything
(`main.c`, just before `SystemClock_Config()`), which is a no-op on a normal
reset boot.

**In practice you still have to power-cycle the board after flashing.** That
mitigation is not sufficient on its own: CubeProgrammer reports
`Start operation achieved successfully`, and the board then sits there with USB
down and the LEDs still dim green from the `B!` handoff — green being proof the
application never ran, since its startup wave would have overwritten it. Unplug
and replug and it comes straight up. Treat "no USB after flashing" as the normal
outcome rather than a failed flash; it is not a bad flash and not an option-byte
problem.

This is a known rough edge, not a solved one. Diagnosing it properly means
finding what the application inherits from the bootloader that surviving
`HAL_RCC_DeInit()` does not cover — the USB peripheral and its clock being the
obvious suspects, since USB is the thing that never comes back.

Or send `B!` on the CDC port, which needs no button press at all. That route
paints every LED dim green before resetting: the ROM bootloader never touches
the LED chain and the reset does not cut its power, so the board glows green for
the whole DFU session instead of looking dead. Both routes
are kept deliberately: the serial command is the everyday one, but it is only
reachable while the application still enumerates. The double tap runs from
`bootloader_check()` before any clock or peripheral is configured, so it is the
recovery path when a bad flash, a hang during init or a hard fault means USB
never comes up — precisely when DFU is most needed.

How it works: a magic word in a `.noinit` RAM section (which survives NRST
resets) is armed for the first 500 ms after boot (`BOOTLOADER_TAP_WINDOW` in
`main.c`). If a second reset arrives inside that window, `bootloader_check()`
in `main.c` jumps to system memory at `0x1FFF0000` before any clocks or
peripherals are configured. SWD via the 5-pin header still works as before for
debugging.

**The reset cause is checked first.** `.noinit` RAM only really clears when the
rail collapses to 0 V, and a supply that merely sags keeps it — so a bouncing
power connection (a pogo-pin mate, a hand-plugged USB cable) produces a burst of
brown-out resets that reads as a deliberate double tap. The board then boots
into the ROM bootloader with its LEDs dark and looks completely dead, while
actually enumerating as `DFU in FS Mode`. So the magic word is only honoured
after a pin reset or a software reset (`RCC_CSR_PINRSTF`/`SFTRSTF`) with
`BORRSTF` clear; a power-on or brown-out reset discards it. A POR asserts NRST
internally and therefore sets `PINRSTF` too, which is why `BORRSTF` has to be
tested first.

If a board ever appears dead, check what it enumerated as before assuming
hardware:

    ioreg -p IOUSB -w0 -l | grep -i '"USB Product Name"'

`DFU in FS Mode` means it is in the ROM bootloader and `./flash-usb.sh` will
talk to it right now.

### Required option bytes (every board, once)

**BOOT0 must be taken away from the pin.** The G431KBU6 samples BOOT0 at reset
from **PB8**, and this design leaves PB8 unconnected — so at the factory default
(`nSWBOOT0 = 1`) the boot mode is decided by whatever charge happens to sit on a
floating pin as the rail rises. When it floats high the ROM bootloader runs, the
LEDs stay dark, and the board reads as dead while quietly enumerating as
`DFU in FS Mode`. No firmware can intercept this; the hardware jumps before a
single instruction of the application executes. Symptoms were random failures to
start on USB replug, and worse odds when hot-plugging boards together (a pogo
mate being a messier power-up than a cable).

    STM32_Programmer_CLI -c port=usb1 -ob nSWBOOT0=0 nBOOT0=1

Option bytes are per-chip, so **each board needs this once**. On the next PCB
revision a 10 kΩ pull-down from PB8 to GND does the same job in copper, and
`nSWBOOT0 = 0` additionally frees PB8 for use as an ordinary GPIO.

**Watch the polarity.** `nBOOT0` is active-low despite CubeProgrammer describing
it as "this option bit sets the BOOT0 value", which reads as direct and is not.
Verified empirically on hardware, both directions:

| `nBOOT0` (with `nSWBOOT0 = 0`) | Boots to |
|---|---|
| `0` | system memory — permanent DFU |
| `1` | main flash — what you want |

Getting it backwards is recoverable, since DFU stays reachable and the option
bytes can just be rewritten, but it looks alarming.

**Check what a chip currently has** (with it in DFU):

    STM32_Programmer_CLI -c port=usb1 -ob displ

An unfixed board shows `nSWBOOT0 : 0x1 (BOOT0 taken from PB8/BOOT0 pin)`; a
fixed one shows `0x0 (BOOT0 taken from the option bit nBOOT0)`. `nBOOT0` is
usually already `0x1` from the factory, so `nSWBOOT0` is the byte that actually
changes — which is why the symptom is easy to misread as a firmware problem.

**The write reports errors even when it succeeds.** Expect something like:

    Unable to reconnect the target device: time out expired
    Error: Downloading Option Bytes Data failed
    Error: Uploading Option Bytes bank: 0 failed

Writing option bytes triggers an option-byte-load reset. With `nSWBOOT0 = 0` now
in effect the board reboots straight into main flash and leaves the DFU bus
mid-operation, so CubeProgrammer's reconnect finds nothing and reports failure
for a write that already landed. Ignore the errors and confirm with a readback:
re-enter DFU and run `-ob displ` again. Do not re-run the write on the strength
of the error message alone.

Note that after an `-ob displ` the board stays in the ROM bootloader until
something resets it, so seeing `DFU in FS Mode` right after a read is expected
and is not evidence that the fix failed.

Raising the brown-out threshold from its default of level 0 (~1.7 V)
(`STM32_Programmer_CLI -c port=usb1 -ob BOR_LEV=4`) hardens the power-up further
by holding the MCU in reset until VDD is properly established.

## Sensor streaming and the CDC command set

The firmware scans all 31 Hall sensors in a tight loop — **~2276 Hz measured**,
439 µs per scan, reported by the `i` command — and exposes a USB CDC serial
interface on the same USB-C port:

| Command | Effect |
|---------|--------|
| `i`     | Info line: firmware version, measured scan Hz, stream state, `cmode=proc\|expl`, and which maps are in use: `pmap=q\|xt cmap=j\|xt` |
| `s` / `x` | Start / stop streaming scan frames |
| `d<N>`  | Stream every Nth scan (default 2) |
| `l`     | Toggle the LED velocity feedback (off for clean noise measurements) |
| `M`     | Re-send the MPE configuration (zone + pitch-bend range) |
| `e`     | Toggle the `EV` text event lines |
| `r`     | Redo the boot-time rest calibration (hands off the keys for ~0.1 s) |
| `k`     | Dump the state of the four inter-board links |
| `T`     | Dump the mesh topology: offsets, port roles, known boards, health counters |
| `L` + `int16 x`, `int16 y`, 93 bytes | Set LED colors on the board at that grid origin, anywhere in the mesh |
| `B!`    | Reboot into the USB DFU bootloader (two bytes, so a stray character can't misfire) |
| `C` + 93 bytes | Set all LED background colors: 31 × RGB, LED-chain order (a stalled frame aborts after 200 ms) |
| `O` + 7 bytes | Set the **MIDI output mode** (0.12.0): `u8` mode (0 MPE, 1 mapped) then `int16` a, b, c. Mapped sends each key as note `v = a·x + b·y + c` with no pitch bend, for synths tuned by Scala files; values past 0–127 go out on further channels in banks of 128 (bank 0 on channel 1, +1 on 2, −1 on 3 …). Held in RAM; a board that has not heard from the companion plays MPE |
| `X` + 42 bytes | Set the **Xentonal pitch map** (0.13.0): any rank-2 tuning, MOS and layout. Layout in [`xtmap.h`](Core/Inc/xtmap.h); see [Xentonal pitch and colour](#xentonal-pitch-and-colour). Validated; replaces a `Q` map until the next `Q` |
| `Y` + 86 bytes | Set the **Xentonal colour map** (0.13.0): levels or partitions along the generator chain, for any tuning and layout. Layout in [`xtmap.h`](Core/Inc/xtmap.h). Validated, and propagated down the mesh; replaces a `J` map until the next `J` |
| `Q` + 20 bytes | Set the pitch map with a **concert pitch** (0.10.0): the `P` block below, then `int32` offset in millicents added to every key. Validated before it is installed |
| `P` + 16 bytes | Set the pitch map (an offset of zero): `int32` fifth in millicents, `int16` m00 m01 m10 m11 (grid → `(w, h)` basis change), `int16` anchor w, h. Little-endian, validated before it is installed |
| `J` + 43 bytes | Set the **colour generator** (0.11.0): the `G` block below, then `u8` EDO and `int8` window start for **wrapping accidental rows to an EDO** (0 = no wrap; accidental rows only). Validated, and propagated down the mesh |
| `G` + 41 bytes | The colour generator as it was in 0.10.0, still accepted and upgraded on the way in (no wrap): the `K` block below with its flags byte as a mask of letters to lighten (C D E F G A B = bits 0–6) and one more byte, how far toward white, 0–100. Validated, and propagated down the mesh |
| `K` + 40 bytes | The colour generator as it was before 0.10.0, still accepted and upgraded on the way in (its one flag becomes "C, D and E by 35%"): `int16` m00 m01 m10 m11, `int16` anchor w, h, `int8` start accidental, `u8` palette length, `u8` flags, `u8` brightness percent, then 8 × RGB. Since 0.9.0 the length byte may instead be `0x80 \| count` for a **partition scheme**: the `int8` is then the origin and the palette bytes hold 6 × RGB followed by 6 × `u8` width. Little-endian, validated, and propagated down the mesh |

Scan frame format: `A5 5A 01` · `u32 t_µs` · `31×u16 raw` · `u8 checksum`
(little-endian; checksum = byte sum of the payload).

### The LED data line: flicker while the companion streams

Symptom: while the companion is streaming, part of the chain on the USB board
flickers, with the corrupt region appearing at a random point and moving
around; it stops the instant streaming stops. It surfaced when `-Os` doubled
the scan rate and with it the stream frame rate (decimation is per *scan*).

**The cause was a type.** `dma_buffer` was declared `uint32_t` while the DMA
channel is configured for **half-word** memory reads (`MemDataAlignment =
DMA_MDATAALIGN_HALFWORD`, from the `.ioc`). So the DMA walked the array two
bytes at a time and every second beat it fetched was the zero upper half of a
word. `Length` is in beats, so 1494 beats consumed only the first 747 of the
1494 entries. What actually went down the wire:

| | intended | what the old code sent |
|---|---|---|
| per data bit | 1 beat, 1.25 µs | 2 beats, **2.5 µs** (pulse, then a forced low) |
| trailing reset | 750 beats, 937 µs | **3 words = 7.5 µs** of driven low |
| `led_critical()` covered | all 744 data bits | the **first half** only |
| total refresh | 1867.5 µs | 1867.5 µs |

The total duration is identical either way, which is why the "~1.9 ms per
refresh" in the comments matched measurement and the bug stayed invisible.

The damage is the **latch**. An SK6812 commits a frame when the line is held
low for ≥80 µs, and only 7.5 µs of that was ever *driven*. The rest came from
what happened next: `HAL_TIM_PWM_Stop_DMA()` clears the channel enable and the
main output, and with OSSI off TIM1 then releases PA8 altogether -- high
impedance, and the board has no pull on the line. So every frame was latched by
a **floating** node that happened to sit low for long enough, ~28 ms of every
30 ms, on a pin two away from the USB pair (PA11/PA12). That is a latch with no
noise margin at all, and it is the USB correlation: more bus activity, more
chances for the undriven latch window to be spoiled.

Both halves are fixed. The buffer is `uint16_t`, so bits are 1.25 µs and the
reset is a full 937 µs. And the timer is never stopped -- it runs on at
CCR1 = 0, which holds the output actively driven low, with only the DMA request
switched off (`led_line_hold_low()` in `main.c`). PA8 also carries a pull-down
for the moments the timer does not own it.

Also kept from the first attempt: **PA8 is `GPIO_SPEED_FREQ_VERY_HIGH`**, not
CubeMX's default `LOW` (`stm32g4xx_hal_msp.c`, `TIM1_MspPostInit`). That took
the worst case from constant flicker to occasional on its own.

The level margin is still genuinely thin -- the SK6812's input-high threshold
is 0.7 x VDD = **3.5 V** and PA8 drives 3.3 V -- so the next board revision
should still get a level shifter (74AHCT125 or similar) on the data line, or a
series Schottky in the LED chain's 5 V feed to drop it to ~4.4 V (sized for the
whole chain's current, not a signal diode). But that is now a margin problem on
a properly driven signal, not a marginal signal on top of an undriven latch.

#### What was ruled out, and how

A theory worth recording because it is wrong: that the floating line was
*picking up USB edges directly*, each one read by the LED as a data bit.

`f` on the CDC port toggles a diagnostic that restores the old behaviour
exactly -- PA8 released between refreshes, no pull -- but with the pin switched
to an input that counts every edge on it. `i` then reports `float=` and
`idleedges=`. `F` is the control that makes those numbers mean anything: it
drives 50 known pulses through the same routing, mask, NVIC entry and callback,
and prints `SELFTEST pulses=50 edges=100 expect=100 OK`. Without it, a zero
reading is indistinguishable from a diagnostic that never ran.

Measured with the counter validated before and after, 15 s per phase:

| condition | idle edges |
|---|---|
| line floating, bus quiet | 0 |
| line floating, board streaming ~1100 frames/s | 0 |

So the floating line picks up **nothing** a logic input can see. The
disturbance that spoils an 80 µs latch on a high-impedance node is far smaller
than a full swing across the STM32's Schmitt trigger, which is why the latch
was fragile while the edge count stayed at zero. Keep `F` in mind generally:
`ledchurn` and `dmachurn` stayed at zero through two minutes of flickering and
were read as "the bytes are right, so the fault is on the wire" -- correct as
far as it went, but it pointed at the voltage level when the defect was in the
waveform. `p<N>` throttles the scan loop and `n` stops the Hall scan, which
separate "how fast we run" from "what we run" without a reflash.

### Build optimisation level matters more than anything else

The project builds `Debug` at **`-Os`**, not `-O0`. This is not a detail: at
`-O0` the scan loop runs at ~1129 Hz, and `keys_process()` is float-heavy enough
that the optimiser roughly doubles it. Measured on one board with nothing
attached, six samples each, all within two counts:

| Build | scan_hz | µs/scan | flash |
|---|---|---|---|
| `c813fa9` @ `-O0` (before the link layer) | 1129 | 886 | 59,808 |
| `f34193d` @ `-O0` (link + mesh) | 1079 | 927 | 70,760 |
| `f34193d` @ `-Os` | **2276** | 439 | 37,608 |

So the inter-board work costs ~4.4%, and the optimisation level is worth ~2x —
the earlier "target ≥1.5 kHz" was never met at `-O0` and is comfortably beaten at
`-Os`. Flash drops by 47% as a bonus.

Set in `.cproject` on the Debug configuration (the Release configuration was
always `-Os`). `-g3` is kept, so SWD debugging still works, with the usual
caveats about stepping through optimised code.

**One consequence to remember when tuning the velocity engine:** `KEY_EMA_ALPHA`
is a per-*sample* coefficient, so doubling the scan rate halves the smoothing
filter's time constant — roughly 2.6 ms of averaging becomes 1.3 ms. Keys feel
more responsive and are more exposed to sensor noise. `VEL_DT_FAST_US` and
`VEL_DT_SLOW_US` are in real microseconds and so are unaffected, and transit
timing gets *more* accurate with finer sampling — but the velocity curve was
fitted at ~1.1 kHz and is worth re-checking with the companion's press capture.

## MIDI + MPE output

The board enumerates as a **composite USB device**: the CDC serial port the
companion uses *and* a USB-MIDI port named "Miso", simultaneously — so colours
can be retuned while playing. The composite descriptor and class driver are
hand-written in `USB_DEVICE/App/usbd_composite.c` (CubeMX only generates
single-class devices); CDC keeps its original endpoints and its app-layer API,
so the companion protocol was unaffected.

The pitch map is **nine numbers pushed over `P`** and held in RAM. Two things
are kept apart, because they are independent:

A **layout** is a 2×2 integer basis change from the board's grid axes into
meantonal's `(w, h)` — whole tones and diatonic semitones. The board's axial
grid *already is* that basis (`+x` a whole tone, `+y` a diatonic semitone), so
**Bosanquet is the identity** and only the anchor is left to choose.
**Wicki-Hayden** is meantonal's `WICKI_FROM` composed with a vertical flip of
the board, `w = x - 2y, h = -y`, i.e. the matrix `(1, -2, 0, -1)` — note that a
vertical flip in a skewed axial basis is `(x, y) -> (x + y, -y)`, not `(x, -y)`;
plain negation breaks hex adjacency and turns one diagonal into a major 6th.
The **Harmonic Table** is Wicki-Hayden with the whole-tone axis exchanged for a
major third `(2, 0)`, the fifth staying up-right: `w = 2x - y, h = -y`, the
matrix `(2, -1, 0, -1)`, which leaves a minor third up-left. Its determinant is
−2, so it reaches only every other point of `(w, h)` — outside 12-TET it has no
exact whole tones or octaves, which is the layout rather than a defect.
Because a layout lives in pitch space, it means the same thing in every tuning.

A **tuning** is *one* number: the width of its fifth. Every tuning in the
meantone family is determined by it, so cents are linear in it —

```
(w, h) = M·(x, y) + anchor
cents  = fifth·(2w - 5h) + 1200·(3h - w)      meantonal's GENERATORS_TO, written out
note   = round(cents / 100)                   nearest 12-EDO MIDI note
bend   = 8192 + round((cents - note*100) * 8192 / 4800)
```

— and an EDO is just one way to pick the fifth, `round(log2(1.5)·edo)·1200/edo`.
That is why there is no per-EDO step lattice and no per-key table here: 16 bytes
of parameters retune the whole instrument, evaluated at absolute coordinates so
one frame covers every board in the mesh. The firmware carries `cents` in
**millicents** to stay in integers; MIDI wants a note number and a bend, never a
frequency, so no floating point is needed anywhere.

The default is **Bosanquet in 31-EDO with D4 on the centre key** — fifth 696774
millicents, identity matrix, anchor (23, 7) — which is **byte-identical to the
hardcoded formula it replaced** for every key, so a board that never hears from
the companion sounds exactly as it always did.

**Concert pitch** (0.10.0). The formula puts every C exactly on a 12-TET C —
C4 = 261.63 Hz — whatever the tuning, which fixes the reference at one note and
one frequency. `Q` is `P` with one more `int32`: an offset in millicents added
to every key before it is split into note and bend. "A4 = 440 Hz" in 31-EDO is
the offset that brings that tuning's A4 onto 440; the companion works it out
(`referenceOffsetCents` in `tuning.ts`) and the board just adds it. `P` is still
accepted and means zero. The `INFO` line reports it as `offset=`.

**Scala output** (0.12.0). Synths that do not speak MPE can still play Miso's
tunings if they load a Scala scale (.scl) and keyboard mapping (.kbm): each MIDI
note number is then a fixed pitch, with no bend. In an EDO every key is a whole
number of steps from C4, and every layout is linear, so the step count is linear
in the grid coordinate — `v = a·x + b·y + c` with C4 at 60 — and the companion
sends those three integers over `O`. In mapped mode the board sends `v` as the
note on channel 1 when it is in 0–127, and beyond that on further channels, in
banks of 128 — bank +1 on channel 2, −1 on 3, +2 on 4 and so on — each meant for
its own instance of the synth with its own .kbm. A note is ended only when the
last key holding it is released, since two keys can share one (enharmonic
spellings in one EDO, or the same pitch on two boards). Switching mode releases
everything sounding; entering mapped mode turns the MPE zone off and centres
pitch bend on every channel. The `INFO` line reports it as `omode=` and counts
refused frames as `oreject=`.

`P` needs no mesh propagation, and deliberately gets none: MIDI is generated
only by the USB-connected board, which already plays every key in the grid from
absolute coordinates (`Miso_EmitKeyDown`), so the master is the only board that
needs a tuning at all. Broadcasting would only create a way for a child's copy
to drift from the master's.

Retuning under a held key is safe without special handling: `mpe_voice_t` caches
each voice's note number precisely so a note-off sends the note that was
actually started.

The music theory lives in the companion's `src/lib/tuning.ts`, which asks
[meantonal](https://meantonal.org/) rather than reimplementing the firmware's
arithmetic — so when the MIDI monitor finds them agreeing, that means the push
arrived and was applied. That the two agree at all is held by
[`check-firmware-pitch.py`](companion/scripts/check-firmware-pitch.py); see
[Cross-checks](#cross-checks).

Output is **MPE lower zone** — master channel 1, member channels 2–16, so 15
simultaneous notes each with their own pitch bend carrying the microtonal
offset. The zone is announced (MCM + RPN 0 pitch-bend sensitivity, ±48
semitones) once the host configures the device. Note-on sends the bend first
so notes never start out of tune, and channels are allocated least-recently-
used, stealing the oldest voice when all 15 are busy.

The companion's **MIDI tab** monitors this over Web MIDI and checks each
received note against what meantonal says that key should sound.

### After regenerating code with CubeMX

Four edits to generated files must be re-applied (CubeMX will revert them):

1. `USB_DEVICE/Target/usbd_conf.h` — `USBD_MAX_NUM_INTERFACES` to `4U`
2. `USB_DEVICE/Target/usbd_conf.c` — the whole PMA block. CubeMX regenerates
   buffers starting at `0x18`, which only clears a 3-endpoint-pair buffer
   descriptor table; with MIDI on EP3 the table reaches `0x20` and silently
   corrupts the EP0 OUT buffer (symptom: the device enumerates and CDC works,
   but MIDI never comes online). Buffers must start at `0x40`, and the two
   MIDI endpoints `0x83`/`0x03` must be added.
3. `USB_DEVICE/App/usbd_desc.c` — device class `0xEF/0x02/0x01`, PID 22337,
   product string "Miso"
4. `USB_DEVICE/App/usb_device.c` — register `USBD_Composite` and
   `USBD_Composite_RegisterCDCInterface` instead of the CDC equivalents

## Board linking (inter-board UART)

Boards tile through the four pogo-pin connectors, each carrying +5 V and a UART
pair. Sides map to peripherals as:

| Side | Peripheral | TX | RX |
|------|-----------|----|----|
| top | software UART: TIM16 + TIM3 + DMA (`softuart.c`) | PB4 | PB5 |
| bottom | LPUART1 | PA2 | PA3 |
| left | USART2 | PB3 | PA15 |
| right | USART1 | PA9 | PA10 |

All four run at 460800 baud. Only three full-duplex pairs are bonded out on the
UFQFPN32 package, so the top side is a software UART -- see
[The top port is a software UART](#the-top-port-is-a-software-uart). Above the
driver seam in `link.c` (rings, frame parser, state machine, hot-plug gating)
the four ports are identical.

### Why TX pins idle in high-Z

CubeMX configures every UART TX pin as `GPIO_MODE_AF_PP`, so from ~10 ms after
boot the pin is driven push-pull to 3.3 V as UART idle — forever, whether or not
anything is plugged in. Hot-plug a second board onto a running one and that
3.3 V lands on the new board's RX pin while its own rail is still at 0 V.
Current flows through the RX pad's ESD clamp diode into the dead board's 3V3
net and parks it near 2.6 V; the STM32's POR needs VDD to rise *from* below
~1.6 V, so it never releases and the board stays dark. Connecting both boards
unpowered and *then* applying USB works, because the rails rise together.

So `HAL_UART_MspInit()` immediately re-configures each TX pin to
`GPIO_MODE_INPUT` (before `HAL_UART_Init()` even sets `TE`, so it is never
driven at all), and `link.c` only drives it once a live board has been heard.

Each RX pin gets the **internal pull-up**, which is what makes the dangerous
case detectable:

| RX reads | Meaning |
|----------|---------|
| high | nothing connected, or a powered neighbour idling |
| **low** | an unpowered board is clamping the line to ~0.7 V through its ESD diode — do not drive |

The pull-up sources ~65 µA into a dead board (harmless) and holds the line at
UART idle, so a burst from the far end never looks like a spurious start bit.

### Port state machine

Ticked from the scan loop at ms resolution, identical on every board and every
port — there is no master/slave asymmetry to deadlock.

| State | `i` char | TX pin | Leaves when |
|-------|:--------:|--------|-------------|
| `BLOCKED` | `b` | high-Z | RX high for 50 ms |
| `DOWN` | `.` | high-Z | RX goes low → `BLOCKED`; HELLO received → `HANDSHAKE`; probe timer → `PROBE` |
| `PROBE` | `p` | driven, one frame | frame drained and `TC` set → back to `DOWN`, next probe in 200 ms + UID jitter |
| `HANDSHAKE` | `h` | driven | peer ACK (or PING) → `UP`; 100 ms timeout → teardown |
| `UP` | `U` | driven | 250 ms of silence → teardown |

A purely passive "wait until RX proves someone is there" rule deadlocks when
both ends run it, so an unconfirmed port emits one HELLO every 200 ms and
returns to high-Z. At 460800 that is ~370 µs of drive in 200 ms (~0.2%), far too
little to hold a neighbour's rail up: even 1 mA of load collapses ~10 µF within
~26 ms, well inside the gap. Receiving a valid *frame* is stronger evidence than
any level check — it can only come from a powered, running board — so it
overrides `BLOCKED`.

**Teardown matters as much as the gating.** Leave TX driven after a neighbour is
unplugged and the next hot-plug fails exactly the way this whole mechanism
exists to prevent.

### Frame format

Same family as the CDC scan frame, plus a length byte because the link is
hot-pluggable and has to resync mid-stream:

    A5 5A | type | len | payload[len] | checksum     (checksum = byte sum of type, len, payload)

Types start at `0x10` to stay clear of the CDC frame types: `HELLO` (0x10),
`HELLO_ACK` (0x11), `PING` (0x12, the 50 ms keepalive). HELLO carries the 96-bit
device UID, a protocol version, the sender's port index and a `has_usb` flag.
That flag marks the board plugged into a host — the one feeding +5 V to the rest
of the chain, and the eventual MIDI/CDC master — but nothing acts on it yet:
topology discovery, addressing and key-event forwarding come next.

`k` over CDC dumps every port's state, peer UID, and RX/TX/error counts; `i`
adds a compact `links=TBLR` summary using the characters above.

`err` is a total, and on its own it cannot tell you what to fix, so `k` breaks it
down into the four things that increment it:

| Field | Means | Points at |
|-------|-------|-----------|
| `uart` | ORE/FE/NE/PE on the peripheral | the line: noise, crosstalk, a connector |
| `sum` | checksum mismatch, or an impossible length | usually a *consequence* of `uart` corrupting a byte mid-frame |
| `rxfull` | the RX ring filled before the main loop drained it | the scan loop is being starved |
| `txfull` | `link_send` found no room in the TX ring | we are offering frames faster than the port sends them |

The distinction matters because the fixes are opposite. Measured on a three-board
grid: `uart=70 sum=65 rxfull=0 txfull=0` on one right-hand connector — a physical
problem on that connector (the hardware note above is the fix), not a firmware one.
Under 60 colour-generator pushes at 10/s, the worst case a dragged slider produces,
`txfull` stayed at 0 and `err` did not move at all.

One thing to know when reading `k` on a noisy link: the peer UID there is latched
from the HELLO at handshake, and a plain byte-sum checksum lets a corrupted one
through about one time in 256. The mesh layer does not use it — `mesh.c` takes peer
identity from `ANNOUNCE` and cross-checks the implied offset — so `T` can show the
right UID while `k` shows a mangled one, and topology is unaffected.

### Hardware note

Firmware gating fixes the symptom. The robust fix is a ~1–4.7 kΩ series resistor
in each signal line at the connector, which limits ESD-diode injection to well
under 1 mA and kills the hazard regardless of what firmware is running — worth
adding on the next board revision, not least because it also protects against a
board flashed with an older build.

### The top port is a software UART

TX is PB4 and RX is PB5, neither of which reaches a USART on this package. Both
directions are driven by timers and DMA so that no interrupt fires per bit: at
460800 baud that would be one every 2.2 µs, and the Hall scan rate would pay for
it. Sending costs one interrupt per 32 bytes; receiving costs none until
something decodes.

**TX: TIM16 in PWM mode, one period per bit.** PB4 is TIM16_CH1. `CCR1 = 0`
holds the pin low for the whole period and `CCR1 > ARR` holds it high, so a
byte is ten CCR1 values (start, eight data bits LSB first, stop). A DMA transfer
on each update event writes the next value into the preloaded CCR1; the CPU
encodes up to 32 bytes per burst and hears about it once, when the burst
completes. Each burst ends with two idle words because a value transferred at
update *k* is on the pin during period *k+1*: without them "complete" would
arrive while the stop bit was still on the wire and `link.c` would put the pin
back to high-Z half a bit early.

**RX: TIM3 free-running, capturing every edge.** PB5 is TIM3's TI2. Channel 2
captures both edges and a circular DMA streams the timestamps into a 256-entry
ring; nothing else happens until something looks at it. The decoder
(`softuart_decode.h`) runs from the link tick and, as a backstop, from the DMA
half/complete interrupts and a 2.2 ms compare on TIM3 -- so it always runs
well inside the counter's 17.7 ms wrap, and cannot lose the ring at full line
rate if the main loop stalls.

The ring holds edge *times* but not levels; two parity facts recover them. The
level at any instant after a start edge is the parity of the edges since it,
which is how bits are sampled. And whether a candidate edge was *falling* is
the current line level flipped once per edge captured after it, which is what
makes hunting after a framing error safe: without it a rising edge followed by
idle decodes as a plausible byte and eats the real frame behind it. The current
level comes from the timer rather than the pin -- channel 1 captures rising
edges only, so the last edge was rising exactly when CCR1 and CCR2 agree.
Reading the pin instead races the DMA, which lags each capture by a few bus
cycles.

The decoder is pure arithmetic with no hardware access, so it has a host test:

    cc -I Core/Inc -o /tmp/test_decode tools/test_decode.c -lm && /tmp/test_decode

covering back-to-back bytes, ±2% baud mismatch, ring and counter wrap, glitches
before and between frames, and a lost edge (which corrupts what was captured
before it and re-syncs after).

Costs: 644 B for the TX burst buffer, 512 B for the edge ring, DMA1 channels 2
and 3, TIM16 and TIM3. None of it is in the `.ioc`, deliberately, so a CubeMX
regeneration cannot revert it -- but the `.ioc` therefore still shows those
resources and PB4/PB5 as free. Do not assign them to anything else there.

## Multi-board grid (topology, events, colours)

A tiled grid behaves as **one instrument**: the USB-connected board ("master")
sounds every key in the grid, and colour schemes can be painted onto any board
in it. Implemented in `Core/Src/mesh.c` on top of the link layer above.

### The tiling is exact

Neighbour offsets are `right = (5, 2)` and `down = (-3, 5)`. That lattice has
determinant `5·5 − 2·(−3) = 31`, exactly the key count, and the board's 31 cells
form a **complete residue system** modulo it — 31 distinct residues under
`f(x,y) = 2x + 26y mod 31`, with no two cells differing by a lattice vector. So
the shape tiles the plane with no gaps or overlaps in any arrangement.

Two consequences the design relies on: an absolute coordinate **uniquely
identifies one key in the whole grid**, so it serves directly as a key id; and
coordinate → (board, sensor) is unambiguous.

| Port | Vector to that neighbour |
|------|--------------------------|
| right | `(+5, +2)` |
| left | `(−5, −2)` |
| bottom | `(−3, +5)` |
| top | `(+3, −5)` |

### What tiling does to pitch

Geometry and tuning are separate questions. A board displacement is a vector in
the two-dimensional pitch space `(w, h)` — whole tones and diatonic semitones —
which specifies a **spelled** interval exactly. Reducing it to 12-TET semitones
or MIDI note numbers is lossy: that map has a non-trivial null space, and
different tunings temper out different intervals, so the projection hides
something different in each case.

| Layout | Board move | `(dw, dh)` | 31-EDO | 12-TET | Example |
|---|---|---|---|---|---|
| Wicki-Hayden | right `(5,2)` | `(1,−2)` | −1 step | **0** | C4 → B♯3, an enharmonic diesis |
| Wicki-Hayden | down `(−3,5)` | `(−13,−5)` | −80 steps | −31 | C6 → F3 |
| Bosanquet | right `(5,2)` | `(5,2)` | +31 steps | +12 | C4 → C5, an octave |
| Bosanquet | down `(−3,5)` | `(−3,5)` | **0** | −1 | C4 → E♭♭♭♭♭4 |

The two bold entries pull in opposite directions, which is the whole point: the
diesis is a real 31-EDO interval that *vanishes* in 12-TET, while Bosanquet's
vertical step is a real 12-TET semitone that *31-EDO* tempers to nothing. Either
one described by its MIDI note number would be a description of the projection
artefact rather than of the interval.

Practically, under Bosanquet — the default — a horizontal row gives exact
octaves, so range extends sideways, while a vertical column gives boards that
sound alike but are spelled five flats apart. Under Wicki-Hayden the two
directions swap roles: a horizontal row transposes each successive board down by
one enharmonic diesis, deepening the enharmonic resources rather than extending
range (three boards wide gives 93 keys sounding 81 distinct 31-EDO pitches), and
the range lies vertically instead at two octaves and a fifth per board.

### Topology: a spanning tree

A grid contains cycles (any 2×2 block), so routing uses a tree, not a flood.
Every board with a known place in the grid beacons `ANNOUNCE` on all UP ports
every 250 ms, carrying root UID, own UID, parent UID, offset and depth.

Receiving one on port `P` implies an offset of `their_offset − direction(P)`. A
board adopts `P` as parent when it has none, when the route is shorter, or on a
depth tie by lower UID. A neighbour naming *us* as its parent makes that port a
**child**. Traffic goes up to the parent only (so each event arrives exactly
once) and down to children only (acyclic, so no loops).

Two consistency checks, both nearly free. The peer's port must be the opposite
edge — `right` must meet `left` — which catches a miswired or rotated board.
And a non-tree edge implies an offset too, which must agree with the one already
held: **cycles in the grid validate the topology rather than confusing it**.
Disagreement is counted in `geom_err`, never silently accepted.

### Events, and why notes cannot stick

Key events are sent once, fire-and-forget, with the origin board applying its own
offset so coordinates are absolute and intermediate boards forward opaquely.

The safety net is `KEYSTATE`, sent every 100 ms, carrying a 31-bit held-key mask.
It does three jobs: it is how the master learns which boards exist at all
(`ANNOUNCE` only flows root→leaves); no `KEYSTATE` for 500 ms means the board is
gone and its notes are released; and any key the master believes held but the
board reports up gets a note-off. A key held there but never seen here is
**counted, never fabricated** — the real velocity is gone, and a wrong-sounding
note is worse than a logged miss.

A link teardown releases a direct neighbour's notes immediately; the 500 ms
timeout covers boards further away.

### Commands

| Command | Effect |
|---------|--------|
| `T` | Dump topology: own offset/depth/role, port roles, known boards (each with the colour generator it holds), the held colour generator, counters |
| `L` + `int16 x`, `int16 y`, 93 bytes | Set colours on the board at that grid origin, wherever it is in the mesh |
| `K` + 40 bytes | Set the colour generator for the **whole grid**; beaconed down the tree, each board evaluating its own keys |

`C` keeps its exact meaning ("this board"), so the companion needs no change.
`EV` lines gained trailing `x=` and `y=` fields; the existing prefix is
unchanged, so existing parsers still match.

Counters in `T` are the health readout — `missed_down`, `fixed_up`,
`lost_release`, `geom_err`, `multi_master`. On a healthy link all but
`lost_release` should stay at zero.

### Vertical links

The TOP port runs on the software UART (see
[The top port is a software UART](#the-top-port-is-a-software-uart)), so a
vertical pair links exactly as a horizontal one does: one board's BOTTOM
(LPUART1) meets another's TOP. `k` and `i` report it with the same states as
the other three ports, and the mesh layer never distinguished it.

### Colours are parameters too, and they propagate

A board's colours are a function of *where it is*, and only the master knows
that. So a board that booted into its own pattern and was then slotted into a
grid used to sit there wrong until the companion pushed again — and with no
companion connected, it stayed wrong. The colour path had no acknowledgement and
no retry either, so a frame dropped by a full TX ring was simply lost.

`K` fixes this the way `P` fixed tuning: **40 bytes of generator parameters
instead of a table**. A key's colour is the palette entry for the accidental of
the note that lands on it, and the accidental follows from the absolute
coordinate, so one small block covers a grid of any size and each board works out
its own 31 keys. The maths the board needs on top of `pitch_for_xy`'s `(w, h)` is
three lines, taken from meantonal:

    chroma     = 2w - 5h
    accidental = floor((chroma + 1) / 7)      the Bosanquet row
    pc7        = mod7(w + h)                  letter index, C D E = 0 1 2

A tuning is not involved, because an accidental is a *spelling*: the same colours
mean the same thing in every tuning, which is why `K` and `P` are independent.

Accidental rows are one instance of something more general, which 0.9.0 added.
`chroma + 1` is a note's position on the chain of fifths (F = 0, C = 1 … B = 6,
F♯ = 7), and a colour scheme is a **partition** of that chain into consecutive
runs that repeat end to end:

    pos   = mod(chroma + 1 - origin, sum of widths)
    index = the run that pos falls in

Runs of seven starting on F are the accidental rows; seven then five is the usual
two-row scheme, repeating every twelve fifths. The same 40 bytes carry either
form, told apart by the top bit of the length byte:

| | byte 12 | byte 13 | bytes 16–39 |
|---|---|---|---|
| accidental rows | `int8` first accidental | palette length, 1–8 | 8 × RGB |
| partitions | `int8` origin | `0x80 \| count`, count 1–6 | 6 × RGB, then 6 × `u8` width (1–31) |

The frame did not grow, so the mesh relay, which treats it as 40 opaque bytes, is
unchanged. Putting the marker in the length byte is deliberate: firmware before
0.9.0 reads it as a palette longer than eight and **rejects** the frame, so an
older board in a mixed grid keeps the colours it had rather than painting widths
as colours. Six partitions is what fits; the companion sends anything larger as
per-board `L` frames.

0.10.0 generalised the **landmark tint**. It was one flag — lighten C, D and E by
a fixed 35% — which suits Wicki-Hayden, where those are the left half of each
row, and nothing else. It is now a mask of which letters to lighten (`pc7`, C D E
F G A B = bits 0–6) and how far toward white, 0–100%. A mask and a percent did
not fit the 40 bytes, so the block grew to 41 and is sent as **`G`**: the same
layout as `K`, with byte 14 the mask and byte 40 the percent. `K` is still
accepted and upgraded in place (`colorgen_upgrade_legacy`), so older tooling
keeps working.

The mesh relays the 41-byte block. Mixed grids degrade rather than break: a
0.10.0 board under an older parent upgrades the 40 bytes it is beaconed, and an
older board under a 0.10.0 parent reads the first 40 of 41 — right in everything
but the tint, where it sees only whether C is in the mask.

0.11.0 added **wrapping accidental rows to an EDO**. In an EDO of P notes the
chain of fifths repeats every P fifths, so a note spelled far enough out is the
same note as one nearer in. Wrapped, the board brings each position into one
window of P fifths before taking its accidental:

    fifths' = origin + mod(fifths - origin, P)

The companion picks the window — the naturals in the middle, a partial row at
each end — and sends P and its first position; the board only does the
arithmetic. Two more bytes, so the block is 43 and is sent as **`J`**; `K` and
`G` are still accepted and upgraded in place (`colorgen_upgrade`), and the mesh
upgrades a 40- or 41-byte beacon from an older parent the same way. An older
child under a 0.11.0 parent reads the leading bytes and shows the rows
unwrapped. `T` reports it as `wrap=P@origin`.

Unlike `P`, which deliberately gets no propagation — only the master sounds notes
— `K` travels **down the whole tree**, because every board lights its own LEDs.
It is beaconed to children every second, carrying a sequence number bumped
whenever the master installs a new set. The repetition is what makes the path
reliable with no ack anywhere: a lost frame self-heals, and a child that has just
come `LINK_UP` is served without anything tracking whether it was told.

Two invariants hold the rest of it together.

**A board applies a beacon only when the seq differs from the one it holds.** A
board hand-painted by `L` since the last push would otherwise be repainted a
second later. `L` marks that board `cmode=expl` without touching the seq, so the
beacon passes over it; the companion pushes `K` first, then `L` only for boards
carrying overrides, so the paint lands on top of the generated base.

Whether a push actually arrived is visible rather than inferred. Every board
reports the generator seq it holds in its `KEYSTATE`, and `T` prints it per board:

| `cgen=` | Means |
|---------|-------|
| a number | that board holds that generator; matching the master's `MESH cgen seq=` means the push arrived |
| `none` | the board is new enough to report and has no generator yet — look at propagation |
| `old` | the board never reported, so it predates 0.8.0 and cannot receive one at all — flash it |

The distinction between the last two matters: they look identical on the LEDs (the
board sits in its compiled-in pattern) and have completely different causes. The
byte is appended to `KEYSTATE`, and the length check on receive still accepts the
old 12, so a pre-0.8.0 board keeps working and simply never reports one.

**A board repaints when it moves, against the offset it last painted at** — not
against the one it last had. Unplugged from one edge of the grid and replugged on
another, the master's seq is untouched and nothing else would repaint it; but a
link that merely dropped and came back in the same place repaints nothing, which
is what lets hand-painted keys survive a flaky connector.

The default parameters are **byte-identical to the hardcoded pattern they
replaced**, for all 31 keys, so flashing this firmware cannot change how a board
looks until something pushes a `K`. That is asserted, not asserted-by-comment —
[`check-firmware-colors.py`](companion/scripts/check-firmware-colors.py) holds
this generator to it, and note what that script does *not* contain, unlike its
pitch counterpart: any copy of the firmware's arithmetic. It diffs against the
companion's real authoring path, so a pass means the two implementations agree
rather than that two transcriptions of one formula match. See
[Cross-checks](#cross-checks).

One rounding subtlety is load-bearing enough to be worth naming. The C/D/E tint
is applied per key *before* brightness scaling and rounds on the way, so
brightness cannot be folded into the palette on the host — the palette travels at
full brightness and the board scales it. Reversing the two steps shifts some
channels by a count, which the cross-check catches on 6,240 of its cases.

### Verified on hardware

Two boards, master plus one hot-plugged to its right: link came up with
`err=0` over 8,613 frames; the remote board was discovered at `off=5,2` with
`geom=ok`; remote key events arrived with coordinates offset by exactly `(5,2)`
(sensor 0 `(2,3)`→`(7,5)`, sensor 3 `(3,3)`→`(8,5)`, sensor 24 `(4,3)`→`(9,5)`);
`L` addressed to each origin lit the intended board only; and a key held while
its board was pulled off produced a synthesised note-off, with the board removed
from the table and the port returned to high-Z.

## Board layout

The 31 keys sit on a sparse 7×7 grid of **axial hex coordinates** — (x, y),
x = column from left, y = row from top — forming the hexagonal board outline.
Axial (not offset) coordinates: the grid is sheared so integer coordinates
map onto hexagon centerpoints; each key has six neighbors. The LED chain
snakes column-by-column (serpentine); each cell's Hall sensor and LED share a
coordinate. LED chain indices on the grid (`·` = no key):

```
·   ·  11  12   ·   ·   ·
·   ·  10  13  24  25   ·
·   2   9  14  23  26  30
1   3   8  15  22  27  29
0   4   7  16  21  28   ·
·   5   6  17  20   ·   ·
·   ·   ·  18  19   ·   ·
```

Sensor indices follow the mux wiring (sensor = M1 channel for 0–15, 16 + M2
channel for 16–30) and are *not* the same ordering. The mapping lives in two
places kept in sync: `led_for_sensor[]` in `Core/Src/main.c` (firmware) and
`companion/src/lib/layout.ts` (companion, including full grid coordinates).

**Velocity events**: each key runs a two-threshold state machine on its
normalized travel (0 = rest, measured at boot; 1 = calibrated full press,
baked per key into `key_cal_max[]` in `main.c`). Crossing 10% of travel arms
the timer, crossing 70% fires `EV <key> DOWN vel=<1..127> dt_us=<transit>` on
the CDC port (velocity is a log map of the transit time; raw `dt_us` is always
included so the curve can be refit offline), and falling below 30% fires
`EV <key> UP`. A held key's LED glows green with brightness proportional to
strike velocity. Tuning constants (`KEY_*_POS`, `VEL_DT_FAST_US`,
`VEL_DT_SLOW_US`) live at the top of `main.c`.

### Startup ripple

The board does not switch into its colour mapping, it wakes up into it. From a
dark chain a bright whitened wavefront sweeps left to right over ~900 ms,
leaving the mapped colour behind it: each key ramps up from black to a white
crest, then decays into its own colour with a squared falloff. `boot_wave_play()`
in `main.c`; the crest level, sweep duration and the widths of the leading ramp
and trailing decay are the `WAVE_*` constants above it.

The mapping it wakes up *into* is generated, not stored, so a board in a grid has
to know where it is first — see
[Colours are parameters too](#colours-are-parameters-too-and-they-propagate). A
board that is not yet the master therefore **holds dark for up to
`COLORGEN_WAIT_MS` (1200 ms)**, ticking the link and mesh layers, until either a
parent hands it the generator or USB makes it the master; only then does it paint
`led_background[]` and ripple. Link bring-up measures ~500–700 ms, so the ceiling
is a backstop rather than the usual cost, and between those two exits they cover
every way a board can actually be powered: over USB, or from a neighbour through
the pogo pins. Waking up dark for half a second beats rippling up into the wrong
colours and snapping out of them a moment later.

**"Left to right" is `4x + 3y`, not the column index.** The grid is a sheared
axial hex lattice, and the board is physically laid out in the standard
Bosanquet orientation — the octave direction `(5, 2)` horizontal. Rotating the
axial coordinates by that amount gives, exactly,

    screen_x = (4.5 / sqrt(117)) * (4x + 3y)
    screen_y = (1.5 * sqrt(3) / sqrt(117)) * (5y - 2x)

so the sweep needs one integer per LED and no trigonometry. Cross-checked
against `LED_PIXEL` in `companion/src/lib/layout.ts`, which derives the rotation
independently: the ratio is constant to nine decimal places across all 31 keys.
The keys span `4x + 3y` = 8 (at `(2,0)`) to 34 (at `(4,6)`) — 26 units over 26
distinct values, so nearly every key arrives at its own moment.

The crest whitens towards a level that is never below the colour's own
brightest channel, so it stays a *lightened* version of what it leaves behind
even for a bright mapping pushed by the host, rather than dipping below it.

This replaced the old red/green/blue/white flash test at boot, and covers the
same ground: the crest is white, so all three channels of every LED are driven
as it passes, and a dead LED now reads as a gap in a moving wave rather than in
a static field.

The animation is **blocking, deliberately**. It runs before the scan loop, so
the per-key rest calibration that opens that loop (`REST_CAL_SCANS`, ~56 ms)
still happens under a settled, static pattern. Calibrating while a bright crest
swept the board would fold the chain's own current draw — which rides the same
3V3 rail as the Hall sensors — into every key's rest level.

Two things it does not do. Boards in a tiled set each ripple **independently**:
a child now waits for its colours before starting, but it starts as soon as they
arrive rather than on a deadline shared with its siblings, so a wide grid still
shows several parallel sweeps rather than one crossing the whole instrument. A
mesh-wide version would have to agree a start tick across the tree. And it plays
at boot only — pushing a new colour map over `C`/`L`/`K` still swaps in place.
`boot_wave_play()` reads `led_background[]` live, so re-triggering it on a colour
push is one call if that turns out to be wanted.

## Xentonal pitch and colour

`Q` and `J` describe one kind of scale: the meantone diatonic, with an octave of
exactly 1200 cents, in `(w, h)` coordinates. 0.13.0 adds a second pair of maps
that describe any rank-2 tuning: any period, any generator, any MOS depth and any
layout. They are worked out by [Xentonal](#where-xentonal-comes-from), a small C
library that both the board and (soon) the companion use, so the two sides run
the same maths rather than two transcriptions of it.

- **`X` (42 bytes) is the pitch map.** It holds a tuning (exact `steps\edo`, or
  a generator in cents), a depth, a layout (two key vectors and the steps they
  play), an anchor (a key and the pitch it plays), and the reference pitch's
  cents above MIDI note 0. The last of these is where both the concert pitch
  and the register go.
- **`Y` (86 bytes) is the colour map.** It holds the same geometry, then either
  **levels** (rows of chromas, cycling through up to 8 colours) or
  **partitions** (runs of up to 255 generators each, up to 8 of them). Either
  can be wrapped to an EDO. It also says which letters to lighten, as a 32-bit
  mask counted from the reference's letter (F = 0 in the diatonic), and how far.

The byte layouts are documented in [`Core/Inc/xtmap.h`](Core/Inc/xtmap.h), next
to the code that reads them, in [`Core/Src/xtmap.c`](Core/Src/xtmap.c).

**Whichever of a pair arrived last is in use.** A `Y` replaces the `J` colours
and a later `J` brings them back, and likewise `X` and `Q`. A board boots on
the `Q` and `J` defaults, as before, so flashing 0.13.0 changes nothing until
something sends an `X` or `Y`. `i` reports which is in use: `pmap=q|xt` and
`cmap=j|xt`. A refused `X` counts toward `preject` and a refused `Y` toward
`kreject`, as the frames they stand in for would.

**The colour map crosses the mesh as its own message**, `LINK_MSG_COLORGEN_XT`
(`0x18`), carrying the same seq as a `J` block and handled the same way: beacons,
repaint on a move, and an `L` left alone until the next push. A board older than
0.13.0 doesn't know the message and ignores it, so in a mixed grid it keeps the
colours it had rather than misreading the block. `T` prints a Xentonal block's
geometry on its `MESH cgen` line (`xt tuning=steps\edo depth= K= V= anchor=`).

Both blocks carry the whole geometry. That is deliberate, and the same choice
`Q` and `J` made. Only the master sounds notes, so pitch stops there, while
colour goes to every board. A board must be able to colour itself from the one
block it receives.

### Floats, to the bit

Xentonal works in `float` (the Cortex-M4 has a single-precision FPU only), and
both blocks carry their floats as IEEE 754 bits. The companion's TypeScript copy
of Xentonal rounds every float operation separately. GCC on this chip would
otherwise fuse `a*b + c` into one `vfma`, which rounds once and can differ in
the last bit, so `xtmap.c` turns that off with
`#pragma GCC optimize ("fp-contract=off")`. Being in the source, it doesn't
depend on the IDE's build settings. Checked on the build: no `vfma` in
`xtmap.o`, and no software double routines anywhere in the image.

### Where Xentonal comes from

[`Core/Inc/xentonal.h`](Core/Inc/xentonal.h) is Xentonal's single-header build,
**copied in** rather than referenced, so this repository builds on its own
wherever it is cloned. [`Core/Inc/xentonal.version`](Core/Inc/xentonal.version)
records the Xentonal commit it came from. To update it, from a Xentonal checkout:

    tools/sync-xentonal.sh /path/to/xentonal

and commit both files together. Don't edit `xentonal.h` here.

`xtmap.c` is the only file that compiles Xentonal's implementation. It adds
about 5.8 KB of flash and 0.6 KB of RAM. CubeIDE picks up a new source file
when it regenerates `Debug/`. A `Debug/` folder generated before 0.13.0 needs
`xtmap.c` added to `Debug/Core/Src/subdir.mk` and `Debug/objects.list`, or
**Project → Clean** in the IDE.

### Host test

[`tools/test_xtmap.c`](tools/test_xtmap.c) compiles `xtmap.c` on the host:

    cc -std=gnu11 -O1 -ffp-contract=off -Wall -Wextra -I Core/Inc \
       -o /tmp/test_xtmap tools/test_xtmap.c Core/Src/xtmap.c -lm && /tmp/test_xtmap

Its main check is old against new. Any `Q` or `J` map can be restated as an `X`
or `Y` block, and the two must agree on every key of an 81 × 81 grid:
- **Pitch** within 0.01 cents. The MIDI note is identical, and the bend is
  within one count, which is the old map's own rounding of the fifth to
  millicents.
- **Colour** byte for byte.

It covers four tunings (12-, 19- and 31-EDO, and ¼-comma in cents), five old
layouts including Wicki-Hayden and a sublattice, three sets of key vectors, and
nine colour schemes: rows, lightened letters, EDO wraps, the piano scheme, and
partitions. It also checks a non-octave tuning, each origin rule on a half-step
layout where they differ, lightening keys between letters, and twenty-one
blocks that must be refused. All 1.2 million checks pass, and the test catches
each of fourteen deliberate bugs planted in `xtmap.c`.

The old maps are restated in the test from `main.c`. Unlike the companion's
cross-checks, it doesn't extract them, so a change to `pitch_for_xy` or
`colorgen_for_xy` won't show here. Those still have
[their own checks](#cross-checks).

## Companion app

A companion webapp lives in [`companion/`](companion/README.md) and talks to the
board over the CDC port documented above. It is the authoring tool for the two
things the firmware holds as parameters rather than tables — the pitch map (`P`)
and the colour generator (`K`) — and it is also the diagnostic front end for the
sensor stream, showing live per-key levels, per-key noise statistics and captured
press waveforms.

Three reasons the firmware side cares about it:

- **It is where a tuning or a colour scheme comes from.** The board ships with
  defaults that are byte-identical to the hardcoded patterns they replaced, so it
  plays and lights correctly having never met the app; but every change to either
  arrives as a `P` or `K` frame from here.
- **It is grid-aware.** It polls `T` once a second, models the mesh, and pushes
  colours addressed to boards by their absolute grid origin. A tiled set renders
  as the single continuous instrument it is.
- **It carries the only automated check on this firmware's arithmetic.** See
  [Cross-checks](#cross-checks) below.

It refuses to send commands a board is too old to understand — see
[Firmware version gating](companion/README.md#firmware-version-gating), which is
a safety mechanism rather than a courtesy.

See [`companion/README.md`](companion/README.md) for how to run it, what it
stores, and how it is built.

### Cross-checks

The firmware's pitch and colour arithmetic each exist a second time, in
TypeScript, on the other side of the wire. Two scripts in the companion hold the
two implementations to each other by extracting this repository's C **verbatim**,
compiling it on the host, and diffing it against the app:

| Script | Extracts from `main.c` | Proves |
|---|---|---|
| [`companion/scripts/check-firmware-pitch.py`](companion/scripts/check-firmware-pitch.py) | `div_round`, `pitch_for_xy`, `pitch_params_apply` | 20,088 cases over nine tunings × three layouts × six concert-pitch offsets × a four-board grid agree with the app, and the 31-EDO default is byte-identical to the step-lattice formula it replaced (124 keys) |
| [`companion/scripts/check-firmware-colors.py`](companion/scripts/check-firmware-colors.py) | `colorgen_params_t`, `floor_div`, `mod_pos`, `round_pct`, `colorgen_for_xy`, `colorgen_params_apply`, `colorgen_upgrade` | 258,912 cases over 2,088 generators × a four-board grid — accidental rows plain, symmetric and wrapped to EDOs from 5 to 90, partition schemes, the piano scheme and landmark tints — agree with the app, the default generator is byte-identical to `fill_bosanquet()` (31 keys), and twenty-two frames are accepted, refused or upgraded as intended |
| [`companion/scripts/check-firmware-scala.py`](companion/scripts/check-firmware-scala.py) | `output_params_t`, `mapped_channel`, `mapped_for_xy`, `output_params_apply` | 44,640 keys over 360 mappings (EDOs 5 to 72 × three layouts × six rotations × two anchors) × a four-board grid send the channel and note the app expects, and malformed `O` frames are refused |

Both run from the companion, and both need `clang` and Node 24:

    cd companion && npm run check:firmware && npm run check:colors

They matter because nothing at runtime can tell you the two sides agree. A board
plays a note; without these there is no way to know it is the note the app
intended. **Run them after any change to `pitch_for_xy`, `colorgen_for_xy`, their
`_apply` validators, or the `P`/`K` frame layouts** — a change on either side
that the other does not match is exactly what they exist to catch.

They are also the reason the companion lives in this repository. Extracting it
was tried, in `3db6f26`, and reverted: six of the eight commits that had ever
touched the companion also touched firmware source, and the split left these
scripts unable to find `main.c`.

### One duplication nothing checks

`led_for_sensor[]` in `Core/Src/main.c` and `LED_FOR_SENSOR` in
`companion/src/lib/layout.ts` are the same physical fact — which LED sits at
which sensor — traced from the board by hand on 2026-09-08 and written down
twice. Unlike pitch and colour, **there is no cross-check holding them
together.** Change one and you must change the other; nothing will tell you if
you don't, and the symptom is lit keys in the wrong places rather than an error.
