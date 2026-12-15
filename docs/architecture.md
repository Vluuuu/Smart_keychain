# VLUU Architecture

Status: M0 + M1 implemented. Firmware is a scaffold only; hardware is not connected.

## 1. System context

```text
┌──────────────────────────── phone / laptop browser ────────────────────────────┐
│  VLUU Studio (static SPA, no backend, no CDN)                                   │
│                                                                                │
│   UI shell ── pages ── domain rules ── VluuGateway ──┬── SimulatorGateway (M1)  │
│                                                      │      └─ IndexedDB         │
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
| Domain | `studio/src/domain/` | Pure rules: limits, file signature detection, name normalisation, GIF parsing, crop geometry, image export, formatting. No React, no storage, no DOM shell. |
| Transport contract | `studio/src/transport/types.ts` | `VluuGateway` command interface and typed `GatewayError`. The only surface the UI uses to read or mutate device state. |
| Simulator transport | `studio/src/transport/simulator/` | In-browser virtual device: state machine, validation, persistence, demo seeding. |
| Real-device transport | `studio/src/transport/http/` | HTTP implementation of the same gateway against `/api/v1/*`. **Not wired into the app in M1**; reserved for M3. |
| App/state | `studio/src/app/` | `StudioProvider` bootstraps the gateway, exposes actions, handles errors/toasts, runs slideshow + sleep timers, hash routing, upload staging logic. |
| Presentation | `studio/src/components/`, `studio/src/pages/` | Shell, device mockup, panels, dialogs, four pages. |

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
- `createGateway()` returns `SimulatorGateway` in M1. There is no hidden fallback that pretends to talk to hardware; `HttpGateway` is explicit and unused until M3 binds it.
- `reset()` is a simulator maintenance operation. `HttpGateway.reset()` reports `unsupported`; factory reset is not part of the v1 device API.
- `MediaItem` carries a `Blob`; the UI creates and revokes object URLs at the component boundary. This keeps the same model shape for simulator and future device fetches.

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
- **GIFs**: the simulator displays GIFs through native `<img>` playback, so the file's own loop count controls looping. Frame timing and loop count are parsed for display and preserved untouched. A per-asset loop override is not offered in M1 because it cannot be honoured without a GIF decoder/encoder (M2).
- **Sleep**: the virtual screen sleeps after the configured idle timeout (15 s, 30 s, 1 min, 5 min, or Never). Explicit interactions reset the timer: screen/device keys, panel transport controls, settings changes and slideshow toggles. Automatic slideshow advances do **not** reset the timer, so a slideshow pauses when the screen sleeps. Waking by screen tap or device key does not also trigger navigation.
- **Physical keys**: the two side keys in the mockup call the same handlers as `←` / `→`. On real hardware the mapping is planned as KEY_PREV / KEY_NEXT, active-low with debounce, pending M4 verification. Long-press behaviour (for example enabling the AP) is not implemented or claimed.
- **Brightness**: applied as a visual filter on the virtual screen only. Backlight drive is unverified hardware.

### Upload pipeline (preview before upload)

1. File picker or OS drop passes `File[]` to the upload dialog — nothing is persisted yet.
2. Each file is probed: non-empty, ≤ 512 KiB, magic-byte signature (JPEG/PNG/GIF87a/GIF89a), browser decode check, and GIF structural parse (dimensions, frames, duration, loop count).
3. Valid entries are allocated against remaining simulated storage and item count in list order. Entries that do not fit stay visible with the reason and are excluded from the commit; unchecking an earlier entry can free room for them.
4. The user can preview animations/thumbnails, edit names, and include/exclude entries.
5. **Add to library** commits included + allocated entries sequentially through the gateway. The gateway re-validates names, quotas and limits. A summary toast reports added/failed counts.
6. Invalid files never reach storage. Zero-byte, unsupported, oversized, truncated/corrupt and non-decodable files are covered by tests.

### Raster editor

- JPG and PNG items can be transformed in-browser: fill or fit square framing, 90° rotation steps, 1–3× zoom, and drag/arrow-key repositioning.
- Geometry is computed in a 240 × 240 output space (`computeCropGeometry`), so preview and export use identical maths. The preview canvas renders at 720 px for crispness; export renders at exactly 240 × 240.
- Export re-encodes in the browser: JPEG quality 0.88 on black; PNG preserves transparency. Saving replaces the item's blob and metadata after checking the storage delta. The library item keeps its id, name and position.
- Animated GIFs are read-only in M1. Frame-accurate transforms, GIF optimisation and adaptive encoding are M2 work.
- "Optimise" in M1 means a predictable 240 × 240 re-encode with bounded quality. No claim of optimal file size is made.

### Storage model (simulator defaults)

| Limit | Value | Notes |
| --- | --- | --- |
| Per file | 512 KiB | Raw uploaded bytes |
| Media items | 24 | Includes demo media |
| Total media budget | 2.0 MiB | Provisional simulator figure for a 4 MB flash part; draft partition table gives LittleFS ~2.6 MiB |

These constants live in `studio/src/domain/constants.ts` and must be reconciled with measured firmware binary size and the final partition table in M3.

## 3. Firmware architecture (planned, M3)

```text
main.cpp
 ├─ board_config.h        verified pins, display/backlight, buttons, switch sense
 ├─ display/              TFT_eSPI init, brightness, sleep, 240x240 blit
 ├─ media/                LittleFS files, metadata index, GIF decoder (AnimatedGIF)
 ├─ playback/             non-blocking scheduler: GIF frame timing, slideshow, button events
 ├─ settings/             Preferences/NVS with validation + defaults
 ├─ net/                  on-demand AP (VLUU-XXXX), HTTP server, REST handlers
 └─ power/                idle detection, screen sleep, Wi-Fi shutdown policy
```

Design constraints for M3:

- No blocking decode loops that starve button input or the HTTP server; GIF frames are stepped from a scheduler.
- Wi-Fi AP is off by default and enabled only for an explicit Studio session window; exact trigger and credential policy remain open decisions.
- LittleFS writes must be atomic enough to survive power loss (write temp → verify → rename, or equivalent). Store metadata separately from blobs.
- No cloud, no external API, no telemetry.

## 4. Design decisions

| Decision | Rationale |
| --- | --- |
| React + TypeScript + Vite, no UI framework | Small dependency surface, strict typing, fast static build. Production bundle has no CDN or runtime network dependency. |
| Custom CSS with design tokens | Precise control over the dark, minimal visual language; no component library weight. |
| IndexedDB for simulator blobs, not `localStorage` data URLs | 2 MiB of binary media would exceed `localStorage` quotas and inflate by ~33%. |
| Gateway abstraction instead of simulator code in components | M3 can bind the HTTP transport without rewriting pages; tests can inject a memory-backed simulator. |
| Preview-before-upload staging | Matches the required workflow and prevents invalid files from reaching storage or the device. |
| Hash routing (`#/overview`, `#/library`, `#/editor?media=…`, `#/settings`) | Works when hosted from a device AP without server rewrites; deep-links editor items. |
| System browser decoding for previews | Keeps M1 small. M2 adds controlled GIF processing. |
| No PWA/service worker in M1 | The dashboard is served by the device or local dev server; offline caching adds lifecycle complexity without M1 value. |

## 5. Known architectural limitations

- Simulator timers only run while the tab is open and are throttled in background tabs by the browser.
- GIF editing, GIF re-encoding, and per-asset loop override are deferred to M2.
- The simulator does not model SPI bandwidth, decoder speed, flash wear, brown-out behaviour, or real power draw.
- `HttpGateway` follows the draft contract but has not been exercised against firmware.
- Accessibility has been implemented with semantic controls, focus-visible styles, labelled dialogs and reduced-motion support, but has not been audited with assistive technology.
