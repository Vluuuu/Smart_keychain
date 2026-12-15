#pragma once

#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

class DisplayDriver;
class MediaDecoder;
class PlaybackFsm;
class SettingsStore;
class StorageManager;
class WifiApManager;

// Runtime context shared cleanly between the HTTP server and main playback loop.
struct AppRuntime {
  DisplayDriver* display = nullptr;
  MediaDecoder* decoder = nullptr;
  StorageManager* storage = nullptr;
  SettingsStore* settingsStore = nullptr;
  WifiApManager* wifi = nullptr;
  PlaybackFsm* playback = nullptr;

  DeviceSettings settings = {};
  HardwareCapabilities caps = {};

  // Cross-task synchronization & reload flags (main loop performs TFT rendering).
  void* stateMutex = nullptr;
  volatile bool mediaReloadPending = false;
  volatile bool settingsChangedPending = false;
  volatile bool sleepStateChangedPending = false;
  volatile bool showWifiStatusPending = false;
  uint32_t bootMillis = 0;

  void lock() const;
  void unlock() const;
};

class ScopedRuntimeLock {
 public:
  explicit ScopedRuntimeLock(AppRuntime* rt) : rt_(rt) {
    if (rt_) rt_->lock();
  }
  ~ScopedRuntimeLock() {
    if (rt_) rt_->unlock();
  }
  ScopedRuntimeLock(const ScopedRuntimeLock&) = delete;
  ScopedRuntimeLock& operator=(const ScopedRuntimeLock&) = delete;

 private:
  AppRuntime* rt_;
};

// Local ESP-IDF HTTP server serving:
// - Pre-compressed VLUU Studio SPA assets from LittleFS `/www/`
// - Full `/api/v1/*` REST contract with streaming uploads and CSRF/Host protection
class HttpServer {
 public:
  HttpServer() = default;

  bool start(AppRuntime* runtime);
  void stop();
  bool isRunning() const { return handle_ != nullptr; }

 private:
  void* handle_ = nullptr;
  AppRuntime* runtime_ = nullptr;
};

} // namespace vluu
