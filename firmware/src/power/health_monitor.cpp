#include "vluu/health_monitor.h"

#include <Arduino.h>
#include <esp_idf_version.h>
#include <esp_task_wdt.h>

#include "vluu/display_driver.h"
#include "vluu/http_server.h"
#include "vluu/media_decoder.h"
#include "vluu/playback_fsm.h"
#include "vluu/storage_manager.h"
#include "vluu/wifi_ap_manager.h"

namespace vluu {

void HealthMonitor::probeHardware(HardwareCapabilities* caps) {
  if (!caps) return;
  caps->gpioMapVerified = (VLUU_GPIO_MAP_VERIFIED != 0);
  caps->backlightPwmVerified = (VLUU_BACKLIGHT_PWM_VERIFIED != 0);
  caps->batteryMonitorVerified = (VLUU_BATTERY_MONITOR_VERIFIED != 0);
  caps->chargerVerified = (VLUU_CHARGER_VERIFIED != 0);
  caps->flashBytes = ESP.getFlashChipSize();
  caps->psramAvailable = psramFound() && (ESP.getPsramSize() > 0);
  caps->psramBytes = caps->psramAvailable ? ESP.getPsramSize() : 0U;
  caps->wifiOnDemand = true;
  caps->factoryResetSupported = true;
}

void HealthMonitor::initWatchdog(uint32_t timeoutSec) {
#if ESP_IDF_VERSION_MAJOR >= 5
  esp_task_wdt_config_t cfg = {};
  cfg.timeout_ms = timeoutSec * 1000U;
  cfg.idle_core_mask = 0;
  cfg.trigger_panic = true;
  esp_err_t err = esp_task_wdt_reconfigure(&cfg);
  if (err == ESP_ERR_INVALID_STATE) {
    err = esp_task_wdt_init(&cfg);
  }
  if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
    esp_err_t addErr = esp_task_wdt_add(nullptr);
    wdtEnabled_ = (addErr == ESP_OK || addErr == ESP_ERR_INVALID_STATE);
  }
#else
  esp_err_t err = esp_task_wdt_init(timeoutSec, true);
  if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
    esp_err_t addErr = esp_task_wdt_add(nullptr);
    wdtEnabled_ = (addErr == ESP_OK || addErr == ESP_ERR_INVALID_STATE);
  }
#endif
}

void HealthMonitor::feedWatchdog() {
  if (wdtEnabled_) {
    esp_task_wdt_reset();
  }
}

void HealthMonitor::logBootSummary(const AppRuntime& rt) {
  Serial.println();
  Serial.println("============================================================");
  Serial.printf("VLUU Firmware v%s (API %s)\n", VLUU_FIRMWARE_VERSION, VLUU_API_VERSION);
  Serial.printf("Profile : %s\n", VLUU_BOARD_PROFILE_NAME);
  Serial.printf("Chip    : %s rev %u @ %lu MHz\n",
                ESP.getChipModel(),
                ESP.getChipRevision(),
                static_cast<unsigned long>(ESP.getCpuFreqMHz()));
  Serial.printf("Flash   : %lu bytes | PSRAM: %s (%lu bytes)\n",
                static_cast<unsigned long>(rt.caps.flashBytes),
                rt.caps.psramAvailable ? "detected" : "NOT available (graceful fallback)",
                static_cast<unsigned long>(rt.caps.psramBytes));
  Serial.printf("Heap    : free=%lu B | minFree=%lu B | maxAlloc=%lu B\n",
                static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMinFreeHeap()),
                static_cast<unsigned long>(ESP.getMaxAllocHeap()));
  Serial.printf("Gates   : gpioVerified=%d blPwmVerified=%d battVerified=%d chargerVerified=%d\n",
                rt.caps.gpioMapVerified ? 1 : 0,
                rt.caps.backlightPwmVerified ? 1 : 0,
                rt.caps.batteryMonitorVerified ? 1 : 0,
                rt.caps.chargerVerified ? 1 : 0);
  if (rt.wifi) {
    Serial.printf("Device  : id=%s ap=%s (on-demand, OFF at boot)\n",
                  rt.wifi->deviceId(),
                  rt.wifi->ipAddress());
  }
  if (rt.storage) {
    StorageStats st = rt.storage->stats();
    Serial.printf("Storage : mounted=%d items=%u/%u mediaUsed=%lu/%lu B fs=%lu/%lu B www=%lu B\n",
                  rt.storage->isMounted() ? 1 : 0,
                  static_cast<unsigned>(rt.storage->index().count()),
                  static_cast<unsigned>(st.maxItems),
                  static_cast<unsigned long>(st.usedBytes),
                  static_cast<unsigned long>(st.totalBytes),
                  static_cast<unsigned long>(st.fsUsedBytes),
                  static_cast<unsigned long>(st.fsTotalBytes),
                  static_cast<unsigned long>(st.webAssetsBytes));
  }
  if (rt.decoder) {
    Serial.printf("Decoder : ready=%d psram=%d bufBytes=%lu\n",
                  rt.decoder->ready() ? 1 : 0,
                  rt.decoder->usingPsram() ? 1 : 0,
                  static_cast<unsigned long>(rt.decoder->allocatedBufferBytes()));
  }
  Serial.println("============================================================");
}

void HealthMonitor::tick(const AppRuntime& rt, uint32_t nowMs) {
  if (static_cast<uint32_t>(nowMs - lastLogMs_) >= VLUU_HEALTH_LOG_INTERVAL_MS) {
    lastLogMs_ = nowMs;
    logRuntimeSnapshot(rt, nowMs);
  }
}

void HealthMonitor::logRuntimeSnapshot(const AppRuntime& rt, uint32_t nowMs) {
  PlaybackStatus ps = rt.playback ? rt.playback->status() : PlaybackStatus{};
  Serial.printf(
      "[health] up=%lus heap=%luB(min=%luB) psramFree=%luB wifi=%s(%u) sleep=%d pause=%d items=%u\n",
      static_cast<unsigned long>(nowMs / 1000UL),
      static_cast<unsigned long>(ESP.getFreeHeap()),
      static_cast<unsigned long>(ESP.getMinFreeHeap()),
      static_cast<unsigned long>(rt.caps.psramAvailable ? ESP.getFreePsram() : 0UL),
      (rt.wifi && rt.wifi->isActive()) ? "ON" : "OFF",
      static_cast<unsigned>(rt.wifi ? rt.wifi->clientCount() : 0),
      ps.asleep ? 1 : 0,
      ps.paused ? 1 : 0,
      static_cast<unsigned>(rt.storage ? rt.storage->index().count() : 0));
}

} // namespace vluu
