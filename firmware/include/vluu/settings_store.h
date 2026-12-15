#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

// NVS (Preferences) backed persistence for device settings, last active media ID,
// monotonic never-reused media sequence ID, and configurable WPA2 AP password.
class SettingsStore {
 public:
  SettingsStore() = default;

  bool begin();
  bool isReady() const { return ready_; }

  DeviceSettings loadSettings(size_t libraryCount);
  bool saveSettings(const DeviceSettings& settings);

  bool loadActiveId(char* out, size_t outSize);
  bool saveActiveId(const char* id);

  uint32_t nextMediaSequence();

  void loadApPassword(char* out, size_t outSize);
  bool saveApPassword(const char* password);

  // Resets settings and activeId to defaults (preserves monotonic mediaSeq so
  // deleted IDs are never reused across resets).
  bool factoryResetSettings();

 private:
  bool ready_ = false;
};

} // namespace vluu
