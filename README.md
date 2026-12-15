# VLUU

VLUU is a rechargeable digital keychain with a 240 × 240 full-colour display, an interchangeable dovetail cat-ear head, and a custom PETG enclosure. It is a personal media display — not a virtual pet, not a cloud device.

VLUU is built as two cooperating systems:

| System | What it is | Status |
| --- | --- | --- |
| **VLUU Firmware** | Embedded C++ on an ESP32-S3 Super Mini, hosting a local Wi-Fi AP (`VLUU-XXXX`) and dashboard at `192.168.4.1` | M3 — not implemented |
| **VLUU Studio** | Local, offline-capable web dashboard for media, editing and settings | **M0–M2 implemented** (simulator + browser media engine) |

> **Current build: M0 + M1 + M2.** Physical hardware has not arrived. Studio runs entirely against a browser-local **simulated device** and never talks to hardware. No measurement in the UI is a physical measurement.

## Screenshots

| Desktop editor (photo) | Desktop editor (GIF) | Desktop upload (optimised outputs) |
| --- | --- | --- |
| ![Desktop editor](screenshots/desktop-editor.png) | ![Desktop GIF editor](screenshots/desktop-editor-gif.png) | ![Desktop upload](screenshots/desktop-upload.png) |

| Mobile overview | Mobile editor | Mobile upload |
| --- | --- | --- |
| ![Mobile overview](screenshots/mobile-overview.png) | ![Mobile editor](screenshots/mobile-editor.png) | ![Mobile upload](screenshots/mobile-upload.png) |

More captures (overview, library, GIF editor, settings on desktop and mobile) are in [`screenshots/`](screenshots/).

## Quick start

Requirements: Node.js **≥ 22.12** (verified on 22.22.2) and npm 10+.

```bash
npm --prefix studio install
npm run dev
# → http://127.0.0.1:5173/
```

The development server binds to `127.0.0.1` only. No CDN, external API, account or internet connection is required at runtime.

### Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the Studio dev server at `http://127.0.0.1:5173/` |
| `npm run build` | Type-check and build production assets into `studio/dist/` |
| `npm run preview` | Serve the production build at `http://127.0.0.1:4173/` |
| `npm run lint` | ESLint with zero-warning policy |
| `npm run typecheck` | TypeScript strict check |
| `npm run test` | Vitest unit and component tests |
| `npm run test:e2e` | Playwright flows on desktop and mobile Chrome (uses installed Google Chrome) |
| `npm run benchmark` | Run the real media engine in Chrome against all fixtures → `docs/m2-benchmarks.json` + table |
| `npm run screenshots` | Capture deterministic desktop + mobile screenshots into `screenshots/` |
| `npm run validate` | lint → typecheck → unit tests → production build |

Playwright E2E starts its own dev server if one is not already running. To regenerate demo or fixture media:

```bash
python tools/generate_demo_media.py     # seeded simulator demo assets (Pillow)
node tools/generate_m2_fixtures.mjs     # M2 GIF fixtures (omggif, seeded)
python tools/generate_m2_photos.py      # M2 JPG/PNG fixtures (Pillow, seeded)
```

## Repository layout

```text
.
├── docs/
│   ├── architecture.md          # System design, Studio layers, media engine, transport boundary
│   ├── hardware-assumptions.md  # Unverified hardware assumptions, risks, M4 gate
│   ├── api-contract.md          # Firmware ↔ Studio REST contract (v1, draft for M3)
│   ├── m1-report.md             # M0/M1 implementation report
│   ├── m2-report.md             # M2 media engine report, benchmarks, bundle footprint
│   ├── m2.1-report.md           # M2.1 GIF compositing fix, delta encoder, owner-GIF verification
│   └── m2-benchmarks.json       # Machine-readable benchmark results (generated)
├── firmware/                    # M0 scaffold only — intentionally not buildable until M3
│   ├── platformio.ini           # Pinned dependency versions, placeholder board
│   ├── partitions/vluu_4mb.csv  # Draft 4 MB partition layout
│   └── src/main.cpp             # Compile-stopping placeholder
├── screenshots/                 # Desktop + mobile captures from the simulator
├── studio/                      # VLUU Studio (React + TypeScript + Vite)
│   ├── public/demo/             # Original demo media shipped with the simulator
│   ├── scripts/                 # Screenshot capture + M2 benchmark harness
│   ├── src/
│   │   ├── app/                 # Provider, routing, hooks, upload staging/optimisation logic
│   │   ├── components/          # Shell, device mockup, dialogs, media editor, UI primitives
│   │   ├── domain/              # Types, limits, validation, GIF parser, image ops, formatting
│   │   ├── media/               # Browser media engine: photo/GIF codecs, worker, client, jobs
│   │   ├── pages/               # Overview, Library, Editor, Settings
│   │   ├── styles/              # Tokens, shell, components, pages
│   │   └── transport/           # VluuGateway, SimulatorGateway, HTTP gateway skeleton
│   └── tests/                   # Vitest unit/component, Playwright E2E, synthetic fixtures
└── tools/                       # Reproducible demo + fixture generators
```

## What works now (M2)

- Responsive, dark-first Studio shell with **Overview**, **Media Library**, **Media Editor** and **Device Settings**; preserved M1 visual identity, lime accent and simulator behaviour.
- Device preview modelled on the enclosure: square 240 × 240 screen, lanyard tab, side keys, interchangeable cat-ear head, pixel-sharp preview for pixel-art media.
- **Upload pipeline (M2):** JPG / PNG / animated GIF sources up to **20 MiB** are validated (signature, dimensions ≤ 4096 px, GIF frame count ≤ 1200, estimated decoded memory ≤ 320 MiB, corruption) and **optimised to 240 × 240 / ≤ 512 KiB in a Web Worker before they can be added**. Per-file progress, cancellation, retry, real output size, compression and trade-off notes are shown. Sources stay in tab staging until **Add**; nothing is written to the library while processing.
- **Photo engine (M2):** real JPG/PNG decode, fill/fit framing, 90° rotation, 1–3× zoom, drag/arrow repositioning, JPEG quality control with automatic quality ladder, PNG transparency or background flattening, smooth or nearest-neighbour **Pixel art** resampling, and byte-for-byte pass-through of already-compliant images.
- **Animated GIF engine (M2 + M2.1):** real decode/compositing of partial frames and disposal modes 0/1/2/3 with correct transparent-delta retention (M2.1 fix), transparency and loop count preservation, trimming, FPS targets 5/10/12/15/20 or original timing **with total duration preserved**, palette size 16–256, per-frame or global palette, dithering, smooth or nearest-neighbour scaling, and real re-quantisation + LZW re-encoding using inter-frame delta frames for opaque animations (M2.1) so re-encodes stay compact. Compliant GIFs pass through byte-for-byte.
- **Smart optimisation (M2):** High Quality / Balanced / Maximum Storage presets, automatic ladder targeting 512 KiB (dither → global palette → smaller palette → lower FPS), explicit trade-off reporting, and a clear explanation when a manual setting cannot reach the target.
- **Media Editor (M2):** original vs actual optimised preview with replay, live framing canvas, presets and manual controls, trim controls, progress, Optimize / Cancel / Reset, real output statistics (sizes, compression, frames, duration, effective FPS, loop, processing time), **Save as new copy** (default, keeps the original) or **Replace original…** with explicit confirmation and atomic budget-checked replacement.
- Simulated media library with thumbnails, selection (show on device), rename, delete, reorder (drag or arrow buttons), search, filter and sort.
- Automatic slideshow (3 / 5 / 10 / 30 s) with play/pause; physical-key navigation via on-device keys, panel controls, and `←` / `→` keys; simulated brightness, sleep timeout and wake.
- Persistent simulator state in IndexedDB (media blobs + metadata + settings + selected item + order). Refreshing restores the library, selection and settings.
- Storage monitor against a **simulated 2.0 MiB media budget**, 24-item cap and 512 KiB per-file device profile (provisional — see hardware assumptions).
- Clear **Simulated** status everywhere; hardware is always shown as not connected. No CDN, external API, telemetry or cloud.

## Not implemented (by design)

- M3 firmware: display driver, AnimatedGIF playback, LittleFS, NVS, Wi-Fi AP, REST API, real transport binding.
- M4 hardware integration and any physical measurement (pins, charging, power, switch, backlight).
- M5 optimisation and M6 IPX4 sealing.
- Cloud, accounts, AI, TTS, external databases, CDNs.
- A separate lightweight embedded Studio build or serving Studio from device flash — analysed as a trade-off in `docs/m2-report.md`, not implemented.

## Documentation

- [Architecture](docs/architecture.md)
- [Hardware assumptions & risks](docs/hardware-assumptions.md)
- [API contract](docs/api-contract.md)
- [M1 implementation report](docs/m1-report.md)
- [M2 media engine report](docs/m2-report.md)
- [M2.1 GIF compositing fix report](docs/m2.1-report.md)

## Safety

The LiPo battery, charging circuit, switch wiring and pin mapping are **unverified**. Never connect or charge a LiPo cell until the board revision, charger IC, protection circuit and current limits have been measured and confirmed. See [hardware assumptions](docs/hardware-assumptions.md).

## License

Private project — all rights reserved by the owner until a license is chosen.
