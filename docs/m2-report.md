# VLUU — M2 Media Engine Implementation Report

**Date:** 2026-12-15
**Scope delivered:** M2 (browser-side Media Engine) only — M0/M1 remain intact.
**Status:** Implemented, validated, awaiting owner visual acceptance before M3.

> **M2.1 update (2026-12-15):** M2 owner acceptance uncovered a GIF delta-frame
> compositing bug (transparent holes on partial frames) and re-encode size
> inflation. The fix, delta-frame encoder, regenerated benchmarks, updated E2E
> expectations and local before/after screenshots are documented in
> [`docs/m2.1-report.md`](m2.1-report.md). The M2 benchmark table below is the
> original M2 snapshot; use `docs/m2-benchmarks.json` / the M2.1 report for
> current numbers.

> Physical hardware has not arrived. M2 is entirely browser-side: every photo and
> GIF is decoded, transformed and re-encoded locally in VLUU Studio (Web Worker),
> then saved to the **simulated device**. Nothing here is a measurement of the
> ESP32-S3, its flash, PSRAM, display or playback performance.

## 1. Summary

M2 replaces the M1 raster-only editor and read-only GIF view with a complete local media pipeline for the 240 × 240 / 512 KiB device profile, without changing the approved VLUU Studio visual identity, dark theme, lime accent, responsive layout, simulator or gateway architecture.

- **Upload pipeline** — accepts JPG / PNG / animated GIF sources up to 20 MiB, validates signature, dimensions, frame count, corruption and estimated decoded memory, then optimises every valid source in a Web Worker *before* it can be added to the library. Sources stay in tab memory (staging) until the user confirms **Add**.
- **Photo engine** — real JPG/PNG decode, 240 × 240 fill/fit framing, 90° rotation, 1–3× zoom, drag/keyboard reposition, JPEG quality tuning, PNG transparency or background flattening, smooth or nearest-neighbour pixel-art resampling, pass-through of compliant originals.
- **Animated GIF engine** — real decode/compositing (partial frames, disposal 0/1/2/3, transparency), trimming, FPS resampling that preserves total duration, palette size / global vs per-frame palette / dithering controls, real re-quantisation and LZW re-encode, loop-count preservation, variable frame delays, pass-through of compliant originals.
- **Smart optimisation** — High Quality / Balanced / Maximum Storage presets plus an automatic ladder that targets 512 KiB, reports every trade-off, and explains clearly when a manual setting cannot reach the target.
- **Media Editor UX** — original vs actual optimised preview, replay both, real output statistics, presets and manual controls, trim controls, progress, Optimize / Cancel / Reset, save as new copy (default) or explicitly confirmed replace.
- **Embedded constraints** — lazy-loaded editor/engine chunks, separate worker chunk, no WASM, no CDN/API/telemetry, all assets local. Production footprint measured below.

## 2. Implementation overview

### 2.1 New and changed modules

| Area | Files |
| --- | --- |
| Media engine core (`studio/src/media/`) | `types.ts` (settings, presets, jobs, results, typed errors), `color.ts`, `timing.ts` (delay normalisation, trimming, FPS planning, centisecond quantisation), `palette.ts` (sampling, quantisation, dithering, GIF encode), `surface.ts` (OffscreenCanvas/DOM canvas, decode, transform draw, JPEG/PNG encode), `gifCodec.ts` (structure probe, memory estimate, disposal-correct decode + transform), `engine.ts` (photo/GIF optimisation, ladders, pass-through), `media.worker.ts`, `client.ts` (worker lifecycle, cancellation), `jobs.ts` (job builders + defaults), `vendor.d.ts` |
| Domain | `constants.ts` (source limits + guardrails), `validation.ts` (20 MiB source limit, 4096 px dimension limit, 1200-frame limit, 320 MiB decoded-memory estimate) |
| App | `uploadQueue.ts` (staged entries now carry preset, process state and real optimisation result; quota allocation uses actual output size), `UploadDialog.tsx` (sequential worker optimisation, progress, cancel, retry, output summary) |
| Editor | `MediaEditor.tsx` (unified photo + GIF editor), `EditorPage.tsx` (lazy `React.lazy` editor chunk), removed `RasterEditor.tsx` and `GifEditor.tsx` |
| Styles | `styles/pages.css`, `styles/components.css` (M2 editor, before/after, preset cards, upload progress/output) |
| Fixtures & tools | `studio/tests/fixtures/*` (22 files, ~5.5 MB, original synthetic), `tools/generate_m2_fixtures.mjs`, `tools/generate_m2_photos.py`, `studio/scripts/run-m2-benchmark.mjs` |
| Tests | New `mediaTiming`, `mediaColor`, `mediaJobs`, `mediaEngine` unit suites; updated `uploadQueue`, `validation`; rewritten `editor.spec.ts`; new `media-upload.spec.ts` |

### 2.2 Upload pipeline

1. File picker or drop stages `File[]` in the dialog — **nothing is written to IndexedDB yet**.
2. Each file is probed (`probeMedia`): non-empty, ≤ 20 MiB source limit, magic-byte signature, browser decode, GIF structural parse, dimension ≤ 4096 px, ≤ 1200 frames, estimated decoded memory ≤ 320 MiB. Failures become blocked rows with a specific reason.
3. Valid files are processed **one at a time in the media worker** with the Balanced preset and byte-for-byte preservation of compliant sources. Per-row progress, message, output size, compression chip and trade-off note update live.
4. **Stop optimizing** aborts the active job, terminates the worker and marks the active and queued files as cancelled; failed/cancelled rows can be retried individually.
5. Quota allocation runs on **actual optimised output sizes** (not source sizes) against the 2.0 MiB budget and 24-item cap. Files that no longer fit stay visible with the exact free/needed figures and are excluded from the commit.
6. **Add** commits the optimised blobs through the existing gateway, preserving the original library item unless the user explicitly chose replacement in the editor.
7. Preview object URLs are revoked when the dialog closes.

### 2.3 Photo engine (`processPhoto`)

- Decode with `createImageBitmap`, draw into a 240 × 240 OffscreenCanvas (DOM canvas fallback) using the shared `computeCropGeometry` maths (fill/fit, rotation, zoom, offsets). `imageSmoothingEnabled` is `true` for **Smooth (photo)** and `false` for **Pixel art (nearest)**.
- Output format JPEG or PNG. PNG keeps alpha or flattens onto the chosen background colour; JPEG always fills transparent/fitted areas with the background colour.
- JPEG quality is a 0.40–1.00 slider (preset defaults 0.92 / 0.84 / 0.68). With auto-tune enabled, a quality ladder steps down in 8% increments to 0.40 until the output is ≤ 512 KiB, keeping the smallest candidate and reporting `JPEG quality reduced N% → M%`.
- PNG uses a single real canvas encode (no fake metadata edits).
- **Pass-through rule:** when preservation is enabled, the source is already 240 × 240 and ≤ 512 KiB, and the requested settings would not change pixels or format (default transform; PNG stays PNG with transparency kept; JPEG stays JPEG), the original bytes are returned untouched (`passthrough: true`, `Original bytes kept`). Any explicit framing, rotation, zoom, format change or flattening forces a real re-encode.
- Unreachable cases produce explicit messages (PNG above limit → switch to JPEG; JPEG still above limit at lowest quality → try Maximum Storage).

### 2.4 Animated GIF engine

- **Probe:** `readGifStructure` uses `omggif` to validate canvas ≤ 4096 px, ≤ 1200 frames, frame rectangles inside the logical screen, and computes per-frame delays, total duration, loop count and disposal modes. 0/1 cs delays use the browser 100 ms fallback.
- **Memory guard:** before allocating, estimated bytes = `width × height × 4 × 2 + outputFrames × 240 × 240 × 4`; above 320 MiB the job fails with a typed `memory` error quoting the estimate and limit.
- **Timeline:** trimming clips overlapping frames proportionally to the exact `[start, end)` window; `planFps` resamples to 5/10/12/15/20 FPS or original timing, never duplicates frames, derives delays from cumulative centisecond boundaries and preserves total duration within ±5 ms unless trimmed.
- **Compositing:** frames are decoded and composited onto a source-sized RGBA surface, applying the previous frame's disposal (keep / clear rect / restore previous snapshot) before blitting partial frame rectangles with 1-bit transparency. Only frames needed by the trim window are decoded.
- **Transform:** each composited frame is drawn into a 240 × 240 surface with the shared crop/zoom/rotate maths, smooth or nearest-neighbour, onto the background or preserving transparency.
- **Encode:** real per-frame quantisation with `gifenc` (Floyd–Steinberg serpentine dithering or nearest palette mapping) and real LZW output; palette size 16/32/64/128/256; per-frame or shared global palette built from sampled opaque pixels; optional 1-bit transparency (reserved palette slot, disposal 2); loop count copied from the source (infinite, finite or play-once). No metadata-only "optimisation".
- **Pass-through rule:** preservation enabled, default transform, no trim, original timing and transparency kept → original bytes returned untouched. Any explicit edit forces a real re-encode.

### 2.5 Smart optimisation

| Preset | JPEG quality | GIF palette | Palette mode | Dither | GIF FPS cap |
| --- | --- | --- | --- | --- | --- |
| High Quality | 0.92 | 256 | per-frame | on | original |
| Balanced (default) | 0.84 | 128 | per-frame | off | original |
| Maximum Storage | 0.68 | 64 | global | off | 12 FPS (duration preserved) |

When auto-tune is on and the first attempt exceeds 512 KiB, the GIF ladder degrades in this order, stopping at the first result ≤ 512 KiB: drop dither → per-frame to global palette → halve palette (256 → 16) → reduce FPS through 20/15/12/10/5 below the source rate (total duration preserved). Every applied step is reported in the UI. If even the smallest ladder step cannot reach 512 KiB, the result is kept, marked **Over target / target missed**, and the editor explains what to adjust (trim or lower frame rate manually). No silent truncation or invalid output is produced.

### 2.6 Media Editor UX

- Two-column workspace on desktop, single column on mobile: live framing canvas (drag, arrow keys, Shift+arrows), **Before / After** panels showing the original source and the actual encoded output blob, **Replay both**, output caption with real size.
- Controls: preset cards, Auto-tune toggle, Keep-compliant-originals toggle, framing, rotate, zoom, rendering mode; GIF trim start/end sliders + reset + readout, target FPS, palette size, palette mode, dither, keep transparency, background colour; Photo format (JPEG/PNG), quality, keep transparency, background colour.
- Output details: original/output resolution, original/actual output size, compression (or `Original bytes kept`), frame count, animation duration, effective FPS, loop, trim range, rendering mode, preset, effective settings summary, processing time/attempts.
- Actions: **Optimize**, **Cancel** while running, **Reset**, save as new copy (default name `<name> 240`), **Replace original…** with an explicit inline confirmation (`Confirm replace` / `Keep copy only`). Copy creation and replacement both go through the existing gateway (`addMedia` / `replaceMedia`), which checks the 2 MB budget atomically and restores the previous blob if persistence fails.
- Optimisation auto-runs 300 ms after load or a settings change; manual **Optimize** re-runs on demand. Save is disabled while a run is in flight or the displayed result is stale.

### 2.7 Worker, cancellation and memory guardrails

| Guardrail | Value | Where enforced |
| --- | --- | --- |
| Source file limit | 20 MiB per file | `validation.ts` (probe) |
| Device per-file limit | 512 KiB | gateway validation + engine target |
| Output dimensions | 240 × 240 (no upscaling beyond target) | engine |
| Source dimensions | ≤ 4096 px (GIF logical screen and raster) | `validation.ts` + `gifCodec.ts` |
| GIF frame count | ≤ 1200 frames | `validation.ts` + `gifCodec.ts` |
| Estimated decoded memory | ≤ 320 MiB | `validation.ts` + `gifCodec.ts` |
| Library budget / items | 2.0 MiB / 24 items (simulator defaults) | gateway + upload allocation |
| Thread isolation | All decode/transform/encode runs in `media.worker.ts` (module worker); main thread only draws the 720 px framing preview | `client.ts` / `media.worker.ts` |
| Cancellation | `AbortSignal` → `cancelMediaJobs()` terminates the worker and rejects all pending jobs with `MediaEngineCancelledError`; a fresh worker is created for the next job | `client.ts`, `UploadDialog`, `MediaEditor` |
| Lazy loading | Editor (`MediaEditor`), engine chunk, surface chunk and worker are loaded only when needed | `EditorPage.tsx`, `client.ts` |
| Staging | Sources never leave the tab until Add/Save; object URLs revoked on close/unmount | `uploadQueue.ts`, dialogs |

### 2.8 Dependency evaluation

| Library | Version (exact pin) | License | Dependencies | Role | Bundle contribution (min+gzip) | Browser support |
| --- | --- | --- | --- | --- | --- | --- |
| `omggif` | 1.0.10 | MIT | none | GIF structural parse + frame decode (`GifReader`) | inside worker/engine chunk | Pure JS, works in workers and all modern browsers |
| `gifenc` | 1.0.3 | MIT | none | Colour quantisation, palette mapping/dithering, LZW GIF encoding | inside worker/engine chunk | Pure JS, works in workers and all modern browsers |

- Both are small, single-purpose, zero-dependency pure-JS libraries; `gifenc` provides fast quantisation and a real LZW encoder, `omggif` provides a small battle-tested GIF reader. Ambient types were added in `src/media/vendor.d.ts` because neither ships TypeScript declarations.
- **Alternatives considered:** native `<img>` playback (kept for previews, but cannot decode frames or re-encode), `ffmpeg.wasm` (multi-megabyte WASM + memory cost, overkill for 240 × 240), writing a GIF encoder/decoder from scratch (high risk, no benefit), `gif.js` (older worker wrapper, larger, less control over palettes/dithering).
- **Maintenance risk (acknowledged):** both projects have a low release cadence. They are isolated behind `src/media/gifCodec.ts` and `src/media/palette.ts`; replacing a codec only touches those modules. Versions are exact-pinned in `studio/package.json` and resolved in `package-lock.json`.
- No WASM is emitted. The runtime bundle contains no CDN, analytics, API or cloud calls.

## 3. Benchmarks

**How to reproduce:** from `studio/`, `npm run benchmark` starts Vite, launches headless Chrome via Playwright, imports the real engine modules and runs every case through the real Web Worker, validates output structure, writes `docs/m2-benchmarks.json` and prints the table. Fixtures are original synthetic files generated by `node tools/generate_m2_fixtures.mjs` and `python tools/generate_m2_photos.py`.

**Environment:** Chrome (Playwright `channel=chrome`, headless) on the development machine, Windows, Node 22.22.2. Timings are single-run wall-clock figures inside the worker and vary with hardware and browser version; they are **not** device timings.

**About `emerald-doom-synthetic.gif`:** the owner's 240 × 240 Emerald Doom GIF (~84.9 KiB, 48 frames, 3 s) is third-party character media and is neither committed nor measured here. `emerald-doom-synthetic.gif` is an original procedurally generated stand-in with the same display profile (240 × 240, 48 frames, 3.0 s, 16-colour palette, loop ∞, 105.4 KiB). No result in this report is claimed for the owner's file.

Rows ending in `:probe` are rejected by the UI validation probe; the matching engine row forces the engine to decode the same bytes with deliberately non-compliant placeholder metadata so its own error mapping is verified too.

| Case | Source | Output | Frames | Duration | Time | Ratio | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| emerald-synthetic-passthrough | 240×240 105.4 KiB · 48f · 3.00 s | 240×240 105.4 KiB | 48→48 | 3.00 s | 0 ms | preserved | pass-through · 16.0 fps · target met |
| emerald-synthetic-reencode | 240×240 105.4 KiB · 48f · 3.00 s | 240×240 112.9 KiB | 48→48 | 3.00 s | 221 ms | +7% | 16.0 fps · target met |
| emerald-synthetic-high-reencode | 240×240 105.4 KiB · 48f · 3.00 s | 240×240 112.9 KiB | 48→48 | 3.00 s | 313 ms | +7% | 16.0 fps · target met |
| emerald-synthetic-maxstorage | 240×240 105.4 KiB · 48f · 3.00 s | 240×240 83.0 KiB | 48→36 | 3.00 s | 74 ms | −21% | 12.0 fps · target met |
| large-1080-gif-balanced | 1080×1080 927.0 KiB · 24f · 1.44 s | 240×240 240.8 KiB | 24→24 | 1.44 s | 492 ms | −74% | 16.7 fps · target met |
| large-1080-gif-high | 1080×1080 927.0 KiB · 24f · 1.44 s | 240×240 401.1 KiB | 24→24 | 1.44 s | 665 ms | −57% | 16.7 fps · target met |
| noisy-240-over512-balanced | 240×240 920.5 KiB · 16f · 1.28 s | 240×240 445.4 KiB | 16→13 | 1.28 s | 236 ms | −52% | 10.2 fps · target met · palette 128→16, per-frame→global, 12.5→10 FPS (duration preserved) |
| noisy-240-over512-high | 240×240 920.5 KiB · 16f · 1.28 s | 240×240 445.4 KiB | 16→13 | 1.28 s | 385 ms | −52% | 10.2 fps · target met · palette 256→16, per-frame→global, dither off, 12.5→10 FPS |
| noisy-manual-unreachable | 240×240 920.5 KiB · 16f · 1.28 s | 240×240 945.5 KiB | 16→16 | 1.28 s | 80 ms | +3% | 12.5 fps · **TARGET MISSED** (manual high settings) |
| variable-delays-balanced | 160×160 2.5 KiB · 6f · 0.80 s | 240×240 8.0 KiB | 6→6 | 0.80 s | 19 ms | +222% | 7.5 fps · target met |
| variable-delays-trim-200-600 | 160×160 2.5 KiB · 6f · 0.80 s | 240×240 4.1 KiB | 6→3 | 0.40 s | 10 ms | +66% | 7.5 fps · target met |
| variable-delays-fps-10 | 160×160 2.5 KiB · 6f · 0.80 s | 240×240 8.0 KiB | 6→6 | 0.80 s | 18 ms | +222% | 7.5 fps · target met (source already below 10 FPS) |
| variable-delays-fps-5 | 160×160 2.5 KiB · 6f · 0.80 s | 240×240 5.4 KiB | 6→4 | 0.80 s | 15 ms | +116% | 5.0 fps · duration preserved |
| transparent-keep | 240×240 7.1 KiB · 8f · 0.80 s | 240×240 7.1 KiB | 8→8 | 0.80 s | 0 ms | preserved | pass-through · 10.0 fps · target met |
| transparent-flatten | 240×240 7.1 KiB · 8f · 0.80 s | 240×240 7.9 KiB | 8→8 | 0.80 s | 20 ms | +11% | 10.0 fps · target met |
| partial-disposal-finite | 240×240 5.2 KiB · 8f · 0.96 s | 240×240 5.2 KiB | 8→8 | 0.96 s | 0 ms | preserved | pass-through · 8.3 fps · loop 2 preserved |
| partial-disposal-finite-reencode | 240×240 5.2 KiB · 8f · 0.96 s | 240×240 22.0 KiB | 8→8 | 0.96 s | 43 ms | +324% | 8.3 fps · target met |
| high-frame-count-reencode | 240×240 227.1 KiB · 200f · 4.00 s | 240×240 254.7 KiB | 200→200 | 4.00 s | 514 ms | +12% | 50.0 fps · target met |
| high-frame-count-fps-10 | 240×240 227.1 KiB · 200f · 4.00 s | 240×240 50.9 KiB | 200→40 | 4.00 s | 226 ms | −78% | 10.0 fps · duration preserved |
| high-frame-count-maxstorage | 240×240 227.1 KiB · 200f · 4.00 s | 240×240 60.0 KiB | 200→48 | 4.00 s | 186 ms | −74% | 12.0 fps · duration preserved |
| pixel-art-gif-nearest | 96×96 4.0 KiB · 4f · 0.40 s | 240×240 16.0 KiB | 4→4 | 0.40 s | 11 ms | +300% | 10.0 fps · target met |
| pixel-art-gif-smooth | 96×96 4.0 KiB · 4f · 0.40 s | 240×240 21.0 KiB | 4→4 | 0.40 s | 14 ms | +423% | 10.0 fps · target met |
| zero-delay-normalized | 120×120 0.8 KiB · 3f · 0.30 s | 240×240 3.3 KiB | 3→3 | 0.30 s | 10 ms | +288% | 10.0 fps · 0/1 cs → 100 ms fallback |
| corrupt-gif:probe | corrupt.gif | — | — | — | 3 ms | error: corrupt | GIF could not be decoded: Unknown gif block: 0xb8 |
| corrupt-gif | corrupt.gif | — | — | — | 5 ms | error: corrupt | GIF could not be decoded: Unknown gif block: 0xb8 |
| truncated-gif:probe | truncated.gif | — | — | — | 3 ms | error: corrupt | GIF could not be decoded: Invalid block size |
| truncated-gif | truncated.gif | — | — | — | 3 ms | error: corrupt | GIF could not be decoded: Invalid block size |
| oversized-memory-gif | oversized-memory.gif | — | — | — | 4 ms | error: memory | Needs about 321 MB of working memory (limit 320 MB) |
| too-many-frames-gif:probe | too-many-frames.gif | — | — | — | 3 ms | error: too_large | GIF has 1201 frames. The browser processing limit is 1200 frames. |
| too-many-frames-gif | too-many-frames.gif | — | — | — | 3 ms | error: too_large | GIF has 1201 frames. The browser processing limit is 1200 frames. |
| photo-large-jpg-balanced | 1600×1200 752.7 KiB | 240×240 9.2 KiB | — | — | 19 ms | −99% | target met |
| photo-large-jpg-high | 1600×1200 752.7 KiB | 240×240 14.0 KiB | — | — | 19 ms | −98% | target met |
| photo-large-jpg-maxstorage | 1600×1200 752.7 KiB | 240×240 5.8 KiB | — | — | 18 ms | −99% | target met |
| photo-large-jpg-manual-q95 | 1600×1200 752.7 KiB | 240×240 19.5 KiB | — | — | 16 ms | −97% | target met |
| photo-large-png-balanced | 1080×1080 2465.6 KiB | 240×240 122.2 KiB | — | — | 21 ms | −95% | target met |
| photo-large-png-to-jpeg | 1080×1080 2465.6 KiB | 240×240 8.2 KiB | — | — | 19 ms | −100% | target met |
| photo-alpha-png-keep | 512×512 12.0 KiB | 240×240 37.9 KiB | — | — | 5 ms | +215% | target met |
| photo-alpha-png-flatten | 512×512 12.0 KiB | 240×240 32.4 KiB | — | — | 5 ms | +169% | target met |
| photo-alpha-to-jpeg | 512×512 12.0 KiB | 240×240 5.4 KiB | — | — | 4 ms | −55% | target met |
| photo-portrait-fit-rotate | 480×720 50.8 KiB | 240×240 3.3 KiB | — | — | 4 ms | −94% | target met |
| photo-portrait-zoom-crop | 480×720 50.8 KiB | 240×240 7.0 KiB | — | — | 4 ms | −86% | target met |
| photo-pixel-png-nearest | 96×96 0.8 KiB | 240×240 5.9 KiB | — | — | 2 ms | +671% | target met (nearest-neighbour) |
| photo-pixel-png-smooth | 96×96 0.8 KiB | 240×240 40.2 KiB | — | — | 3 ms | +5179% | target met (smooth) |
| photo-small-240-passthrough | 240×240 6.7 KiB | 240×240 6.7 KiB | — | — | 0 ms | preserved | pass-through · target met |
| photo-too-wide | 5000×200 3.6 KiB | 240×240 2.8 KiB | — | — | 7 ms | −22% | target met (source dimension over UI limit; engine still handles it) |
| photo-corrupt:probe | photo-corrupt.jpg | — | — | — | 3 ms | error: corrupt | The source image could not be decoded. |
| photo-corrupt | photo-corrupt.jpg | — | — | — | 4 ms | error: corrupt | The image could not be decoded. The file may be corrupted or use an unsupported variant. |

**Key observations**

- Compliant media is preserved byte-for-byte in 0 ms (emerald synthetic, transparent GIF, partial-disposal GIF, 240 × 240 JPG).
- Oversized GIFs are genuinely re-encoded: 1080 × 1080 → 240 × 240 at 240.8 KiB (−74%, 492 ms); 920.5 KiB noisy GIF → 445.4 KiB (−52%) with palette + frame-rate trade-offs reported.
- FPS reduction preserves total duration exactly in the measured cases (e.g. 200 → 40 frames, 4.00 s → 4.00 s; 16 → 13 frames, 1.28 s → 1.28 s).
- Nearest-neighbour pixel-art resampling produces smaller PNG output than smooth scaling (5.9 KiB vs 40.2 KiB for the 96 × 96 pixel fixture).
- Re-encoding already-optimal sources can grow them (e.g. +222% for a 160 × 160 GIF upscaled to 240 × 240; +324% for the partial-frame fixture) — this is why compliant sources pass through untouched unless the user forces edits.
- All benchmark GIF outputs were re-read with the independent `omggif` reader and matched reported frame count, duration, loop count and valid disposal modes; photo outputs were checked for JPEG/PNG magic bytes.

## 4. Production bundle footprint & deployment constraints

Measured from `npm run build` (`studio/dist/`, Vite 8.4.3, gzip level 9):

| Asset | Raw bytes | Gzip bytes | Loading |
| --- | --- | --- | --- |
| `assets/index-*.js` (React + shell + pages) | 330,228 (322.5 KiB) | 98,379 (96.1 KiB) | Initial |
| `assets/style-*.css` | 59,861 (58.5 KiB) | 11,106 (10.8 KiB) | Initial |
| `index.html` | 822 | 461 | Initial |
| `assets/MediaEditor-*.js` | 30,240 (29.5 KiB) | 7,445 (7.3 KiB) | Lazy — first editor open |
| `assets/engine-*.js` (incl. gifenc + omggif) | 31,306 (30.6 KiB) | 11,817 (11.5 KiB) | Lazy — first media job |
| `assets/surface-*.js` | 1,831 (1.8 KiB) | 853 | Lazy — first editor open |
| `assets/media.worker-*.js` | 34,701 (33.9 KiB) | 13,013 (12.7 KiB) | Separate module worker — first job |
| Fonts (`manrope`, `jetbrains-mono` woff2) | 64,936 (63.4 KiB) | 64,997 | Initial UI |
| Demo media (`public/demo/*`, 5 seeded assets) | 341,036 (333.0 KiB) | 308,092 | Seeded into IndexedDB on first run |
| `favicon.svg` | 303 | 221 | Initial |
| **Application code + HTML + CSS + worker (no fonts/demo)** | **488,989 (477.5 KiB)** | **143,074 (139.7 KiB)** | |
| **Total `dist/` (incl. fonts + demo media)** | **895,264 (874.3 KiB)** | **516,384 (504.3 KiB)** | |

- **No WASM** is emitted. The GIF codec is pure JS inside the worker/engine chunk.
- **Initial route payload** (index JS + CSS + HTML + favicon, excluding fonts/demo): 391,214 B raw / 110,167 B gzip (≈ 107.6 KiB).
- **Editor and engine are lazy**: entering the dashboard without opening the editor does not download `MediaEditor`, `engine` or `surface`; the worker is only created on the first optimisation.

### Comparison with the draft firmware partition layout

`firmware/partitions/vluu_4mb.csv` (still **draft, unvalidated**): `app0` at `0x10000` size `0x140000` (**1,310,720 B = 1.25 MiB**); `littlefs` at `0x150000` size `0x2A0000` (**2,752,512 B = 2.625 MiB**); `nvs` 20 KiB; `otadata` 8 KiB; `coredump` 64 KiB.

| Option | What ships | Footprint | Trade-off |
| --- | --- | --- | --- |
| **A — Current approved architecture (kept): separate local browser Studio** | Full Studio SPA served locally by Vite or a future device AP; firmware stays focused on playback + REST API | App code 477.5 KiB raw / 139.7 KiB gzip (+ fonts 63.4 KiB, demo 333 KiB seeded only in simulator) | No firmware flash cost for the editor; requires a browser for authoring (by design). M3 firmware binary still has the full 1.25 MiB `app0` for itself. |
| **B — Lightweight embedded build** (not implemented; decision for M3) | Separate Vite entry with library, upload-to-device, settings only — no editor, engine, worker, demo seeding or heavy fonts | Would remove ~98 KiB raw of lazy JS + worker + 333 KiB demo seed; initial shell would still be ~300 KiB raw / ~90 KiB gzip | Smaller device-served UI and less flash/RAM pressure, but users lose in-browser editing on the device AP; requires a second build target and M3 work. |
| **C — Serve full Studio from device LittleFS** (not implemented; not recommended without owner approval) | Full SPA stored on device flash | ~477.5 KiB raw (or ~140 KiB gzip + decompression support) out of 2.625 MiB LittleFS | Consumes ~18% of the provisional LittleFS media partition (raw) before any media is stored, and needs gzip serving or larger flash usage; contradicts the 2.0 MiB media budget assumptions. |

M2 does **not** silently change the approved architecture: Studio remains a standalone local browser app with the simulator; the firmware scaffold is untouched.

## 5. Test matrix & validation

### 5.1 Automated checks

| Check | Command | Result |
| --- | --- | --- |
| TypeScript strict | `npm run typecheck` | Pass |
| ESLint (zero warnings) | `npm run lint` | Pass |
| Unit / component tests | `npm run test` | **12 files, 172 tests passed** |
| Production build | `npm run build` | Pass (Vite 8.4.3, 69 modules) |
| End-to-end (Chrome, desktop 1440×960 + mobile 390×844 @2x) | `npm run test:e2e` | See final run below |
| Benchmark harness | `npm run benchmark` | 47 rows written to `docs/m2-benchmarks.json` |

Unit suites most relevant to M2: `mediaTiming` (delay normalisation, trim clipping, FPS planning incl. 48 → 36 @ 12 FPS with 3.0 s preserved, centisecond quantisation), `mediaColor` (hex parsing/normalisation), `mediaJobs` (presets, sanitisation, job creation), `mediaEngine` (photo quality ladder, GIF ladder, encode + read-back round trip with transparency/disposal/loop/dither, corrupt/out-of-screen/too-many-frames rejection, memory guard, trim errors, pass-through vs explicit-edit re-encode), `uploadQueue` (output-size quota allocation, job creation, output metadata/blob/filename), `validation` (20 MiB source limit, 4096 px limit, 1200-frame and decoded-memory probe rejection).

### 5.2 Required test matrix → coverage

| Required case | Where covered |
| --- | --- |
| Small optimised 240 × 240 GIF | E2E upload (`emerald-doom-synthetic.gif`, pass-through, added and reopened) + benchmark |
| Large 1080 × 1080 GIF | E2E upload (`large-1080.gif` → 241 KB, −74%) + benchmark |
| GIF source > 512 KiB | E2E upload (`noisy-240-over512.gif` → 445 KB with trade-offs) + E2E editor zoom auto-tune + benchmark |
| Variable frame durations | E2E upload (`variable-delays.gif`, 6 frames, 800 ms) + unit timing tests + benchmark |
| Transparent GIF | E2E upload (pass-through) + benchmark keep/flatten + unit transparency round-trip |
| Partial-frame GIF with different disposal modes | E2E upload (`partial-disposal-finite.gif`, loop 2×) + benchmark + unit disposal tests |
| Finite and infinite loop GIFs | E2E (`loops ∞` and `loops 2×`) + unit loop-count round-trip |
| High-frame-count GIF | E2E upload (200 frames, 4.0 s) + benchmark FPS-10 / Max Storage re-encodes |
| Corrupted / malformed GIF | E2E upload (`corrupt.gif`, `truncated.gif`) + unit + benchmark probe & engine rows |
| Oversized / excessive decoded-memory input | E2E upload (`oversized-memory.gif`, `too-many-frames.gif`, `photo-too-wide.png`) + unit validation |
| Pixel-art nearest-neighbour resizing | E2E editor mode toggle + zoom re-encode; benchmark photo & GIF nearest vs smooth |
| JPG and PNG crop / resize | E2E upload (1600×1200 JPG, 1080×1080 PNG) + E2E editor rotate/zoom/fit; benchmark portrait fit/rotate/zoom |
| Animation trimming | E2E editor trim readout/stat + benchmark trim 200–600 ms + unit trim tests |
| FPS reduction with duration preservation | E2E editor 16→14 frames at 1.4 s, trim to 700 ms; benchmark 200→40 at 4.00 s + unit `planFps` |
| Processing cancellation | E2E upload Stop optimizing → cancelled rows + retry; unit cancellation of encoder; worker termination |
| Insufficient storage | E2E upload 4 × 445 KB copies → 3 added, 1 "won't fit" + unit quota allocation |
| Persistence after refresh | E2E upload, photo copy, replace and GIF copy tests all reload and re-verify |
| Mobile and desktop workflows | Every Playwright spec runs in both `desktop` and `mobile` projects |
| Pass-through byte-for-byte | E2E (`Original bytes kept`) + unit (`result.bytes` equals source) + benchmark |

### 5.3 End-to-end run

The full suite (`npx playwright test --trace=off`, artifacts directed to a temp directory because the local sandbox blocks bulk deletion inside `test-results/`) was executed on both projects after the final code changes. Result: **42 passed (21 desktop + 21 mobile), 0 failed, 2.5 minutes**, with no uncaught browser errors (every spec asserts an empty console/page-error list). Specs: `overview`, `library`, `editor` (6 M2 flows), `media-upload` (4 M2 pipeline flows), `upload`, `settings`, `device`.

### 5.4 Reproducing fixtures

```bash
node tools/generate_m2_fixtures.mjs   # deterministic GIF fixtures (omggif, seeded PRNG)
python tools/generate_m2_photos.py    # deterministic JPG/PNG fixtures (Pillow)
```

## 6. Known limitations

- **Re-encode can grow already-optimal files.** GIF output is rebuilt from composited RGBA frames (full-frame LZW, no cross-frame delta optimisation), so forcing a re-encode of an already small source can increase size (see benchmark `+222%` / `+324%` cases). Compliant sources pass through untouched by default; the editor shows the real larger size and the `larger` label before saving.
- **Browser limits are policy guardrails.** 20 MiB source, 4096 px, 1200 frames and 320 MiB estimated decoded memory are fixed browser-side limits; they are not derived from ESP32-S3 RAM. The memory figure is an estimate and cannot guarantee the browser will not still run out of memory on an extreme device.
- **No WASM / WebCodecs.** JPEG/PNG encoding uses the browser canvas encoder, so exact byte sizes vary slightly between browsers/versions; benchmarks were measured in Chrome. PNG "optimisation" is a real canvas re-encode, not a lossless PNG optimiser.
- **Editor edits library items** (already 240 × 240 and ≤ 512 KiB). Automatic trade-offs and the unreachable-target message therefore mainly appear when a user forces higher-quality re-encodes after zooming/framing (verified in E2E with the synthetic emerald fixture) or with near-limit sources.
- **Rendering-mode toggle at 1:1** on a compliant 240 × 240 item still passes through byte-for-byte because no resampling occurs at 1:1; zooming or rotating applies the chosen nearest/smooth resampling.
- **GIF loop count is preserved, not edited** in the editor; trimming, FPS, palette size/mode, dithering, transparency/background and rendering mode are editable.
- **Benchmark timings** are single-run figures on the development machine and will vary; they are not firmware decode/playback timings.
- **Owner media not tested.** The owner's Emerald Doom GIF was not available in the repository and is not committed; all results use clearly labelled synthetic fixtures.
- **Hardware remains unverified.** Flash/PSRAM size, LittleFS capacity, firmware binary size, SPI bandwidth, display behaviour and GIF playback performance on the ESP32-S3 are all unverified; M3 has not started.

## 7. Hardware assumptions relevant to M2

- ESP32-S3 Super Mini with 4 MB flash and 2 MB PSRAM is **assumed, not verified**. The 512 KiB per-file limit, 2.0 MiB media budget and 24-item cap remain provisional simulator policy defaults (see `docs/hardware-assumptions.md`).
- No physical measurement, flashing, battery or charging step was performed. Never connect or charge a LiPo cell until the board revision, charger IC, protection circuit and current limits are verified.

## 8. Running locally, screenshots and files

- **Local URL:** `http://127.0.0.1:5173/` (`npm run dev` from the repo root or `studio/`).
- **Screenshots (updated for M2):** `screenshots/desktop-overview.png`, `desktop-library.png`, `desktop-upload.png` (real optimised outputs + trade-offs), `desktop-editor.png` (photo editor with before/after preview), `desktop-editor-gif.png` (GIF editor), `desktop-settings.png`, and the matching `mobile-*.png` captures at 390 × 844 @2x.
- **Benchmark data:** `docs/m2-benchmarks.json` (generated by `npm run benchmark`).
- **Fixtures:** `studio/tests/fixtures/` with its own `README.md`; generators in `tools/`.
- **Removed:** M1 `RasterEditor.tsx` / `GifEditor.tsx` (replaced by `MediaEditor.tsx`). M1 E2E `editor.spec.ts` was rewritten for the M2 UX; `upload.spec.ts` continues to pass unchanged.
