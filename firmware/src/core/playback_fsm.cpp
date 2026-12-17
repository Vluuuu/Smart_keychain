#include "vluu/playback_fsm.h"

#include "vluu/validation.h"

namespace vluu {

PlaybackFsm::PlaybackFsm() = default;

void PlaybackFsm::init(uint32_t nowMs, const DeviceSettings& settings, size_t itemCount) {
  settings_ = settings;
  itemCount_ = itemCount;
  asleep_ = false;
  paused_ = false;
  lastActivityMs_ = nowMs;
  lastSlideshowAdvanceMs_ = nowMs;
  activeIsGif_ = false;
  gifLoopCount_ = -1;
  gifFrameIndex_ = 0;
  gifCompletedPasses_ = 0;
  gifFinished_ = false;
  gifPendingRewind_ = false;
  gifNeedFirstFrame_ = false;
  nextGifFrameMs_ = nowMs;
}

void PlaybackFsm::onSettingsUpdated(
    uint32_t nowMs,
    const DeviceSettings& settings,
    size_t itemCount,
    bool userInitiated) {
  bool intervalChanged = settings_.slideshowIntervalSec != settings.slideshowIntervalSec;
  bool enabledChanged = settings_.slideshowEnabled != settings.slideshowEnabled;
  settings_ = settings;
  itemCount_ = itemCount;
  if (userInitiated) {
    lastActivityMs_ = nowMs;
  }
  if (intervalChanged || enabledChanged) {
    lastSlideshowAdvanceMs_ = nowMs;
  }
}

void PlaybackFsm::onLibraryChanged(uint32_t nowMs, size_t itemCount) {
  itemCount_ = itemCount;
  if (itemCount_ < 2) {
    settings_.slideshowEnabled = false;
  }
  lastSlideshowAdvanceMs_ = nowMs;
}

void PlaybackFsm::onMediaLoaded(uint32_t nowMs, bool isGif, int32_t gifLoopCount) {
  activeIsGif_ = isGif;
  gifLoopCount_ = gifLoopCount;
  gifFrameIndex_ = 0;
  gifCompletedPasses_ = 0;
  gifFinished_ = false;
  gifPendingRewind_ = false;
  gifNeedFirstFrame_ = isGif;
  nextGifFrameMs_ = nowMs;
  lastSlideshowAdvanceMs_ = nowMs;
}

void PlaybackFsm::onGifFrameDecoded(uint32_t nowMs, uint32_t rawDelayMs, bool endOfStream) {
  if (!activeIsGif_) return;
  uint32_t delayMs = normalizeGifDelayMs(rawDelayMs);
  gifNeedFirstFrame_ = false;
  gifPendingRewind_ = false;
  gifFrameIndex_ += 1;
  nextGifFrameMs_ = nowMs + delayMs;

  if (endOfStream) {
    gifCompletedPasses_ += 1;
    if (gifLoopCount_ == 0) {
      // Infinite loop: hold last frame for its delay, then rewind on next tick.
      gifPendingRewind_ = true;
    } else if (gifLoopCount_ < 0) {
      // No NETSCAPE/ANIMEXTS loop extension: play once.
      gifFinished_ = true;
    } else {
      // NETSCAPE2.0 finite repeat count N => 1 initial pass + N repeats = N + 1 passes.
      if (gifCompletedPasses_ <= static_cast<uint32_t>(gifLoopCount_)) {
        gifPendingRewind_ = true;
      } else {
        gifFinished_ = true;
      }
    }
  }
}

PlaybackEffects PlaybackFsm::handleButtonAction(ButtonAction action, uint32_t nowMs) {
  PlaybackEffects fx = {};
  if (action == ButtonAction::None) return fx;

  if (action == ButtonAction::ToggleSleep) {
    return setAsleep(!asleep_, nowMs);
  }

  if (action == ButtonAction::ToggleWifiAp) {
    if (asleep_) {
      asleep_ = false;
      fx.sleepChanged = true;
      fx.asleep = false;
      lastSlideshowAdvanceMs_ = nowMs;
      nextGifFrameMs_ = nowMs;
    }
    lastActivityMs_ = nowMs;
    fx.toggleWifiAp = true;
    return fx;
  }

  // Contract rule: while asleep, any navigation/control key wakes the screen
  // WITHOUT changing media, brightness, or pause state.
  if (asleep_) {
    return wake(nowMs);
  }

  lastActivityMs_ = nowMs;

  switch (action) {
    case ButtonAction::PrevMedia:
      if (itemCount_ > 1) {
        fx.mediaStep = -1;
        lastSlideshowAdvanceMs_ = nowMs;
      }
      break;
    case ButtonAction::NextMedia:
      if (itemCount_ > 1) {
        fx.mediaStep = 1;
        lastSlideshowAdvanceMs_ = nowMs;
      }
      break;
    case ButtonAction::CycleBrightness:
      fx.brightnessChanged = true;
      fx.nextBrightness = nextBrightnessStep(settings_.brightness);
      settings_.brightness = fx.nextBrightness;
      break;
    case ButtonAction::TogglePlayPause:
      paused_ = !paused_;
      fx.pauseChanged = true;
      fx.paused = paused_;
      if (!paused_) {
        nextGifFrameMs_ = nowMs;
        lastSlideshowAdvanceMs_ = nowMs;
      }
      break;
    default:
      break;
  }

  return fx;
}

PlaybackEffects PlaybackFsm::setPaused(bool paused, uint32_t nowMs) {
  PlaybackEffects fx = {};
  lastActivityMs_ = nowMs;
  if (paused_ != paused) {
    paused_ = paused;
    fx.pauseChanged = true;
    fx.paused = paused_;
    if (!paused_) {
      nextGifFrameMs_ = nowMs;
      lastSlideshowAdvanceMs_ = nowMs;
    }
  }
  return fx;
}

PlaybackEffects PlaybackFsm::setAsleep(bool asleep, uint32_t nowMs) {
  PlaybackEffects fx = {};
  if (asleep_ == asleep) {
    if (!asleep_) lastActivityMs_ = nowMs;
    fx.asleep = asleep_;
    return fx;
  }
  asleep_ = asleep;
  fx.sleepChanged = true;
  fx.asleep = asleep_;
  if (!asleep_) {
    lastActivityMs_ = nowMs;
    lastSlideshowAdvanceMs_ = nowMs;
    nextGifFrameMs_ = nowMs;
  }
  return fx;
}

PlaybackEffects PlaybackFsm::wake(uint32_t nowMs) {
  return setAsleep(false, nowMs);
}

void PlaybackFsm::registerUserActivity(uint32_t nowMs) {
  lastActivityMs_ = nowMs;
}

PlaybackEffects PlaybackFsm::tick(uint32_t nowMs) {
  PlaybackEffects fx = {};
  fx.asleep = asleep_;
  fx.paused = paused_;

  // 1. Check idle sleep timeout (0 means never sleep).
  // Note: automatic slideshow advances deliberately do NOT update lastActivityMs_.
  // Signed difference guards against cross-task millis() updates slightly ahead of loop()'s nowMs.
  if (!asleep_ && settings_.sleepTimeoutSec > 0) {
    uint32_t timeoutMs = static_cast<uint32_t>(settings_.sleepTimeoutSec) * 1000UL;
    if (static_cast<int32_t>(nowMs - lastActivityMs_) >= static_cast<int32_t>(timeoutMs)) {
      asleep_ = true;
      fx.sleepChanged = true;
      fx.asleep = true;
      return fx;
    }
  }

  // While asleep, pause slideshow and GIF decoding.
  if (asleep_) return fx;

  // 2. Check automatic slideshow advance (when enabled, not paused, and >= 2 items).
  if (settings_.slideshowEnabled && !paused_ && itemCount_ >= 2 && settings_.slideshowIntervalSec > 0) {
    uint32_t intervalMs = static_cast<uint32_t>(settings_.slideshowIntervalSec) * 1000UL;
    if (static_cast<int32_t>(nowMs - lastSlideshowAdvanceMs_) >= static_cast<int32_t>(intervalMs)) {
      lastSlideshowAdvanceMs_ = nowMs;
      fx.mediaStep = 1;
      return fx; // Media change takes precedence over decoding old GIF frame.
    }
  }

  // 3. Check GIF frame advancement.
  if (activeIsGif_ && !paused_ && !gifFinished_) {
    bool due = gifNeedFirstFrame_ ||
               (static_cast<int32_t>(nowMs - nextGifFrameMs_) >= 0);
    if (due) {
      if (gifPendingRewind_) {
        fx.requestGifRewind = true;
        gifPendingRewind_ = false;
        gifFrameIndex_ = 0;
      }
      fx.shouldAdvanceGifFrame = true;
    }
  }

  return fx;
}

PlaybackStatus PlaybackFsm::status() const {
  PlaybackStatus s = {};
  s.asleep = asleep_;
  s.paused = paused_;
  s.slideshowActive = settings_.slideshowEnabled && !asleep_ && !paused_ && (itemCount_ >= 2);
  s.currentGifFrame = gifFrameIndex_;
  s.currentGifLoop = gifCompletedPasses_;
  s.gifFinished = gifFinished_;
  return s;
}

int32_t PlaybackFsm::stepIndex(int32_t currentIndex, int8_t delta, size_t itemCount) {
  if (itemCount == 0) return -1;
  int32_t count = static_cast<int32_t>(itemCount);
  int32_t base = (currentIndex < 0 || currentIndex >= count) ? 0 : currentIndex;
  int32_t next = (base + static_cast<int32_t>(delta)) % count;
  if (next < 0) next += count;
  return next;
}

int32_t PlaybackFsm::nextBrightnessStep(int32_t currentBrightness) {
  static constexpr int32_t kSteps[] = {25, 50, 75, 100};
  for (int32_t step : kSteps) {
    if (currentBrightness < step) return step;
  }
  return kSteps[0];
}

} // namespace vluu
