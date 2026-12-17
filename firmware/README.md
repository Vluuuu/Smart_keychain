# VLUU Firmware (M3 / M4 Headless Bring-Up)

Status: **ESP32-S3FH4R2 silicon (4 MB QIO flash, 2 MB QSPI PSRAM, native USB-Serial/JTAG) and USB-only headless integration (LittleFS, SoftAP, embedded Studio, REST API, JPG/PNG/GIF decoding, concurrency, reboot persistence) verified on physical hardware in M4.3–M4.7.** Physical LCD, backlight, buttons, slide switch, charger, and battery remain **provisional and unverified**.

## Stack & Verified Dependencies

- **PlatformIO Core 6.2.0**, `platform = espressif32@9.0.0` (Arduino ESP32 `4.0.0` / Xtensa GCC `15.2.0`)
- `bodmer/TFT_eSPI@2.5.43` — ST7789VW 240 × 240 SPI display driver (provisional pins, configurable SPI freq/orientation/offsets/colour order/inversion)
- `bitbank2/AnimatedGIF@2.2.3` — streaming LZW GIF frame decoder in `GIF_DRAW_RAW` mode driving VLUU's bounded-memory `GifCompositor` (handles disposal 0/1/2/3, transparent delta frames, local/global palettes)
- `bitbank2/JPEGDEC@1.8.5` — streaming baseline JPEG decoder (`bb_spi_lcd` ignored to avoid unused bloat)
- `bitbank2/PNGdec@1.1.6` — streaming PNG decoder
- `bblanchon/ArduinoJson@7.4.3` — bounded JSON parsing/serialization for `/meta/index.json` and `/api/v1/*`
- Built-in ESP-IDF `esp_http_server`, `LittleFS` (`formatOnFail = false`), `Preferences` (NVS), `WiFi` SoftAP

## Layout

```text
firmware/
├── platformio.ini                   # ESP32-S3 build config + pinned verified dependencies
├── partitions/vluu_4mb.csv          # 4 MiB flash layout (1.25 MiB app0, 2.625 MiB littlefs)
├── include/
│   ├── board_config.h               # Centralized PROVISIONAL GPIOs, display, timings, gates, limits
│   └── vluu/                        # Modular C++ headers (core + ESP32 subsystems)
├── src/
│   ├── main.cpp                     # Boot sequence, non-blocking cooperative loop, WDT feed
│   ├── core/                        # Platform-independent C++17 modules (host-tested natively)
│   ├── display/                     # ST7789VW TFT_eSPI driver, display sleep, gated PWM backlight
│   ├── media/                       # Streaming JPEG/PNG/GIF decoder + bounded GifCompositor
│   ├── storage/                     # LittleFS non-destructive mount, atomic upload/replace, recovery
│   ├── settings/                    # NVS settings, activeId, monotonic ID seq, WPA2 AP password
│   ├── net/                         # On-demand WPA2 AP (VLUU-XXXX) + esp_http_server REST/SPA
│   └── power/                       # Boot hardware probe, task watchdog, periodic Serial diagnostics
├── data/www/                        # Staged pre-compressed Studio assets (generated, git-ignored)
└── test/                            # Host-side native C++ unit & AnimatedGIF pixel-exact tests
```

## Build & Test Commands

From the repository root:

```bash
npm run build:embedded     # Build embedded VLUU Studio & stage gzipped /www into firmware/data/www/
npm run build:firmware     # Compile ESP32-S3 firmware binary (firmware/.pio/build/vluu-s3/firmware.bin)
npm run build:firmware-fs  # Build embedded Studio + LittleFS image (littlefs.bin)
npm run test:firmware      # Run native C++ core unit tests + real AnimatedGIF pixel-exact verification
npm run mock:device        # Launch host-side HTTP mock server + embedded gzipped Studio on :8787
```

## Measured M3 Build Artifacts (4 MiB Flash Target)

- **`firmware.bin`:** `1,167,712 B` (`1,140.3 KiB`, `89.1%` of `1,310,720 B` `app0` partition — `143,008 B` headroom)
- **Static DRAM (`.data` + `.bss`):** `53,248 B` (`16.2%` of `327,680 B` internal RAM)
- **Embedded Studio `/www`:** `213,005 B` (`208.0 KiB`) across 10 files (gzipped JS/CSS/HTML/SVG + raw WOFF2 fonts)
- **`littlefs.bin`:** `2,752,512 B` (`2.625 MiB` partition, all 10 `/www` files verified via `mklittlefs -l`)

## Safety & M4 Bring-Up Gate

- **Do NOT connect or charge a LiPo battery** until every electrical check in [`docs/m4-hardware-checklist.md`](../docs/m4-hardware-checklist.md) has been completed and signed off.
- **PlatformIO environments (`firmware/platformio.ini`):**
  - `vluu-s3` *(default)*: production firmware with `TFT_eSPI` (provisional GPIOs, all electrical gates `0`).
  - `vluu-s3-headless`: temporary M4 USB-only bench environment (`VLUU_HEADLESS_TEST=1`, excludes `TFT_eSPI`, skips external display/backlight/button GPIO init, adds serial `AP ON/OFF/STATUS`, `MEM`, `REBOOT`).
  - `m4-diag`: minimal M4.3 silicon/flash/PSRAM diagnostic firmware (`src/diag/m4_hw_diag.cpp`, zero external GPIO init).
- M4.3–M4.7 headless integration report: [`docs/m4-headless-report.md`](../docs/m4-headless-report.md).
- REST API contract: [`docs/api-contract.md`](../docs/api-contract.md).
- M3 engineering report: [`docs/m3-report.md`](../docs/m3-report.md).
