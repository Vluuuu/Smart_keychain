#pragma once

#include <stdint.h>

#include "board_config.h"

namespace vluu {

struct DisplayConfig {
  uint32_t spiFreqHz = VLUU_TFT_SPI_FREQ_HZ;
  uint8_t rotation = VLUU_TFT_ROTATION;
  int16_t offsetX = VLUU_TFT_OFFSET_X;
  int16_t offsetY = VLUU_TFT_OFFSET_Y;
  bool colorOrderRgb = (VLUU_TFT_COLOR_ORDER_RGB != 0);
  bool invertColors = (VLUU_TFT_INVERT_COLORS != 0);
  bool backlightPwmVerified = (VLUU_BACKLIGHT_PWM_VERIFIED != 0);
  bool backlightActiveHigh = (VLUU_TFT_BL_ACTIVE_HIGH != 0);
};

// ST7789VW 240x240 SPI display abstraction.
// All GPIO assignments and backlight PWM drive remain provisional until M4.
class DisplayDriver {
 public:
  DisplayDriver() = default;

  bool begin(const DisplayConfig& cfg = {});
  bool isInitialized() const { return initialized_; }
  bool isSleeping() const { return sleeping_; }
  bool isBacklightPwmVerified() const { return cfg_.backlightPwmVerified; }

  // Blit a full 240x240 native RGB565 framebuffer to the TFT.
  void pushFramebuffer(const uint16_t* rgb565);

  // Blit a sub-rectangle of RGB565 pixels (for JPEG/PNG scanlines or partial updates).
  void pushRect(int16_t x, int16_t y, uint16_t w, uint16_t h, const uint16_t* rgb565);

  void fillScreen(uint16_t rgb565);

  // Draws a lightweight on-screen status card (e.g., Wi-Fi AP SSID/IP instructions
  // or degraded boot/storage message) using TFT_eSPI built-in bitmap font.
  void showStatusScreen(const char* title, const char* line1, const char* line2, const char* line3);

  // Brightness control is conditional on VLUU_BACKLIGHT_PWM_VERIFIED.
  // Stores requested percent regardless; drives LEDC PWM only when verified.
  void setBrightnessPercent(int32_t percent);
  int32_t brightnessPercent() const { return brightnessPercent_; }

  // Display sleep (ST7789 SLPIN + DISPOFF + backlight off if verified).
  // Distinct from ESP32 deep sleep.
  void setSleep(bool sleep);

 private:
  void applyBacklightHardware(int32_t percent, bool forceOff);

  DisplayConfig cfg_ = {};
  bool initialized_ = false;
  bool sleeping_ = false;
  bool pwmAttached_ = false;
  int32_t brightnessPercent_ = VLUU_DEFAULT_BRIGHTNESS;
};

} // namespace vluu
