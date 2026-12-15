# VLUU Architecture

Status: **M0 + M1 + M2 + M2.1 + M3 implemented.** Embedded ESP32-S3 firmware, LittleFS dashboard image, and Studio `HttpGateway` compile and pass host-side + mock integration verification. Physical hardware has not arrived; physical bring-up begins in M4.

## 1. System context

```text
┌──────────────────────────── phone / laptop browser ────────────────────────────┐
│  VLUU Studio (static SPA, no backend, no CDN)                                   │
│                                                                                │
│   UI shell ── pages ── domain rules ── VluuGateway ──┬── SimulatorGateway (M1)  │
│       │                                              │      └─ IndexedDB         │
│       └── Media Editor (lazy) ── media client ──► Web Worker (M2 media engine)  │
│                                                  decode · transform · encode    │
│                                                      └── HttpGateway (M3)       │
└────────────────────────────────────────────────────────────────────────────────┘
                                                               │ Wi-Fi AP (on demand)
                                                               ▼  http://192.168.4.1
┌──────────────────────────── VLUU device (ESP32-S3) ───────────────────────────┐
│  LittleFS media + Preferences/NVS settings ─ REST API ─ playback engine ─ LCD  │
│  Buttons (prev/next) ─ sleep / brightness / slideshow state machine             │
└────────────────────────────────────────────────────────────────────────────────┘
```

The device is designed to work standalone. The browser is a maintenance and authoring surface, not a dependency. Once media and settings are on the device, playback continues without Wi-Fi, a phone, or any network.

## 2. Studio layers

| Layer | Location | Responsibility |
| --- | --- | --- |
| Domain | `studio/src/domain/` | Pure rules: limits, file signature detection, name normalisation, GIF parsing, crop geometry, formatting. No React, no storage, no DOM shell. |
| Media engine | `studio/src/media/` | Browser-side photo/GIF processing: structure probe, timing maths, palette/dither/LZW encode, canvas transform + JPEG/PNG encode, optimisation ladders, pass-through rules, typed errors, Web Worker entry and client (`AbortSignal` cancellation, lazy worker creation). No React, no storage. |
| Transport contract | `studio/src/transport/types.ts` | `VluuGateway` command interface and typed `GatewayError`. The only surface the UI uses to read or mutate device state. |
| Simulator transport | `studio/src/transport/simulator/` | In-browser virtual device: state machine, validation, persistence, demo seeding. |
| Real-device transport | `studio/src/transport/http/` | HTTP implementation of `VluuGateway` against `/api/v1/*` with blob caching, safe `GET` retry, upload progress, playback control, health checks, and confirmed factory reset. Auto-selected on `192.168.4.1`, embedded builds (`VITE_VLUU_TRANSPORT=device`), or `?transport=device`. |
| App/state | `studio/src/app/` | `StudioProvider` bootstraps the gateway, exposes actions, handles errors/toasts, runs slideshow + sleep timers, hash routing, upload staging + optimisation coordination (`uploadQueue.ts`). |
| Presentation | `studio/src/components/`, `studio/src/pages/` | Shell, device mockup, panels, dialogs, four pages. The media editor is lazy-loaded (`React.lazy`) so the engine/client modules are not part of the initial route bundle. |

### Gateway boundary

```ts
interface VluuGateway {
  readonly kind: 'simulator' | 'device';
  init(): Promise<StudioSnapshot>;
  getSnapshot(): StudioSnapshot;
  subscribe(listener: (snapshot: StudioSnapshot) => void): () => void;
  addMedia(input: NewMediaInput): Promise<StudioSnapshot>;
  replaceMedia(id: string, input: ReplaceMediaInput): Promise<StudioSnapshot>;
  renameMedia(id: string, name: string): Promise<StudioSnapshot>;
  deleteMedia(id: string): Promise<StudioSnapshot>;
  reorderMedia(orderedIds: string[]): Promise<StudioSnapshot>;
  setActiveMedia(id: string | null): Promise<StudioSnapshot>;
  updateSettings(patch: Partial<DeviceSettings>): Promise<StudioSnapshot>;
  reset(): Promise<StudioSnapshot>;
}
```

- The UI never imports IndexedDB, `fetch`, or simulator internals. It only consumes `StudioSnapshot` and calls gateway commands.
- `createGateway()` selects `HttpGateway` when built for the device (`VITE_VLUU_TRANSPORT=device`), served from `192.168.4.1`, or explicitly requested via `?transport=device[&deviceUrl=…]`; otherwise it returns `SimulatorGateway` so browser-only operation without hardware remains intact.
- `reset()` is a simulator maintenance operation (`HttpGateway.reset()` reports `unsupported`). Real-device factory reset uses `factoryReset(confirmationToken)` (`POST /api/v1/factory-reset` with explicit `RESET-VLUU` confirmation).
- `MediaItem` carries a `Blob`; the UI creates and revokes object URLs at the component boundary. `HttpGateway` caches blobs by `(id, size, updatedAt, kind)` across refreshes to minimize AP traffic.

### Simulator state and persistence

```ts
interface StudioSnapshot {
  device: DeviceInfo;        // id, SSID, target address, display, simulated storage budget
  media: MediaItem[];        // in explicit playback order
  activeId: string | null;   // media shown on the virtual display
  settings: DeviceSettings;  // brightness, sleep timeout, slideshow
  revision: number;          // monotonic, in-memory only
}
```

- IndexedDB database `vluu-studio` (version 1) has two object stores: `kv` (one `state` record) and `blobs` (media id → `Blob`). Metadata and blobs are separated so state updates do not re-copy media.
- On first launch (or after **Reset simulator**), the gateway seeds five original demo assets from `public/demo/`. Seeding validates GIFs with the shared parser and skips assets that fail to load.
- On load, metadata is reconciled against stored blobs: missing blobs are dropped, unknown ids are ignored, and `activeId` falls back to the first item.
- Mutations are serialised through an internal queue. Each mutation updates the snapshot, notifies subscribers, and persists state. If persistence fails, the gateway rolls back and throws `GatewayError('storage')`, which the UI surfaces as an error toast.
- State is scoped to the current origin. `http://127.0.0.1:5173` and `http://127.0.0.1:4173` are different origins and keep separate simulator data.

### Playback, sleep and input simulation

- **Selected media**: `activeId`. Selecting in the library sets it; deleting the active item selects its successor (or predecessor if it was last).
- **Slideshow**: while enabled, the provider advances `activeId` every 3/5/10/30 s using the live gateway snapshot, wrapping at the end. It runs only while the Studio tab is open and the virtual screen is awake. This is a simulator convenience; the real device will own playback timing in M3.
- **GIFs**: the simulator displays GIFs through native `<img>` playback, so the file's own loop count controls looping. Frame timing and loop count are parsed for display and preserved untouched. M2's engine can re-encode GIFs (trim, FPS, palette, transparency) while preserving the source loop count; a per-asset loop-count override is still not offered.
- **Sleep**: the virtual screen sleeps after the configured idle timeout (15 s, 30 s, 1 min, 5 min, or Never). Explicit interactions reset the timer: screen/device keys, panel transport controls, settings changes and slideshow toggles. Automatic slideshow advances do **not** reset the timer, so a slideshow pauses when the screen sleeps. Waking by screen tap or device key does not also trigger navigation.
- **Physical keys**: the two side keys in the mockup call the same handlers as `←` / `→`. On real hardware the mapping is planned as KEY_PREV / KEY_NEXT, active-low with debounce, pending M4 verification. Long-press behaviour (for example enabling the AP) is not implemented or claimed.
- **Brightness**: applied as a visual filter on the virtual screen only. Backlight drive is unverified hardware.

### Upload pipeline (M2)

1. File picker or OS drop passes `File[]` to the upload dialog — nothing is persisted yet; sources stay in tab memory.
2. Each file is probed in the main thread (`probeMedia`): non-empty, ≤ 20 MiB source limit, magic-byte signature (JPEG/PNG/GIF87a/GIF89a), browser decode, GIF structural parse, dimensions ≤ 4096 px, GIF frames ≤ 1200, and estimated decoded memory ≤ 320 MiB (two source-sized RGBA buffers + one 240 × 240 RGBA frame per output frame).
3. Valid entries are optimised **sequentially in the media Web Worker** using the Balanced preset and byte-for-byte preservation of compliant sources. Rows show live progress, phase message, cancellation, retry, and — when finished — real output size, compression chip, GIF timing and any trade-off or over-target note.
4. **Stop optimizing** aborts the active job, terminates the worker and marks active/queued rows as cancelled. A retry starts a fresh worker.
5. Valid entries are allocated against remaining simulated storage and item count in list order **using their actual optimised output sizes**. Entries that do not fit stay visible with the reason (free vs needed bytes) and are excluded from the commit; unchecking an earlier entry can free room for them.
6. The user can rename entries, include/exclude them, and inspect the before/after result before confirming.
7. **Add to library** commits the optimised blobs sequentially through the gateway (`addMedia`). The gateway re-validates names, the 512 KiB per-file limit, quotas and limits. A summary toast reports added/failed counts.
8. Invalid, corrupt, over-limit or failed files never reach storage. Preview object URLs are revoked when the dialog closes.

### Media engine and editor (M2)

**Photo engine (`processPhoto`)**

- Decodes with `createImageBitmap`, draws into a 240 × 240 OffscreenCanvas (DOM canvas fallback) using the shared `computeCropGeometry` maths (fill/fit, 90° rotation, 1–3× zoom, offsets), with smoothing on for **Smooth (photo)** and off for **Pixel art (nearest)**.
- JPEG uses a real quality ladder (0.40–1.00, 8% steps with auto-tune) until the output is ≤ 512 KiB; PNG uses a real canvas encode, optionally keeping alpha or flattening onto the background colour. Trade-off or failure messages are explicit.
- Pass-through: a 240 × 240 source ≤ 512 KiB whose requested settings would not change pixels or format is returned byte-for-byte (`passthrough: true`). Any framing, rotation, zoom, format change or flattening forces a re-encode.

**Animated GIF engine (`decodeAndTransformGif` + `encodeGifFrames`)**

- Structure probe via `omggif` (dimensions, frames, delays, loop count, disposal modes, frame rect bounds), delay normalisation (0/1 cs → 100 ms), trimming with proportional clipping of boundary frames, and `planFps` resampling to 5/10/12/15/20 FPS or original timing with total duration preserved (±5 ms).
- Decode/composite: frames needed by the trim window are composited onto a transparent source-sized RGBA surface applying previous-frame disposal (keep / clear rect to transparent / restore snapshot) and 1-bit transparency; frame rectangles are **not** cleared before blitting, so transparent delta pixels retain the pixels underneath (M2.1 fix). Logical-screen background index is ignored, matching browser `ImageDecoder` behaviour. Frames are then transformed per frame into 240 × 240 output RGBA frames.
- Encode: real per-frame quantisation (`gifenc`), Floyd–Steinberg serpentine dithering or nearest mapping, palette sizes 16–256, per-frame or shared global palette, source loop count preserved, real LZW output. Opaque multi-frame animations are written as inter-frame delta frames (full frame 0, then top-left anchored changed-region frames with a reserved transparent index, disposal 1, and 1×1 frames for unchanged timing) so re-encoding keeps the compression of the source; transparency-preserved animations use full frames with a reserved transparent slot and disposal 2.
- Pass-through: preservation enabled, default transform, no trim, original timing and transparency kept → original bytes returned untouched. Any explicit edit forces a re-encode.
- Guardrails: ≤ 1200 frames, ≤ 4096 px source, estimated decoded memory ≤ 320 MiB checked before allocation.

**Smart optimisation**

- Presets: High Quality (JPEG 0.92, 256 colours, per-frame, dither, original timing), Balanced (0.84, 128, per-frame, no dither, original timing), Maximum Storage (0.68, 64, global, no dither, 12 FPS cap with duration preserved).
- Auto-tune ladder when the base attempt exceeds 512 KiB: dither off → global palette → palette halved 256→16 → FPS 20/15/12/10/5 below the source rate (duration preserved). Each applied step is reported. If no step reaches the target the result is kept, marked target-missed and explained; no silent truncation.
- Manual mode uses the exact chosen settings (single attempt) and shows the unreachable-target explanation when above 512 KiB.

**Editor UX (`MediaEditor.tsx`, lazy-loaded)**

- Live framing canvas (drag, arrow keys, Shift+arrows) plus **Before / After** panels rendering the original blob and the actual encoded output blob, with **Replay both**, size caption and output statistics (resolutions, sizes, compression, frames, duration, effective FPS, loop, trim, rendering mode, preset, effective settings, processing time/attempts).
- Controls: presets, auto-tune, keep-compliant-originals, framing, rotate, zoom, rendering mode; GIF trim start/end + reset + readout, FPS, palette size/mode, dither, transparency, background; photo format, quality, transparency, background.
- Actions: Optimize, Cancel while running, Reset; **Save as new copy** (default, adds a new library item and keeps the original) or **Replace original…** with an inline confirmation (`Confirm replace` / `Keep copy only`). Both go through the gateway, which checks the storage delta atomically and restores the previous blob if persistence fails.
- Auto-optimisation debounces 300 ms after load or settings changes; manual Optimize re-runs on demand. Save is disabled while running or stale.

**Worker, cancellation and loading**

- `media.worker.ts` is a module worker created lazily on the first job; `client.ts` transfers job bytes, forwards progress, and rejects with `MediaEngineCancelledError` when aborted or when the worker is terminated by `cancelMediaJobs()`.
- `MediaEditor`, the engine chunk (with `gifenc` + `omggif`) and the surface chunk are lazy Vite chunks; the initial dashboard route does not load them. There is no WASM.

### Storage model (simulator defaults)

| Limit | Value | Notes |
| --- | --- | --- |
| Per file (device profile) | 512 KiB | Optimised output stored in the simulator library |
| Media items | 24 | Includes demo media |
| Total media budget | 2.0 MiB | Provisional simulator figure for a 4 MB flash part; draft partition table gives LittleFS ~2.6 MiB |

M2 separates **source** limits from the device profile:

| Source guardrail | Value | Notes |
| --- | --- | --- |
| Source file size | 20 MiB | Rejected at probe with the exact limit |
| Source dimension | 4096 px | GIF logical screen and raster images |
| GIF frame count | 1200 | Browser processing limit |
| Estimated decoded memory | 320 MiB | `w×h×4×2 + frames×240×240×4`; checked before allocation |

All of these live in `studio/src/domain/constants.ts` and must be reconciled with measured firmware binary size and the final partition table in M3.

### Embedded dashboard footprint & LittleFS budget (M3 measured)

- **Embedded Studio build (`npm run build:embedded`):** sets `VITE_VLUU_TRANSPORT=device`, excludes simulator-only `public/demo/*` (333.0 KiB), uses ≤ 31-char LittleFS-safe hashed filenames for `tool-mklittlefs`, and pre-compresses HTML/JS/CSS/SVG with gzip level 9 (keeping already-compressed WOFF2 fonts raw).
- **Measured `/www` footprint:** **213,005 B (208.0 KiB) stored** / 570,383 B raw across 10 files (full SPA including lazy Media Editor, GIF/photo Web Worker engine, and local fonts).
- **Measured `firmware.bin`:** **1,167,712 B (1,140.3 KiB)** inside the 1.25 MiB (`1,310,720 B`) `app0` partition (**143,008 B headroom**).
- **Measured `littlefs.bin`:** **2,752,512 B (2.625 MiB)** partition (`subtype = littlefs` / `0x83`), leaving **~2.39 MiB** raw after `/www` blocks and **2.00 MiB** configured media quota (dynamically capped on mount to actual LittleFS free/usable space).
- **Plain-HTTP compatibility:** audited and verified in Chrome (desktop & mobile) over plain HTTP (`http://127.0.0.1:<port>/` serving gzipped `/www/`): module Web Workers, `OffscreenCanvas`, `createImageBitmap`, `Blob`/`ObjectURL`, `crypto.getRandomValues`, `fetch`, and `XMLHttpRequest` all work without HTTPS or service workers.

## 3. Firmware architecture (M3 implemented, hardware pending M4)

```text
firmware/src/main.cpp          Cooperative non-blocking loop + WDT feed + button/API wiring
 ├─ include/board_config.h     Centralized PROVISIONAL GPIOs, SPI/display, timings, limits, gates
 ├─ core/                      Pure C++17 modules (host-compiled & unit-tested without Arduino)
 │   ├─ validation.cpp         Streaming JPEG/PNG/GIF validation, name/settings/config validation
 │   ├─ button_fsm.cpp         Debounced single/double/long gesture FSM (mutually exclusive)
 │   ├─ playback_fsm.cpp       Non-blocking slideshow, display sleep/wake, brightness cycle, GIF loops
 │   ├─ gif_compositor.cpp     Bounded 240x240 RGB565 compositor (disposal 0/1/2/3, alpha mask)
 │   ├─ media_index.cpp        Fixed-capacity 24-item library model, quotas, permutation, reconcile
 │   └─ api_security.cpp       Host/Origin/Sec-Fetch-Site CSRF guard, query/path/MIME helpers
 ├─ display/display_driver.cpp ST7789VW via TFT_eSPI, conditional PWM BL, SLPIN/DISPOFF sleep
 ├─ media/media_decoder.cpp    Streaming JPEGDEC, PNGdec, AnimatedGIF + GifCompositor (PSRAM/RAM)
 ├─ storage/storage_manager.cpp LittleFS (begin(false)), atomic temp->rename upload/replace, recovery
 ├─ settings/settings_store.cpp Preferences/NVS settings, activeId, monotonic seq, AP password
 ├─ net/wifi_ap_manager.cpp    On-demand WPA2 AP (VLUU-XXXX @ 192.168.4.1), 15 min idle shutdown
 ├─ net/http_server.cpp        ESP-IDF esp_http_server: /api/v1/* streaming REST + /www/*.gz SPA
 └─ power/health_monitor.cpp   Chip/flash/PSRAM probe, task WDT, periodic Serial health logs
```

Key M3 firmware guarantees:

- **Non-blocking playback:** GIF frames step one frame per tick from `PlaybackFsm`; HTTP server runs on ESP-IDF `httpd` with a recursive mutex protecting shared library state while streaming uploads/downloads run in 4 KiB chunks outside the lock.
- **M2.1 GIF compositing parity:** `AnimatedGIF@2.2.3` runs in `GIF_DRAW_RAW` mode feeding `GifCompositor` (115,200 B RGB565 framebuffer + 7,200 B 1-bit opacity mask + PSRAM disposal-3 snapshot with bounded internal-RAM fallback). Evaluated and verified pixel-for-pixel across all synthetic delta fixtures and the owner's local GIF (never committed).
- **Non-destructive LittleFS mount:** `LittleFS.begin(false)` never auto-formats a failing partition; orphan `/tmp/*` files are swept on boot and `/meta/index.json` is reconciled against actual files on disk.
- **On-demand WPA2 AP & CSRF protection:** Wi-Fi AP is off at boot, toggled via Button 2 long press, shuts down safely after idle timeout, and blocks cross-origin/DNS-rebinding API requests (`403 forbidden`).
- **Hardware honesty:** all GPIO assignments and backlight PWM / battery monitor / charger gates stay `0` (`unverified`) until physical verification in M4. No battery percentage or charging status is ever fabricated.

## 4. Design decisions

| Decision | Rationale |
| --- | --- |
| React + TypeScript + Vite, no UI framework | Small dependency surface, strict typing, fast static build. Production bundle has no CDN or runtime network dependency. |
| Custom CSS with design tokens | Precise control over the dark, minimal visual language; no component library weight. |
| IndexedDB for simulator blobs, not `localStorage` data URLs | 2 MiB of binary media would exceed `localStorage` quotas and inflate by ~33%. |
| Gateway abstraction instead of simulator code in components | M3 can bind the HTTP transport without rewriting pages; tests can inject a memory-backed simulator. |
| Preview-before-upload staging | Matches the required workflow and prevents invalid files from reaching storage or the device. |
| Hash routing (`#/overview`, `#/library`, `#/editor?media=…`, `#/settings`) | Works when hosted from a device AP without server rewrites; deep-links editor items. |
| Browser-side media engine in a Web Worker (`gifenc` + `omggif`, exact-pinned) | No server, no WASM, no CDN; decode/encode stays off the main thread; both libraries are MIT, zero-dependency pure JS. Exact pins + ambient types; codec isolated behind `gifCodec.ts` / `palette.ts`. |
| Lazy editor/engine chunks and lazily created worker | Keeps the initial dashboard payload small (~107.6 KiB gzip) and avoids loading codecs until the user edits or imports media. |
| Byte-for-byte pass-through for compliant sources | Avoids generation loss and needless re-encoding; explicit edits always force a real re-encode. |
| Separate source limits (20 MiB / 4096 px / 1200 frames / 320 MiB) vs device profile (512 KiB / 240 × 240) | Oversized media can be processed locally before it ever reaches the device library, while memory allocation stays bounded. |
| No PWA/service worker | The dashboard is served by the device or local dev server; offline caching adds lifecycle complexity without current value. |

## 5. Known architectural limitations

- Simulator timers only run while the tab is open and are throttled in background tabs by the browser.
- GIF re-encoding can still grow an already-optimal small source when upscaling, changing palette/format, or preserving transparency (full disposal-2 frames); opaque animations use delta frames so pixel-art/noise animations re-encode near or below source size. Compliant sources pass through byte-for-byte by default.
- `gifenc.quantize` can be slow on frames with thousands of interpolated colours (e.g. smooth 3× zoom of a high-entropy GIF); this is a pre-existing library cost, not addressed in M2.1.
- GIF loop count is preserved but cannot be overridden per asset; rendering-mode changes at 1:1 on a compliant 240 × 240 item still pass through because no resampling occurs.
- Source guardrails (20 MiB, 4096 px, 1200 frames, 320 MiB estimate) are browser-side policy limits, not ESP32-S3 limits; the memory figure is an estimate.
- JPEG/PNG output bytes come from the browser canvas encoder and can vary slightly by browser/version.
- The simulator does not model SPI bandwidth, decoder speed, flash wear, brown-out behaviour, or real power draw.
- `HttpGateway` follows the draft contract but has not been exercised against firmware.
- Accessibility has been implemented with semantic controls, focus-visible styles, labelled dialogs and reduced-motion support, but has not been audited with assistive technology.
