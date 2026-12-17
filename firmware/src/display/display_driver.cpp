#include "vluu/display_driver.h"

#include <Arduino.h>

#if !VLUU_HEADLESS_TEST
#include <TFT_eSPI.h>
#endif

namespace vluu {
namespace {

#if !VLUU_HEADLESS_TEST
TFT_eSPI gTft = TFT_eSPI(VLUU_DISPLAY_WIDTH, VLUU_DISPLAY_HEIGHT);

constexpr uint8_t kSt7789SlpIn = 0x10;
constexpr uint8_t kSt7789SlpOut = 0x11;
constexpr uint8_t kSt7789DispOff = 0x28;
constexpr uint8_t kSt7789DispOn = 0x29;

#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR < 3
constexpr uint8_t kBacklightLedcChannel = 0;
#endif
#endif

} // namespace

bool DisplayDriver::begin(const DisplayConfig& cfg) {
  cfg_ = cfg;
  sleeping_ = false;
  pwmAttached_ = false;

#if VLUU_HEADLESS_TEST
  // Headless USB-only test build: never initialize SPI, TFT, or backlight GPIOs.
  initialized_ = false;
  Serial.println("[display] Headless test mode (VLUU_HEADLESS_TEST=1): external TFT/SPI/BL GPIOs untouched.");
  return false;
#else
  gTft.init();
  gTft.setRotation(cfg_.rotation & 0x03U);
  gTft.invertDisplay(cfg_.invertColors);
  // AnimatedGIF/JPEGDEC/PNGdec output little-endian uint16_t RGB565; ST7789 SPI expects MSB first.
  gTft.setSwapBytes(true);
  gTft.fillScreen(VLUU_CANVAS_BG_RGB565);

  if (cfg_.backlightPwmVerified && VLUU_PIN_TFT_BL >= 0) {
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
    pwmAttached_ = ledcAttach(
        static_cast<uint8_t>(VLUU_PIN_TFT_BL),
        VLUU_TFT_BL_PWM_FREQ_HZ,
        VLUU_TFT_BL_PWM_BITS);
#else
    ledcSetup(kBacklightLedcChannel, VLUU_TFT_BL_PWM_FREQ_HZ, VLUU_TFT_BL_PWM_BITS);
    ledcAttachPin(static_cast<uint8_t>(VLUU_PIN_TFT_BL), kBacklightLedcChannel);
    pwmAttached_ = true;
#endif
    applyBacklightHardware(brightnessPercent_, false);
  } else {
    Serial.println("[display] Backlight PWM gated (VLUU_BACKLIGHT_PWM_VERIFIED=0). Verify BL net in M4.");
  }

  initialized_ = true;
  Serial.printf("[display] ST7789VW initialized (rot=%u spi=%luHz inv=%d rgb=%d off=%d,%d blPwm=%d)\n",
                static_cast<unsigned>(cfg_.rotation),
                static_cast<unsigned long>(cfg_.spiFreqHz),
                cfg_.invertColors ? 1 : 0,
                cfg_.colorOrderRgb ? 1 : 0,
                static_cast<int>(cfg_.offsetX),
                static_cast<int>(cfg_.offsetY),
                pwmAttached_ ? 1 : 0);
  return true;
#endif
}

void DisplayDriver::pushFramebuffer(const uint16_t* rgb565) {
#if VLUU_HEADLESS_TEST
  (void)rgb565;
  return;
#else
  if (!initialized_ || sleeping_ || !rgb565) return;
  gTft.startWrite();
  gTft.pushImage(cfg_.offsetX, cfg_.offsetY, VLUU_DISPLAY_WIDTH, VLUU_DISPLAY_HEIGHT, rgb565);
  gTft.endWrite();
#endif
}

void DisplayDriver::pushRect(int16_t x, int16_t y, uint16_t w, uint16_t h, const uint16_t* rgb565) {
#if VLUU_HEADLESS_TEST
  (void)x;
  (void)y;
  (void)w;
  (void)h;
  (void)rgb565;
  return;
#else
  if (!initialized_ || sleeping_ || !rgb565 || w == 0 || h == 0) return;
  gTft.startWrite();
  gTft.pushImage(x + cfg_.offsetX, y + cfg_.offsetY, w, h, rgb565);
  gTft.endWrite();
#endif
}

void DisplayDriver::fillScreen(uint16_t rgb565) {
#if VLUU_HEADLESS_TEST
  (void)rgb565;
  return;
#else
  if (!initialized_) return;
  gTft.fillScreen(rgb565);
#endif
}

void DisplayDriver::showStatusScreen(
    const char* title,
    const char* line1,
    const char* line2,
    const char* line3) {
#if VLUU_HEADLESS_TEST
  (void)title;
  (void)line1;
  (void)line2;
  (void)line3;
  return;
#else
  if (!initialized_ || sleeping_) return;
  gTft.fillScreen(0x0000);
  gTft.setTextWrap(true);
  gTft.setTextColor(0xBFE0, 0x0000); // VLUU lime accent on black
  gTft.setTextSize(2);
  gTft.setCursor(16, 28);
  gTft.println(title ? title : "VLUU");

  gTft.drawFastHLine(16, 56, VLUU_DISPLAY_WIDTH - 32, 0x3186);

  gTft.setTextColor(0xFFFF, 0x0000);
  gTft.setTextSize(1);
  if (line1 && line1[0] != '\0') {
    gTft.setCursor(16, 76);
    gTft.println(line1);
  }
  if (line2 && line2[0] != '\0') {
    gTft.setCursor(16, 108);
    gTft.println(line2);
  }
  if (line3 && line3[0] != '\0') {
    gTft.setCursor(16, 140);
    gTft.println(line3);
  }
#endif
}

void DisplayDriver::setBrightnessPercent(int32_t percent) {
  if (percent < VLUU_MIN_BRIGHTNESS) percent = VLUU_MIN_BRIGHTNESS;
  if (percent > VLUU_MAX_BRIGHTNESS) percent = VLUU_MAX_BRIGHTNESS;
  brightnessPercent_ = percent;
  if (!sleeping_) {
    applyBacklightHardware(brightnessPercent_, false);
  }
}

void DisplayDriver::setSleep(bool sleep) {
#if VLUU_HEADLESS_TEST
  if (sleeping_ == sleep) return;
  sleeping_ = sleep;
  Serial.printf("[display] Headless sleep state=%d (no SPI/BL hardware).\n", sleeping_ ? 1 : 0);
  return;
#else
  if (!initialized_ || sleeping_ == sleep) return;
  sleeping_ = sleep;
  if (sleep) {
    applyBacklightHardware(0, true);
    gTft.startWrite();
    gTft.writecommand(kSt7789DispOff);
    gTft.writecommand(kSt7789SlpIn);
    gTft.endWrite();
    Serial.println("[display] Entered display sleep (DISPOFF + SLPIN).");
  } else {
    gTft.startWrite();
    gTft.writecommand(kSt7789SlpOut);
    gTft.endWrite();
    delay(120); // ST7789 datasheet requires >=120 ms after SLPOUT before DISPON.
    gTft.startWrite();
    gTft.writecommand(kSt7789DispOn);
    gTft.endWrite();
    applyBacklightHardware(brightnessPercent_, false);
    Serial.println("[display] Woke from display sleep (SLPOUT + DISPON).");
  }
#endif
}

void DisplayDriver::applyBacklightHardware(int32_t percent, bool forceOff) {
#if VLUU_HEADLESS_TEST
  (void)percent;
  (void)forceOff;
  return;
#else
  if (!pwmAttached_ || !cfg_.backlightPwmVerified || VLUU_PIN_TFT_BL < 0) {
    return; // Intentionally no-op until M4 verifies backlight current/driver.
  }
  const uint32_t maxDuty = (1UL << VLUU_TFT_BL_PWM_BITS) - 1UL;
  uint32_t duty = forceOff ? 0UL : (static_cast<uint32_t>(percent) * maxDuty) / 100UL;
  if (!cfg_.backlightActiveHigh) {
    duty = maxDuty - duty;
  }
#if defined(ESP_ARDUINO_VERSION_MAJOR) && ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(static_cast<uint8_t>(VLUU_PIN_TFT_BL), duty);
#else
  ledcWrite(kBacklightLedcChannel, duty);
#endif
#endif
}

} // namespace vluu
