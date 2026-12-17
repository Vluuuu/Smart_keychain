# VLUU — M4 Hardware Integration & Bring-Up Checklist

**Status:** M4.3–M4.7 USB-only silicon diagnostics and headless firmware/LittleFS/Wi-Fi integration completed (see [`docs/m4-headless-report.md`](m4-headless-report.md)). **No LCD, buttons, slide switch, or LiPo battery are connected; all physical GPIO, display, backlight, charger, and battery gates remain UNVERIFIED and unchecked.**
**Scope:** Step-by-step physical verification, electrical safety gating, bench bring-up, and assembly plan for M4. Do not skip steps or proceed past any failed gate.

> **MANDATORY LIPO SAFETY GATE:**
> **Do NOT connect or charge the 3.7 V 402030 LiPo battery — and do NOT connect USB-C while a battery is attached — until Sections 8 (Charging Circuit Identification), 9 (Battery Polarity & Voltage Checks), and 10 (Short-Circuit Checks) have been physically measured and explicitly signed off.**
> Miswired polarity, missing protection, excessive charge current, or an unidentified charger IC can vent or ignite a lithium-polymer cell.

---

## 1. Board Identification Procedure

Expected part: **ESP32-S3 Super Mini (`ESP32-S3FH4R2`)**, 4 MB flash, 2 MB PSRAM, USB-C.

- [ ] Photograph top and bottom of the PCB under bright macro light before soldering anything.
- [ ] Read laser markings on the ESP32-S3 QFN package and confirm exact part number (`ESP32-S3FH4R2` = embedded 4 MB flash + 2 MB QSPI PSRAM; record exact variant if different).
- [ ] Identify the 3.3 V LDO regulator IC (package markings, dropout voltage, and rated continuous output current — ESP32-S3 Wi-Fi TX peaks can exceed 350–450 mA).
- [ ] Identify USB-C wiring: confirm 5.1 kΩ CC1/CC2 pull-down resistors (for USB-C-to-USB-C hosts), confirm whether native USB (`GPIO19`/`GPIO20`) or an external UART bridge is wired.
- [ ] Record the physical pinout silkscreen and compare against the vendor datasheet/schematic.
- [ ] Record board revision and vendor source in `docs/hardware-assumptions.md`.

**Gate:** Confirm MCU variant, regulator rating, and USB wiring before applying power.

---

## 2. GPIO Verification

All GPIO assignments in `firmware/include/board_config.h` are **provisional and unverified** (`VLUU_GPIO_MAP_VERIFIED = 0`).

Provisional M3 mapping to verify or remap on the actual board:

| Function | Provisional GPIO | ESP32-S3 Notes | Verified on Board? | Final GPIO |
| --- | --- | --- | --- | --- |
| TFT SCK | `GPIO12` | SPI2 `FSPICLK` | [ ] | |
| TFT MOSI | `GPIO11` | SPI2 `FSPID` | [ ] | |
| TFT CS | `GPIO10` | SPI2 `FSPICS0` (set `-1` if panel has no CS pin) | [ ] | |
| TFT DC | `GPIO9` | General GPIO | [ ] | |
| TFT RST | `GPIO8` | General GPIO | [ ] | |
| TFT Backlight (`BL`) | `GPIO7` | **Gated until Section 11 verifies current/driver** | [ ] | |
| Button 1 (Prev / Brightness / Sleep) | `GPIO1` | `RTC_IO1` (deep-sleep `ext0`/`ext1` wake-capable) | [ ] | |
| Button 2 (Next / Play-Pause / Wi-Fi) | `GPIO2` | `RTC_IO2` (deep-sleep `ext0`/`ext1` wake-capable) | [ ] | |
| Battery ADC Sense | `-1` (unassigned) | Only assign if safe voltage divider is confirmed | [ ] | |
| Slide Switch Sense (`SS12D00`) | `-1` (unassigned) | Or wire switch in power/EN path after Section 12 | [ ] | |

Verification steps:
- [ ] Confirm none of the chosen pins collide with ESP32-S3 strapping pins (`GPIO0`, `GPIO3`, `GPIO45`, `GPIO46`) unless boot strapping states are explicitly validated.
- [ ] Confirm `GPIO19` and `GPIO20` remain untouched for native USB-C D−/D+.
- [ ] Confirm `GPIO26–GPIO32` (internal SPI flash/PSRAM) and `GPIO33–GPIO37` (if OPI PSRAM is present instead of QSPI) are not used.
- [ ] Confirm Button 1 and Button 2 pins fall within `GPIO0–GPIO21` (`RTC_IO`) if ESP32 deep-sleep wake is desired later.
- [ ] Perform unpowered continuity beep tests from header pads to verify no onboard LED, pull-up, or pull-down conflicts with selected GPIOs.

---

## 3. LCD Wiring Plan (ST7789VW 1.3" 240 × 240 IPS TFT)

- [ ] Inspect the TFT breakout PCB: confirm whether `VCC` expects 3.3 V directly or has an onboard 3.3 V LDO (if bare 3.3 V panel, NEVER apply 5 V).
- [ ] Check whether the breakout exposes a `CS` pin. Some 1.3" 240×240 ST7789 boards omit `CS` (hardwired low, requiring SPI Mode 3 and `VLUU_PIN_TFT_CS = -1`).
- [ ] Verify the backlight (`BLK`/`BL`) trace on the TFT breakout (direct LED anode vs transistor/MOSFET gate — see Section 11).
- [ ] Plan short, neat point-to-point wire lengths (≤ 4–5 cm) with flexible silicone 28–30 AWG wire to keep 40 MHz SPI signal integrity clean and avoid mechanical stress in the PETG enclosure.
- [ ] Label both ends of every temporary Dupont/bench jumper wire before breadboard/bench bring-up.

---

## 4. USB-Only Initial Bring-Up (No Battery Connected)

- [x] Confirm **NO LiPo battery** is connected to the board.
- [ ] Visually inspect the board under magnification for solder splashes or bent USB-C pins.
- [ ] Connect USB-C through a current-limited USB power meter or bench supply (5.0 V, 300 mA limit initially).
- [ ] Measure `5V` (`VBUS`) and `3V3` rails with a multimeter: verify `3.30 V ± 3%` and stable idle draw (no hot components).
- [x] Confirm USB CDC serial port enumerates on the host PC (enter ROM bootloader via `BOOT` + `RST` if needed). *(Verified on `COM3`, native USB-Serial/JTAG `303A:1001`.)*
- [x] Verify flash chip ID and size via `esptool`:
  ```bash
  esptool.py flash_id
  ```
  *(Verified in M4.3: XMC `46:4016`, 4 MB quad 3.3 V; factory 4 MiB flash backed up locally in git-ignored `firmware/backups/`.)*
- [ ] Flash M3 production firmware (`vluu-s3`) and generated LittleFS image once GPIO/display bring-up is approved *(temporary headless `[env:vluu-s3-headless]` + LittleFS verified in M4.4–M4.7)*:
  ```bash
  pio run -d firmware -t upload
  pio run -d firmware -t uploadfs
  ```
- [x] Open serial monitor at `115200` baud and capture the complete `[boot]` summary banner. *(Verified in M4.4–M4.7 headless bring-up + `REPORT` serial command.)*

---

## 5. Display Colour & Orientation Tests

- [ ] Wire the ST7789VW panel on the bench (USB-only power, **backlight wired safely per Section 11**).
- [ ] Power up and confirm the display initializes without white/blank screen or SPI glitches.
- [ ] Verify colour order and inversion using known primary colour test media (pure Red `#FF0000`, pure Green `#00FF00`, pure Blue `#0000FF`, pure White `#FFFFFF`, pure Black `#000000`):
  - If Red and Blue are swapped → flip `VLUU_TFT_COLOR_ORDER_RGB` (`TFT_RGB` ↔ `TFT_BGR`).
  - If White/Black or colours are inverted → flip `VLUU_TFT_INVERT_COLORS` (`TFT_INVERSION_ON` ↔ `TFT_INVERSION_OFF`).
- [ ] Verify orientation (`VLUU_TFT_ROTATION` 0/1/2/3) matches the physical enclosure upright direction (cat-ear head on top, lanyard tab alignment).
- [ ] Verify 240 × 240 framing edges have zero clipped or garbled rows/columns; adjust `VLUU_TFT_OFFSET_X` / `VLUU_TFT_OFFSET_Y` (note: many 240×240 ST7789 panels require `Y = 80` in rotation 2).
- [ ] Test SPI stability at `40 MHz` (`VLUU_TFT_SPI_FREQ_HZ = 40000000`); if pixel speckles or glitches appear over point-to-point wires, step down to `27 MHz` or `20 MHz`.
- [ ] Upload synthetic delta-encoded GIF fixtures (`delta-transparency-240.gif`, `delta-disposal-mixed.gif`, `delta-local-palettes.gif`) via VLUU Studio (`http://192.168.4.1`) and visually verify smooth playback with zero transparency holes or ghosting.

---

## 6. Flash & PSRAM Verification

- [x] From the serial boot banner, record actual measured values:
  - `Flash` bytes reported by `ESP.getFlashChipSize()` (`4,194,304 B` = 4 MiB, QIO @ 80 MHz, verified in M4.3).
  - `PSRAM` status reported by `psramFound()` and `ESP.getPsramSize()` (`1`, `2,097,152 B` = 2 MiB QSPI @ 80 MHz, 256 KiB + 512 KiB R/W integrity verified in M4.3).
- [x] If PSRAM is NOT detected under `board_build.arduino.memory_type = qio_qspi`, verify the exact MCU part marking — *(PSRAM confirmed detected under `qio_qspi`; `ESP32-S3FH4R2` confirmed via `esptool`.)*
- [x] Confirm `LittleFS.begin(false)` mounts cleanly (`Storage: mounted=1`) and reports expected partition size (`2,752,512 B`) and `/www` asset size (`213,005 B` verified in M4.4).
- [x] Verify reboot persistence: upload media, select an item, change settings, reboot cleanly, and confirm `activeId`, library items, byte-exact content, and settings restore identically. *(Verified in M4.6 headless bring-up.)*
- [ ] Test interrupted-upload recovery: abort an HTTP upload mid-transfer, reboot, and confirm `/tmp/*.tmp` is swept cleanly on boot without corrupting existing media.
- [ ] Verify on-demand Wi-Fi AP (`VLUU-XXXX`), WPA2 password login, `http://192.168.4.1` Studio load from mobile phone (iOS Safari + Android Chrome over plain HTTP), media upload, editor optimization in Web Worker, and AP shutdown. *(Desktop Chrome + REST API verified over real ESP32 SoftAP in M4.5; mobile phone Safari/Chrome still pending.)*

---

## 7. Button Tests

- [ ] Wire the two SMD tactile buttons on the bench to provisional `GPIO1` (Button 1) and `GPIO2` (Button 2) to `GND` (active-low with internal `INPUT_PULLUP`).
- [ ] Confirm booting with neither button pressed boots cleanly; confirm holding either button across reset does NOT trigger bootloader mode or fire a spurious gesture upon release.
- [ ] Verify all six gestures independently and confirm **no gesture triggers multiple actions**:
  - [ ] Button 1 single press → Previous media (wraps first → last).
  - [ ] Button 1 double press → Cycle brightness setting (`25 → 50 → 75 → 100 → 25`).
  - [ ] Button 1 long press (`≥ 800 ms`) → Display sleep / wake.
  - [ ] Button 2 single press → Next media (wraps last → first).
  - [ ] Button 2 double press → Play / pause GIF and slideshow.
  - [ ] Button 2 long press (`≥ 800 ms`) → Enable / disable local Wi-Fi AP (`VLUU-XXXX`).
- [ ] Verify wake-without-navigate: let display enter sleep (or long-press Button 1), press Button 1 or Button 2 once → screen wakes on the **same** media item; second press navigates.
- [ ] Tune `VLUU_BTN_DEBOUNCE_MS`, `VLUU_BTN_DOUBLE_CLICK_MS`, and `VLUU_BTN_LONG_PRESS_MS` if tactile switch bounce or feel requires adjustment.

---

## 8. Charging Circuit Identification (LiPo Gate 1 of 3)

**Do NOT connect the LiPo cell during this section.**

- [ ] Locate and identify the battery charger IC on the ESP32-S3 Super Mini (or external charger module, if none is onboard!). Note: many "ESP32-S3 Super Mini" boards have **no onboard LiPo charger at all** — verify whether a charger IC exists!
- [ ] Record the charger IC part number and datasheet limits (charge voltage must be `4.20 V ± 1%` for standard 3.7 V LiPo).
- [ ] Measure the charge-current programming resistor ($R_{\text{prog}}$) and calculate programmed charge current $I_{\text{chg}}$.
  - A typical 402030 LiPo is `200–250 mAh`: **do NOT exceed 0.5C–1C (~100–200 mA max)** unless the specific cell datasheet explicitly permits higher current. If the onboard charger is programmed for `500 mA` or `1000 mA` (common on generic modules), **replace $R_{\text{prog}}$ before ever connecting a 402030 cell!**
- [ ] Check whether the board has a true power-path / load-sharing circuit (MOSFET + Schottky diode isolating system load from battery during USB charging). Without load sharing, drawing ESP32 Wi-Fi current while charging can prevent charger termination (C/10 cutoff) and over-stress the cell — document safe charging rules (e.g., charge only with slide switch OFF if no load sharing exists).
- [ ] Check USB back-powering protection (ensure battery voltage cannot back-feed `VBUS`).
- [ ] Check whether an ADC battery voltage divider is fitted; if none exists, keep `VLUU_BATTERY_MONITOR_VERIFIED = 0` and never report battery percentage.

---

## 9. Battery Polarity & Voltage Checks (LiPo Gate 2 of 3)

- [ ] Inspect the 402030 LiPo cell physically: confirm zero puffing, dents, punctures, or frayed leads.
- [ ] Confirm protection circuit board (PCM/BMS, typically `DW01A` + `8205A` dual MOSFET under Kapton tape on the cell top) is present.
- [ ] Measure cell open-circuit voltage with a calibrated multimeter:
  - Expected safe range: `3.20 V – 4.20 V` (nominal storage `~3.7–3.85 V`).
  - **REJECT** any cell reading `< 2.80 V` (over-discharged) or `> 4.25 V` (over-charged).
- [ ] Confirm wire polarity with multimeter probes (never trust wire colour alone! Many JST connectors have reversed polarity between vendors).
- [ ] Trace `BAT+` and `BAT-` pads on the PCB and verify `BAT-` has `0 Ω` continuity to board `GND`.

---

## 10. Short-Circuit Checks (LiPo Gate 3 of 3)

Perform with **ALL power disconnected** (no USB, no battery):

- [ ] Continuity / resistance check `VBUS (5V)` to `GND` — must NOT be shorted (expect > kΩ after capacitor charge).
- [ ] Continuity / resistance check `3V3` to `GND` — must NOT be shorted.
- [ ] Continuity / resistance check `BAT+` to `GND` — must NOT be shorted.
- [ ] Check adjacent SPI pins (`SCK`, `MOSI`, `CS`, `DC`, `RST`, `BL`) for solder bridges.
- [ ] Measure `SS12D00` slide switch contact resistance (ON should be `< 0.5 Ω`, OFF open circuit) and confirm switch current rating (typical `SS12D00` miniature slide switch is rated `0.3–0.5 A` DC; verify voltage drop under peak Wi-Fi TX load, or prefer switching regulator `EN` pin if available!).

---

## 11. Backlight Current & PWM Verification

`VLUU_BACKLIGHT_PWM_VERIFIED` is **`0`** in M3 so firmware will not blindly drive an unmeasured backlight load from a GPIO.

- [ ] Inspect the TFT breakout `BLK` pin circuit:
  - Case A: Breakout includes an onboard NPN/MOSFET driver transistor (gate/base current `< 2 mA`) → safe for direct ESP32-S3 GPIO PWM.
  - Case B: `BLK` connects directly to the LED backlight anode/cathode through only a current-limiting resistor → measure current at `3.3 V` with multimeter in series!
    - If backlight current exceeds `15–20 mA` (many 1.3" IPS panels draw `25–60 mA`), **DO NOT connect directly to an ESP32-S3 GPIO**; add a low-side N-MOSFET (e.g., `2N7002` / `AO3400`) or NPN transistor (`MMBT2222A` + base resistor).
- [ ] Measure actual backlight current at 100%, 75%, 50%, 25%, and 0% duty cycle at `5 kHz` PWM (`VLUU_TFT_BL_PWM_FREQ_HZ`).
- [ ] Confirm active-high vs active-low polarity (`VLUU_TFT_BL_ACTIVE_HIGH`), zero audible coil/ceramic whine, zero visible flicker, and zero `3V3` rail droop.
- [ ] Only after passing all checks above: set `-DVLUU_BACKLIGHT_PWM_VERIFIED=1` in `firmware/platformio.ini` (and confirm `VLUU_PIN_TFT_BL`).

---

## 12. Power Consumption Measurement Procedure

Measure using a current-limited bench power supply (`3.70 V` nominal) or inline current meter (e.g. INA219 / multimeter mA range with low burden / Nordic PPK2) on the battery input (USB disconnected):

| Mode | Expected Behavior | Measured Current (mA) | Measured Rail (V) | Notes |
| --- | --- | --- | --- | --- |
| Static photo (Wi-Fi OFF, brightness 85%) | TFT on, CPU idle yielding | _TBD in M4_ | _TBD_ | |
| Animated GIF 16 FPS (Wi-Fi OFF, brightness 85%) | Streaming LittleFS + SPI blit | _TBD in M4_ | _TBD_ | |
| Display sleep (`DISPOFF + SLPIN`, BL off, Wi-Fi OFF) | Main loop yielding 20 ms | _TBD in M4_ | _TBD_ | |
| Wi-Fi AP active idle (`VLUU-XXXX`, 1 client) | SoftAP + HTTP server idle | _TBD in M4_ | _TBD_ | |
| Wi-Fi AP active upload (512 KiB POST) | Peak Wi-Fi TX + LittleFS write | _TBD in M4_ | _TBD_ | Check for brownout |
| Slide switch OFF (or ESP32 deep sleep if wired) | Quiescent leakage | _TBD in M4_ | _TBD_ | |

**Display Sleep vs ESP32 Deep Sleep (Architecture Note):**
- **Display sleep** (implemented in M3): issues ST7789 `DISPOFF (0x28)` + `SLPIN (0x10)`, turns off backlight (when verified), pauses GIF decoding and slideshow, keeps Wi-Fi off, and yields `20 ms` per loop. Any button press wakes cleanly in ~120 ms without rebooting or losing state.
- **ESP32 deep sleep** (deferred to M4/M5 after hardware verification): powers down CPU/RAM/peripherals (~10–20 µA MCU draw), requires verified `RTC_IO` wake pins (`GPIO0–GPIO21`, e.g., provisional `GPIO1`/`GPIO2` configured with `esp_sleep_enable_ext0_wakeup` or `ext1`), external pull-up considerations (internal pull-ups disable unless RTC pull-ups are explicitly retained), and confirmation of how the `SS12D00` slide switch interacts with power vs wake. Deep sleep must never be entered while Wi-Fi AP is active.

---

## 13. Safe Soldering & Assembly Sequence

1. **Bench verification first:** Complete Sections 1–12 using temporary bench connections before any final enclosure soldering.
2. **Update firmware config:** Lock verified GPIOs, display parameters (`rotation`, `offset`, `colorOrder`, `invert`), SPI clock, and capability gates (`VLUU_GPIO_MAP_VERIFIED=1`, `VLUU_BACKLIGHT_PWM_VERIFIED=1` if verified) in `firmware/include/board_config.h` and `firmware/platformio.ini`; re-flash and re-test.
3. **Dry-fit enclosure:** Check PETG enclosure clearances for the ESP32-S3, ST7789VW, 402030 LiPo (zero sharp corners pressing on the pouch!), `SS12D00` slide switch, two SMD tactile buttons, USB-C port cutout, and dovetail cat-ear snap-lock head.
4. **Power OFF for all soldering:** Disconnect USB and keep the LiPo cell physically set aside in a fire-safe area until the final step.
5. **Solder display & button harness:** Keep wires short, pre-tin pads, use rosin/no-clean flux, clean flux residue, and insulate exposed point-to-point splices with heat-shrink or Kapton tape.
6. **Solder slide switch (`SS12D00`):** Place switch in OFF position; verify continuity and strain relief.
7. **Re-run Section 10 short-circuit checks** across all rails after soldering.
8. **Re-verify USB-only bring-up** with the assembled harness (still no LiPo).
9. **Connect LiPo LAST:** With slide switch OFF, double-check polarity with multimeter one final time, solder/connect `BAT-` then `BAT+`, insulate joints immediately with Kapton tape so nothing can contact the cell pouch.
10. **Supervised first power-on and charge test:** Toggle slide switch ON on battery power, verify boot and playback, monitor temperature with finger/IR thermometer during first supervised 15-minute charge cycle (never charge unattended until full charge-termination verification is complete).
