# VLUU — M3 ESP32-S3 Firmware & Real-Device Integration Report

**Date:** 2026-12-16
**Scope delivered:** M3 only — ESP32-S3 embedded firmware, bounded-memory media/GIF compositing, LittleFS & NVS persistence, on-demand WPA2 Wi-Fi AP, embedded gzip Studio serving, real-device REST API + `HttpGateway`, host-side test suites, and M4 hardware bring-up checklist.
**Status:** Implemented, compiled for ESP32-S3, LittleFS filesystem image generated and verified, all host-side & mock-HTTP tests passing. **Physical hardware has not arrived; M4 physical integration has NOT started. Awaiting owner acceptance of M3.**

> **No physical hardware claims:** Every GPIO assignment, SPI timing, backlight drive, battery/charger circuit, and power figure remains **provisional and unverified** until physical bring-up in M4. No battery percentage or charging status is invented anywhere in firmware or Studio.
>
> **Copyrighted owner media:** `art/Emerald-Doom.gif` remains local and git-ignored (`art/` in `.gitignore`) and is **never committed**. The host-side GIF verification script tests it locally when present and skips cleanly if absent.

---

## 1. Implementation Summary

### 1.1 Modular ESP32-S3 Firmware (`firmware/`)

The M0 `#error` scaffold was replaced with a modular, watchdog-compatible embedded C++17 architecture split between platform-independent core modules (`firmware/src/core/`, compiled natively on host and cross-compiled for ESP32-S3) and ESP32 subsystem drivers:

| Layer | Files | Responsibility |
| --- | --- | --- |
| Board config & types | `include/board_config.h`, `include/vluu/types.h` | Centralized **provisional** GPIO mapping, display SPI/rotation/offset/colour-order/inversion config, button timings, WPA2 AP defaults, API limits, and explicit hardware verification gates (`VLUU_*_VERIFIED = 0`). |
| Core pure C++17 | `src/core/validation.cpp`, `button_fsm.cpp`, `playback_fsm.cpp`, `gif_compositor.cpp`, `media_index.cpp`, `api_security.cpp` | Streaming JPEG/PNG/GIF structure & signature validator (< 2 KiB RAM), debounced mutually-exclusive 6-gesture button FSM, non-blocking slideshow/sleep/GIF-loop scheduler, bounded 240 × 240 RGB565 GIF compositor, fixed-capacity 24-item library model, and Host/Origin/Sec-Fetch-Site CSRF guard. |
| Display driver | `src/display/display_driver.cpp` | ST7789VW 240 × 240 SPI init (`TFT_eSPI`), `setSwapBytes(true)`, configurable offsets/rotation/RGB-BGR/inversion, ST7789 display sleep (`DISPOFF 0x28` + `SLPIN 0x10` / `SLPOUT 0x11` + `DISPON 0x29`), and PWM backlight strictly gated on `VLUU_BACKLIGHT_PWM_VERIFIED`. |
| Media decoder | `src/media/media_decoder.cpp` | Streaming LittleFS decode for JPEG (`JPEGDEC`), PNG (`PNGdec`), and animated GIF (`AnimatedGIF` in `GIF_DRAW_RAW` mode driving `GifCompositor`). Allocates single reusable 115,200 B RGB565 framebuffer + 7,200 B 1-bit opacity mask + disposal-3 backup in PSRAM with graceful fallback to internal RAM when PSRAM is absent. |
| Local storage | `src/storage/storage_manager.cpp` | Non-destructive `LittleFS.begin(false)` mount (never auto-formats on mount failure), `/tmp` orphan sweep on boot, `/meta/index.json` atomic temp-file write + disk reconciliation, streaming temp-to-final atomic upload & rollback-safe replace, dynamic media budget capping against actual mounted LittleFS capacity. |
| NVS settings | `src/settings/settings_store.cpp` | `Preferences` storage for brightness, sleep timeout, slideshow toggle/interval, last `activeId` restore after reboot, monotonic never-reused media sequence ID, configurable WPA2 AP password, and confirmed factory reset. |
| Wi-Fi AP & HTTP | `src/net/wifi_ap_manager.cpp`, `src/net/http_server.cpp` | On-demand WPA2-PSK SoftAP (`VLUU-XXXX` at `http://192.168.4.1`, OFF at boot, 15 min idle shutdown, safe radio shutdown). ESP-IDF `esp_http_server` serving pre-compressed `/www/*.gz` Studio SPA + full `/api/v1/*` streaming REST API protected by recursive FreeRTOS mutex and Host/Origin checks. |
| Health & loop | `src/power/health_monitor.cpp`, `src/main.cpp` | Chip/flash/PSRAM boot probe, ESP-IDF 5/6 task watchdog (`esp_task_wdt`), periodic Serial runtime diagnostics, non-blocking cooperative `loop()`. |

### 1.2 Evaluation of `bitbank2/AnimatedGIF@2.2.3` on M2.1 Delta-Encoded GIFs

Direct inspection of `AnimatedGIF@2.2.3` (`src/gif.inl`) confirmed why relying on `AnimatedGIF` alone is unsafe for VLUU:

1. **Disposal 3 is unimplemented in `AnimatedGIF`:** `gif.inl` only handles `ucPrevDisp == 2` in `GIF_DRAW_COOKED` mode and does not implement Disposal Method 3 (Restore to Previous) in any mode.
2. **Cooked-mode background & RAM cost:** `GIF_DRAW_COOKED` fills disposal-2 rectangles with `pPal[ucBackground]` (which breaks transparent-canvas browser semantics when the logical screen background index is non-black or palettes shift) and allocates an additional `172,800 B` internal canvas buffer.
3. **1-centisecond delay edge case (`gif.inl:361–363`):** `iFrameDelay` is multiplied by `10` before checking `<= 1`, so `0 cs` becomes `100 ms` while `1 cs` (`10 ms`) stays `10 ms` instead of matching Chrome's `100 ms` fallback.
4. **`iRepeatCount` reset (`gif.inl:285`):** `GIFParseInfo()` resets `iRepeatCount = -1` on subsequent frames, so loop count cannot be relied on after frame 0 from `AnimatedGIF` alone.

**M3 solution:** Firmware runs `AnimatedGIF` strictly as a streaming LZW line decoder (`GIF_DRAW_RAW`, `GIF_PALETTE_RGB565_LE`) feeding our own **`GifCompositor`** (`115,200 B` RGB565 framebuffer + `7,200 B` 1-bit opacity mask + bounded disposal-3 backup), normalizes delays with `normalizeGifDelayMs()` (`<= 10 ms → 100 ms`), and drives finite/infinite looping from `MediaRecord.gif.loopCount` parsed at upload validation. Host verification against the real compiled `AnimatedGIF@2.2.3` library confirmed **162/162 frames 100% pixel-exact** in RGB565 + opacity + timing across all 10 synthetic fixtures and the owner's local `art/Emerald-Doom.gif` (0 mismatches, zero transparency holes).

### 1.3 Studio Real-Device Transport & Embedded Build

- **`HttpGateway` (`studio/src/transport/http/httpGateway.ts`):** Implements the full `/api/v1/*` contract with `(id, size, updatedAt, kind)` blob caching across refreshes, one retry on safe `GET` transient/503 failures (zero retries on mutations), `XMLHttpRequest` upload progress callbacks, `checkHealth()`, `controlPlayback()`, `factoryReset(confirmationToken)`, and `403 forbidden` error mapping.
- **Transport selection (`studio/src/transport/index.ts`):** Defaults to `SimulatorGateway` for local development/preview/tests; auto-selects `HttpGateway` when built with `VITE_VLUU_TRANSPORT=device`, served from `http://192.168.4.1`, or explicitly overridden via `?transport=device[&deviceUrl=…]`.
- **Honest real-device UI:** When `transport === 'device'`, Studio displays live AP connection info, real firmware version and capability flags (explicitly showing `Backlight PWM: Unverified (gated until M4)` and `Battery monitor: Not reported (unverified)`), upload progress %, mobile AP instructions on disconnect, and explicit `RESET-VLUU` confirmation for device factory reset. Simulator mode remains 100% intact.

---

## 2. Firmware Build Results & Verified Dependencies

Tooling verified on Windows host: **PlatformIO Core 6.2.0**, `espressif32@9.0.0` (`framework-arduinoespressif32@4.40000.0` / Arduino ESP32 4.0.0, `toolchain-xtensa-esp-elf@15.2.0+20251204`, `tool-esptool@2.50400.0`, `tool-mklittlefs@1.203.210628`).

| Package / Library | Pinned Version | Status | Notes |
| --- | --- | --- | --- |
| `platformio/espressif32` | `9.0.0` | Verified | Compiles cleanly with Arduino ESP32 4.0.0 / ESP-IDF 6.x (`ledcAttach` & IDF 5/6 WDT APIs used). |
| `bodmer/TFT_eSPI` | `2.5.43` | Verified | Compiles cleanly for ESP32-S3 with `USER_SETUP_LOADED=1` and `ST7789_DRIVER=1`. |
| `bitbank2/AnimatedGIF` | `2.2.3` | Verified | Compiles cleanly for ESP32-S3 (with S3 assembly) and natively on MSVC host tests. |
| `bitbank2/JPEGDEC` | `1.8.5` | Verified | Compiles with S3 SIMD (`s3_simd_*.S`); unused transitive `bb_spi_lcd` ignored via `lib_ignore`. |
| `bitbank2/PNGdec` | `1.1.6` | Verified | Compiles with S3 SIMD (`s3_simd_rgb565.S`); macro clash with `JPEGDEC` guarded cleanly. |
| `bblanchon/ArduinoJson` | `7.4.3` | Verified | Compiles cleanly; bounded JSON documents for API & index. |

Build command: `npm run build:firmware` (`pio run -d firmware`) — **SUCCESS (0 errors, 0 warnings in VLUU firmware sources)**.

---

## 3. Flash Partition & Binary Size Report (4 MiB = 4,194,304 B)

### 3.1 Partition Table (`firmware/partitions/vluu_4mb.csv`)

Updated `littlefs` subtype from `spiffs` (`0x82`) to `littlefs` (`0x83`) and stripped the M0 UTF-8 BOM that caused `gen_esp32part.py` to reject line 1.

| Partition | Type / SubType | Offset | Size (Hex) | Size (Bytes) | Size (KiB / MiB) |
| --- | --- | --- | --- | --- | --- |
| Bootloader + Partition Table | reserved | `0x0000` | `0x9000` | 36,864 B | 36.0 KiB |
| `nvs` | `data` / `nvs` | `0x9000` | `0x5000` | 20,480 B | 20.0 KiB |
| `otadata` | `data` / `ota` | `0xE000` | `0x2000` | 8,192 B | 8.0 KiB |
| `app0` | `app` / `ota_0` | `0x10000` | `0x140000` | **1,310,720 B** | **1,280.0 KiB (1.25 MiB)** |
| `littlefs` | `data` / `littlefs` | `0x150000` | `0x2A0000` | **2,752,512 B** | **2,688.0 KiB (2.625 MiB)** |
| `coredump` | `data` / `coredump` | `0x3F0000` | `0x10000` | 65,536 B | 64.0 KiB |
| **Total** | | | `0x400000` | **4,194,304 B** | **4.00 MiB** |

### 3.2 Measured Compiled Artifacts

| Artifact | Measured Size | Partition Capacity | Usage / Headroom |
| --- | --- | --- | --- |
| `bootloader.bin` | 20,096 B (19.6 KiB) | 32 KiB (`0x0000–0x7FFF`) | Fits with 12.7 KiB headroom |
| `partitions.bin` | 3,072 B (3.0 KiB) | 4 KiB (`0x8000–0x8FFF`) | Exact standard table |
| `firmware.elf` load sections (PlatformIO size check) | 1,150,656 B (1,123.7 KiB) | 1,310,720 B (`app0`) | **87.8%** used / 160,064 B (156.3 KiB) headroom |
| `firmware.bin` (`esptool` flash image) | **1,167,712 B (1,140.3 KiB)** | 1,310,720 B (`app0`) | **89.1%** used / **143,008 B (139.7 KiB) headroom** |
| `littlefs.bin` (`mklittlefs` image) | **2,752,512 B (2,688.0 KiB)** | 2,752,512 B (`littlefs`) | Full 672-block LittleFS image, all 10 `/www` files verified |

ELF section summary (`xtensa-esp32s3-elf-size -A`): `.flash.text` 876,644 B, `.flash.rodata` 175,176 B, `.iram0.text` 68,499 B, `.dram0.data` 29,309 B, `.dram0.bss` 23,936 B, `.eh_frame` 16,648 B.

**Architectural decision:** Because the full firmware binary (`1.11 MiB`) fits inside the original `1.25 MiB` `app0` partition with `139.7 KiB` headroom AND the full embedded Studio dashboard fits inside LittleFS in just `208.0 KiB` gzipped, **no partition reallocation or feature removal was required.** The original product architecture (ESP32 serves full VLUU Studio locally at `http://192.168.4.1`) is preserved intact.

---

## 4. Embedded Dashboard Footprint, Storage Budget & Runtime RAM/PSRAM

### 4.1 Complete Studio (`studio/dist/`) vs Embedded Build (`firmware/data/www/`)

| Build | Files | Raw Bytes | Stored / Gzip Bytes | Notes |
| --- | --- | --- | --- | --- |
| Complete Simulator `studio/dist/` | 15 | 911,547 B (890.2 KiB) | 521,223 B (509.0 KiB) | Includes 341,036 B (333.0 KiB) of simulator-only `public/demo/*` |
| **Embedded LittleFS `/www/`** (`npm run build:embedded`) | **10** | **570,383 B (557.0 KiB)** | **213,005 B (208.0 KiB)** | Excludes `demo/*`; full SPA + lazy Media Editor + Web Worker + WOFF2 fonts |

Per-file breakdown verified inside `littlefs.bin` via `mklittlefs -b 4096 -p 256 -s 2752512 -l littlefs.bin`:

| LittleFS Path | Encoding | Raw Bytes | Stored Bytes |
| --- | --- | --- | --- |
| `/www/index.html.gz` | gzip-9 | 816 B | 456 B |
| `/www/favicon.svg.gz` | gzip-9 | 303 B | 221 B |
| `/www/assets/app-CsrLndQM.js.gz` | gzip-9 | 343,112 B | 102,266 B |
| `/www/assets/a-BKEwzag3.css.gz` | gzip-9 | 59,812 B | 11,088 B |
| `/www/assets/c-egJVLGu5.js.gz` (lazy MediaEditor) | gzip-9 | 30,232 B | 7,439 B |
| `/www/assets/c-Bp0TxUnm.js.gz` (lazy engine + gifenc/omggif) | gzip-9 | 32,975 B | 12,278 B |
| `/www/assets/c-CTEL-QAi.js.gz` (lazy surface) | gzip-9 | 1,829 B | 850 B |
| `/www/assets/w-5Sj_YoFV.js.gz` (Web Worker) | gzip-9 | 36,368 B | 13,471 B |
| `/www/assets/a-B6Sd7_ZV.woff2` (Manrope variable) | raw (Brotli) | 24,532 B | 24,532 B |
| `/www/assets/a-B9CIFXIH.woff2` (JetBrains Mono variable) | raw (Brotli) | 40,404 B | 40,404 B |
| **Total `/www/`** | | **570,383 B** | **213,005 B (208.0 KiB)** |

> **Engineering catch during `buildfs`:** PlatformIO's `tool-mklittlefs@1.203.210628` enforces a 31-character path limit and silently exited `0` after failing to pack `/www/assets/jetbrains-mono-latin-variable-B9CIFXIH.woff2` (56 chars). Embedded Vite builds now emit compact hashed names (`assets/app-[hash].js`, `assets/a-[hash][extname]`, `assets/w-[hash].js`), and `tools/build_embedded_fs.mjs` enforces `storedPath.length <= 31` as a build gate. All 10 files were verified present inside `littlefs.bin` via `mklittlefs -l`.

### 4.2 Remaining Usable Media Storage

- LittleFS partition total: **2,752,512 B** (`672` × 4 KiB blocks = `2.625 MiB`).
- Embedded `/www/` actual 4 KiB block footprint (10 files + 2 metadata pairs): **~241,664 B (~236 KiB)**.
- Raw remaining capacity after `/www/`: **~2,510,848 B (~2.39 MiB)**.
- Configured default media quota (`VLUU_MEDIA_BUDGET_BYTES` & `MAX_TOTAL_BYTES`): **2,097,152 B (2.00 MiB)**, dynamically capped on boot to `LittleFS.totalBytes() - webAssetsBytes - VLUU_FS_RESERVE_BYTES` (`96 KiB` reserve).
- **Atomic replacement headroom note:** At 100% of the `2.00 MiB` quota, ~`404 KiB` of raw LittleFS blocks remain for wear-leveling, `index.json`, and temp uploads. Replacing a worst-case `512 KiB` file while preserving the prior copy in `/tmp` simultaneously requires up to `512 KiB` free (~`1.83 MiB` worst-case guaranteed full-library max-file replace ceiling); smaller uploads/replacements fit comfortably within `2.00 MiB`, and LittleFS write errors roll back atomically without data loss.

### 4.3 Estimated Runtime RAM & PSRAM Budget (Not Physically Measured Yet)

- **Static internal DRAM (measured from ELF):** `53,248 B` (`16.2%` of `327,680 B` internal SRAM), leaving **`~274 KiB`** free at boot.
- **With expected 2 MiB PSRAM (`ESP32-S3FH4R2`):**
  - 240 × 240 RGB565 framebuffer (`115,200 B`) + 1-bit opacity mask (`7,200 B`) + full disposal-3 backup (`122,400 B`) + `AnimatedGIF` (`~21.5 KiB`) + transient `JPEGDEC`/`PNGdec` (`18–38 KiB` on demand) = **`~304 KiB` peak PSRAM (~14.5% of 2 MiB)**.
  - Internal SRAM remains almost entirely free for FreeRTOS stacks + on-demand Wi-Fi SoftAP/LWIP/`esp_http_server` (`~55–75 KiB` transient while AP is active).
- **Graceful fallback WITHOUT PSRAM:**
  - Framebuffer (`115,200 B`) + alpha mask (`7,200 B`) + bounded partial disposal-3 backup (`17,408 B` for rects ≤ 8,192 px) + `AnimatedGIF` (`~21.5 KiB`) = **`~161 KiB` internal RAM**, leaving ~`113 KiB` internal RAM. Full-screen disposal-3 frames degrade cleanly to disposal-2 clear with diagnostic counter rather than crashing; concurrent Wi-Fi AP + large PNG decode is tight without PSRAM (flag for M4 PSRAM verification).

### 4.4 Plain-HTTP (`http://192.168.4.1`) Browser Compatibility Audit

Audited `studio/src/` for secure-context-only APIs and exercised the gzipped embedded Studio bundle over plain HTTP (`http://127.0.0.1:<port>/`) in desktop and mobile Chrome:

- **Zero** dependency on Service Workers, Cache Storage, `crypto.subtle`, `crypto.randomUUID`, `navigator.clipboard`, or File System Access API.
- Module Web Workers (`new Worker(..., { type: 'module' })`), `OffscreenCanvas` (with DOM `<canvas>` fallback), `createImageBitmap`, `Blob`/`ObjectURL`, `crypto.getRandomValues`, `fetch`, and `XMLHttpRequest` all function cleanly over plain HTTP.

---

## 5. Validation & Test Results

### 5.1 Host-Side Automated Tests (Executed & Passing)

| Suite | Command | Result | Coverage |
| --- | --- | --- | --- |
| Firmware C++ core unit tests (native MSVC C++17) | `npm run test:firmware` | **9 / 9 suites passed** | Config validation & hardware gates, button debouncing & mutually-exclusive 6 gestures, media navigation & quotas (24 items / 512 KiB / delta replace), boot orphan/index reconciliation, playback/slideshow/sleep/GIF loop FSM, invalid settings, fixture upload validation (JPEG/PNG/GIF/corrupt/truncated), API Host/Origin CSRF & routing, `GifCompositor` disposal 0/1/2/3 & transparency. |
| Real `AnimatedGIF@2.2.3` + `GifCompositor` RGB565 verification | `npm run test:firmware` | **11 GIFs, 162 / 162 frames, 0 mismatches** | Pixel-exact RGB565 + 1-bit opacity + delay cross-check vs `studio/scripts/gifReference.mjs` across all 10 M2.1 synthetic fixtures (`delta-transparency-240`, `delta-disposal-mixed`, `delta-local-palettes`, `delta-transparent-base`, `partial-disposal-finite`, `transparent-240`, `variable-delays`, `zero-delay`, `pixel-art-96`, `emerald-doom-synthetic`) and local `art/Emerald-Doom.gif` (48/48 frames, never committed). |
| Studio ESLint & TypeScript strict | `npm run lint && npm run typecheck` | **Pass (0 errors, 0 warnings)** | All Studio source, transport, mock server, and test files. |
| Studio Vitest unit & `HttpGateway` mock-HTTP tests | `npm run test` | **15 files, 207 / 207 tests passed** | All 200 M1/M2/M2.1 tests + 7 new `HttpGateway` & transport tests against `MockVluuDeviceServer` (health, capabilities, upload progress, blob cache, rename/reorder/replace/delete, playback control, 503 retry, quota/busy/invalid/forbidden errors, confirmed factory reset, disconnected state). |
| Studio Playwright E2E (desktop + mobile Chrome) | `npm run test:e2e` | **46 / 46 passed** (23 desktop + 23 mobile) | All 42 existing simulator E2E tests preserved + 4 new E2E tests running the actual pre-compressed gzipped Studio over plain HTTP against `MockVluuDeviceServer` (Web Worker upload, honest capabilities, confirmed factory reset, disconnected mobile AP screen). |

### 5.2 Compile-Time Validation (Executed & Passing)

| Target | Command | Result |
| --- | --- | --- |
| ESP32-S3 Firmware (`vluu-s3`) | `npm run build:firmware` | **PASS** — `firmware.bin` 1,167,712 B, RAM 53,248 B (16.2%), Flash 87.8% ELF / 89.1% bin. |
| Embedded Studio + LittleFS Image | `npm run build:firmware-fs` | **PASS** — `littlefs.bin` 2,752,512 B, all 10 `/www` files verified via `mklittlefs -l`. |
| Production Simulator Studio | `npm run build` | **PASS** — `studio/dist/` built cleanly. |

### 5.3 Tests Requiring Physical Hardware (Deferred to M4 — NOT Executed)

- Real ESP32-S3 flashing, USB CDC serial boot log, actual flash/PSRAM chip ID verification.
- ST7789VW SPI signal integrity, actual colour order (RGB/BGR), inversion, rotation, offsets, and visual frame rate.
- Physical tactile button debounce, contact feel, and wake-from-sleep verification.
- Backlight current measurement and PWM dimming verification (`VLUU_BACKLIGHT_PWM_VERIFIED`).
- Charger IC identification, charge current ($R_{\text{prog}}$), load sharing, 402030 LiPo polarity/protection, `SS12D00` switch verification, and real mA power consumption measurements.
- Physical phone-to-ESP32 WPA2 SoftAP (`VLUU-XXXX` → `http://192.168.4.1`) RF/HTTP throughput testing.

---

## 6. Provisional GPIO Mapping (UNVERIFIED — Pending M4)

Defined in `firmware/include/board_config.h` and `firmware/platformio.ini` (all overridable via build flags; `VLUU_GPIO_MAP_VERIFIED = 0`):

| Signal | Provisional GPIO | Notes |
| --- | --- | --- |
| TFT SCK | `GPIO12` | SPI2 `FSPICLK`; avoids strapping/USB/flash pins |
| TFT MOSI | `GPIO11` | SPI2 `FSPID` |
| TFT CS | `GPIO10` | SPI2 `FSPICS0` (set `-1` if breakout omits CS) |
| TFT DC | `GPIO9` | General GPIO |
| TFT RST | `GPIO8` | General GPIO |
| TFT Backlight (`BL`) | `GPIO7` | **PWM disabled until M4 sets `VLUU_BACKLIGHT_PWM_VERIFIED=1`** |
| Button 1 | `GPIO1` (`RTC_IO1`) | Active-low `INPUT_PULLUP`: Single = Prev, Double = Brightness, Long = Sleep/Wake |
| Button 2 | `GPIO2` (`RTC_IO2`) | Active-low `INPUT_PULLUP`: Single = Next, Double = Play/Pause, Long = Wi-Fi AP |
| Battery ADC | `-1` | Unassigned / unverified (`VLUU_BATTERY_MONITOR_VERIFIED=0`) |
| Slide Switch Sense | `-1` | Unassigned / unverified (`VLUU_SWITCH_SENSE_VERIFIED=0`) |

---

## 7. Known Limitations & Hardware Blockers

- **Hardware unverified:** Exact ESP32-S3 Super Mini pinout, flash/PSRAM chip variant (`FH4R2` QSPI vs OPI vs no-PSRAM), ST7789VW panel variant (`CS`, offsets, RGB/BGR, inversion), backlight driver topology, onboard charger presence/current, and `SS12D00` switch wiring are all unverified until M4.
- **Display sleep vs ESP32 deep sleep:** M3 implements display sleep (`DISPOFF + SLPIN`, backlight off when verified, GIF/slideshow paused, 20 ms cooperative loop yield). True ESP32 deep sleep (`ext0`/`ext1` wake on `RTC_IO` `GPIO0–GPIO21`) is intentionally deferred until M4 confirms button pins, pull-up power paths, and slide switch wiring.
- **No-PSRAM concurrent load:** Without PSRAM, `MediaDecoder` falls back to internal RAM (`~161 KiB`) with a bounded 16 KiB partial disposal-3 backup; full-screen disposal-3 frames degrade to disposal-2 clear, and peak internal RAM is tight if Wi-Fi AP + large PNG decoding run simultaneously.
- **`AnimatedGIF` missing-GCE edge case:** In `AnimatedGIF@2.2.3`, `ucGIFBits` is only reset at byte 0 (`gif.inl:311`); malformed GIF89a streams that omit GCE on later frames after an earlier transparent frame would inherit prior transparency bits (not observed in any compliant GIF89a or M2.1 output).
- **Default WPA2 password:** `vluu-setup` is a provisional build-time default (overridable via `VLUU_AP_DEFAULT_PASSWORD` or NVS) until an enclosure-printed per-unit credential policy is finalized.

---

## 8. M4 Hardware Integration Checklist

The complete step-by-step physical verification and electrical safety gate is in [`docs/m4-hardware-checklist.md`](m4-hardware-checklist.md). **Do not connect or charge the LiPo cell until Sections 8, 9, and 10 of that checklist are physically verified and signed off.**
