# VLUU

VLUU is a rechargeable digital keychain with a 240 × 240 full-colour display, an interchangeable dovetail cat-ear head, and a custom PETG enclosure. It is a personal media display — not a virtual pet, not a cloud device.

VLUU is built as two cooperating systems:

| System | What it is | Status |
| --- | --- | --- |
| **VLUU Firmware** | Embedded C++ on an ESP32-S3 Super Mini, hosting an on-demand local WPA2 Wi-Fi AP (`VLUU-XXXX`) and serving VLUU Studio at `http://192.168.4.1` | **M3 implemented & compiled** (host-tested; M4 hardware bring-up pending) |
| **VLUU Studio** | Local, offline-capable web dashboard for media, editing and settings (`SimulatorGateway` + real-device `HttpGateway`) | **M0–M3 implemented** (simulator + media engine + real-device HTTP transport + embedded gzip build) |

> **Current build: M0 + M1 + M2 + M2.1 + M3.** Physical hardware has not arrived. Firmware compiles for ESP32-S3 (`1.11 MiB` binary, `2.625 MiB` LittleFS image containing the `208.0 KiB` gzipped Studio) and passes native C++ + mock HTTP integration tests. No physical hardware measurement is claimed until M4.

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
| `npm run dev` | Start the Studio dev server at `http://127.0.0.1:5173/` (simulator mode) |
| `npm run build` | Type-check and build production assets into `studio/dist/` |
| `npm run build:embedded` | Build embedded device-mode Studio (`VITE_VLUU_TRANSPORT=device`, no demo media) and stage gzipped `/www` into `firmware/data/www/` |
| `npm run build:firmware` | Compile ESP32-S3 firmware binary (`firmware/.pio/build/vluu-s3/firmware.bin`) |
| `npm run build:firmware-fs` | Build embedded Studio and generate LittleFS image (`littlefs.bin`) |
| `npm run test:firmware` | Compile and run native C++ firmware unit tests + real `AnimatedGIF` RGB565 verification |
| `npm run mock:device` | Launch host-side mock device HTTP server + embedded Studio at `http://127.0.0.1:8787/` |
| `npm run preview` | Serve the production build at `http://127.0.0.1:4173/` |
| `npm run lint` | ESLint with zero-warning policy |
| `npm run typecheck` | TypeScript strict check |
| `npm run test` | Vitest unit, component, and `HttpGateway` mock-server tests |
| `npm run test:e2e` | Playwright flows on desktop and mobile Chrome (simulator + embedded device mock) |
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
│   ├── api-contract.md          # Firmware ↔ Studio REST contract (v1, implemented in M3)
│   ├── m1-report.md             # M0/M1 implementation report
│   ├── m2-report.md             # M2 media engine report, benchmarks, bundle footprint
│   ├── m2.1-report.md           # M2.1 GIF compositing fix, delta encoder, owner-GIF verification
│   ├── m3-report.md             # M3 ESP32-S3 firmware, flash/RAM budget, host & mock tests
│   ├── m4-hardware-checklist.md # M4 electrical safety gates, bring-up, and assembly checklist
│   ├── m3-embedded-footprint.json # Measured LittleFS /www embedded Studio footprint (generated)
│   └── m2-benchmarks.json       # Machine-readable benchmark results (generated)
├── firmware/                    # M3 ESP32-S3 firmware (PlatformIO + Arduino ESP32)
│   ├── platformio.ini           # Pinned verified deps, provisional TFT_eSPI setup, 4 MB layout
│   ├── partitions/vluu_4mb.csv  # 4 MiB flash partition layout (1.25 MiB app0, 2.625 MiB littlefs)
│   ├── include/                 # Centralized provisional board_config.h + modular headers
│   ├── src/                     # Core C++17 modules, display, media, storage, NVS, Wi-Fi AP, HTTP
│   └── test/                    # Native host-side C++ unit & AnimatedGIF pixel-exact tests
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

## What works now (M3)

- **ESP32-S3 firmware (`firmware/`):** Modular C++17 firmware compiling cleanly against `espressif32@9.0.0` (Arduino ESP32 4.0.0) for the expected 4 MiB flash / 2 MiB PSRAM ESP32-S3FH4R2 profile (`1,167,712 B` binary inside `1,310,720 B` `app0`).
- **Bounded-memory media & GIF compositor:** ST7789VW 240 × 240 RGB565 driver (`TFT_eSPI`), streaming `JPEGDEC`, `PNGdec`, and `AnimatedGIF` (`GIF_DRAW_RAW`) driving VLUU's `GifCompositor` (115,200 B RGB565 framebuffer + 7,200 B 1-bit opacity mask + PSRAM disposal-3 backup with graceful no-PSRAM fallback). Verified pixel-for-pixel across all synthetic delta-encoded GIF fixtures and the owner's local GIF (never committed).
- **Local storage & NVS:** Non-destructive `LittleFS.begin(false)` mount, atomic temp-file upload/replace, boot orphan recovery and index reconciliation, NVS settings + `activeId` restore + monotonic IDs, and confirmed factory reset (`RESET-VLUU`).
- **On-demand local Wi-Fi AP & embedded Studio:** WPA2 SoftAP (`VLUU-XXXX` at `http://192.168.4.1`, off by default at boot, Button 2 long-press toggle, 15 min idle auto-shutdown), ESP-IDF `esp_http_server` with Host/Origin CSRF protection and streaming `/api/v1/*` handlers, serving the full pre-compressed Studio SPA (`208.0 KiB` gzipped in `littlefs.bin`) over plain HTTP.
- **Physical buttons & display sleep:** Debounced, mutually exclusive single/double/long gesture FSM for Button 1 (prev / brightness / sleep-wake) and Button 2 (next / play-pause / Wi-Fi AP), wake-without-navigate, display sleep (`DISPOFF + SLPIN`), and hardware capability gates keeping unverified backlight PWM and battery sensing off until M4.
- **Studio simulator & real-device transport:** All M1/M2/M2.1 Studio simulator, upload pipeline, and media editor features remain fully functional without hardware; `HttpGateway` supports blob caching, safe `GET` retry, upload progress, playback control, confirmed factory reset, and honest capability reporting.

## Not implemented (by design)

- M4 physical hardware bring-up, pin tracing, soldering, charger/LiPo verification, and real electrical/SPI/power measurements (see [`docs/m4-hardware-checklist.md`](docs/m4-hardware-checklist.md)).
- M5 performance/battery optimisation and M6 IPX4 enclosure sealing.
- Cloud, accounts, AI, TTS, external databases, CDNs, or fabricated battery telemetry.

## Documentation

- [Architecture](docs/architecture.md)
- [Hardware assumptions & risks](docs/hardware-assumptions.md)
- [API contract](docs/api-contract.md)
- [M1 implementation report](docs/m1-report.md)
- [M2 media engine report](docs/m2-report.md)
- [M2.1 GIF compositing fix report](docs/m2.1-report.md)
- [M3 firmware & real-device integration report](docs/m3-report.md)
- [M4 hardware bring-up & safety checklist](docs/m4-hardware-checklist.md)

## Safety

The LiPo battery, charging circuit, switch wiring and pin mapping are **unverified**. Never connect or charge a LiPo cell until the board revision, charger IC, protection circuit and current limits have been measured and confirmed. See [hardware assumptions](docs/hardware-assumptions.md).

## License

Private project — all rights reserved by the owner until a license is chosen.
