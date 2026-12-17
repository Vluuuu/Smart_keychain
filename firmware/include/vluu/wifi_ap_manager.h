#pragma once

#include <stddef.h>
#include <stdint.h>

#include "board_config.h"

namespace vluu {

// On-demand local WPA2 Wi-Fi Access Point (VLUU-XXXX at 192.168.4.1).
// Off by default at boot to conserve battery; shuts down safely on toggle or
// inactivity timeout. No internet routing, no cloud, no STA mode.
class WifiApManager {
 public:
  WifiApManager() = default;

  void initDeviceIdentity();

  bool start(const char* password, uint32_t nowMs);
  void stop();
  void touchActivity(uint32_t nowMs);
  bool checkIdleTimeout(uint32_t nowMs);

  bool isActive() const { return active_; }
  uint8_t clientCount() const;
  const char* deviceId() const { return deviceId_; }
  const char* ssid() const { return deviceId_; }
  const char* ipAddress() const { return VLUU_AP_HOST_NAME; }
  const char* activePassword() const { return password_; }

 private:
  char deviceId_[16] = "VLUU-0000";
  char password_[65] = VLUU_AP_DEFAULT_PASSWORD;
  bool active_ = false;
  volatile uint32_t lastActivityMs_ = 0;
};

} // namespace vluu
