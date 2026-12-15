#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/media_index.h"
#include "vluu/types.h"

namespace vluu {

class SettingsStore;

// LittleFS storage manager for media files, atomic index persistence,
// interrupted-upload recovery, and static Studio asset reporting.
//
// CRITICAL: Never silently formats LittleFS on mount failure (`LittleFS.begin(false)`).
class StorageManager {
 public:
  StorageManager() = default;

  // Mounts LittleFS without formatOnFail, sweeps orphan /tmp files, loads and
  // reconciles /meta/index.json against disk, and computes usable media budget.
  bool begin(SettingsStore& settingsStore);

  bool isMounted() const { return mounted_; }
  bool isWriteLocked() const { return writeLocked_; }
  bool tryLockWrite();
  void unlockWrite();

  const MediaIndex& index() const { return index_; }
  MediaIndex& mutableIndex() { return index_; }
  StorageStats stats() const;

  // Builds LittleFS path `/media/<id>.<ext>` into `out`.
  static void mediaFilePath(const char* id, MediaKind kind, char* out, size_t outSize);

  // Builds LittleFS temp path `/tmp/up_<seq>.tmp` into `out`.
  void nextTempPath(char* out, size_t outSize);

  // Atomically commits a validated temp file as a new media item.
  ApiError commitUploadedMedia(
      const char* tempPath,
      MediaKind expectedKind,
      const char* rawName,
      const char* rawFileName,
      uint64_t nowMs,
      SettingsStore& settingsStore,
      MediaRecord* outRecord);

  // Atomically replaces an existing media item's content from a temp file.
  ApiError commitReplacedMedia(
      const char* id,
      const char* tempPath,
      MediaKind expectedKind,
      const char* optionalRawName,
      uint64_t nowMs,
      SettingsStore& settingsStore,
      MediaRecord* outRecord);

  ApiError renameMedia(const char* id, const char* rawName, uint64_t nowMs, MediaRecord* outRecord);
  ApiError deleteMedia(const char* id, SettingsStore& settingsStore, bool* activeChangedOut = nullptr);
  ApiError reorderMedia(const char* const* orderedIds, size_t count);
  ApiError setActiveMedia(const char* id, SettingsStore& settingsStore);

  // Deletes all media files and resets index (preserves /www embedded dashboard!).
  bool wipeMediaLibrary(SettingsStore& settingsStore);

  // Persists index.json atomically via /meta/index.tmp -> rename.
  bool saveIndex();

  // Scans /www to calculate embedded Studio asset footprint.
  uint32_t measureWebAssetsBytes() const;

 private:
  void ensureDirectories();
  size_t cleanupOrphanTempFiles();
  bool loadIndexFromDisk();
  void refreshFilesystemMetrics();

  bool mounted_ = false;
  bool writeLocked_ = false;
  uint32_t tempSeq_ = 0;
  uint32_t fsTotalBytes_ = 0;
  uint32_t fsUsedBytes_ = 0;
  uint32_t webAssetsBytes_ = 0;
  MediaIndex index_;
};

} // namespace vluu
