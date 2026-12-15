#include "vluu/settings_store.h"

#include <Arduino.h>
#include <Preferences.h>
#include <string.h>

#include "vluu/validation.h"

namespace vluu {
namespace {

constexpr const char* kNvsNamespace = "vluu_cfg";
constexpr const char* kKeyBrightness = "bright";
constexpr const char* kKeySleepSec = "sleep_s";
constexpr const char* kKeySlideOn = "slide_on";
constexpr const char* kKeySlideSec = "slide_s";
constexpr const char* kKeyActiveId = "active_id";
constexpr const char* kKeyMediaSeq = "media_seq";
constexpr const char* kKeyApPass = "ap_pass";

} // namespace

bool SettingsStore::begin() {
  Preferences prefs;
  ready_ = prefs.begin(kNvsNamespace, false);
  if (ready_) {
    prefs.end();
  }
  return ready_;
}

DeviceSettings SettingsStore::loadSettings(size_t libraryCount) {
  DeviceSettings raw = {};
  if (!ready_) {
    return sanitizePersistedSettings(raw, libraryCount);
  }
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, true)) {
    return sanitizePersistedSettings(raw, libraryCount);
  }
  raw.brightness = prefs.getInt(kKeyBrightness, VLUU_DEFAULT_BRIGHTNESS);
  raw.sleepTimeoutSec = prefs.getInt(kKeySleepSec, VLUU_DEFAULT_SLEEP_TIMEOUT_SEC);
  raw.slideshowEnabled = prefs.getBool(kKeySlideOn, VLUU_DEFAULT_SLIDESHOW_ENABLED);
  raw.slideshowIntervalSec = prefs.getInt(kKeySlideSec, VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC);
  prefs.end();
  return sanitizePersistedSettings(raw, libraryCount);
}

bool SettingsStore::saveSettings(const DeviceSettings& settings) {
  if (!ready_) return false;
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, false)) return false;
  bool ok = true;
  ok &= prefs.putInt(kKeyBrightness, settings.brightness) > 0;
  ok &= prefs.putInt(kKeySleepSec, settings.sleepTimeoutSec) > 0;
  ok &= prefs.putBool(kKeySlideOn, settings.slideshowEnabled) > 0;
  ok &= prefs.putInt(kKeySlideSec, settings.slideshowIntervalSec) > 0;
  prefs.end();
  return ok;
}

bool SettingsStore::loadActiveId(char* out, size_t outSize) {
  if (!out || outSize == 0) return false;
  out[0] = '\0';
  if (!ready_) return false;
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, true)) return false;
  String saved = prefs.getString(kKeyActiveId, "");
  prefs.end();
  if (saved.length() == 0 || !isValidMediaId(saved.c_str())) {
    return false;
  }
  strncpy(out, saved.c_str(), outSize - 1);
  out[outSize - 1] = '\0';
  return true;
}

bool SettingsStore::saveActiveId(const char* id) {
  if (!ready_) return false;
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, false)) return false;
  bool ok = false;
  if (!id || id[0] == '\0') {
    prefs.remove(kKeyActiveId);
    ok = true;
  } else {
    ok = prefs.putString(kKeyActiveId, id) > 0;
  }
  prefs.end();
  return ok;
}

uint32_t SettingsStore::nextMediaSequence() {
  static uint32_t fallbackSeq = 1;
  if (!ready_) return fallbackSeq++;
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, false)) return fallbackSeq++;
  uint32_t next = prefs.getUInt(kKeyMediaSeq, 0) + 1U;
  prefs.putUInt(kKeyMediaSeq, next);
  prefs.end();
  return next;
}

void SettingsStore::loadApPassword(char* out, size_t outSize) {
  if (!out || outSize == 0) return;
  strncpy(out, VLUU_AP_DEFAULT_PASSWORD, outSize - 1);
  out[outSize - 1] = '\0';
  if (!ready_) return;

  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, true)) return;
  String saved = prefs.getString(kKeyApPass, "");
  prefs.end();
  if (saved.length() > 0 && isValidApPassword(saved.c_str())) {
    strncpy(out, saved.c_str(), outSize - 1);
    out[outSize - 1] = '\0';
  }
}

bool SettingsStore::saveApPassword(const char* password) {
  if (!ready_ || !isValidApPassword(password)) return false;
  Preferences prefs;
  if (!prefs.begin(kNvsNamespace, false)) return false;
  bool ok = prefs.putString(kKeyApPass, password) > 0;
  prefs.end();
  return ok;
}

bool SettingsStore::factoryResetSettings() {
  if (!ready_) return false;
  DeviceSettings defaults = {};
  bool ok = saveSettings(defaults);
  ok &= saveActiveId(nullptr);
  return ok;
}

} // namespace vluu
