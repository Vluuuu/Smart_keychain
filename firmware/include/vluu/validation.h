#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

// Streaming byte reader so upload validation never allocates 512 KiB in RAM.
class ByteReader {
 public:
  virtual ~ByteReader() = default;
  virtual size_t size() const = 0;
  virtual size_t position() const = 0;
  virtual bool seek(size_t pos) = 0;
  virtual size_t read(uint8_t* dst, size_t len) = 0;
};

class MemoryByteReader final : public ByteReader {
 public:
  MemoryByteReader(const uint8_t* data, size_t len) : data_(data), len_(len), pos_(0) {}
  size_t size() const override { return len_; }
  size_t position() const override { return pos_; }
  bool seek(size_t pos) override {
    if (pos > len_) return false;
    pos_ = pos;
    return true;
  }
  size_t read(uint8_t* dst, size_t len) override {
    if (pos_ >= len_) return 0;
    size_t avail = len_ - pos_;
    size_t n = len < avail ? len : avail;
    for (size_t i = 0; i < n; ++i) dst[i] = data_[pos_ + i];
    pos_ += n;
    return n;
  }

 private:
  const uint8_t* data_;
  size_t len_;
  size_t pos_;
};

struct ValidatedMediaInfo {
  MediaKind kind = MediaKind::Unknown;
  uint32_t size = 0;
  uint16_t width = 0;
  uint16_t height = 0;
  bool hasGif = false;
  GifMeta gif = {};
};

MediaKind detectMediaKind(const uint8_t* header, size_t len);
MediaKind mimeToMediaKind(const char* contentType);

bool isValidMediaId(const char* id);
bool isValidBrightness(int32_t value);
bool isValidSleepTimeout(int32_t value);
bool isValidSlideshowInterval(int32_t value);
bool isValidApPassword(const char* password);

// Normalizes name by stripping control chars, collapsing whitespace, and capping length.
void normalizeName(const char* raw, char* out, size_t outSize, const char* fallback = "Untitled");

// Strict validation for PATCH /media/{id}: empty or > 40 chars after whitespace collapse fails.
ApiError validateStrictName(const char* raw, char* out, size_t outSize);

// Derives a display name from a filename (strips path & extension, normalizes).
void nameFromFileName(const char* fileName, char* out, size_t outSize);

// Sanitizes a filename for informational storage (strips path separators & control chars).
void sanitizeFileName(const char* raw, MediaKind kind, const char* idFallback, char* out, size_t outSize);

// Streaming media validation (signature, format structure, dimensions, GIF trailer/frames).
ApiError validateMediaStream(ByteReader& reader, MediaKind expectedKind, ValidatedMediaInfo* out);
ApiError validateMediaBuffer(const uint8_t* data, size_t len, MediaKind expectedKind, ValidatedMediaInfo* out);

// Validates a settings patch against docs/api-contract.md rules.
ApiError applySettingsPatch(
    const DeviceSettings& current,
    const SettingsPatch& patch,
    size_t libraryCount,
    DeviceSettings* nextOut);

// Clamps/normalizes persisted settings read from NVS on boot.
DeviceSettings sanitizePersistedSettings(const DeviceSettings& raw, size_t libraryCount);

// Validates board timing & limit configuration invariants.
bool validateBoardConfig(const char** errorOut = nullptr);

// Normalizes a GIF delay in milliseconds according to browser / M2.1 rules (<=10 ms -> 100 ms).
inline uint32_t normalizeGifDelayMs(uint32_t rawDelayMs) {
  return rawDelayMs <= 10U ? 100U : rawDelayMs;
}

} // namespace vluu
