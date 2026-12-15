#include <Arduino.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <stdio.h>
#include <string.h>

#include "board_config.h"
#include "vluu/button_fsm.h"
#include "vluu/display_driver.h"
#include "vluu/health_monitor.h"
#include "vluu/http_server.h"
#include "vluu/media_decoder.h"
#include "vluu/playback_fsm.h"
#include "vluu/settings_store.h"
#include "vluu/storage_manager.h"
#include "vluu/validation.h"
#include "vluu/wifi_ap_manager.h"

namespace {

vluu::DisplayDriver gDisplay;
vluu::MediaDecoder gDecoder;
vluu::StorageManager gStorage;
vluu::SettingsStore gSettingsStore;
vluu::WifiApManager gWifi;
vluu::HttpServer gHttp;
vluu::PlaybackFsm gPlayback;
vluu::HealthMonitor gHealth;
vluu::ButtonFsm gBtn1;
vluu::ButtonFsm gBtn2;
vluu::AppRuntime gRuntime;

bool gShowingWifiOverlay = false;
uint32_t gWifiOverlayUntilMs = 0;

bool readButtonPressed(int pin) {
  if (pin < 0) return false;
  int level = digitalRead(pin);
  return VLUU_BTN_ACTIVE_LOW ? (level == LOW) : (level == HIGH);
}

void showCurrentOrFallbackScreen(uint32_t nowMs) {
  vluu::ScopedRuntimeLock guard(&gRuntime);

  if (!gStorage.isMounted()) {
    gDecoder.closeActive();
    gPlayback.onMediaLoaded(nowMs, false, -1);
    gDisplay.showStatusScreen(
        "VLUU STORAGE",
        "LittleFS mount failed.",
        "Not auto-formatted.",
        "Check flash / M4 logs.");
    return;
  }

  const char* activeId = gStorage.index().activeId();
  const vluu::MediaRecord* rec = activeId ? gStorage.index().findById(activeId) : nullptr;
  if (!rec) {
    gDecoder.closeActive();
    gPlayback.onMediaLoaded(nowMs, false, -1);
    char line2[48];
    snprintf(line2, sizeof(line2), "AP: %s", gWifi.ssid());
    gDisplay.showStatusScreen(
        "VLUU READY",
        "Library is empty.",
        line2,
        "Hold Btn2 -> Wi-Fi AP");
    return;
  }

  if (rec->kind == vluu::MediaKind::Gif) {
    if (gDecoder.openGif(gStorage, *rec)) {
      gPlayback.onMediaLoaded(nowMs, true, rec->hasGif ? rec->gif.loopCount : -1);
    } else {
      gPlayback.onMediaLoaded(nowMs, false, -1);
      gDisplay.showStatusScreen("GIF ERROR", rec->name, "Decode failed.", "Check media file.");
    }
  } else {
    gPlayback.onMediaLoaded(nowMs, false, -1);
    if (!gDecoder.renderStaticMedia(gStorage, *rec, gDisplay)) {
      gDisplay.showStatusScreen("IMAGE ERROR", rec->name, "Decode failed.", "Check media file.");
    }
  }
}

void showWifiConnectionCard(uint32_t nowMs, bool enabled) {
  if (!enabled) {
    gShowingWifiOverlay = false;
    showCurrentOrFallbackScreen(nowMs);
    return;
  }
  char l1[48];
  char l2[80];
  char l3[48];
  snprintf(l1, sizeof(l1), "SSID: %s", gWifi.ssid());
  snprintf(l2, sizeof(l2), "Pass: %s", gWifi.activePassword());
  snprintf(l3, sizeof(l3), "Open http://%s", gWifi.ipAddress());
  gDisplay.showStatusScreen("VLUU STUDIO AP", l1, l2, l3);
  gShowingWifiOverlay = true;
  gWifiOverlayUntilMs = nowMs + 6000UL;
}

void toggleWifiAp(uint32_t nowMs) {
  if (gWifi.isActive()) {
    gHttp.stop();
    gWifi.stop();
    showWifiConnectionCard(nowMs, false);
  } else {
    char pass[65];
    gSettingsStore.loadApPassword(pass, sizeof(pass));
    if (gWifi.start(pass, nowMs)) {
      if (!gHttp.start(&gRuntime)) {
        gWifi.stop();
      } else {
        showWifiConnectionCard(nowMs, true);
      }
    }
  }
}

void applyEffects(const vluu::PlaybackEffects& fx, uint32_t nowMs) {
  if (fx.sleepChanged) {
    gDisplay.setSleep(fx.asleep);
    if (!fx.asleep && gDecoder.ready()) {
      // Restore current framebuffer immediately on wake.
      gDisplay.pushFramebuffer(gDecoder.compositor().framebuffer());
    }
  }

  if (fx.brightnessChanged) {
    vluu::ScopedRuntimeLock guard(&gRuntime);
    gRuntime.settings.brightness = fx.nextBrightness;
    gSettingsStore.saveSettings(gRuntime.settings);
    gDisplay.setBrightnessPercent(fx.nextBrightness);
  }

  if (fx.toggleWifiAp) {
    toggleWifiAp(nowMs);
  }

  if (fx.mediaStep != 0) {
    vluu::ScopedRuntimeLock guard(&gRuntime);
    if (gStorage.isMounted() && gStorage.index().count() > 1) {
      int32_t cur = gStorage.index().activeIndex();
      int32_t nextIdx = vluu::PlaybackFsm::stepIndex(cur, fx.mediaStep, gStorage.index().count());
      const vluu::MediaRecord* rec =
          nextIdx >= 0 ? gStorage.index().itemAt(static_cast<size_t>(nextIdx)) : nullptr;
      if (rec) {
        gStorage.setActiveMedia(rec->id, gSettingsStore);
        gShowingWifiOverlay = false;
        showCurrentOrFallbackScreen(nowMs);
      }
    }
  }
}

} // namespace

void setup() {
  Serial.begin(VLUU_SERIAL_BAUD);
  delay(150);

  const char* cfgErr = nullptr;
  if (!vluu::validateBoardConfig(&cfgErr)) {
    Serial.printf("[boot] FATAL: Invalid board config: %s\n", cfgErr ? cfgErr : "unknown");
  }

  gRuntime.bootMillis = millis();
  gRuntime.display = &gDisplay;
  gRuntime.decoder = &gDecoder;
  gRuntime.storage = &gStorage;
  gRuntime.settingsStore = &gSettingsStore;
  gRuntime.wifi = &gWifi;
  gRuntime.playback = &gPlayback;
  gRuntime.stateMutex = xSemaphoreCreateRecursiveMutex();

  gHealth.probeHardware(&gRuntime.caps);
  gHealth.initWatchdog(VLUU_WDT_TIMEOUT_SEC);

  gSettingsStore.begin();
  gWifi.initDeviceIdentity();

  // Mount LittleFS non-destructively (formatOnFail=false) and recover orphan temp files.
  gRuntime.caps.storageMounted = gStorage.begin(gSettingsStore);
  gRuntime.settings = gSettingsStore.loadSettings(gStorage.index().count());

  gRuntime.caps.displayInitialized = gDisplay.begin();
  gDisplay.setBrightnessPercent(gRuntime.settings.brightness);

  // Initialize bounded-memory media decoder (PSRAM preferred, internal RAM fallback).
  if (!gDecoder.begin(gRuntime.caps.psramAvailable)) {
    Serial.println("[boot] WARNING: MediaDecoder buffer allocation failed; display playback unavailable.");
  }

  // Configure provisional tactile button inputs.
  if (VLUU_PIN_BTN1 >= 0) {
    pinMode(VLUU_PIN_BTN1, VLUU_BTN_ACTIVE_LOW ? INPUT_PULLUP : INPUT);
  }
  if (VLUU_PIN_BTN2 >= 0) {
    pinMode(VLUU_PIN_BTN2, VLUU_BTN_ACTIVE_LOW ? INPUT_PULLUP : INPUT);
  }

  const uint32_t nowMs = millis();
  gBtn1.reset(nowMs, readButtonPressed(VLUU_PIN_BTN1));
  gBtn2.reset(nowMs, readButtonPressed(VLUU_PIN_BTN2));
  gPlayback.init(nowMs, gRuntime.settings, gStorage.index().count());

  gHealth.logBootSummary(gRuntime);
  showCurrentOrFallbackScreen(nowMs);

#if VLUU_WIFI_AUTOSTART_DEV
  toggleWifiAp(nowMs);
#endif
}

void loop() {
  const uint32_t nowMs = millis();
  gHealth.feedWatchdog();

  // 1. Poll physical buttons (debounced, mutually exclusive gestures).
  vluu::ButtonEvent ev1 = gBtn1.update(readButtonPressed(VLUU_PIN_BTN1), nowMs);
  if (ev1 != vluu::ButtonEvent::None) {
    vluu::ButtonAction act = vluu::mapButton1Event(ev1);
    vluu::PlaybackEffects fx;
    {
      vluu::ScopedRuntimeLock guard(&gRuntime);
      fx = gPlayback.handleButtonAction(act, nowMs);
    }
    applyEffects(fx, nowMs);
  }

  vluu::ButtonEvent ev2 = gBtn2.update(readButtonPressed(VLUU_PIN_BTN2), nowMs);
  if (ev2 != vluu::ButtonEvent::None) {
    vluu::ButtonAction act = vluu::mapButton2Event(ev2);
    vluu::PlaybackEffects fx;
    {
      vluu::ScopedRuntimeLock guard(&gRuntime);
      fx = gPlayback.handleButtonAction(act, nowMs);
    }
    applyEffects(fx, nowMs);
  }

  // 2. Apply deferred state updates from the HTTP server task.
  if (gRuntime.sleepStateChangedPending) {
    gRuntime.sleepStateChangedPending = false;
    bool asleep = false;
    {
      vluu::ScopedRuntimeLock guard(&gRuntime);
      asleep = gPlayback.status().asleep;
    }
    gDisplay.setSleep(asleep);
    if (!asleep && gDecoder.ready()) {
      gDisplay.pushFramebuffer(gDecoder.compositor().framebuffer());
    }
  }

  if (gRuntime.settingsChangedPending) {
    gRuntime.settingsChangedPending = false;
    int32_t bright = VLUU_DEFAULT_BRIGHTNESS;
    {
      vluu::ScopedRuntimeLock guard(&gRuntime);
      bright = gRuntime.settings.brightness;
    }
    gDisplay.setBrightnessPercent(bright);
  }

  if (gRuntime.mediaReloadPending) {
    gRuntime.mediaReloadPending = false;
    gShowingWifiOverlay = false;
    showCurrentOrFallbackScreen(nowMs);
  }

  // Clear temporary Wi-Fi info overlay once its display window expires.
  if (gShowingWifiOverlay && static_cast<int32_t>(nowMs - gWifiOverlayUntilMs) >= 0) {
    gShowingWifiOverlay = false;
    showCurrentOrFallbackScreen(nowMs);
  }

  // 3. Cooperative playback, slideshow, sleep timeout, and GIF frame stepping.
  vluu::PlaybackEffects tickFx;
  {
    vluu::ScopedRuntimeLock guard(&gRuntime);
    tickFx = gPlayback.tick(nowMs);
  }
  applyEffects(tickFx, nowMs);

  if (tickFx.shouldAdvanceGifFrame && !gShowingWifiOverlay && !tickFx.asleep) {
    vluu::ScopedRuntimeLock guard(&gRuntime);
    if (tickFx.requestGifRewind) {
      gDecoder.rewindGif();
    }
    vluu::GifStepResult step = gDecoder.stepGifFrame(gDisplay);
    if (step.ok && step.frameRendered) {
      gPlayback.onGifFrameDecoded(nowMs, step.rawDelayMs, step.endOfStream);
    } else if (step.ok && step.endOfStream) {
      // Trailing EOF/trailer block without pixel data; notify FSM immediately.
      gPlayback.onGifFrameDecoded(nowMs, 0, true);
    } else {
      // Corrupt frame mid-stream; hold safely without spinning watchdog.
      gPlayback.onMediaLoaded(nowMs, false, -1);
    }
  }

  // 4. Check on-demand Wi-Fi AP idle shutdown.
  if (gWifi.isActive() && gWifi.checkIdleTimeout(nowMs)) {
    gHttp.stop();
  }

  // 5. Periodic runtime health diagnostics over Serial.
  gHealth.tick(gRuntime, nowMs);

  // Cooperative yield to keep RTOS scheduler, Wi-Fi, HTTP server, and WDT healthy.
  // While display-asleep (with Wi-Fi off), yield longer to reduce active CPU power.
  if (tickFx.asleep && !gWifi.isActive()) {
    delay(20);
  } else {
    delay(2);
  }
}
