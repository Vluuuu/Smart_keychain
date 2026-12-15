#include "vluu/media_index.h"

#include <stdio.h>
#include <string.h>

#include "vluu/validation.h"

namespace vluu {

void MediaIndex::clear() {
  count_ = 0;
  hasActive_ = false;
  activeId_[0] = '\0';
}

uint32_t MediaIndex::usedBytes() const {
  uint32_t total = 0;
  for (size_t i = 0; i < count_; ++i) {
    total += items_[i].size;
  }
  return total;
}

const MediaRecord* MediaIndex::itemAt(size_t index) const {
  return index < count_ ? &items_[index] : nullptr;
}

MediaRecord* MediaIndex::mutableItemAt(size_t index) {
  return index < count_ ? &items_[index] : nullptr;
}

int32_t MediaIndex::findIndex(const char* id) const {
  if (!id || id[0] == '\0') return -1;
  for (size_t i = 0; i < count_; ++i) {
    if (strcmp(items_[i].id, id) == 0) {
      return static_cast<int32_t>(i);
    }
  }
  return -1;
}

const MediaRecord* MediaIndex::findById(const char* id) const {
  int32_t idx = findIndex(id);
  return idx >= 0 ? &items_[idx] : nullptr;
}

int32_t MediaIndex::activeIndex() const {
  if (!hasActive_) return -1;
  return findIndex(activeId_);
}

void MediaIndex::ensureValidActive(const char* preferredId) {
  if (count_ == 0) {
    hasActive_ = false;
    activeId_[0] = '\0';
    return;
  }
  if (preferredId && findIndex(preferredId) >= 0) {
    strncpy(activeId_, preferredId, VLUU_MAX_ID_LENGTH);
    activeId_[VLUU_MAX_ID_LENGTH] = '\0';
    hasActive_ = true;
    return;
  }
  if (hasActive_ && findIndex(activeId_) >= 0) {
    return;
  }
  strncpy(activeId_, items_[0].id, VLUU_MAX_ID_LENGTH);
  activeId_[VLUU_MAX_ID_LENGTH] = '\0';
  hasActive_ = true;
}

ApiError MediaIndex::checkAddQuota(uint32_t newSize) const {
  if (newSize == 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Media file is empty.");
  }
  if (newSize > VLUU_MAX_FILE_BYTES) {
    return makeApiError(ApiErrorCode::PayloadTooLarge, "Media file exceeds the 512 KiB per-file limit.");
  }
  if (count_ >= VLUU_MAX_MEDIA_ITEMS) {
    return makeApiError(ApiErrorCode::LibraryFull, "Library limit of 24 items reached.");
  }
  uint32_t used = usedBytes();
  if (newSize > budgetBytes_ || used > budgetBytes_ - newSize) {
    return makeApiError(ApiErrorCode::QuotaExceeded, "Not enough device storage.");
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::checkReplaceQuota(const char* id, uint32_t newSize) const {
  int32_t idx = findIndex(id);
  if (idx < 0) {
    return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  }
  if (newSize == 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Media file is empty.");
  }
  if (newSize > VLUU_MAX_FILE_BYTES) {
    return makeApiError(ApiErrorCode::PayloadTooLarge, "Media file exceeds the 512 KiB per-file limit.");
  }
  uint32_t usedWithoutOld = usedBytes() - items_[idx].size;
  if (newSize > budgetBytes_ || usedWithoutOld > budgetBytes_ - newSize) {
    return makeApiError(ApiErrorCode::QuotaExceeded, "Not enough device storage for replacement.");
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::addItem(const MediaRecord& record) {
  if (!isValidMediaId(record.id)) {
    return makeApiError(ApiErrorCode::BadRequest, "Invalid media ID.");
  }
  if (findIndex(record.id) >= 0) {
    return makeApiError(ApiErrorCode::BadRequest, "Duplicate media ID.");
  }
  ApiError quotaErr = checkAddQuota(record.size);
  if (!quotaErr.ok()) return quotaErr;

  items_[count_] = record;
  count_ += 1;
  // Contract: newly appended item does NOT become active automatically unless library was empty.
  if (!hasActive_) {
    ensureValidActive(record.id);
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::replaceItem(const char* id, const MediaRecord& updated) {
  ApiError quotaErr = checkReplaceQuota(id, updated.size);
  if (!quotaErr.ok()) return quotaErr;

  int32_t idx = findIndex(id);
  MediaRecord& slot = items_[idx];
  // Contract: preserve id, fileName, createdAt, and order position.
  slot.kind = updated.kind;
  slot.size = updated.size;
  slot.width = updated.width;
  slot.height = updated.height;
  slot.updatedAt = updated.updatedAt;
  slot.hasGif = updated.hasGif;
  slot.gif = updated.gif;
  if (updated.name[0] != '\0') {
    strncpy(slot.name, updated.name, VLUU_MAX_NAME_LENGTH);
    slot.name[VLUU_MAX_NAME_LENGTH] = '\0';
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::renameItem(const char* id, const char* rawName, uint64_t nowMs) {
  int32_t idx = findIndex(id);
  if (idx < 0) {
    return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  }
  char clean[VLUU_MAX_NAME_LENGTH + 1];
  ApiError nameErr = validateStrictName(rawName, clean, sizeof(clean));
  if (!nameErr.ok()) return nameErr;

  strncpy(items_[idx].name, clean, VLUU_MAX_NAME_LENGTH);
  items_[idx].name[VLUU_MAX_NAME_LENGTH] = '\0';
  items_[idx].updatedAt = nowMs;
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::deleteItem(const char* id, bool* activeChangedOut) {
  if (activeChangedOut) *activeChangedOut = false;
  int32_t idx = findIndex(id);
  if (idx < 0) {
    return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  }

  bool deletingActive = hasActive_ && (strcmp(activeId_, id) == 0);
  char nextActive[VLUU_MAX_ID_LENGTH + 1] = {};
  if (deletingActive) {
    if (static_cast<size_t>(idx + 1) < count_) {
      strncpy(nextActive, items_[idx + 1].id, VLUU_MAX_ID_LENGTH);
    } else if (idx > 0) {
      strncpy(nextActive, items_[idx - 1].id, VLUU_MAX_ID_LENGTH);
    }
  }

  for (size_t i = static_cast<size_t>(idx); i + 1 < count_; ++i) {
    items_[i] = items_[i + 1];
  }
  count_ -= 1;

  if (deletingActive) {
    if (nextActive[0] != '\0') {
      strncpy(activeId_, nextActive, VLUU_MAX_ID_LENGTH);
      activeId_[VLUU_MAX_ID_LENGTH] = '\0';
      hasActive_ = true;
    } else {
      hasActive_ = false;
      activeId_[0] = '\0';
    }
    if (activeChangedOut) *activeChangedOut = true;
  } else {
    ensureValidActive();
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::reorderItems(const char* const* orderedIds, size_t orderedCount) {
  if (orderedCount != count_) {
    return makeApiError(ApiErrorCode::InvalidOrder, "Order must include every stored item exactly once.");
  }
  if (count_ == 0) {
    return makeApiError(ApiErrorCode::Ok, "");
  }
  if (!orderedIds) {
    return makeApiError(ApiErrorCode::InvalidOrder, "Order list is missing.");
  }

  bool seen[VLUU_MAX_MEDIA_ITEMS] = {};
  MediaRecord reordered[VLUU_MAX_MEDIA_ITEMS];

  for (size_t i = 0; i < orderedCount; ++i) {
    int32_t srcIdx = findIndex(orderedIds[i]);
    if (srcIdx < 0 || seen[srcIdx]) {
      return makeApiError(ApiErrorCode::InvalidOrder, "Order contains unknown or duplicate media IDs.");
    }
    seen[srcIdx] = true;
    reordered[i] = items_[srcIdx];
  }

  for (size_t i = 0; i < count_; ++i) {
    items_[i] = reordered[i];
  }
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError MediaIndex::setActiveId(const char* id) {
  if (!id || id[0] == '\0') {
    if (count_ > 0) {
      return makeApiError(ApiErrorCode::InvalidMedia, "Library is not empty; choose an item to display.");
    }
    hasActive_ = false;
    activeId_[0] = '\0';
    return makeApiError(ApiErrorCode::Ok, "");
  }

  if (findIndex(id) < 0) {
    return makeApiError(ApiErrorCode::NotFound, "Media item not found.");
  }
  strncpy(activeId_, id, VLUU_MAX_ID_LENGTH);
  activeId_[VLUU_MAX_ID_LENGTH] = '\0';
  hasActive_ = true;
  return makeApiError(ApiErrorCode::Ok, "");
}

size_t MediaIndex::reconcile(FileSizeLookupFn lookupFn, void* ctx, const char* savedActiveId) {
  size_t dropped = 0;
  size_t writePos = 0;
  uint32_t runningUsed = 0;

  for (size_t i = 0; i < count_; ++i) {
    MediaRecord rec = items_[i];
    bool valid = isValidMediaId(rec.id) &&
                 rec.kind != MediaKind::Unknown &&
                 rec.size > 0 && rec.size <= VLUU_MAX_FILE_BYTES &&
                 rec.width >= 1 && rec.width <= VLUU_MAX_MEDIA_DIMENSION &&
                 rec.height >= 1 && rec.height <= VLUU_MAX_MEDIA_DIMENSION;

    // Prevent duplicate IDs in corrupt persisted index.
    if (valid) {
      for (size_t prev = 0; prev < writePos; ++prev) {
        if (strcmp(items_[prev].id, rec.id) == 0) {
          valid = false;
          break;
        }
      }
    }

    if (valid && lookupFn) {
      uint32_t diskSize = 0;
      if (!lookupFn(rec.id, rec.kind, &diskSize, ctx) || diskSize != rec.size) {
        valid = false;
      }
    }

    if (valid && (rec.size > budgetBytes_ || runningUsed > budgetBytes_ - rec.size)) {
      valid = false;
    }

    if (valid) {
      normalizeName(rec.name, rec.name, sizeof(rec.name), "Untitled");
      items_[writePos++] = rec;
      runningUsed += rec.size;
    } else {
      dropped += 1;
    }
  }

  count_ = writePos;
  ensureValidActive(savedActiveId);
  return dropped;
}

void MediaIndex::formatMediaId(uint32_t seq, char* out, size_t outSize) {
  if (!out || outSize == 0) return;
  snprintf(out, outSize, "m_%06lu", static_cast<unsigned long>(seq));
}

} // namespace vluu
