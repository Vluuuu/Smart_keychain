#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

// Fixed-capacity media library metadata index (zero heap fragmentation).
// Enforces all docs/api-contract.md invariants:
// - <= VLUU_MAX_MEDIA_ITEMS (24) items
// - Explicit playback order
// - Quota checks for add and atomic replace
// - Successor/predecessor active selection on delete
// - Exact permutation validation for reorder
class MediaIndex {
 public:
  MediaIndex() = default;

  void clear();
  void setBudgetBytes(uint32_t budgetBytes) { budgetBytes_ = budgetBytes; }
  uint32_t budgetBytes() const { return budgetBytes_; }

  size_t count() const { return count_; }
  uint32_t usedBytes() const;
  const MediaRecord* itemAt(size_t index) const;
  MediaRecord* mutableItemAt(size_t index);
  int32_t findIndex(const char* id) const;
  const MediaRecord* findById(const char* id) const;

  const char* activeId() const { return hasActive_ ? activeId_ : nullptr; }
  int32_t activeIndex() const;

  // Validate whether an add or replace fits limits & quota before writing to flash.
  ApiError checkAddQuota(uint32_t newSize) const;
  ApiError checkReplaceQuota(const char* id, uint32_t newSize) const;

  // Mutators (in-memory; StorageManager persists index atomically to LittleFS).
  ApiError addItem(const MediaRecord& record);
  ApiError replaceItem(const char* id, const MediaRecord& updated);
  ApiError renameItem(const char* id, const char* rawName, uint64_t nowMs);
  ApiError deleteItem(const char* id, bool* activeChangedOut = nullptr);
  ApiError reorderItems(const char* const* orderedIds, size_t orderedCount);
  ApiError setActiveId(const char* id); // nullptr allowed only when library empty

  // Reconciles loaded index on boot against actual file sizes on LittleFS.
  // Returns number of dropped/repaired entries.
  using FileSizeLookupFn = bool (*)(const char* id, MediaKind kind, uint32_t* sizeOut, void* ctx);
  size_t reconcile(FileSizeLookupFn lookupFn, void* ctx, const char* savedActiveId);

  // Formats a unique, never-reused URL-safe ID from a monotonic counter.
  static void formatMediaId(uint32_t seq, char* out, size_t outSize);

 private:
  void ensureValidActive(const char* preferredId = nullptr);

  MediaRecord items_[VLUU_MAX_MEDIA_ITEMS] = {};
  size_t count_ = 0;
  uint32_t budgetBytes_ = VLUU_MEDIA_BUDGET_BYTES;
  bool hasActive_ = false;
  char activeId_[VLUU_MAX_ID_LENGTH + 1] = {};
};

} // namespace vluu
