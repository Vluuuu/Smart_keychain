#include "vluu/button_fsm.h"

namespace vluu {

ButtonFsm::ButtonFsm(ButtonConfig cfg) : cfg_(cfg) {}

void ButtonFsm::reset(uint32_t nowMs, bool initialPressed) {
  initialized_ = true;
  lastRaw_ = initialPressed;
  stablePressed_ = initialPressed;
  lastBounceMs_ = nowMs;
  pressStartMs_ = nowMs;
  firstReleaseMs_ = nowMs;
  pendingClicks_ = 0;
  longFired_ = initialPressed; // Do not fire gestures for a button held across boot.
}

ButtonEvent ButtonFsm::update(bool rawPressed, uint32_t nowMs) {
  if (!initialized_) {
    reset(nowMs, rawPressed);
    return ButtonEvent::None;
  }

  // 1. Debounce raw transitions.
  if (rawPressed != lastRaw_) {
    lastRaw_ = rawPressed;
    lastBounceMs_ = nowMs;
  }

  if (rawPressed != stablePressed_) {
    if (static_cast<uint32_t>(nowMs - lastBounceMs_) >= cfg_.debounceMs) {
      stablePressed_ = rawPressed;
      if (stablePressed_) {
        // Stable press edge.
        pressStartMs_ = nowMs;
        longFired_ = false;
      } else {
        // Stable release edge.
        if (longFired_) {
          // Long press already fired; consume release without emitting click.
          longFired_ = false;
          pendingClicks_ = 0;
          return ButtonEvent::None;
        }
        if (pendingClicks_ == 0) {
          pendingClicks_ = 1;
          firstReleaseMs_ = nowMs;
        } else {
          // Second short press completed within doubleClickMs.
          pendingClicks_ = 0;
          return ButtonEvent::DoublePress;
        }
      }
    }
  }

  // 2. While stably pressed, check long-press threshold.
  if (stablePressed_ && !longFired_) {
    if (static_cast<uint32_t>(nowMs - pressStartMs_) >= cfg_.longPressMs) {
      longFired_ = true;
      pendingClicks_ = 0;
      return ButtonEvent::LongPress;
    }
  }

  // 3. While stably released with 1 pending click, check double-click expiry.
  if (!stablePressed_ && pendingClicks_ == 1) {
    if (static_cast<uint32_t>(nowMs - firstReleaseMs_) >= cfg_.doubleClickMs) {
      pendingClicks_ = 0;
      return ButtonEvent::SinglePress;
    }
  }

  return ButtonEvent::None;
}

ButtonAction mapButton1Event(ButtonEvent ev) {
  switch (ev) {
    case ButtonEvent::SinglePress: return ButtonAction::PrevMedia;
    case ButtonEvent::DoublePress: return ButtonAction::CycleBrightness;
    case ButtonEvent::LongPress:   return ButtonAction::ToggleSleep;
    default:                       return ButtonAction::None;
  }
}

ButtonAction mapButton2Event(ButtonEvent ev) {
  switch (ev) {
    case ButtonEvent::SinglePress: return ButtonAction::NextMedia;
    case ButtonEvent::DoublePress: return ButtonAction::TogglePlayPause;
    case ButtonEvent::LongPress:   return ButtonAction::ToggleWifiAp;
    default:                       return ButtonAction::None;
  }
}

} // namespace vluu
