#pragma once

#include <stdint.h>

// ============================================================================
// VLUU M3 Board Configuration
// ============================================================================
// WARNING: Physical hardware has NOT arrived yet.
// Every GPIO assignment and hardware capability flag below is PROVISIONAL and
// UNVERIFIED until M4 physical board inspection and multimeter verification.
// Do NOT connect or charge a LiPo battery until docs/m4-hardware-checklist.md
// has been completed in full.
// ============================================================================

#define VLUU_BOARD_PROFILE_NAME "ESP32-S3 Super Mini (ESP32-S3FH4R2 4MB/2MB verified; GPIOs/power UNVERIFIED)"
#define VLUU_FIRMWARE_VERSION "0.3.0"
#define VLUU_API_VERSION "v1"

// ----------------------------------------------------------------------------
// Hardware verification gates (ALL 0 until verified on real hardware in M4)
// ----------------------------------------------------------------------------
#ifndef VLUU_GPIO_MAP_VERIFIED
#define VLUU_GPIO_MAP_VERIFIED 0
#endif

#ifndef VLUU_BACKLIGHT_PWM_VERIFIED
#define VLUU_BACKLIGHT_PWM_VERIFIED 0
#endif

#ifndef VLUU_BATTERY_MONITOR_VERIFIED
#define VLUU_BATTERY_MONITOR_VERIFIED 0
#endif

#ifndef VLUU_CHARGER_VERIFIED
#define VLUU_CHARGER_VERIFIED 0
#endif

#ifndef VLUU_SWITCH_SENSE_VERIFIED
#define VLUU_SWITCH_SENSE_VERIFIED 0
#endif

// ----------------------------------------------------------------------------
// Provisional GPIO assignments (avoiding strapping 0/3/45/46, USB 19/20,
// integrated flash/PSRAM 26-37). Override via platformio.ini build_flags.
// ----------------------------------------------------------------------------

// ST7789VW 1.3" 240x240 IPS TFT (SPI2 / FSPI provisional pins)
#ifndef VLUU_PIN_TFT_SCK
#define VLUU_PIN_TFT_SCK 12 // PROVISIONAL (SPI2 FSPICLK)
#endif

#ifndef VLUU_PIN_TFT_MOSI
#define VLUU_PIN_TFT_MOSI 11 // PROVISIONAL (SPI2 FSPID)
#endif

#ifndef VLUU_PIN_TFT_MISO
#define VLUU_PIN_TFT_MISO -1 // Unused (write-only TFT)
#endif

#ifndef VLUU_PIN_TFT_CS
#define VLUU_PIN_TFT_CS 10 // PROVISIONAL (-1 if module has no CS pin)
#endif

#ifndef VLUU_PIN_TFT_DC
#define VLUU_PIN_TFT_DC 9 // PROVISIONAL
#endif

#ifndef VLUU_PIN_TFT_RST
#define VLUU_PIN_TFT_RST 8 // PROVISIONAL
#endif

#ifndef VLUU_PIN_TFT_BL
#define VLUU_PIN_TFT_BL 7 // PROVISIONAL - PWM gated by VLUU_BACKLIGHT_PWM_VERIFIED
#endif

// Two SMD tactile buttons (RTC_IO GPIOs 1 and 2 for future deep-sleep wake)
#ifndef VLUU_PIN_BTN1
#define VLUU_PIN_BTN1 1 // PROVISIONAL: Prev / Double: Brightness / Long: Sleep-Wake
#endif

#ifndef VLUU_PIN_BTN2
#define VLUU_PIN_BTN2 2 // PROVISIONAL: Next / Double: Play-Pause / Long: Wi-Fi AP
#endif

// Unassigned until verified on physical board
#ifndef VLUU_PIN_BATT_ADC
#define VLUU_PIN_BATT_ADC -1 // UNVERIFIED - do not read without voltage divider check
#endif

#ifndef VLUU_PIN_SWITCH_SENSE
#define VLUU_PIN_SWITCH_SENSE -1 // UNVERIFIED - SS12D00 wiring TBD in M4
#endif

// ----------------------------------------------------------------------------
// Display configuration (ST7789VW 240x240 IPS, configurable for M4 tuning)
// ----------------------------------------------------------------------------
#define VLUU_DISPLAY_WIDTH 240
#define VLUU_DISPLAY_HEIGHT 240
#define VLUU_FRAMEBUFFER_PIXELS (VLUU_DISPLAY_WIDTH * VLUU_DISPLAY_HEIGHT)
#define VLUU_FRAMEBUFFER_BYTES (VLUU_FRAMEBUFFER_PIXELS * sizeof(uint16_t)) // 115,200 bytes

#ifndef VLUU_TFT_SPI_FREQ_HZ
#define VLUU_TFT_SPI_FREQ_HZ 40000000UL // 40 MHz conservative default for soldered wires
#endif

#ifndef VLUU_TFT_ROTATION
#define VLUU_TFT_ROTATION 0 // 0..3
#endif

#ifndef VLUU_TFT_OFFSET_X
#define VLUU_TFT_OFFSET_X 0
#endif

#ifndef VLUU_TFT_OFFSET_Y
#define VLUU_TFT_OFFSET_Y 0
#endif

#ifndef VLUU_TFT_COLOR_ORDER_RGB
#define VLUU_TFT_COLOR_ORDER_RGB 1 // 1 = RGB, 0 = BGR
#endif

#ifndef VLUU_TFT_INVERT_COLORS
#define VLUU_TFT_INVERT_COLORS 1 // ST7789VW IPS typically requires INVON
#endif

#ifndef VLUU_TFT_BL_ACTIVE_HIGH
#define VLUU_TFT_BL_ACTIVE_HIGH 1
#endif

#ifndef VLUU_TFT_BL_PWM_FREQ_HZ
#define VLUU_TFT_BL_PWM_FREQ_HZ 5000UL
#endif

#ifndef VLUU_TFT_BL_PWM_BITS
#define VLUU_TFT_BL_PWM_BITS 8
#endif

#ifndef VLUU_CANVAS_BG_RGB565
#define VLUU_CANVAS_BG_RGB565 0x0000U // Black matte behind transparent pixels
#endif

// ----------------------------------------------------------------------------
// Button gesture timing (milliseconds)
// ----------------------------------------------------------------------------
#ifndef VLUU_BTN_ACTIVE_LOW
#define VLUU_BTN_ACTIVE_LOW 1
#endif

#ifndef VLUU_BTN_DEBOUNCE_MS
#define VLUU_BTN_DEBOUNCE_MS 30UL
#endif

#ifndef VLUU_BTN_DOUBLE_CLICK_MS
#define VLUU_BTN_DOUBLE_CLICK_MS 320UL
#endif

#ifndef VLUU_BTN_LONG_PRESS_MS
#define VLUU_BTN_LONG_PRESS_MS 800UL
#endif

// ----------------------------------------------------------------------------
// On-demand Wi-Fi AP & HTTP server configuration
// ----------------------------------------------------------------------------
#ifndef VLUU_AP_SSID_PREFIX
#define VLUU_AP_SSID_PREFIX "VLUU-"
#endif

#ifndef VLUU_AP_IP_OCTET_1
#define VLUU_AP_IP_OCTET_1 192
#define VLUU_AP_IP_OCTET_2 168
#define VLUU_AP_IP_OCTET_3 4
#define VLUU_AP_IP_OCTET_4 1
#endif

#ifndef VLUU_AP_HOST_NAME
#define VLUU_AP_HOST_NAME "192.168.4.1"
#endif

#ifndef VLUU_AP_DEFAULT_PASSWORD
// WPA2-PSK requires 8..63 ASCII characters. Overridable via build flags or NVS.
#define VLUU_AP_DEFAULT_PASSWORD "vluu-setup"
#endif

#ifndef VLUU_AP_CHANNEL
#define VLUU_AP_CHANNEL 6
#endif

#ifndef VLUU_AP_MAX_CLIENTS
#define VLUU_AP_MAX_CLIENTS 2
#endif

#ifndef VLUU_AP_IDLE_TIMEOUT_MS
#define VLUU_AP_IDLE_TIMEOUT_MS (15UL * 60UL * 1000UL) // 15 min idle shutdown
#endif

#ifndef VLUU_WIFI_AUTOSTART_DEV
// AP is OFF by default at boot to conserve battery.
#define VLUU_WIFI_AUTOSTART_DEV 0
#endif

#ifndef VLUU_HTTP_PORT
#define VLUU_HTTP_PORT 80
#endif

// ----------------------------------------------------------------------------
// Storage, media & API contract limits (aligned with docs/api-contract.md)
// ----------------------------------------------------------------------------
#ifndef VLUU_MAX_MEDIA_ITEMS
#define VLUU_MAX_MEDIA_ITEMS 24
#endif

#ifndef VLUU_MAX_FILE_BYTES
#define VLUU_MAX_FILE_BYTES (512UL * 1024UL) // 512 KiB
#endif

#ifndef VLUU_MEDIA_BUDGET_BYTES
// Configurable media quota; also dynamically capped to mounted LittleFS free/usable space.
#define VLUU_MEDIA_BUDGET_BYTES (2097152UL) // 2.0 MiB default (reconciled in M3 budget)
#endif

#ifndef VLUU_FS_RESERVE_BYTES
// Reserve headroom for LittleFS metadata, index.json, and atomic temp file writes.
#define VLUU_FS_RESERVE_BYTES (98304UL) // 96 KiB safety reserve
#endif

#ifndef VLUU_MAX_JSON_BODY_BYTES
#define VLUU_MAX_JSON_BODY_BYTES 4096U
#endif

#ifndef VLUU_MAX_NAME_LENGTH
#define VLUU_MAX_NAME_LENGTH 40U
#endif

#ifndef VLUU_MAX_FILENAME_LENGTH
#define VLUU_MAX_FILENAME_LENGTH 96U
#endif

#ifndef VLUU_MAX_ID_LENGTH
#define VLUU_MAX_ID_LENGTH 40U
#endif

#ifndef VLUU_MAX_MEDIA_DIMENSION
#define VLUU_MAX_MEDIA_DIMENSION 4096U
#endif

#ifndef VLUU_MAX_GIF_FRAMES
#define VLUU_MAX_GIF_FRAMES 1200U
#endif

#ifndef VLUU_MIN_BRIGHTNESS
#define VLUU_MIN_BRIGHTNESS 20
#endif

#ifndef VLUU_MAX_BRIGHTNESS
#define VLUU_MAX_BRIGHTNESS 100
#endif

#ifndef VLUU_DEFAULT_BRIGHTNESS
#define VLUU_DEFAULT_BRIGHTNESS 85
#endif

#ifndef VLUU_DEFAULT_SLEEP_TIMEOUT_SEC
#define VLUU_DEFAULT_SLEEP_TIMEOUT_SEC 60
#endif

#ifndef VLUU_DEFAULT_SLIDESHOW_ENABLED
#define VLUU_DEFAULT_SLIDESHOW_ENABLED false
#endif

#ifndef VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC
#define VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC 5
#endif

#ifndef VLUU_FACTORY_RESET_TOKEN
#define VLUU_FACTORY_RESET_TOKEN "RESET-VLUU"
#endif

// LittleFS paths
#define VLUU_PATH_WWW_DIR "/www"
#define VLUU_PATH_MEDIA_DIR "/media"
#define VLUU_PATH_META_DIR "/meta"
#define VLUU_PATH_TMP_DIR "/tmp"
#define VLUU_PATH_INDEX_FILE "/meta/index.json"
#define VLUU_PATH_INDEX_TMP "/meta/index.tmp"

// ----------------------------------------------------------------------------
// Watchdog and diagnostics
// ----------------------------------------------------------------------------
#ifndef VLUU_WDT_TIMEOUT_SEC
#define VLUU_WDT_TIMEOUT_SEC 10U
#endif

#ifndef VLUU_HEALTH_LOG_INTERVAL_MS
#define VLUU_HEALTH_LOG_INTERVAL_MS 30000UL
#endif

#ifndef VLUU_HEADLESS_TEST
// Temporary M4 USB-only headless bring-up flag (enabled only in [env:vluu-s3-headless]).
#define VLUU_HEADLESS_TEST 0
#endif

#ifndef VLUU_SERIAL_BAUD
#define VLUU_SERIAL_BAUD 115200UL
#endif

#ifndef VLUU_SERIAL_BOOT_WAIT_MS
// Bounded wait for native USB-Serial/JTAG CDC enumeration without blocking headless/battery boot.
#define VLUU_SERIAL_BOOT_WAIT_MS 1500UL
#endif
