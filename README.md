# VLUU

VLUU is a rechargeable digital keychain with a 240 × 240 full-colour display, an interchangeable dovetail cat-ear head, and a custom PETG enclosure. It is a personal media display — not a virtual pet, not a cloud device.

VLUU is built as two cooperating systems:

| System | What it is | Status |
| --- | --- | --- |
| **VLUU Firmware** | Embedded C++ on an ESP32-S3 Super Mini, hosting a local Wi-Fi AP (`VLUU-XXXX`) and dashboard at `192.168.4.1` | M3 — not implemented |
| **VLUU Studio** | Local, offline-capable web dashboard for media, editing and settings | **M1 simulator implemented** |

> **Current build: M0 + M1 only.** Physical hardware has not arrived. Studio runs entirely against a browser-local **simulated device** and never talks to hardware. No measurement in the UI is a physical measurement.

## Screenshots

| Desktop overview | Mobile overview |
| --- | --- |
| ![Desktop overview](screenshots/desktop-overview.png) | ![Mobile overview](screenshots/mobile-overview.png) |

More captures are in [`screenshots/`](screenshots/).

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
| `npm run test:e2e` | Playwright flows on desktop and mobile Chromium (uses installed Google Chrome) |
| `npm run screenshots` | Capture deterministic desktop + mobile screenshots into `screenshots/` |
| `npm run validate` | lint → typecheck → unit tests → production build |

Playwright E2E starts its own dev server if one is not already running. To regenerate the bundled demo assets: `python tools/generate_demo_media.py` (Pillow).

## Repository layout

```text
.
├── docs/
│   ├── architecture.md          # System design, Studio layers, transport boundary
│   ├── hardware-assumptions.md  # Unverified hardware assumptions, risks, M4 gate
│   ├── api-contract.md          # Firmware ↔ Studio REST contract (v1, draft for M3)
│   └── m1-report.md             # M0/M1 implementation report, limitations, next steps
├── firmware/                    # M0 scaffold only — intentionally not buildable until M3
│   ├── platformio.ini           # Pinned dependency versions, placeholder board
│   ├── partitions/vluu_4mb.csv  # Draft 4 MB partition layout
│   └── src/main.cpp             # Compile-stopping placeholder
├── screenshots/                 # Desktop + mobile captures from the simulator
├── studio/                      # VLUU Studio (React + TypeScript + Vite)
│   ├── public/demo/             # Original demo media shipped with the simulator
│   ├── scripts/                 # Screenshot capture helper
│   ├── src/
│   │   ├── app/                 # Provider, routing, hooks, upload staging logic
│   │   ├── components/          # Shell, device mockup, dialogs, icons, UI primitives
│   │   ├── domain/              # Types, limits, validation, GIF parser, image ops, formatting
│   │   ├── pages/               # Overview, Library, Editor, Settings
│   │   ├── styles/              # Tokens, shell, components, pages
│   │   └── transport/           # VluuGateway, SimulatorGateway, HTTP gateway skeleton
│   └── tests/                   # Vitest unit/component + Playwright E2E
└── tools/generate_demo_media.py # Reproducible demo asset generator
```

## What works now (M1)

- Responsive, dark-first Studio shell with **Overview**, **Media Library**, **Media Editor** and **Device Settings**.
- Device preview modelled on the enclosure: square 240 × 240 screen, lanyard tab, side keys, and interchangeable cat-ear head.
- Real browser-local uploads (JPG / PNG / animated GIF) with a **preview-before-upload** step, signature checks, size limits, quota checks, decode checks and clear error reasons.
- Simulated media library with thumbnails, selection (show on device), rename, delete, reorder (drag or arrow buttons), search, filter and sort.
- Animated GIF playback using the browser's native decoder; GIF dimensions, frame count, total duration and loop count are parsed from the file and shown.
- Automatic slideshow (3 / 5 / 10 / 30 s) with play/pause; physical-key navigation via the on-device keys, panel controls, and `←` / `→` keys.
- Simulated brightness and sleep timeout with wake-on-interaction.
- Browser-side raster editor: fill/fit crop, 90° rotation, 1–3× zoom, drag to reposition, export a 240 × 240 JPG or PNG copy.
- Persistent simulator state in IndexedDB (media blobs + metadata + settings + selected item + order). Refreshing restores the library, selection and settings.
- Storage monitor against a **simulated 2.0 MiB media budget** (provisional — see hardware assumptions).
- Clear **Simulated** status in the sidebar, top bar, device panel, overview and settings; hardware is always shown as not connected.

## Not implemented (by design)

- M2 media engine: GIF optimization / re-encoding, adaptive compression, full editor transforms for animated GIFs.
- M3 firmware: display driver, AnimatedGIF playback, LittleFS, NVS, Wi-Fi AP, REST API, real transport binding.
- M4 hardware integration and any physical measurement (pins, charging, power, switch, backlight).
- M5 optimisation and M6 IPX4 sealing.
- Cloud, accounts, AI, TTS, external databases, CDNs.

## Documentation

- [Architecture](docs/architecture.md)
- [Hardware assumptions & risks](docs/hardware-assumptions.md)
- [API contract](docs/api-contract.md)
- [M1 implementation report](docs/m1-report.md)

## Safety

The LiPo battery, charging circuit, switch wiring and pin mapping are **unverified**. Never connect or charge a LiPo cell until the board revision, charger IC, protection circuit and current limits have been measured and confirmed. See [hardware assumptions](docs/hardware-assumptions.md).

## License

Private project — all rights reserved by the owner until a license is chosen.
