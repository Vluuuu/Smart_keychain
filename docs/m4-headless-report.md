# VLUU — M4.3–M4.7 Physical ESP32-S3 Diagnostics & USB-Only Headless Integration Report

**Date:** 2026-12-17  
**Scope:** Physical ESP32-S3 Super Mini bring-up over USB-C (`COM3`) only — silicon/flash/PSRAM verification (M4.3) and full headless firmware + LittleFS + Wi-Fi SoftAP + VLUU Studio + REST API + media decode + concurrency + reboot persistence validation (M4.4–M4.7).  
**Status:** **Headless USB-only integration PASSED.** Stopped for owner acceptance before wiring or flashing for physical LCD, buttons, slide switch, or battery.

> **Electrical Safety Status (UNCHANGED):**
> No LCD, backlight, tactile buttons, slide switch, or LiPo battery were connected during M4.3–M4.7. All electrical safety gates remain disabled (`VLUU_GPIO_MAP_VERIFIED = 0`, `VLUU_BACKLIGHT_PWM_VERIFIED = 0`, `VLUU_BATTERY_MONITOR_VERIFIED = 0`, `VLUU_CHARGER_VERIFIED = 0`, `VLUU_SWITCH_SENSE_VERIFIED = 0`). No eFuses were modified. The factory 4 MiB flash backup remains preserved locally and git-ignored (`firmware/backups/`).

---

## 1. Verified Physical MCU Silicon (M4.3)

Measured via PlatformIO Core `6.2.0`, `esptool v5.4.0`, and isolated `[env:m4-diag]` (`firmware/src/diag/m4_hw_diag.cpp`, zero external GPIO init) over USB-C (`COM3`). Unit-specific hardware identifiers (MAC address / AP suffix) are intentionally excluded from Git.

| Parameter | Measured on Physical Chip | Expected | Result |
| --- | --- | --- | --- |
| USB Interface | Native `USB-Serial/JTAG` (`VID:PID=303A:1001`) | Native USB-C | Verified |
| MCU Silicon | `ESP32-S3 (QFN56) (revision v0.2)`, 2 cores (`ESP32-S3FH4R2`) | `ESP32-S3FH4R2` | Verified |
| Clocks | `40 MHz` XTAL, `240 MHz` CPU, `80 MHz` APB | 40 / 240 MHz | Verified |
| Embedded Flash | `4 MB` (`4,194,304 B`) XMC (`Manufacturer 0x46`, `Device 0x4016`), eFuse quad 3.3 V | 4 MB Quad | Verified |
| Runtime Flash Config | `FLASH_SDK_B = 4,194,304`, `FLASH_PHYS_B = 4,194,304`, `QIO @ 80 MHz` | 4 MB QIO 80 MHz | Verified |
| Embedded PSRAM | `2 MB` (`2,097,152 B`) `AP_3v3` QSPI @ `80 MHz` (`psramFound() = 1`, `2,095,104 B` free in `m4-diag`) | 2 MB QSPI | Verified |
| PSRAM Integrity Test | `256 KiB` R/W: `0` mismatches (`70.6 ms`); `512 KiB` R/W: `0` mismatches (`141.8 ms`, `free_delta = 0`) | Zero errors | Verified |
| Factory Flash Backup | Full `4,194,304 B` dump saved locally (`firmware/backups/`, git-ignored). Factory flash was blank (`0xFF`) except a 64-byte `5a 00 ff a5` Espressif test pattern at `0x050000`. | Local backup | Preserved |

---

## 2. Firmware Configuration & Bug Fixes Validated on Real Silicon

1. **Pinned verified 4 MB QIO / 2 MB QSPI config (`firmware/platformio.ini`):** Extracted shared `[vluu_s3_base]` explicitly pinning `board_build.flash_size = 4MB`, `board_upload.flash_size = 4MB`, `board_build.flash_mode = qio`, `board_build.f_flash = 80000000L`, `board_build.partitions = partitions/vluu_4mb.csv`, `board_build.filesystem = littlefs`, and `board_build.arduino.memory_type = qio_qspi`.
2. **Kept production separate from temporary bench environments:**
   - `[env:vluu-s3]` (default): full production firmware with `TFT_eSPI` and provisional GPIO hooks (`VLUU_HEADLESS_TEST = 0`).
   - `[env:vluu-s3-headless]`: temporary USB-only bench environment (`-DVLUU_HEADLESS_TEST=1`) that excludes `TFT_eSPI` at compile time, skips all display/SPI/backlight/button GPIO init, and exposes temporary serial commands (`AP ON`, `AP OFF`, `AP STATUS`, `MEM`, `RESET_WATERMARK`, `REBOOT`).
   - `[env:m4-diag]`: standalone silicon/flash/PSRAM diagnostic binary.
3. **USB CDC boot logging fix (`firmware/src/main.cpp`):** Added bounded USB CDC enumeration wait (`VLUU_SERIAL_BOOT_WAIT_MS = 1500 ms`, never blocks battery/headless boot) plus always-available read-only serial commands `REPORT` and `PING`.
4. **Real concurrency bug caught & fixed on hardware (`WifiApManager` & `PlaybackFsm`):**
   - **Root cause:** On dual-task FreeRTOS execution, the `httpd` task called `touchActivity(millis())` / `registerUserActivity(millis())` ahead of `loopTask`'s captured `nowMs`. Unsigned subtraction `static_cast<uint32_t>(nowMs - lastActivityMs_)` underflowed to `~49.7 days`, causing `WifiApManager::checkIdleTimeout()` to shut down the AP on the first incoming HTTP packet and risking premature sleep/slideshow triggers in `PlaybackFsm::tick()`.
   - **Fix:** Switched elapsed checks in `WifiApManager::checkIdleTimeout()` and `PlaybackFsm::tick()` to wrap-safe signed `int32_t` differences, marked `WifiApManager::lastActivityMs_` `volatile`, passed fresh `millis()` in `main.cpp`, and added a host-side regression test in `firmware/test/test_firmware_core.cpp`.
5. **Factory reset playback polish (`firmware/src/net/http_server.cpp`):** Ensured `POST /api/v1/factory-reset` also clears `PlaybackFsm` paused state (`setPaused(false, nowMs)`).

---

## 3. Measured Headless Integration Results (M4.4–M4.7 on `COM3` + `http://192.168.4.1`)

Flashed `[env:vluu-s3-headless]` (`1,149,888 B` bin, `52,908 B` static DRAM) and `littlefs.bin` (`2,752,512 B`, 10 pre-compressed `/www` assets = `213,005 B`) to `COM3` with hash verification and no full-chip erase. Connected Windows Wi-Fi directly to the ESP32-S3 WPA2-PSK SoftAP (`VLUU-XXXX`, `192.168.4.1`).

### 3.1 Real-Device Memory Profile (Measured on ESP32-S3FH4R2)

| Operating Phase | Internal Heap Free (B) | Min Internal Heap (B) | DMA Free (B) | PSRAM Free (B) | Observed Min PSRAM (B) | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Fresh boot, AP OFF (`LittleFS` mounted, `MediaDecoder` ready) | 313,840 | 306,360 | 306,080 | 1,822,396 | 1,822,396 | `MediaDecoder` allocates `268,972 B` in PSRAM (`115.2 KiB` canvas + `7.2 KiB` alpha + `122.4 KiB` disp3 backup + `AnimatedGIF`) |
| AP ON idle (`VLUU-XXXX` + `esp_http_server`) | 252,080 | 251,992 | 244,320 | 1,802,928 | 1,802,888 | SoftAP + LWIP + HTTPD delta: `~60.3 KiB` internal RAM, `~19.0 KiB` PSRAM |
| JPEG upload (`5,947 B`, `180 ms`) + `JPEGDEC` 240×240 decode (`6.9–8.4 ms`) | 245,380 *(live)* | 233,656 | 242,884 | 1,779,292 *(live)* | 1,779,292 | Transient `JPEGDEC` footprint `~17.9 KiB` PSRAM; `0` errors |
| PNG upload (`32,897 B`, `269–346 ms`) + `PNGdec` 240×240 decode (`64.1–65.0 ms`) | 240,872 *(upload)* / 245,380 *(decode)* | 233,656 | 242,440 | 1,752,736 *(live)* | 1,752,736 | Transient `PNG` footprint `~46.1 KiB` PSRAM; `0` errors |
| Delta GIF (`delta-disposal-mixed.gif`, `7,464 B`, `176 ms`) decoding | 245,380 | 233,656 | 237,620 | 1,800,424 | 1,788,576 | 28 frames decoded across loops; `disp3Deg = 0`, `gifErr = 0` |
| `Emerald-Doom.gif` (`86,963 B`, 240×240, 48 frames, `502–555 ms` upload) | 235,160 *(upload)* / 245,200 *(decode)* | 228,380 | 237,440 | 1,801,128 | 1,786,116 | 105 frames decoded (`15.2 ms` last frame, `disp3Deg = 0`, `gifErr = 0`) |
| Concurrent Wi-Fi burst + live `Emerald-Doom.gif` decoding (6 rounds, 27 parallel requests incl. 3 uploads & 6 × 86.9 KiB downloads in `3.33 s`) | 244,268 | **227,568** | 236,508 | 1,799,100 | **1,768,644** | **0 HTTP errors**, **67 GIF frames decoded during burst**, `0` decode errors, `0` WDT resets |
| Post-reboot boot, AP OFF (6 persisted items, `Emerald-Doom.gif` auto-decoding) | 308,296 | 299,684 | 300,536 | 1,822,396 | 1,822,396 | 96 GIF frames (2 full loops) decoded cleanly offline (`14.4 ms` last frame, `50.2 ms` max) |
| Post factory-reset + `AP OFF` | 294,324 | 233,228 | 286,564 | 1,822,128 | 1,787,712 | Clean radio shutdown; `fsUsedBytes` returned to exact `286,720 B` |

> **Headroom takeaway:** Worst-case observed free memory during simultaneous Wi-Fi upload/download bursts and 48-frame delta GIF compositing was **`227,568 B` (~222 KiB) internal SRAM** and **`1,768,644 B` (~1.69 MiB) PSRAM** free — substantial headroom with zero OOM or watchdog resets.
>
> **Benign ESP-IDF log note:** Stopping the SoftAP (`WiFi.softAPdisconnect(true)` + `WiFi.mode(WIFI_OFF)`) logs `E (...) wifi_init_default: netstack cb reg failed with 12308` on Arduino ESP32 4.0.0 / ESP-IDF 6.1.1-dirty; the AP stops cleanly and heap/PSRAM recover cleanly.

### 3.2 End-to-End Functional Verification Summary

| Verification Item | Result | Evidence |
| --- | --- | --- |
| Embedded LittleFS mount (`formatOnFail = false`) | **PASS** | `mounted=1`, `fsTotalBytes=2,752,512`, `fsUsedBytes=286,720`, `webAssetsBytes=213,005` |
| ESP32-hosted VLUU Studio in real Chrome (`http://192.168.4.1/`) | **PASS** | Loaded gzipped HTML/JS/CSS/SVG + raw WOFF2 fonts with **0 console errors, 0 page errors, 0 failed requests**; rendered populated library (7 thumbnails all HTTP 200), firmware `0.3.0`, and honest unverified backlight/battery capability state |
| REST API security & validation | **PASS** | Cross-origin `POST /api/v1/playback` -> `403 forbidden`; `corrupt.gif` -> `400 invalid_media`; `text/plain` -> `415 unsupported_media_type`; SPA `/library` fallback -> `200 text/html` |
| JPG / PNG / Delta GIF / `Emerald-Doom.gif` uploads & byte-exact storage | **PASS** | `201 Created`, exact metadata (`Emerald-Doom.gif`: `240×240`, `48 frames`, `86,963 B`), SHA-256 byte-exact `GET /content` roundtrip, exact `usedBytes` accounting |
| Rename, reorder, atomic replace (`PUT /content`) | **PASS** | Renamed JPEG, reordered library, atomically replaced JPEG with `paper-cat.png` (`30,884 B`), verified SHA-256 |
| Playback state transitions (`POST /api/v1/playback`) | **PASS** | Verified `pause` (GIF frame frozen), `sleep`/`wake`, `play` (frame resumed), `next`/`prev`, and `PATCH /api/v1/settings` |
| Deletion & block reclamation | **PASS** | `DELETE` returned `204`, subsequent `GET /content` returned `404`, `usedBytes` decreased by exact file size (`6,833 B`) |
| Reboot persistence (`REBOOT` over USB `COM3`) | **PASS** | After `ESP.restart()`, `LittleFS` remounted cleanly with all 6 items (`171,226 B`), NVS restored `activeId = Emerald Doom` and settings (`65 / 300s / slideshow=true / 10s`), `Emerald-Doom.gif` auto-resumed decoding offline (96 frames) and matched SHA-256 byte-for-byte, and persisted slideshow auto-advanced at `10 s` |
| Factory reset (`POST /api/v1/factory-reset`) | **PASS** | Wrong token -> `400`; `RESET-VLUU` -> `200`, cleared all media (`items=0`, `usedBytes=0`, `fsUsedBytes=286,720`), restored defaults (`85 / 60s / slideshow=false / 5s`), preserved `/www` (`213,005 B`, `GET /` `200 OK`) |

---

## 4. Explicitly Tested vs. Deferred to Physical Peripherals

### Verified on Physical ESP32-S3 Hardware (M4.3–M4.7)
- ESP32-S3FH4R2 silicon, 240 MHz dual-core CPU, 4 MB XMC QIO flash (`80 MHz`), 2 MB AP_3v3 QSPI PSRAM (`80 MHz`), native USB-Serial/JTAG (`COM3`).
- `partitions/vluu_4mb.csv` layout, `LittleFS` non-destructive mount, pre-compressed `/www` VLUU Studio serving in real Chrome over `http://192.168.4.1`.
- On-demand WPA2-PSK SoftAP (`VLUU-XXXX`), `esp_http_server` REST API, CSRF Origin guard, streaming uploads/downloads, atomic replace, deletion, factory reset, and NVS + LittleFS reboot persistence.
- On-device streaming JPEG (`JPEGDEC`), PNG (`PNGdec`), and animated delta GIF (`AnimatedGIF` + `GifCompositor` with full PSRAM disposal-3 backup) decoding, including `art/Emerald-Doom.gif`, under concurrent Wi-Fi load.

### NOT Yet Verified (Require Physical LCD, Buttons, Switch, Charger & Battery)
- **ST7789VW 1.3" 240×240 IPS TFT:** SPI wiring/pinout (`GPIO8–12` remain provisional), visual colour order (`RGB`/`BGR`), display inversion, rotation/offsets, `40 MHz` SPI signal integrity, and visible frame rate.
- **Backlight circuit & PWM:** Backlight current draw, transistor/MOSFET drive requirement, and `5 kHz` PWM dimming (`VLUU_BACKLIGHT_PWM_VERIFIED = 0`).
- **Physical tactile buttons (`GPIO1`/`GPIO2`):** Hardware pull-ups, switch bounce, boot strapping clearance, all 6 physical button gestures, and wake-from-sleep feel.
- **Slide switch (`SS12D00`), charger IC, 3.3 V LDO thermal/current rating, and 402030 LiPo battery:** Uninspected and untested (`VLUU_CHARGER_VERIFIED = 0`, `VLUU_BATTERY_MONITOR_VERIFIED = 0`, `VLUU_SWITCH_SENSE_VERIFIED = 0`).
- **Real mA power consumption, battery runtime, RF throughput with phone clients, and PETG enclosure fit.**

**Next gate:** Owner acceptance of M4.3–M4.7 headless integration before physical PCB inspection, rail/charger/backlight measurements, and display/button bench bring-up per [`docs/m4-hardware-checklist.md`](m4-hardware-checklist.md).
