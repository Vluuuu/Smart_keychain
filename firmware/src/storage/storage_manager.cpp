#include "vluu/storage_manager.h"

#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <stdio.h>
#include <string.h>

#include "vluu/settings_store.h"
#include "vluu/validation.h"

namespace vluu {
namespace {

class LittleFsByteReader final : public ByteReader {
 public:
  explicit LittleFsByteReader(File& file) : file_(file), total_(file.size()) {}
  size_t size() const override { return total_; }
  size_t position() const override { return file_.position(); }
  bool seek(size_t pos) override { return file_.seek(pos); }
  size_t read(uint8_t* dst, size_t len) override { return file_.read(dst, len); }

 private:
  File& file_;
  size_t total_;
};

uint32_t measureDirBytesRecursive(const char* dirPath) {
  File dir = LittleFS.open(dirPath);
  if (!dir || !dir.isDirectory()) return 0;
  uint32_t total = 0;
  File entry = dir.openNextFile();
  while (entry) {
    if (entry.isDirectory()) {
      String childPath = entry.path();
      entry.close();
      total += measureDirBytesRecursive(childPath.c_str());
    } else {
      total += static_cast<uint32_t>(entry.size());
      entry.close();
    }
    entry = dir.openNextFile();
  }
  dir.close();
  return total;
}

bool lookupMediaFileSize(const char* id, MediaKind kind, uint32_t* sizeOut, void*) {
  char path[96];
  StorageManager::mediaFilePath(id, kind, path, sizeof(path));
  if (!LittleFS.exists(path)) return false;
  File f = LittleFS.open(path, "r");
  if (!f || f.isDirectory()) {
    if (f) f.close();
    return false;
  }
  *sizeOut = static_cast<uint32_t>(f.size());
  f.close();
  return true;
}

} // namespace

bool StorageManager::begin(SettingsStore& settingsStore) {
  // CRITICAL: Never silently format LittleFS on mount failure.
  mounted_ = LittleFS.begin(false, "/littlefs", 10, "littlefs");
  if (!mounted_) {
    Serial.println("[storage] ERROR: LittleFS mount failed (formatOnFail=false). Running degraded.");
    index_.clear();
    return false;
  }

  ensureDirectories();
  size_t cleaned = cleanupOrphanTempFiles();
  if (cleaned > 0) {
    Serial.printf("[storage] Recovered %u orphan temp file(s) from /tmp.\n", static_cast<unsigned>(cleaned));
  }

  webAssetsBytes_ = measureWebAssetsBytes();
  refreshFilesystemMetrics();

  // Compute effective media budget capped to actual mounted LittleFS capacity.
  uint32_t usableCap = 0;
  uint32_t overhead = webAssetsBytes_ + VLUU_FS_RESERVE_BYTES;
  if (fsTotalBytes_ > overhead) {
    usableCap = fsTotalBytes_ - overhead;
  }
  uint32_t effectiveBudget = (usableCap > 0 && usableCap < VLUU_MEDIA_BUDGET_BYTES)
                                 ? usableCap
                                 : VLUU_MEDIA_BUDGET_BYTES;
  index_.setBudgetBytes(effectiveBudget);

  bool loaded = loadIndexFromDisk();
  char savedActive[VLUU_MAX_ID_LENGTH + 1] = {};
  settingsStore.loadActiveId(savedActive, sizeof(savedActive));

  size_t dropped = index_.reconcile(
      lookupMediaFileSize,
      nullptr,
      savedActive[0] != '\0' ? savedActive : nullptr);
  if (!loaded || dropped > 0) {
    Serial.printf("[storage] Index reconciled (loaded=%d, dropped=%u, items=%u).\n",
                  loaded ? 1 : 0,
                  static_cast<unsigned>(dropped),
                  static_cast<unsigned>(index_.count()));
    saveIndex();
  }

  // Persist restored/fallback activeId so NVS stays consistent.
  settingsStore.saveActiveId(index_.activeId());
  refreshFilesystemMetrics();
  return true;
}

void StorageManager::ensureDirectories() {
  if (!LittleFS.exists(VLUU_PATH_MEDIA_DIR)) LittleFS.mkdir(VLUU_PATH_MEDIA_DIR);
  if (!LittleFS.exists(VLUU_PATH_META_DIR)) LittleFS.mkdir(VLUU_PATH_META_DIR);
  if (!LittleFS.exists(VLUU_PATH_TMP_DIR)) LittleFS.mkdir(VLUU_PATH_TMP_DIR);
}

size_t StorageManager::cleanupOrphanTempFiles() {
  size_t removed = 0;
  File dir = LittleFS.open(VLUU_PATH_TMP_DIR);
  if (dir && dir.isDirectory()) {
    // Collect names in small batches to avoid invalidating directory iteration.
    for (int pass = 0; pass < 32; ++pass) {
      File entry = dir.openNextFile();
      if (!entry) break;
      String p = entry.path();
      bool isDir = entry.isDirectory();
      entry.close();
      if (!isDir && p.length() > 0 && LittleFS.remove(p)) {
        removed += 1;
      }
    }
    dir.close();
  }
  if (LittleFS.exists(VLUU_PATH_INDEX_TMP)) {
    if (LittleFS.remove(VLUU_PATH_INDEX_TMP)) removed += 1;
  }
  return removed;
}

void StorageManager::refreshFilesystemMetrics() {
  if (!mounted_) return;
  fsTotalBytes_ = static_cast<uint32_t>(LittleFS.totalBytes());
  fsUsedBytes_ = static_cast<uint32_t>(LittleFS.usedBytes());
}

uint32_t StorageManager::measureWebAssetsBytes() const {
  if (!mounted_ || !LittleFS.exists(VLUU_PATH_WWW_DIR)) return 0;
  return measureDirBytesRecursive(VLUU_PATH_WWW_DIR);
}

StorageStats StorageManager::stats() const {
  StorageStats s = {};
  s.totalBytes = index_.budgetBytes();
  s.usedBytes = index_.usedBytes();
  s.maxItems = VLUU_MAX_MEDIA_ITEMS;
  s.fsTotalBytes = fsTotalBytes_;
  s.fsUsedBytes = fsUsedBytes_;
  s.webAssetsBytes = webAssetsBytes_;
  return s;
}

bool StorageManager::tryLockWrite() {
  if (writeLocked_) return false;
  writeLocked_ = true;
  return true;
}

void StorageManager::unlockWrite() {
  writeLocked_ = false;
}

void StorageManager::mediaFilePath(const char* id, MediaKind kind, char* out, size_t outSize) {
  snprintf(out, outSize, "%s/%s.%s", VLUU_PATH_MEDIA_DIR, id, mediaKindToExt(kind));
}

void StorageManager::nextTempPath(char* out, size_t outSize) {
  tempSeq_ += 1;
  snprintf(out, outSize, "%s/up_%lu.tmp", VLUU_PATH_TMP_DIR, static_cast<unsigned long>(tempSeq_));
}

bool StorageManager::loadIndexFromDisk() {
  index_.clear();
  if (!LittleFS.exists(VLUU_PATH_INDEX_FILE)) {
    return true; // Fresh empty library is normal on first boot.
  }

  File f = LittleFS.open(VLUU_PATH_INDEX_FILE, "r");
  if (!f) return false;

  JsonDocument doc;
  DeserializationError err = deserializeJson(doc, f);
  f.close();
  if (err) {
    Serial.printf("[storage] WARNING: index.json parse error: %s\n", err.c_str());
    return false;
  }

  JsonArray items = doc["items"].as<JsonArray>();
  if (items.isNull()) return false;

  for (JsonObject obj : items) {
    if (index_.count() >= VLUU_MAX_MEDIA_ITEMS) break;
    MediaRecord rec = {};
    const char* id = obj["id"] | "";
    const char* name = obj["name"] | "";
    const char* fileName = obj["fileName"] | "";
    const char* kindStr = obj["kind"] | "";

    if (strcmp(kindStr, "jpeg") == 0) rec.kind = MediaKind::Jpeg;
    else if (strcmp(kindStr, "png") == 0) rec.kind = MediaKind::Png;
    else if (strcmp(kindStr, "gif") == 0) rec.kind = MediaKind::Gif;
    else continue;

    strncpy(rec.id, id, VLUU_MAX_ID_LENGTH);
    normalizeName(name, rec.name, sizeof(rec.name), "Untitled");
    sanitizeFileName(fileName, rec.kind, rec.id, rec.fileName, sizeof(rec.fileName));
    rec.size = obj["size"] | 0U;
    rec.width = obj["width"] | 0U;
    rec.height = obj["height"] | 0U;
    rec.createdAt = obj["createdAt"] | 0ULL;
    rec.updatedAt = obj["updatedAt"] | 0ULL;

    if (rec.kind == MediaKind::Gif && obj["gif"].is<JsonObject>()) {
      JsonObject gifObj = obj["gif"].as<JsonObject>();
      rec.hasGif = true;
      rec.gif.frameCount = gifObj["frameCount"] | 0U;
      rec.gif.durationMs = gifObj["durationMs"] | 0U;
      if (gifObj["loopCount"].isNull()) {
        rec.gif.loopCount = -1;
      } else {
        rec.gif.loopCount = gifObj["loopCount"] | -1;
      }
    }

    index_.addItem(rec);
  }
  return true;
}

bool StorageManager::saveIndex() {
  if (!mounted_) return false;

  JsonDocument doc;
  doc["version"] = 1;
  if (index_.activeId()) doc["activeId"] = index_.activeId();
  else doc["activeId"] = nullptr;

  JsonArray items = doc["items"].to<JsonArray>();
  for (size_t i = 0; i < index_.count(); ++i) {
    const MediaRecord* rec = index_.itemAt(i);
    if (!rec) continue;
    JsonObject obj = items.add<JsonObject>();
    obj["id"] = rec->id;
    obj["name"] = rec->name;
    obj["fileName"] = rec->fileName;
    obj["kind"] = mediaKindToString(rec->kind);
    obj["size"] = rec->size;
    obj["width"] = rec->width;
    obj["height"] = rec->height;
    obj["createdAt"] = rec->createdAt;
    obj["updatedAt"] = rec->updatedAt;
    if (rec->hasGif) {
      JsonObject g = obj["gif"].to<JsonObject>();
      g["frameCount"] = rec->gif.frameCount;
      g["durationMs"] = rec->gif.durationMs;
      if (rec->gif.loopCount < 0) g["loopCount"] = nullptr;
      else g["loopCount"] = rec->gif.loopCount;
    }
  }

  File tmp = LittleFS.open(VLUU_PATH_INDEX_TMP, "w");
  if (!tmp) return false;
  size_t written = serializeJson(doc, tmp);
  tmp.flush();
  tmp.close();

  if (written == 0) {
    LittleFS.remove(VLUU_PATH_INDEX_TMP);
    return false;
  }

  if (LittleFS.exists(VLUU_PATH_INDEX_FILE)) {
    LittleFS.remove(VLUU_PATH_INDEX_FILE);
  }
  bool ok = LittleFS.rename(VLUU_PATH_INDEX_TMP, VLUU_PATH_INDEX_FILE);
  if (!ok) {
    LittleFS.remove(VLUU_PATH_INDEX_TMP);
  }
  refreshFilesystemMetrics();
  return ok;
}

ApiError StorageManager::commitUploadedMedia(
    const char* tempPath,
    MediaKind expectedKind,
    const char* rawName,
    const char* rawFileName,
    uint64_t nowMs,
    SettingsStore& settingsStore,
    MediaRecord* outRecord) {
  if (!mounted_) {
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted.");
  }

  File f = LittleFS.open(tempPath, "r");
  if (!f) {
    return makeApiError(ApiErrorCode::StorageError, "Could not open temporary upload file.");
  }
  LittleFsByteReader reader(f);
  ValidatedMediaInfo info = {};
  ApiError valErr = validateMediaStream(reader, expectedKind, &info);
  f.close();
  if (!valErr.ok()) {
    LittleFS.remove(tempPath);
    return valErr;
  }

  ApiError quotaErr = index_.checkAddQuota(info.size);
  if (!quotaErr.ok()) {
    LittleFS.remove(tempPath);
    return quotaErr;
  }

  MediaRecord rec = {};
  uint32_t seq = settingsStore.nextMediaSequence();
  MediaIndex::formatMediaId(seq, rec.id, sizeof(rec.id));
  rec.kind = info.kind;
  rec.size = info.size;
  rec.width = info.width;
  rec.height = info.height;
  rec.createdAt = nowMs;
  rec.updatedAt = nowMs;
  rec.hasGif = info.hasGif;
  rec.gif = info.gif;

  sanitizeFileName(rawFileName, rec.kind, rec.id, rec.fileName, sizeof(rec.fileName));
  if (rawName && rawName[0] != '\0') {
    normalizeName(rawName, rec.name, sizeof(rec.name), "Untitled");
  } else {
    nameFromFileName(rec.fileName, rec.name, sizeof(rec.name));
  }

  char finalPath[96];
  mediaFilePath(rec.id, rec.kind, finalPath, sizeof(finalPath));
  if (!LittleFS.rename(tempPath, finalPath)) {
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::StorageError, "Failed to commit uploaded file into LittleFS.");
  }

  bool hadActive = index_.activeId() != nullptr;
  ApiError addErr = index_.addItem(rec);
  if (!addErr.ok()) {
    LittleFS.remove(finalPath);
    return addErr;
  }

  if (!saveIndex()) {
    index_.deleteItem(rec.id);
    LittleFS.remove(finalPath);
    return makeApiError(ApiErrorCode::StorageError, "Failed to persist media index.");
  }

  if (!hadActive && index_.activeId()) {
    settingsStore.saveActiveId(index_.activeId());
  }

  if (outRecord) *outRecord = rec;
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError StorageManager::commitReplacedMedia(
    const char* id,
    const char* tempPath,
    MediaKind expectedKind,
    const char* optionalRawName,
    uint64_t nowMs,
    SettingsStore& settingsStore,
    MediaRecord* outRecord) {
  (void)settingsStore;
  if (!mounted_) {
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted.");
  }

  const MediaRecord* existing = index_.findById(id);
  if (!existing) {
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  }
  MediaRecord oldCopy = *existing;

  File f = LittleFS.open(tempPath, "r");
  if (!f) {
    return makeApiError(ApiErrorCode::StorageError, "Could not open temporary replacement file.");
  }
  LittleFsByteReader reader(f);
  ValidatedMediaInfo info = {};
  ApiError valErr = validateMediaStream(reader, expectedKind, &info);
  f.close();
  if (!valErr.ok()) {
    LittleFS.remove(tempPath);
    return valErr;
  }

  ApiError quotaErr = index_.checkReplaceQuota(id, info.size);
  if (!quotaErr.ok()) {
    LittleFS.remove(tempPath);
    return quotaErr;
  }

  char oldPath[96];
  char newPath[96];
  char backupPath[96];
  mediaFilePath(oldCopy.id, oldCopy.kind, oldPath, sizeof(oldPath));
  mediaFilePath(oldCopy.id, info.kind, newPath, sizeof(newPath));
  snprintf(backupPath, sizeof(backupPath), "%s/bak_%s.tmp", VLUU_PATH_TMP_DIR, oldCopy.id);

  // Move old file aside before promoting temp file so power loss can roll back cleanly.
  bool movedOld = false;
  if (LittleFS.exists(oldPath)) {
    if (LittleFS.exists(backupPath)) LittleFS.remove(backupPath);
    movedOld = LittleFS.rename(oldPath, backupPath);
    if (!movedOld) {
      LittleFS.remove(tempPath);
      return makeApiError(ApiErrorCode::StorageError, "Failed to stage existing file for replacement.");
    }
  }

  if (!LittleFS.rename(tempPath, newPath)) {
    if (movedOld) LittleFS.rename(backupPath, oldPath);
    LittleFS.remove(tempPath);
    return makeApiError(ApiErrorCode::StorageError, "Failed to promote replacement file.");
  }

  MediaRecord updated = oldCopy;
  updated.kind = info.kind;
  updated.size = info.size;
  updated.width = info.width;
  updated.height = info.height;
  updated.updatedAt = nowMs;
  updated.hasGif = info.hasGif;
  updated.gif = info.gif;
  if (optionalRawName && optionalRawName[0] != '\0') {
    normalizeName(optionalRawName, updated.name, sizeof(updated.name), oldCopy.name);
  }

  ApiError repErr = index_.replaceItem(id, updated);
  if (!repErr.ok() || !saveIndex()) {
    index_.replaceItem(id, oldCopy);
    LittleFS.remove(newPath);
    if (movedOld) LittleFS.rename(backupPath, oldPath);
    return repErr.ok() ? makeApiError(ApiErrorCode::StorageError, "Failed to persist replaced index.") : repErr;
  }

  if (movedOld) LittleFS.remove(backupPath);
  refreshFilesystemMetrics();
  if (outRecord) {
    const MediaRecord* fresh = index_.findById(id);
    if (fresh) *outRecord = *fresh;
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError StorageManager::renameMedia(const char* id, const char* rawName, uint64_t nowMs, MediaRecord* outRecord) {
  if (!mounted_) return makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted.");
  const MediaRecord* existing = index_.findById(id);
  if (!existing) return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  MediaRecord backup = *existing;

  ApiError err = index_.renameItem(id, rawName, nowMs);
  if (!err.ok()) return err;
  if (!saveIndex()) {
    index_.replaceItem(id, backup);
    return makeApiError(ApiErrorCode::StorageError, "Failed to persist renamed item.");
  }
  if (outRecord) {
    const MediaRecord* fresh = index_.findById(id);
    if (fresh) *outRecord = *fresh;
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError StorageManager::deleteMedia(const char* id, SettingsStore& settingsStore, bool* activeChangedOut) {
  if (!mounted_) return makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted.");
  const MediaRecord* existing = index_.findById(id);
  if (!existing) return makeApiError(ApiErrorCode::NotFound, "Media item not found.");

  char path[96];
  mediaFilePath(existing->id, existing->kind, path, sizeof(path));

  bool activeChanged = false;
  ApiError err = index_.deleteItem(id, &activeChanged);
  if (!err.ok()) return err;

  if (!saveIndex()) {
    return makeApiError(ApiErrorCode::StorageError, "Failed to persist index after delete.");
  }
  if (activeChanged) {
    settingsStore.saveActiveId(index_.activeId());
  }
  if (LittleFS.exists(path)) {
    LittleFS.remove(path);
  }
  refreshFilesystemMetrics();
  if (activeChangedOut) *activeChangedOut = activeChanged;
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError StorageManager::reorderMedia(const char* const* orderedIds, size_t count) {
  if (!mounted_) return makeApiError(ApiErrorCode::StorageError, "LittleFS is not mounted.");
  ApiError err = index_.reorderItems(orderedIds, count);
  if (!err.ok()) return err;
  if (!saveIndex()) {
    return makeApiError(ApiErrorCode::StorageError, "Failed to persist reordered index.");
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError StorageManager::setActiveMedia(const char* id, SettingsStore& settingsStore) {
  ApiError err = index_.setActiveId(id);
  if (!err.ok()) return err;
  if (!settingsStore.saveActiveId(index_.activeId())) {
    return makeApiError(ApiErrorCode::StorageError, "Failed to persist active selection to NVS.");
  }
  saveIndex();
  return makeApiError(ApiErrorCode::Ok, "");
}

bool StorageManager::wipeMediaLibrary(SettingsStore& settingsStore) {
  if (!mounted_) return false;
  for (size_t i = 0; i < index_.count(); ++i) {
    const MediaRecord* rec = index_.itemAt(i);
    if (!rec) continue;
    char path[96];
    mediaFilePath(rec->id, rec->kind, path, sizeof(path));
    if (LittleFS.exists(path)) LittleFS.remove(path);
  }
  // Also sweep any stray files in /media and /tmp (never touch /www!).
  File dir = LittleFS.open(VLUU_PATH_MEDIA_DIR);
  if (dir && dir.isDirectory()) {
    for (int pass = 0; pass < 64; ++pass) {
      File entry = dir.openNextFile();
      if (!entry) break;
      String p = entry.path();
      bool isDir = entry.isDirectory();
      entry.close();
      if (!isDir && p.length() > 0) LittleFS.remove(p);
    }
    dir.close();
  }
  cleanupOrphanTempFiles();
  index_.clear();
  bool ok = saveIndex();
  ok &= settingsStore.factoryResetSettings();
  refreshFilesystemMetrics();
  return ok;
}

} // namespace vluu
