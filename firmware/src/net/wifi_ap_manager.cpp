#include "vluu/wifi_ap_manager.h"

#include <Arduino.h>
#include <WiFi.h>
#include <esp_mac.h>
#include <stdio.h>
#include <string.h>

#include "vluu/validation.h"

namespace vluu {

void WifiApManager::initDeviceIdentity() {
  uint8_t mac[6] = {};
  esp_read_mac(mac, ESP_MAC_WIFI_SOFTAP);
  snprintf(deviceId_, sizeof(deviceId_), "%s%02X%02X", VLUU_AP_SSID_PREFIX, mac[4], mac[5]);
}

bool WifiApManager::start(const char* password, uint32_t nowMs) {
  if (active_) {
    lastActivityMs_ = nowMs;
    return true;
  }

  const char* pass = isValidApPassword(password) ? password : VLUU_AP_DEFAULT_PASSWORD;
  strncpy(password_, pass, sizeof(password_) - 1);
  password_[sizeof(password_) - 1] = '\0';

  WiFi.persistent(false);
  WiFi.disconnect(true, true);
  WiFi.mode(WIFI_AP);

  const IPAddress localIp(VLUU_AP_IP_OCTET_1, VLUU_AP_IP_OCTET_2, VLUU_AP_IP_OCTET_3, VLUU_AP_IP_OCTET_4);
  const IPAddress gateway(VLUU_AP_IP_OCTET_1, VLUU_AP_IP_OCTET_2, VLUU_AP_IP_OCTET_3, VLUU_AP_IP_OCTET_4);
  const IPAddress subnet(255, 255, 255, 0);

  if (!WiFi.softAPConfig(localIp, gateway, subnet)) {
    Serial.println("[wifi] ERROR: softAPConfig failed.");
    WiFi.mode(WIFI_OFF);
    return false;
  }

  // WPA2-PSK SoftAP (password >= 8 chars), no internet routing.
  if (!WiFi.softAP(deviceId_, password_, VLUU_AP_CHANNEL, 0, VLUU_AP_MAX_CLIENTS)) {
    Serial.println("[wifi] ERROR: softAP start failed.");
    WiFi.mode(WIFI_OFF);
    return false;
  }

  active_ = true;
  lastActivityMs_ = nowMs;
  Serial.printf("[wifi] AP started: SSID=%s IP=http://%s (WPA2-PSK, idle timeout %lu s)\n",
                deviceId_,
                VLUU_AP_HOST_NAME,
                static_cast<unsigned long>(VLUU_AP_IDLE_TIMEOUT_MS / 1000UL));
  return true;
}

void WifiApManager::stop() {
  if (!active_) return;
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_OFF);
  active_ = false;
  Serial.println("[wifi] AP stopped safely (Wi-Fi radio off).");
}

void WifiApManager::touchActivity(uint32_t nowMs) {
  lastActivityMs_ = nowMs;
}

bool WifiApManager::checkIdleTimeout(uint32_t nowMs) {
  if (!active_ || VLUU_AP_IDLE_TIMEOUT_MS == 0) return false;
  // Signed difference prevents unsigned underflow when httpd touches activity with a fresher millis().
  const uint32_t lastMs = lastActivityMs_;
  if (static_cast<int32_t>(nowMs - lastMs) >= static_cast<int32_t>(VLUU_AP_IDLE_TIMEOUT_MS)) {
    Serial.println("[wifi] AP idle timeout elapsed; shutting down AP to conserve battery.");
    stop();
    return true;
  }
  return false;
}

uint8_t WifiApManager::clientCount() const {
  if (!active_) return 0;
  return static_cast<uint8_t>(WiFi.softAPgetStationNum());
}

} // namespace vluu
