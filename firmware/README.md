# VLUU Firmware

Status: **M0 scaffold only.** No firmware is implemented in M0/M1, no binary has been built, and nothing here has been flashed to hardware.

## Why this directory exists

- It fixes the intended project layout and pins the dependency versions that were looked up in the PlatformIO registry on 2026-12-15:
  - `platform = espressif32@9.0.0`
  - `bodmer/TFT_eSPI@2.5.43`
  - `bitbank2/AnimatedGIF@2.2.3`
- `src/main.cpp` contains a deliberate `#error` so the scaffold cannot be mistaken for a buildable firmware.
- `partitions/vluu_4mb.csv` is a draft 4 MB layout (1.25 MiB app, ~2.6 MiB LittleFS, 20 KiB NVS, 8 KiB otadata, 64 KiB coredump). It is not active and not validated.
- `board = esp32-s3-devkitc-1` is a placeholder. The actual ESP32-S3 Super Mini needs a verified board definition in M4 (flash, PSRAM, USB, pin breakout).

## Planned M3 layout

```text
firmware/
├── platformio.ini
├── partitions/vluu_4mb.csv
├── include/
│   ├── board_config.h      # verified pins only (M4)
│   ├── api_handlers.h
│   ├── media_store.h
│   ├── playback.h
│   └── settings_store.h
└── src/
    ├── main.cpp
    ├── display/            # TFT_eSPI setup, brightness, sleep
    ├── media/              # LittleFS store, index, validation
    ├── playback/           # non-blocking GIF + slideshow scheduler
    ├── net/                # on-demand AP, HTTP server, /api/v1 handlers
    └── power/              # idle/sleep, Wi-Fi shutdown
```

## Planned stack

- PlatformIO + Arduino ESP32 framework
- TFT_eSPI (ST7789VW 240 × 240, SPI) — init sequence verified on hardware
- AnimatedGIF — timing, transparency, disposal; PSRAM buffering only if verified
- LittleFS for media, Preferences/NVS for settings and `activeId`
- Custom partition table once firmware size is measured

## Contract and safety

- REST endpoints, payloads, limits and errors: [`docs/api-contract.md`](../docs/api-contract.md).
- Hardware assumptions, risks and the M4 gate: [`docs/hardware-assumptions.md`](../docs/hardware-assumptions.md).
- **Do not connect or charge a LiPo battery before electrical verification.**

## Gate to start M3

1. Owner approves M2/M3 scope.
2. Display, storage and non-blocking playback are validated in the M1/M2 browser engine where applicable.
3. Hardware assumptions needed for pin-safe compilation are confirmed far enough to avoid inventing a pin map (at minimum board revision, display wiring intent, button pins). If hardware is still unavailable, M3 work must stop at hardware-independent modules or use clearly marked compile-time placeholders — never presented as verified.
