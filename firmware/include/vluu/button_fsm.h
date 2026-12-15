#pragma once

#include <stdint.h>

#include "board_config.h"

namespace vluu {

enum class ButtonEvent : uint8_t {
  None = 0,
  SinglePress,
  DoublePress,
  LongPress,
};

enum class ButtonAction : uint8_t {
  None = 0,
  PrevMedia,
  NextMedia,
  CycleBrightness,
  TogglePlayPause,
  ToggleSleep,
  ToggleWifiAp,
};

struct ButtonConfig {
  uint32_t debounceMs = VLUU_BTN_DEBOUNCE_MS;
  uint32_t doubleClickMs = VLUU_BTN_DOUBLE_CLICK_MS;
  uint32_t longPressMs = VLUU_BTN_LONG_PRESS_MS;
};

// Debounced, mutually-exclusive multi-gesture button state machine.
// Guarantees a long press never also triggers single/double press, and a
// double press never emits two single presses.
class ButtonFsm {
 public:
  explicit ButtonFsm(ButtonConfig cfg = {});

  void reset(uint32_t nowMs = 0, bool initialPressed = false);
  ButtonEvent update(bool rawPressed, uint32_t nowMs);
  bool isPressed() const { return stablePressed_; }
  const ButtonConfig& config() const { return cfg_; }

 private:
  ButtonConfig cfg_;
  bool initialized_ = false;
  bool lastRaw_ = false;
  bool stablePressed_ = false;
  uint32_t lastBounceMs_ = 0;

  uint32_t pressStartMs_ = 0;
  uint32_t firstReleaseMs_ = 0;
  uint8_t pendingClicks_ = 0;
  bool longFired_ = false;
};

ButtonAction mapButton1Event(ButtonEvent ev);
ButtonAction mapButton2Event(ButtonEvent ev);

} // namespace vluu
