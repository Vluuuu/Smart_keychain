# Hardware Assumptions & Unresolved Risks

Status: **partially verified (M4.3–M4.7 USB-only MCU silicon & headless firmware verified; all peripherals, GPIOs, display, backlight, charger, switch, and battery remain UNVERIFIED)**. Nothing outside the MCU/flash/PSRAM/USB-CDC row below is a confirmed pin assignment or electrical measurement.

> **Safety gate:** Never connect or charge a LiPo battery — and never apply USB power to a battery-connected board — until the actual board revision, charger IC, protection circuit, battery polarity/connector, and charge current have been identified and measured. Lithium cells can ignite or vent if charged incorrectly.

## 1. Expected hardware

| Item | Expected / assumed | Verification status | Why it matters |
| --- | --- | --- | --- |
| MCU board | ESP32-S3 Super Mini (`ESP32-S3FH4R2`, QFN56 rev v0.2) | **Silicon verified (M4.3); PCB LDO/pinout unverified** | `esptool` confirmed `ESP32-S3 (QFN56) rev v0.2`, 40 MHz XTAL, 240 MHz CPU, native USB-Serial/JTAG (`303A:1001`). LDO rating, PCB pinout silkscreen, and charger circuitry still require physical inspection. |
| Flash | 4 MB (`4,194,304 B`, XMC `46:4016`, quad 3.3 V, QIO @ 80 MHz) | **Verified (M4.3–M4.7)** | Confirmed via `esptool flash-id`, runtime `esp_flash_get_size()`, and full `vluu_4mb.csv` + LittleFS bring-up. |
| PSRAM | 2 MB (`2,097,152 B`, `AP_3v3` QSPI @ 80 MHz) | **Verified (M4.3–M4.7)** | Confirmed via `qio_qspi` (`psramFound() = 1`, `0` mismatches on 256 KiB + 512 KiB R/W tests, `~1.69 MiB` free under concurrent Wi-Fi + GIF decode). |
| Display | ST7789VW, 1.3-inch IPS TFT, 240 × 240, SPI | **Unverified** | Controller variant, init sequence, colour order, inversion, gamma, SPI mode and max clock must be confirmed on the real panel. |
| Backlight | Unknown drive (direct GPIO or transistor) | **Unverified** | Determines whether PWM dimming is safe and what brightness range is usable. Do not drive a backlight from a GPIO until current is measured. |
| Battery | Protected 3.7 V LiPo 402030 | **Unverified** | Actual capacity, protection board, connector polarity, max charge/discharge current and temperature behaviour must be confirmed. |
| USB-C | Programming + charging | **Unverified** | Charger IC, charge current, charge status output, CC resistors, data routing and whether USB and battery can be present safely are unknown. |
| Slide switch | SS12D00 | **Unverified** | Contact rating and configuration (SPDT/SPST) must be checked; decide whether it switches battery, load, or a sense pin. |
| Buttons | 2 × 3 × 4 × 2 mm SMD tactile | **Unverified** | Pin choices, pull-ups, active level, debounce and wake-from-sleep capability must be confirmed. |
| Enclosure | Custom PETG, dovetail snap-lock head | Not built | Tolerances, snap fatigue, wall thickness, button travel, lanyard clearance and later IPX4 sealing are unresolved. |
| Wiring | Direct point-to-point soldered | Not built | No carrier board; strain relief and serviceability are risks. |

## 2. Pin mapping (PROVISIONAL — UNVERIFIED until M4)

No pin mapping is physically approved yet. M3 introduces configurable **provisional** defaults in `firmware/include/board_config.h` (all guarded by `VLUU_GPIO_MAP_VERIFIED = 0`) so firmware can compile for ESP32-S3; M4 verifies or remaps every line after tracing the physical board.

| Function | Provisional GPIO (M3) | Verified on hardware? | Notes |
| --- | --- | --- | --- |
| TFT SCK / MOSI / CS / DC / RST | `GPIO12 / 11 / 10 / 9 / 8` | **No** | SPI2/FSPI provisional pins; check silkscreen & whether panel exposes CS (`-1` if omitted). |
| TFT backlight (`BL`) | `GPIO7` | **No** | PWM drive gated OFF (`VLUU_BACKLIGHT_PWM_VERIFIED = 0`) until M4 confirms driver & current. |
| Button 1 (Prev / Brightness / Sleep) | `GPIO1` (`RTC_IO1`) | **No** | Active-low with pull-up; RTC-capable for future deep-sleep wake. |
| Button 2 (Next / Play-Pause / Wi-Fi) | `GPIO2` (`RTC_IO2`) | **No** | Active-low with pull-up; RTC-capable for future deep-sleep wake. |
| Battery sense (if fitted) | `-1` (unassigned) | **No** | `VLUU_BATTERY_MONITOR_VERIFIED = 0`; firmware never fabricates battery %. |
| Switch sense (`SS12D00`, if used) | `-1` (unassigned) | **No** | `VLUU_SWITCH_SENSE_VERIFIED = 0`; power path vs EN sense decided in M4. |

ESP32-S3 constraints to respect during pin selection (verify against the actual module datasheet): GPIO0/3/45/46 are strapping pins; GPIO19/20 are native USB D−/D+; GPIO26–32 are typically tied to SPI flash/PSRAM on integrated modules; GPIO33–37 may be unavailable on octal PSRAM parts. Do not finalise a mapping from this list alone.

## 3. Unresolved risks

| # | Risk | Impact | Likelihood | Mitigation / gate | Milestone |
| --- | --- | --- | --- | --- | --- |
| H1 | Board is not the expected ESP32-S3FH4R2 / 4 MB flash / 2 MB PSRAM | Partition, memory plan and pin availability wrong | Medium | Photograph markings, read flash/PSRAM size at boot, confirm with vendor docs before writing final partition table | M4 |
| H2 | Charger circuit behaviour unknown | Over-current, no charge termination, back-powering USB, cell damage | Medium | Identify charger IC, measure charge current into a safe dummy load / protected cell, verify NTC if present, never leave unattended | M4 |
| H3 | Battery protection/polarity mismatch | Short circuit, cell damage, fire | Low–Medium | Verify connector polarity and protection board with multimeter before connecting; use a fused bench supply for first power-up | M4 |
| H4 | Backlight not PWM-safe or draws more than GPIO rating | Damaged GPIO or unstable rail | Medium | Trace backlight net, measure current, add transistor/MOSFET driver if needed; validate brightness range | M4 |
| H5 | SS12D00 switch current rating or wiring unsuitable | Voltage drop, reset, switch failure | Medium | Measure resistance/rating; prefer switching a regulator enable or high-impedance sense input | M4 |
| H6 | Panel init/colour inversion/offset wrong | Wrong colours, tearing, offset image | Medium | Test known pattern and colour bars; confirm ST7789VW init and SPI clock on the actual panel | M4 |
| H7 | No free GPIO / pin conflicts | Rework required | Medium | Reserve a pin budget table before soldering; test each peripheral independently | M4 |
| H8 | PSRAM unavailable or incompatible with TFT_eSPI/AnimatedGIF | GIF frame rate poor or memory exhaustion | Medium | Read PSRAM at boot; design for graceful fallback; measure decode path in M3/M5 | M3/M5 |
| H9 | Wi-Fi AP power draw hurts battery life | Short runtime | High | Keep Wi-Fi off by default; define explicit session window and idle shutdown; measure in M5 | M5 |
| H10 | 2.0 MiB simulator budget does not match final LittleFS size | Studio and firmware limits disagree | Medium | Measure firmware binary in M3, finalise partition table, update shared constants and docs | M3 |
| H11 | IPX4 sealing conflicts with snap-lock head and buttons | Water ingress | Medium | Treat IPX4 as a separate M6 design pass with gaskets/vent; splash-test enclosure only before electronics | M6 |
| H12 | GIF performance and battery life on real hardware | Stutter, heat, short runtime | Medium | Non-blocking playback, frame pacing, brightness/sleep tuning, extended stability tests | M5 |

## 4. Open product/security decisions

These are deliberately not invented in M0/M1:

- **AP credentials:** open AP vs WPA2 with a printed/derived password. An open AP lets anyone nearby change media; a password adds UX friction. Decision needed before M3.
- **How the AP session is triggered:** long-press on a key, both keys, USB presence, or a short boot window. Must not conflict with prev/next navigation or wake.
- **Button behaviour:** confirm short press = previous/next, long press semantics, debounce interval, and whether keys wake the screen without navigating.
- **Switch role:** hard power disconnect vs firmware sleep/enable input.
- **Battery sensing:** whether a divider is fitted and whether battery percentage can be estimated safely.
- **Factory reset:** not exposed over the v1 API; decide whether a key combination resets settings/media.

## 5. M4 hardware integration gate

Complete in order; do not skip ahead to soldering:

1. Photograph and identify the board revision, module markings, charger IC, regulator, and USB-C wiring.
2. Verify battery connector polarity and protection circuit; confirm cell voltage and datasheet limits.
3. Power the board from a current-limited bench supply without a LiPo; measure idle and peak current.
4. Verify 3.3 V rail, flash size and PSRAM detection; record results.
5. Test display alone: logic levels, SPI signals, init, colour order, backlight current, PWM dimming.
6. Test each button alone with pull-ups and debounce; confirm no boot strapping conflicts.
7. Verify switch behaviour and charger behaviour separately before connecting the battery.
8. Only then assemble, flash, and record real measurements — clearly labelled as measured, replacing simulator placeholders.

## 6. What the simulator does *not* claim

- The 2.0 MiB storage budget, 512 KiB per-file limit, 24-item limit, brightness range and sleep behaviour are **simulator policy defaults** chosen for M1. They are not measurements or datasheet values.
- M2 source guardrails (20 MiB file, 4096 px, 1200 GIF frames, 320 MiB estimated decoded memory) and the 240 × 240 / 512 KiB optimisation target are **browser-side policy limits** for local processing. They are not derived from ESP32-S3 flash, PSRAM or decoder capability; actual device limits must be measured in M3/M4.
- M2 benchmark sizes and timings (`docs/m2-benchmarks.json`) are single-run Chrome wall-clock figures on a development machine, not firmware decode or playback timings. The synthetic `emerald-doom-synthetic.gif` fixture is not the owner's media.
- No power, runtime, temperature, charge-time, SPI throughput or on-device GIF frame-rate figures are reported anywhere in M0–M2.
- “Simulated” labels in Studio are intentional and must remain until replaced by verified transport and measurements.
