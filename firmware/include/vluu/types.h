#pragma once

#include <stddef.h>
#include <stdint.h>

#include "board_config.h"

namespace vluu {

enum class MediaKind : uint8_t {
  Unknown = 0,
  Jpeg = 1,
  Png = 2,
  Gif = 3,
};

inline const char* mediaKindToString(MediaKind kind) {
  switch (kind) {
    case MediaKind::Jpeg: return "jpeg";
    case MediaKind::Png: return "png";
    case MediaKind::Gif: return "gif";
    default: return "unknown";
  }
}

inline const char* mediaKindToMime(MediaKind kind) {
  switch (kind) {
    case MediaKind::Jpeg: return "image/jpeg";
    case MediaKind::Png: return "image/png";
    case MediaKind::Gif: return "image/gif";
    default: return "application/octet-stream";
  }
}

inline const char* mediaKindToExt(MediaKind kind) {
  switch (kind) {
    case MediaKind::Jpeg: return "jpg";
    case MediaKind::Png: return "png";
    case MediaKind::Gif: return "gif";
    default: return "bin";
  }
}

struct GifMeta {
  uint32_t frameCount = 0;
  uint32_t durationMs = 0;
  // -1 means no NETSCAPE/ANIMEXTS loop extension (null in JSON); 0 means infinite; >0 finite repeats.
  int32_t loopCount = -1;
};

struct MediaRecord {
  char id[VLUU_MAX_ID_LENGTH + 1] = {};
  char name[VLUU_MAX_NAME_LENGTH + 1] = {};
  char fileName[VLUU_MAX_FILENAME_LENGTH + 1] = {};
  MediaKind kind = MediaKind::Unknown;
  uint32_t size = 0;
  uint16_t width = 0;
  uint16_t height = 0;
  uint64_t createdAt = 0;
  uint64_t updatedAt = 0;
  bool hasGif = false;
  GifMeta gif = {};
};

struct DeviceSettings {
  int32_t brightness = VLUU_DEFAULT_BRIGHTNESS;
  int32_t sleepTimeoutSec = VLUU_DEFAULT_SLEEP_TIMEOUT_SEC;
  bool slideshowEnabled = VLUU_DEFAULT_SLIDESHOW_ENABLED;
  int32_t slideshowIntervalSec = VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC;
};

struct SettingsPatch {
  bool hasBrightness = false;
  int32_t brightness = 0;
  bool hasSleepTimeoutSec = false;
  int32_t sleepTimeoutSec = 0;
  bool hasSlideshowEnabled = false;
  bool slideshowEnabled = false;
  bool hasSlideshowIntervalSec = false;
  int32_t slideshowIntervalSec = 0;
};

struct HardwareCapabilities {
  bool gpioMapVerified = (VLUU_GPIO_MAP_VERIFIED != 0);
  bool backlightPwmVerified = (VLUU_BACKLIGHT_PWM_VERIFIED != 0);
  bool batteryMonitorVerified = (VLUU_BATTERY_MONITOR_VERIFIED != 0);
  bool chargerVerified = (VLUU_CHARGER_VERIFIED != 0);
  bool psramAvailable = false;
  uint32_t psramBytes = 0;
  uint32_t flashBytes = 0;
  bool displayInitialized = false;
  bool storageMounted = false;
  bool wifiOnDemand = true;
  bool factoryResetSupported = true;
};

struct StorageStats {
  uint32_t totalBytes = VLUU_MEDIA_BUDGET_BYTES; // Effective media budget
  uint32_t usedBytes = 0;                        // Sum of stored media sizes
  uint32_t maxItems = VLUU_MAX_MEDIA_ITEMS;
  uint32_t fsTotalBytes = 0;                     // Actual LittleFS partition size
  uint32_t fsUsedBytes = 0;                      // Actual LittleFS used bytes
  uint32_t webAssetsBytes = 0;                   // Embedded Studio assets in /www
};

struct PlaybackStatus {
  bool asleep = false;
  bool paused = false;
  bool slideshowActive = false;
  uint32_t currentGifFrame = 0;
  uint32_t currentGifLoop = 0;
  bool gifFinished = false;
};

enum class ApiErrorCode : uint8_t {
  Ok = 0,
  BadRequest,
  InvalidMedia,
  InvalidName,
  InvalidOrder,
  InvalidSettings,
  Forbidden,
  NotFound,
  MethodNotAllowed,
  LibraryFull,
  QuotaExceeded,
  Busy,
  PayloadTooLarge,
  UnsupportedMediaType,
  StorageError,
  Unavailable,
};

struct ApiError {
  ApiErrorCode code = ApiErrorCode::Ok;
  uint16_t httpStatus = 200;
  const char* wireCode = "";
  const char* message = "";

  bool ok() const { return code == ApiErrorCode::Ok; }
};

inline ApiError makeApiError(ApiErrorCode code, const char* message) {
  switch (code) {
    case ApiErrorCode::Ok:
      return {code, 200, "", ""};
    case ApiErrorCode::BadRequest:
      return {code, 400, "bad_request", message};
    case ApiErrorCode::InvalidMedia:
      return {code, 400, "invalid_media", message};
    case ApiErrorCode::InvalidName:
      return {code, 400, "invalid_name", message};
    case ApiErrorCode::InvalidOrder:
      return {code, 400, "invalid_order", message};
    case ApiErrorCode::InvalidSettings:
      return {code, 400, "invalid_settings", message};
    case ApiErrorCode::Forbidden:
      return {code, 403, "forbidden", message};
    case ApiErrorCode::NotFound:
      return {code, 404, "not_found", message};
    case ApiErrorCode::MethodNotAllowed:
      return {code, 405, "method_not_allowed", message};
    case ApiErrorCode::LibraryFull:
      return {code, 409, "library_full", message};
    case ApiErrorCode::QuotaExceeded:
      return {code, 409, "quota_exceeded", message};
    case ApiErrorCode::Busy:
      return {code, 409, "busy", message};
    case ApiErrorCode::PayloadTooLarge:
      return {code, 413, "payload_too_large", message};
    case ApiErrorCode::UnsupportedMediaType:
      return {code, 415, "unsupported_media_type", message};
    case ApiErrorCode::StorageError:
      return {code, 500, "storage_error", message};
    case ApiErrorCode::Unavailable:
      return {code, 503, "unavailable", message};
  }
  return {ApiErrorCode::BadRequest, 400, "bad_request", message};
}

} // namespace vluu
