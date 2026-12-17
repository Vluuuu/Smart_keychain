#include "vluu/http_server.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <esp_http_server.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include <stdio.h>
#include <string.h>

#include "board_config.h"
#include "vluu/api_security.h"
#include "vluu/display_driver.h"
#include "vluu/media_decoder.h"
#include "vluu/playback_fsm.h"
#include "vluu/settings_store.h"
#include "vluu/storage_manager.h"
#include "vluu/validation.h"
#include "vluu/wifi_ap_manager.h"

namespace vluu {

void AppRuntime::lock() const {
  if (stateMutex) {
    xSemaphoreTakeRecursive(static_cast<SemaphoreHandle_t>(stateMutex), portMAX_DELAY);
  }
}

void AppRuntime::unlock() const {
  if (stateMutex) {
    xSemaphoreGiveRecursive(static_cast<SemaphoreHandle_t>(stateMutex));
  }
}

namespace {

constexpr size_t kStreamBufSize = 4096U;

AppRuntime* getRuntime(httpd_req_t* req) {
  return static_cast<AppRuntime*>(req->user_ctx);
}

const char* httpStatusText(uint16_t status) {
  switch (status) {
    case 200: return "200 OK";
    case 201: return "201 Created";
    case 204: return "204 No Content";
    case 400: return "400 Bad Request";
    case 403: return "403 Forbidden";
    case 404: return "404 Not Found";
    case 405: return "405 Method Not Allowed";
    case 409: return "409 Conflict";
    case 413: return "413 Payload Too Large";
    case 415: return "415 Unsupported Media Type";
    case 500: return "500 Internal Server Error";
    case 503: return "503 Service Unavailable";
    default:  return "400 Bad Request";
  }
}

esp_err_t sendJsonString(httpd_req_t* req, uint16_t status, const String& body, const char* location = nullptr) {
  httpd_resp_set_status(req, httpStatusText(status));
  httpd_resp_set_type(req, "application/json; charset=utf-8");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  if (location && location[0] != '\0') {
    httpd_resp_set_hdr(req, "Location", location);
  }
  return httpd_resp_send(req, body.c_str(), static_cast<ssize_t>(body.length()));
}

esp_err_t sendJsonDoc(httpd_req_t* req, uint16_t status, const JsonDocument& doc, const char* location = nullptr) {
  String out;
  serializeJson(doc, out);
  return sendJsonString(req, status, out, location);
}

esp_err_t sendApiError(httpd_req_t* req, const ApiError& err) {
  JsonDocument doc;
  JsonObject e = doc["error"].to<JsonObject>();
  e["code"] = err.wireCode;
  e["message"] = err.message;
  return sendJsonDoc(req, err.httpStatus, doc);
}

void readHeaderOrEmpty(httpd_req_t* req, const char* name, char* buf, size_t bufSize) {
  buf[0] = '\0';
  size_t len = httpd_req_get_hdr_value_len(req, name);
  if (len == 0 || len >= bufSize) return;
  httpd_req_get_hdr_value_str(req, name, buf, bufSize);
}

bool checkSecurityAndTouch(httpd_req_t* req, bool mutating) {
  AppRuntime* rt = getRuntime(req);
  if (rt && rt->wifi) {
    rt->wifi->touchActivity(millis());
  }

  char host[64];
  char origin[96];
  char secFetchSite[32];
  readHeaderOrEmpty(req, "Host", host, sizeof(host));
  readHeaderOrEmpty(req, "Origin", origin, sizeof(origin));
  readHeaderOrEmpty(req, "Sec-Fetch-Site", secFetchSite, sizeof(secFetchSite));

  ApiError secErr = validateApiRequestOrigin(mutating, host, origin, secFetchSite, VLUU_AP_HOST_NAME);
  if (!secErr.ok()) {
    sendApiError(req, secErr);
    return false;
  }
  return true;
}

ApiError readBoundedJsonBody(httpd_req_t* req, JsonDocument* docOut) {
  if (req->content_len == 0) {
    return makeApiError(ApiErrorCode::BadRequest, "Request body is empty.");
  }
  if (req->content_len > VLUU_MAX_JSON_BODY_BYTES) {
    return makeApiError(ApiErrorCode::PayloadTooLarge, "JSON body exceeds 4 KiB limit.");
  }

  char buf[VLUU_MAX_JSON_BODY_BYTES + 1];
  size_t remaining = req->content_len;
  size_t offset = 0;
  while (remaining > 0) {
    int n = httpd_req_recv(req, buf + offset, remaining);
    if (n <= 0) {
      if (n == HTTPD_SOCK_ERR_TIMEOUT) continue;
      return makeApiError(ApiErrorCode::BadRequest, "Failed to read request body.");
    }
    offset += static_cast<size_t>(n);
    remaining -= static_cast<size_t>(n);
  }
  buf[offset] = '\0';

  DeserializationError err = deserializeJson(*docOut, buf, offset);
  if (err) {
    return makeApiError(ApiErrorCode::BadRequest, "Malformed JSON body.");
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

void writeMediaObject(JsonObject obj, const MediaRecord& rec) {
  obj["id"] = rec.id;
  obj["name"] = rec.name;
  obj["fileName"] = rec.fileName;
  obj["kind"] = mediaKindToString(rec.kind);
  obj["mimeType"] = mediaKindToMime(rec.kind);
  obj["size"] = rec.size;
  obj["width"] = rec.width;
  obj["height"] = rec.height;
  obj["createdAt"] = rec.createdAt;
  obj["updatedAt"] = rec.updatedAt;
  if (rec.hasGif) {
    JsonObject g = obj["gif"].to<JsonObject>();
    g["frameCount"] = rec.gif.frameCount;
    g["durationMs"] = rec.gif.durationMs;
    if (rec.gif.loopCount < 0) g["loopCount"] = nullptr;
    else g["loopCount"] = rec.gif.loopCount;
  }
}

void writeSettingsObject(JsonObject obj, const DeviceSettings& s) {
  obj["brightness"] = s.brightness;
  obj["sleepTimeoutSec"] = s.sleepTimeoutSec;
  obj["slideshowEnabled"] = s.slideshowEnabled;
  obj["slideshowIntervalSec"] = s.slideshowIntervalSec;
}

void writePlaybackObject(JsonObject obj, const PlaybackStatus& p) {
  obj["asleep"] = p.asleep;
  obj["paused"] = p.paused;
  obj["slideshowActive"] = p.slideshowActive;
  obj["currentGifFrame"] = p.currentGifFrame;
  obj["currentGifLoop"] = p.currentGifLoop;
  obj["gifFinished"] = p.gifFinished;
}

void writeStorageObject(JsonObject obj, const StorageStats& st) {
  obj["totalBytes"] = st.totalBytes;
  obj["usedBytes"] = st.usedBytes;
  obj["maxItems"] = st.maxItems;
  obj["fsTotalBytes"] = st.fsTotalBytes;
  obj["fsUsedBytes"] = st.fsUsedBytes;
  obj["webAssetsBytes"] = st.webAssetsBytes;
}

ApiError streamBodyToTempFile(httpd_req_t* req, const char* tempPath) {
  File tmp = LittleFS.open(tempPath, "w");
  if (!tmp) {
    return makeApiError(ApiErrorCode::StorageError, "Could not create temporary upload file.");
  }

  uint8_t* chunk = static_cast<uint8_t*>(malloc(kStreamBufSize));
  if (!chunk) {
    tmp.close();
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::Unavailable, "Insufficient memory for upload stream.");
  }

  size_t remaining = req->content_len;
  size_t writtenTotal = 0;
  bool failed = false;

  while (remaining > 0) {
    size_t toRead = remaining < kStreamBufSize ? remaining : kStreamBufSize;
    int n = httpd_req_recv(req, reinterpret_cast<char*>(chunk), toRead);
    if (n <= 0) {
      if (n == HTTPD_SOCK_ERR_TIMEOUT) continue;
      failed = true;
      break;
    }
    size_t w = tmp.write(chunk, static_cast<size_t>(n));
    if (w != static_cast<size_t>(n)) {
      failed = true;
      break;
    }
    writtenTotal += w;
    remaining -= static_cast<size_t>(n);
    taskYIELD();
  }

#if VLUU_HEADLESS_TEST
  Serial.printf("[headless-http] upload-stream bytes=%lu failed=%d liveHeap=%lu minHeap=%lu livePsram=%lu\n",
                static_cast<unsigned long>(writtenTotal),
                failed ? 1 : 0,
                static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMinFreeHeap()),
                static_cast<unsigned long>(ESP.getFreePsram()));
#endif
  free(chunk);
  tmp.flush();
  tmp.close();

  if (failed || writtenTotal != req->content_len) {
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::StorageError, "Upload stream interrupted or write failed.");
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

// ----------------------------------------------------------------------------
// API handlers
// ----------------------------------------------------------------------------

esp_err_t handleHealth(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);

  JsonDocument doc;
  doc["ok"] = true;
  doc["uptimeMs"] = static_cast<uint64_t>(millis() - rt->bootMillis);
  doc["wifiActive"] = rt->wifi ? rt->wifi->isActive() : false;
  doc["storageMounted"] = rt->storage ? rt->storage->isMounted() : false;
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleState(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  ScopedRuntimeLock guard(rt);

  JsonDocument doc;
  JsonObject dev = doc["device"].to<JsonObject>();
  dev["id"] = rt->wifi ? rt->wifi->deviceId() : "VLUU-0000";
  dev["ssid"] = rt->wifi ? rt->wifi->ssid() : "VLUU-0000";
  dev["firmwareVersion"] = VLUU_FIRMWARE_VERSION;
  dev["apiVersion"] = VLUU_API_VERSION;

  JsonObject disp = dev["display"].to<JsonObject>();
  disp["width"] = VLUU_DISPLAY_WIDTH;
  disp["height"] = VLUU_DISPLAY_HEIGHT;

  StorageStats st = rt->storage ? rt->storage->stats() : StorageStats{};
  writeStorageObject(dev["storage"].to<JsonObject>(), st);

  // Explicit hardware capabilities; never report invented battery/charging data.
  JsonObject caps = dev["capabilities"].to<JsonObject>();
  caps["gpioMapVerified"] = rt->caps.gpioMapVerified;
  caps["backlightPwmVerified"] = rt->caps.backlightPwmVerified;
  caps["batteryMonitorVerified"] = rt->caps.batteryMonitorVerified;
  caps["chargerVerified"] = rt->caps.chargerVerified;
  caps["psramAvailable"] = rt->caps.psramAvailable;
  caps["psramBytes"] = rt->caps.psramBytes;
  caps["flashBytes"] = rt->caps.flashBytes;
  caps["displayInitialized"] = rt->caps.displayInitialized;
  caps["storageMounted"] = rt->caps.storageMounted;
  caps["wifiOnDemand"] = rt->caps.wifiOnDemand;
  caps["factoryResetSupported"] = rt->caps.factoryResetSupported;

  writeSettingsObject(doc["settings"].to<JsonObject>(), rt->settings);

  const char* activeId = rt->storage ? rt->storage->index().activeId() : nullptr;
  if (activeId) doc["activeId"] = activeId;
  else doc["activeId"] = nullptr;

  JsonArray items = doc["items"].to<JsonArray>();
  if (rt->storage) {
    const MediaIndex& idx = rt->storage->index();
    for (size_t i = 0; i < idx.count(); ++i) {
      const MediaRecord* rec = idx.itemAt(i);
      if (rec) writeMediaObject(items.add<JsonObject>(), *rec);
    }
  }

  PlaybackStatus pb = rt->playback ? rt->playback->status() : PlaybackStatus{};
  writePlaybackObject(doc["playback"].to<JsonObject>(), pb);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleStorageGet(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  ScopedRuntimeLock guard(rt);

  JsonDocument doc;
  StorageStats st = rt->storage ? rt->storage->stats() : StorageStats{};
  writeStorageObject(doc.to<JsonObject>(), st);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleMediaListGet(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  ScopedRuntimeLock guard(rt);

  JsonDocument doc;
  const char* activeId = rt->storage ? rt->storage->index().activeId() : nullptr;
  if (activeId) doc["activeId"] = activeId;
  else doc["activeId"] = nullptr;

  JsonArray items = doc["items"].to<JsonArray>();
  if (rt->storage) {
    const MediaIndex& idx = rt->storage->index();
    for (size_t i = 0; i < idx.count(); ++i) {
      const MediaRecord* rec = idx.itemAt(i);
      if (rec) writeMediaObject(items.add<JsonObject>(), *rec);
    }
  }
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleMediaUploadPost(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  if (!rt->storage || !rt->storage->isMounted()) {
    return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
  }

  char ctHeader[64];
  readHeaderOrEmpty(req, "Content-Type", ctHeader, sizeof(ctHeader));
  MediaKind expectedKind = mimeToMediaKind(ctHeader);
  if (expectedKind == MediaKind::Unknown) {
    return sendApiError(req, makeApiError(ApiErrorCode::UnsupportedMediaType, "Use image/jpeg, image/png, or image/gif."));
  }
  if (req->content_len == 0) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidMedia, "Media body is empty."));
  }
  if (req->content_len > VLUU_MAX_FILE_BYTES) {
    return sendApiError(req, makeApiError(ApiErrorCode::PayloadTooLarge, "Media file exceeds 512 KiB limit."));
  }

  char tempPath[64];
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage->tryLockWrite()) {
      return sendApiError(req, makeApiError(ApiErrorCode::Busy, "Another content write is in progress."));
    }
    ApiError preCheck = rt->storage->index().checkAddQuota(static_cast<uint32_t>(req->content_len));
    if (!preCheck.ok()) {
      rt->storage->unlockWrite();
      return sendApiError(req, preCheck);
    }
    rt->storage->nextTempPath(tempPath, sizeof(tempPath));
  }

  // Stream upload body to LittleFS outside the state lock so playback/health stay responsive.
  ApiError streamErr = streamBodyToTempFile(req, tempPath);
  if (!streamErr.ok()) {
    ScopedRuntimeLock guard(rt);
    rt->storage->unlockWrite();
    return sendApiError(req, streamErr);
  }

  char queryBuf[256] = {};
  httpd_req_get_url_query_str(req, queryBuf, sizeof(queryBuf));
  char rawName[VLUU_MAX_NAME_LENGTH * 2 + 1] = {};
  char rawFileName[VLUU_MAX_FILENAME_LENGTH + 1] = {};
  extractQueryParam(queryBuf, "name", rawName, sizeof(rawName));
  extractQueryParam(queryBuf, "filename", rawFileName, sizeof(rawFileName));

  MediaRecord created = {};
  ApiError commitErr = makeApiError(ApiErrorCode::Ok, "");
  {
    ScopedRuntimeLock guard(rt);
    bool wasEmpty = (rt->storage->index().count() == 0);
    commitErr = rt->storage->commitUploadedMedia(
        tempPath,
        expectedKind,
        rawName[0] != '\0' ? rawName : nullptr,
        rawFileName[0] != '\0' ? rawFileName : nullptr,
        static_cast<uint64_t>(millis()),
        *rt->settingsStore,
        &created);
    rt->storage->unlockWrite();
    if (commitErr.ok()) {
      if (rt->playback) rt->playback->onLibraryChanged(millis(), rt->storage->index().count());
      if (wasEmpty) rt->mediaReloadPending = true;
    }
  }

  if (!commitErr.ok()) {
    return sendApiError(req, commitErr);
  }

  JsonDocument doc;
  writeMediaObject(doc.to<JsonObject>(), created);
  char location[96];
  snprintf(location, sizeof(location), "/api/v1/media/%s/content", created.id);
  return sendJsonDoc(req, 201, doc, location);
}

esp_err_t handleMediaWildcardGet(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);

  char id[VLUU_MAX_ID_LENGTH + 1] = {};
  bool isContent = false;
  if (!extractMediaIdFromPath(req->uri, id, sizeof(id), &isContent) || !isContent) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown media endpoint."));
  }

  char filePath[96] = {};
  MediaKind kind = MediaKind::Unknown;
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    const MediaRecord* rec = rt->storage->index().findById(id);
    if (!rec) {
      return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Media item not found."));
    }
    kind = rec->kind;
    StorageManager::mediaFilePath(rec->id, rec->kind, filePath, sizeof(filePath));
  }

  File f = LittleFS.open(filePath, "r");
  if (!f) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Media file missing on storage."));
  }

  uint8_t* buf = static_cast<uint8_t*>(malloc(kStreamBufSize));
  if (!buf) {
    f.close();
    return sendApiError(req, makeApiError(ApiErrorCode::Unavailable, "Out of memory streaming media."));
  }

  httpd_resp_set_type(req, mediaKindToMime(kind));
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");

  esp_err_t err = ESP_OK;
  while (f.available()) {
    size_t n = f.read(buf, kStreamBufSize);
    if (n == 0) break;
    err = httpd_resp_send_chunk(req, reinterpret_cast<const char*>(buf), static_cast<ssize_t>(n));
    if (err != ESP_OK) break;
    taskYIELD();
  }
  free(buf);
  f.close();

  if (err == ESP_OK) {
    return httpd_resp_send_chunk(req, nullptr, 0);
  }
  return err;
}

esp_err_t handleMediaOrderPut(httpd_req_t* req) {
  AppRuntime* rt = getRuntime(req);
  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);

  if (!body["ids"].is<JsonArray>()) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidOrder, "ids array is required."));
  }
  JsonArray idsArr = body["ids"].as<JsonArray>();
  if (idsArr.size() > VLUU_MAX_MEDIA_ITEMS) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidOrder, "Too many media IDs."));
  }

  const char* idPtrs[VLUU_MAX_MEDIA_ITEMS] = {};
  size_t count = 0;
  for (JsonVariant v : idsArr) {
    if (!v.is<const char*>()) {
      return sendApiError(req, makeApiError(ApiErrorCode::InvalidOrder, "All IDs must be strings."));
    }
    idPtrs[count++] = v.as<const char*>();
  }

  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    ApiError err = rt->storage->reorderMedia(idPtrs, count);
    if (!err.ok()) return sendApiError(req, err);
  }

  JsonDocument resp;
  JsonArray outIds = resp["ids"].to<JsonArray>();
  for (size_t i = 0; i < count; ++i) outIds.add(idPtrs[i]);
  return sendJsonDoc(req, 200, resp);
}

esp_err_t handleMediaWildcardPut(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;

  // Dispatch exact `/api/v1/media/order` vs `/api/v1/media/{id}/content`.
  const char* q = strchr(req->uri, '?');
  size_t pathLen = q ? static_cast<size_t>(q - req->uri) : strlen(req->uri);
  if (pathLen == strlen("/api/v1/media/order") &&
      memcmp(req->uri, "/api/v1/media/order", pathLen) == 0) {
    return handleMediaOrderPut(req);
  }

  char id[VLUU_MAX_ID_LENGTH + 1] = {};
  bool isContent = false;
  if (!extractMediaIdFromPath(req->uri, id, sizeof(id), &isContent) || !isContent) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown media PUT route."));
  }

  AppRuntime* rt = getRuntime(req);
  if (!rt->storage || !rt->storage->isMounted()) {
    return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
  }

  char ctHeader[64];
  readHeaderOrEmpty(req, "Content-Type", ctHeader, sizeof(ctHeader));
  MediaKind expectedKind = mimeToMediaKind(ctHeader);
  if (expectedKind == MediaKind::Unknown) {
    return sendApiError(req, makeApiError(ApiErrorCode::UnsupportedMediaType, "Use image/jpeg, image/png, or image/gif."));
  }
  if (req->content_len == 0) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidMedia, "Media body is empty."));
  }
  if (req->content_len > VLUU_MAX_FILE_BYTES) {
    return sendApiError(req, makeApiError(ApiErrorCode::PayloadTooLarge, "Media file exceeds 512 KiB limit."));
  }

  char tempPath[64];
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage->tryLockWrite()) {
      return sendApiError(req, makeApiError(ApiErrorCode::Busy, "Another content write is in progress."));
    }
    ApiError preCheck = rt->storage->index().checkReplaceQuota(id, static_cast<uint32_t>(req->content_len));
    if (!preCheck.ok()) {
      rt->storage->unlockWrite();
      return sendApiError(req, preCheck);
    }
    rt->storage->nextTempPath(tempPath, sizeof(tempPath));
  }

  ApiError streamErr = streamBodyToTempFile(req, tempPath);
  if (!streamErr.ok()) {
    ScopedRuntimeLock guard(rt);
    rt->storage->unlockWrite();
    return sendApiError(req, streamErr);
  }

  char queryBuf[160] = {};
  httpd_req_get_url_query_str(req, queryBuf, sizeof(queryBuf));
  char optName[VLUU_MAX_NAME_LENGTH * 2 + 1] = {};
  extractQueryParam(queryBuf, "name", optName, sizeof(optName));

  MediaRecord updated = {};
  ApiError commitErr = makeApiError(ApiErrorCode::Ok, "");
  {
    ScopedRuntimeLock guard(rt);
    const char* curActive = rt->storage->index().activeId();
    bool replacingActive = (curActive != nullptr && strcmp(curActive, id) == 0);
    if (replacingActive && rt->decoder) {
      rt->decoder->closeActive();
    }
    commitErr = rt->storage->commitReplacedMedia(
        id,
        tempPath,
        expectedKind,
        optName[0] != '\0' ? optName : nullptr,
        static_cast<uint64_t>(millis()),
        *rt->settingsStore,
        &updated);
    rt->storage->unlockWrite();
    if (commitErr.ok() && replacingActive) {
      rt->mediaReloadPending = true;
    }
  }

  if (!commitErr.ok()) {
    return sendApiError(req, commitErr);
  }

  JsonDocument doc;
  writeMediaObject(doc.to<JsonObject>(), updated);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleMediaWildcardPatch(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  char id[VLUU_MAX_ID_LENGTH + 1] = {};
  bool isContent = false;
  if (!extractMediaIdFromPath(req->uri, id, sizeof(id), &isContent) || isContent) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown media PATCH route."));
  }

  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);
  if (!body["name"].is<const char*>()) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidName, "name string is required."));
  }

  AppRuntime* rt = getRuntime(req);
  MediaRecord updated = {};
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    ApiError err = rt->storage->renameMedia(id, body["name"].as<const char*>(), static_cast<uint64_t>(millis()), &updated);
    if (!err.ok()) return sendApiError(req, err);
  }

  JsonDocument doc;
  writeMediaObject(doc.to<JsonObject>(), updated);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleMediaWildcardDelete(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  char id[VLUU_MAX_ID_LENGTH + 1] = {};
  bool isContent = false;
  if (!extractMediaIdFromPath(req->uri, id, sizeof(id), &isContent) || isContent) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown media DELETE route."));
  }

  AppRuntime* rt = getRuntime(req);
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    const char* curActive = rt->storage->index().activeId();
    if (curActive && strcmp(curActive, id) == 0 && rt->decoder) {
      rt->decoder->closeActive();
    }
    bool activeChanged = false;
    ApiError err = rt->storage->deleteMedia(id, *rt->settingsStore, &activeChanged);
    if (!err.ok()) return sendApiError(req, err);

    size_t count = rt->storage->index().count();
    if (count < 2 && rt->settings.slideshowEnabled) {
      rt->settings.slideshowEnabled = false;
      rt->settingsStore->saveSettings(rt->settings);
    }
    if (rt->playback) rt->playback->onLibraryChanged(millis(), count);
    if (activeChanged) rt->mediaReloadPending = true;
  }

  httpd_resp_set_status(req, "204 No Content");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, nullptr, 0);
}

esp_err_t handleActivePut(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);
  if (!body.is<JsonObject>() || !body.as<JsonObject>()["mediaId"].is<JsonVariant>()) {
    return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "mediaId field is required."));
  }

  JsonVariant mediaIdVar = body["mediaId"];
  const char* id = nullptr;
  if (!mediaIdVar.isNull()) {
    if (!mediaIdVar.is<const char*>()) {
      return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "mediaId must be string or null."));
    }
    id = mediaIdVar.as<const char*>();
  }

  AppRuntime* rt = getRuntime(req);
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    ApiError err = rt->storage->setActiveMedia(id, *rt->settingsStore);
    if (!err.ok()) return sendApiError(req, err);
    rt->mediaReloadPending = true;
    if (rt->playback) rt->playback->registerUserActivity(millis());
  }

  JsonDocument resp;
  if (id) resp["activeId"] = id;
  else resp["activeId"] = nullptr;
  return sendJsonDoc(req, 200, resp);
}

esp_err_t handleSettingsGet(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  ScopedRuntimeLock guard(rt);
  JsonDocument doc;
  writeSettingsObject(doc.to<JsonObject>(), rt->settings);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handleSettingsPatch(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);
  if (!body.is<JsonObject>()) {
    return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "Settings patch must be a JSON object."));
  }

  SettingsPatch patch = {};
  for (JsonPair kv : body.as<JsonObject>()) {
    const char* key = kv.key().c_str();
    JsonVariant val = kv.value();
    if (strcmp(key, "brightness") == 0) {
      if (!val.is<int32_t>() || val.is<bool>()) {
        return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "brightness must be an integer."));
      }
      patch.hasBrightness = true;
      patch.brightness = val.as<int32_t>();
    } else if (strcmp(key, "sleepTimeoutSec") == 0) {
      if (!val.is<int32_t>() || val.is<bool>()) {
        return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "sleepTimeoutSec must be an integer."));
      }
      patch.hasSleepTimeoutSec = true;
      patch.sleepTimeoutSec = val.as<int32_t>();
    } else if (strcmp(key, "slideshowEnabled") == 0) {
      if (!val.is<bool>()) {
        return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "slideshowEnabled must be a boolean."));
      }
      patch.hasSlideshowEnabled = true;
      patch.slideshowEnabled = val.as<bool>();
    } else if (strcmp(key, "slideshowIntervalSec") == 0) {
      if (!val.is<int32_t>() || val.is<bool>()) {
        return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "slideshowIntervalSec must be an integer."));
      }
      patch.hasSlideshowIntervalSec = true;
      patch.slideshowIntervalSec = val.as<int32_t>();
    } else {
      return sendApiError(req, makeApiError(ApiErrorCode::InvalidSettings, "Unknown settings field."));
    }
  }

  AppRuntime* rt = getRuntime(req);
  DeviceSettings updated = {};
  {
    ScopedRuntimeLock guard(rt);
    size_t libCount = rt->storage ? rt->storage->index().count() : 0;
    ApiError err = applySettingsPatch(rt->settings, patch, libCount, &updated);
    if (!err.ok()) return sendApiError(req, err);
    if (!rt->settingsStore || !rt->settingsStore->saveSettings(updated)) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "Failed to persist settings to NVS."));
    }
    rt->settings = updated;
    if (rt->playback) rt->playback->onSettingsUpdated(millis(), updated, libCount, true);
    rt->settingsChangedPending = true;
  }

  JsonDocument resp;
  writeSettingsObject(resp.to<JsonObject>(), updated);
  return sendJsonDoc(req, 200, resp);
}

esp_err_t handlePlaybackGet(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, false)) return ESP_OK;
  AppRuntime* rt = getRuntime(req);
  ScopedRuntimeLock guard(rt);
  JsonDocument doc;
  PlaybackStatus pb = rt->playback ? rt->playback->status() : PlaybackStatus{};
  writePlaybackObject(doc.to<JsonObject>(), pb);
  return sendJsonDoc(req, 200, doc);
}

esp_err_t handlePlaybackPost(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);
  if (!body["action"].is<const char*>()) {
    return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "action string is required."));
  }
  const char* action = body["action"].as<const char*>();

  AppRuntime* rt = getRuntime(req);
  PlaybackStatus pb = {};
  const char* activeId = nullptr;
  {
    ScopedRuntimeLock guard(rt);
    uint32_t nowMs = millis();
    if (strcmp(action, "play") == 0) {
      if (rt->playback) rt->playback->setPaused(false, nowMs);
    } else if (strcmp(action, "pause") == 0) {
      if (rt->playback) rt->playback->setPaused(true, nowMs);
    } else if (strcmp(action, "toggle_pause") == 0) {
      if (rt->playback) rt->playback->setPaused(!rt->playback->status().paused, nowMs);
    } else if (strcmp(action, "wake") == 0) {
      if (rt->playback) {
        auto fx = rt->playback->setAsleep(false, nowMs);
        if (fx.sleepChanged) rt->sleepStateChangedPending = true;
      }
    } else if (strcmp(action, "sleep") == 0) {
      if (rt->playback) {
        auto fx = rt->playback->setAsleep(true, nowMs);
        if (fx.sleepChanged) rt->sleepStateChangedPending = true;
      }
    } else if (strcmp(action, "next") == 0 || strcmp(action, "prev") == 0) {
      if (rt->storage && rt->storage->index().count() > 1) {
        int8_t delta = (strcmp(action, "next") == 0) ? 1 : -1;
        int32_t cur = rt->storage->index().activeIndex();
        int32_t nextIdx = PlaybackFsm::stepIndex(cur, delta, rt->storage->index().count());
        const MediaRecord* rec = nextIdx >= 0 ? rt->storage->index().itemAt(static_cast<size_t>(nextIdx)) : nullptr;
        if (rec) {
          rt->storage->setActiveMedia(rec->id, *rt->settingsStore);
          rt->mediaReloadPending = true;
        }
      }
      if (rt->playback) rt->playback->registerUserActivity(nowMs);
    } else {
      return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "Unknown playback action."));
    }

    pb = rt->playback ? rt->playback->status() : PlaybackStatus{};
    activeId = rt->storage ? rt->storage->index().activeId() : nullptr;
  }

  JsonDocument resp;
  if (activeId) resp["activeId"] = activeId;
  else resp["activeId"] = nullptr;
  writePlaybackObject(resp["playback"].to<JsonObject>(), pb);
  return sendJsonDoc(req, 200, resp);
}

esp_err_t handleFactoryResetPost(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, true)) return ESP_OK;
  JsonDocument body;
  ApiError readErr = readBoundedJsonBody(req, &body);
  if (!readErr.ok()) return sendApiError(req, readErr);

  const char* confirm = body["confirm"] | "";
  if (strcmp(confirm, VLUU_FACTORY_RESET_TOKEN) != 0) {
    return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "Explicit factory reset confirmation token required."));
  }

  AppRuntime* rt = getRuntime(req);
  {
    ScopedRuntimeLock guard(rt);
    if (!rt->storage || !rt->storage->isMounted()) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted."));
    }
    if (rt->decoder) rt->decoder->closeActive();
    if (!rt->storage->wipeMediaLibrary(*rt->settingsStore)) {
      return sendApiError(req, makeApiError(ApiErrorCode::StorageError, "Factory reset failed to clear storage."));
    }
    rt->settings = {};
    if (rt->playback) {
      const uint32_t nowMs = millis();
      rt->playback->setPaused(false, nowMs);
      rt->playback->onSettingsUpdated(nowMs, rt->settings, 0, true);
      rt->playback->onLibraryChanged(nowMs, 0);
    }
    rt->settingsChangedPending = true;
    rt->mediaReloadPending = true;
  }

  JsonDocument resp;
  resp["ok"] = true;
  resp["reset"] = true;
  return sendJsonDoc(req, 200, resp);
}

esp_err_t handleApiNotFound(httpd_req_t* req) {
  if (!checkSecurityAndTouch(req, req->method != HTTP_GET)) return ESP_OK;
  return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown API route."));
}

// ----------------------------------------------------------------------------
// Embedded VLUU Studio static SPA handler (pre-compressed gzip from /www)
// ----------------------------------------------------------------------------

esp_err_t handleStaticGet(httpd_req_t* req) {
  AppRuntime* rt = getRuntime(req);
  if (rt && rt->wifi) rt->wifi->touchActivity(millis());

  // Strip query string from URI.
  char cleanPath[144];
  const char* q = strchr(req->uri, '?');
  size_t len = q ? static_cast<size_t>(q - req->uri) : strlen(req->uri);
  if (len == 0 || len >= sizeof(cleanPath)) {
    return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "URI path too long."));
  }
  memcpy(cleanPath, req->uri, len);
  cleanPath[len] = '\0';

  if (strncmp(cleanPath, "/api/", 5) == 0 || strcmp(cleanPath, "/api") == 0) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Unknown API route."));
  }
  if (!isSafeWebAssetPath(cleanPath)) {
    return sendApiError(req, makeApiError(ApiErrorCode::BadRequest, "Invalid asset path."));
  }
  if (!rt->storage || !rt->storage->isMounted()) {
    return sendApiError(req, makeApiError(ApiErrorCode::Unavailable, "Dashboard storage not mounted."));
  }

  const char* logicalPath = (strcmp(cleanPath, "/") == 0) ? "/index.html" : cleanPath;
  char fsPathGz[192];
  char fsPathRaw[192];
  snprintf(fsPathGz, sizeof(fsPathGz), "%s%s.gz", VLUU_PATH_WWW_DIR, logicalPath);
  snprintf(fsPathRaw, sizeof(fsPathRaw), "%s%s", VLUU_PATH_WWW_DIR, logicalPath);

  const char* chosenPath = nullptr;
  bool isGzip = false;
  if (LittleFS.exists(fsPathGz)) {
    chosenPath = fsPathGz;
    isGzip = true;
  } else if (LittleFS.exists(fsPathRaw)) {
    chosenPath = fsPathRaw;
    isGzip = false;
  } else if (strchr(logicalPath, '.') == nullptr) {
    // SPA fallback for extensionless routes.
    logicalPath = "/index.html";
    snprintf(fsPathGz, sizeof(fsPathGz), "%s/index.html.gz", VLUU_PATH_WWW_DIR);
    snprintf(fsPathRaw, sizeof(fsPathRaw), "%s/index.html", VLUU_PATH_WWW_DIR);
    if (LittleFS.exists(fsPathGz)) {
      chosenPath = fsPathGz;
      isGzip = true;
    } else if (LittleFS.exists(fsPathRaw)) {
      chosenPath = fsPathRaw;
      isGzip = false;
    }
  }

  if (!chosenPath) {
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Dashboard asset not found."));
  }

  File f = LittleFS.open(chosenPath, "r");
  if (!f || f.isDirectory()) {
    if (f) f.close();
    return sendApiError(req, makeApiError(ApiErrorCode::NotFound, "Dashboard asset unreadable."));
  }

  uint8_t* buf = static_cast<uint8_t*>(malloc(kStreamBufSize));
  if (!buf) {
    f.close();
    return sendApiError(req, makeApiError(ApiErrorCode::Unavailable, "Out of memory serving dashboard."));
  }

  httpd_resp_set_type(req, contentTypeForWebPath(logicalPath));
  if (isGzip) {
    httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
  }
  httpd_resp_set_hdr(
      req,
      "Cache-Control",
      isImmutableAssetPath(logicalPath) ? "public, max-age=31536000, immutable" : "no-cache");

  esp_err_t err = ESP_OK;
  while (f.available()) {
    size_t n = f.read(buf, kStreamBufSize);
    if (n == 0) break;
    err = httpd_resp_send_chunk(req, reinterpret_cast<const char*>(buf), static_cast<ssize_t>(n));
    if (err != ESP_OK) break;
    taskYIELD();
  }
  free(buf);
  f.close();

  if (err == ESP_OK) {
    return httpd_resp_send_chunk(req, nullptr, 0);
  }
  return err;
}

} // namespace

bool HttpServer::start(AppRuntime* runtime) {
  if (handle_) return true;
  if (!runtime) return false;
  runtime_ = runtime;

  httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
  cfg.server_port = VLUU_HTTP_PORT;
  cfg.uri_match_fn = httpd_uri_match_wildcard;
  cfg.max_uri_handlers = 24;
  cfg.max_open_sockets = 6;
  cfg.stack_size = 10240;
  cfg.lru_purge_enable = true;
  cfg.recv_wait_timeout = 15;
  cfg.send_wait_timeout = 15;

  httpd_handle_t server = nullptr;
  esp_err_t err = httpd_start(&server, &cfg);
  if (err != ESP_OK || !server) {
    Serial.printf("[http] ERROR: httpd_start failed (err=%d).\n", static_cast<int>(err));
    return false;
  }

  const httpd_uri_t routes[] = {
      {"/api/v1/health",        HTTP_GET,    handleHealth,              runtime_},
      {"/api/v1/state",         HTTP_GET,    handleState,               runtime_},
      {"/api/v1/storage",       HTTP_GET,    handleStorageGet,          runtime_},
      {"/api/v1/media",         HTTP_GET,    handleMediaListGet,        runtime_},
      {"/api/v1/media",         HTTP_POST,   handleMediaUploadPost,     runtime_},
      {"/api/v1/media/*",       HTTP_GET,    handleMediaWildcardGet,    runtime_},
      {"/api/v1/media/*",       HTTP_PUT,    handleMediaWildcardPut,    runtime_},
      {"/api/v1/media/*",       HTTP_PATCH,  handleMediaWildcardPatch,  runtime_},
      {"/api/v1/media/*",       HTTP_DELETE, handleMediaWildcardDelete, runtime_},
      {"/api/v1/active",        HTTP_PUT,    handleActivePut,           runtime_},
      {"/api/v1/settings",      HTTP_GET,    handleSettingsGet,         runtime_},
      {"/api/v1/settings",      HTTP_PATCH,  handleSettingsPatch,       runtime_},
      {"/api/v1/playback",      HTTP_GET,    handlePlaybackGet,         runtime_},
      {"/api/v1/playback",      HTTP_POST,   handlePlaybackPost,        runtime_},
      {"/api/v1/factory-reset", HTTP_POST,   handleFactoryResetPost,    runtime_},
      {"/api/*",                HTTP_GET,    handleApiNotFound,         runtime_},
      {"/api/*",                HTTP_POST,   handleApiNotFound,         runtime_},
      {"/api/*",                HTTP_PUT,    handleApiNotFound,         runtime_},
      {"/api/*",                HTTP_PATCH,  handleApiNotFound,         runtime_},
      {"/api/*",                HTTP_DELETE, handleApiNotFound,         runtime_},
      {"/*",                    HTTP_GET,    handleStaticGet,           runtime_},
  };

  for (const httpd_uri_t& route : routes) {
    esp_err_t regErr = httpd_register_uri_handler(server, &route);
    if (regErr != ESP_OK) {
      Serial.printf("[http] WARNING: failed to register %s (err=%d)\n", route.uri, static_cast<int>(regErr));
    }
  }

  handle_ = server;
  Serial.printf("[http] Server listening on port %u (REST /api/v1 + gzip Studio SPA)\n", VLUU_HTTP_PORT);
  return true;
}

void HttpServer::stop() {
  if (!handle_) return;
  httpd_stop(static_cast<httpd_handle_t>(handle_));
  handle_ = nullptr;
  Serial.println("[http] Server stopped.");
}

} // namespace vluu
