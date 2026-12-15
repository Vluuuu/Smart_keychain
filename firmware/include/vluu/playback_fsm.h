#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/button_fsm.h"
#include "vluu/types.h"

namespace vluu {

struct PlaybackEffects {
  bool sleepChanged = false;
  bool asleep = false;
  int8_t mediaStep = 0; // -1 = prev, +1 = next, 0 = none
  bool brightnessChanged = false;
  int32_t nextBrightness = 0;
  bool toggleWifiAp = false;
  bool pauseChanged = false;
  bool paused = false;
  bool shouldAdvanceGifFrame = false;
  bool requestGifRewind = false;
};

// Non-blocking playback, slideshow, sleep/wake, brightness-cycle, and GIF
// frame/loop scheduler.
class PlaybackFsm {
 public:
  PlaybackFsm();

  void init(uint32_t nowMs, const DeviceSettings& settings, size_t itemCount);
  void onSettingsUpdated(uint32_t nowMs, const DeviceSettings& settings, size_t itemCount, bool userInitiated = true);
  void onLibraryChanged(uint32_t nowMs, size_t itemCount);

  // Called whenever active media changes or restarts.
  // gifLoopCount: -1 (no loop ext / play once), 0 (infinite), >0 (NETSCAPE repeat count).
  void onMediaLoaded(uint32_t nowMs, bool isGif, int32_t gifLoopCount);

  // Called after a GIF frame has been decoded & displayed.
  void onGifFrameDecoded(uint32_t nowMs, uint32_t rawDelayMs, bool endOfStream);

  // Handles physical button actions (respecting wake-without-navigate rules).
  PlaybackEffects handleButtonAction(ButtonAction action, uint32_t nowMs);

  // Explicit playback controls (from REST API).
  PlaybackEffects setPaused(bool paused, uint32_t nowMs);
  PlaybackEffects setAsleep(bool asleep, uint32_t nowMs);
  PlaybackEffects wake(uint32_t nowMs);
  void registerUserActivity(uint32_t nowMs);

  // Periodic cooperative tick (watchdog-friendly, non-blocking).
  PlaybackEffects tick(uint32_t nowMs);

  PlaybackStatus status() const;

  // Wraps index delta safely across [0, itemCount - 1]. Returns -1 if empty.
  static int32_t stepIndex(int32_t currentIndex, int8_t delta, size_t itemCount);

  // Cycles brightness presets cleanly inside [MIN_BRIGHTNESS, MAX_BRIGHTNESS].
  static int32_t nextBrightnessStep(int32_t currentBrightness);

 private:
  DeviceSettings settings_ = {};
  size_t itemCount_ = 0;

  bool asleep_ = false;
  bool paused_ = false;

  uint32_t lastActivityMs_ = 0;
  uint32_t lastSlideshowAdvanceMs_ = 0;

  bool activeIsGif_ = false;
  int32_t gifLoopCount_ = -1;
  uint32_t gifFrameIndex_ = 0;
  uint32_t gifCompletedPasses_ = 0;
  bool gifFinished_ = false;
  bool gifPendingRewind_ = false;
  bool gifNeedFirstFrame_ = false;
  uint32_t nextGifFrameMs_ = 0;
};

} // namespace vluu
