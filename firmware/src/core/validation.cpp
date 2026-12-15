#include "vluu/validation.h"

#include <ctype.h>
#include <string.h>

namespace vluu {
namespace {

constexpr uint8_t kPngSignature[8] = {0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A};
constexpr uint32_t kMaxGifSubBlocks = 200000U;

bool readExact(ByteReader& r, uint8_t* dst, size_t n) {
  return r.read(dst, n) == n;
}

bool readU8(ByteReader& r, uint8_t* out) {
  return r.read(out, 1) == 1;
}

bool readU16BE(ByteReader& r, uint16_t* out) {
  uint8_t b[2];
  if (!readExact(r, b, 2)) return false;
  *out = static_cast<uint16_t>((static_cast<uint16_t>(b[0]) << 8) | b[1]);
  return true;
}

bool readU32BE(ByteReader& r, uint32_t* out) {
  uint8_t b[4];
  if (!readExact(r, b, 4)) return false;
  *out = (static_cast<uint32_t>(b[0]) << 24) |
         (static_cast<uint32_t>(b[1]) << 16) |
         (static_cast<uint32_t>(b[2]) << 8) |
         static_cast<uint32_t>(b[3]);
  return true;
}

bool skipBytes(ByteReader& r, size_t n) {
  size_t pos = r.position();
  if (n > r.size() || pos > r.size() - n) return false;
  return r.seek(pos + n);
}

bool skipGifSubBlocks(ByteReader& r) {
  for (uint32_t guard = 0; guard < kMaxGifSubBlocks; ++guard) {
    uint8_t sz = 0;
    if (!readU8(r, &sz)) return false;
    if (sz == 0) return true;
    if (!skipBytes(r, sz)) return false;
  }
  return false;
}

bool isJpegSofMarker(uint8_t m) {
  switch (m) {
    case 0xC0: case 0xC1: case 0xC2: case 0xC3:
    case 0xC5: case 0xC6: case 0xC7:
    case 0xC9: case 0xCA: case 0xCB:
    case 0xCD: case 0xCE: case 0xCF:
      return true;
    default:
      return false;
  }
}

ApiError parseJpegStream(ByteReader& r, uint16_t* widthOut, uint16_t* heightOut) {
  if (!r.seek(0) || r.size() < 4) {
    return makeApiError(ApiErrorCode::InvalidMedia, "JPEG data is too short.");
  }
  uint8_t soi[2];
  if (!readExact(r, soi, 2) || soi[0] != 0xFF || soi[1] != 0xD8) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Not a valid JPEG file.");
  }

  bool foundSof = false;
  uint16_t width = 0;
  uint16_t height = 0;

  while (r.position() < r.size()) {
    uint8_t b = 0;
    if (!readU8(r, &b)) break;
    if (b != 0xFF) {
      return makeApiError(ApiErrorCode::InvalidMedia, "Malformed JPEG marker stream.");
    }
    while (b == 0xFF) {
      if (!readU8(r, &b)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG marker stream is truncated.");
      }
    }
    if (b == 0x00) {
      return makeApiError(ApiErrorCode::InvalidMedia, "Unexpected stuffed byte outside JPEG scan.");
    }
    if (b == 0xD9) {
      break; // EOI
    }
    if (b == 0x01 || (b >= 0xD0 && b <= 0xD7)) {
      continue; // Standalone markers (TEM, RSTn)
    }

    uint16_t segLen = 0;
    if (!readU16BE(r, &segLen) || segLen < 2) {
      return makeApiError(ApiErrorCode::InvalidMedia, "JPEG segment length is invalid.");
    }
    size_t payloadLen = static_cast<size_t>(segLen) - 2U;

    if (isJpegSofMarker(b)) {
      if (payloadLen < 5) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG SOF segment is truncated.");
      }
      uint8_t precision = 0;
      if (!readU8(r, &precision) || !readU16BE(r, &height) || !readU16BE(r, &width)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG SOF dimensions could not be read.");
      }
      if (!skipBytes(r, payloadLen - 5U)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG SOF segment is truncated.");
      }
      foundSof = true;
    } else if (b == 0xDA) {
      // Start of Scan: verify segment header fits and file has entropy data.
      if (!skipBytes(r, payloadLen)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG SOS header is truncated.");
      }
      if (r.position() >= r.size()) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG scan data is missing.");
      }
      break;
    } else {
      if (!skipBytes(r, payloadLen)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "JPEG segment is truncated.");
      }
    }
  }

  if (!foundSof || width == 0 || height == 0 ||
      width > VLUU_MAX_MEDIA_DIMENSION || height > VLUU_MAX_MEDIA_DIMENSION) {
    return makeApiError(ApiErrorCode::InvalidMedia, "JPEG dimensions are missing or out of range.");
  }

  *widthOut = width;
  *heightOut = height;
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError parsePngStream(ByteReader& r, uint16_t* widthOut, uint16_t* heightOut) {
  if (!r.seek(0) || r.size() < 33) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG data is too short.");
  }
  uint8_t sig[8];
  if (!readExact(r, sig, 8) || memcmp(sig, kPngSignature, 8) != 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Not a valid PNG file.");
  }

  uint32_t ihdrLen = 0;
  uint8_t chunkType[4];
  if (!readU32BE(r, &ihdrLen) || !readExact(r, chunkType, 4)) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG header is truncated.");
  }
  if (ihdrLen != 13U || memcmp(chunkType, "IHDR", 4) != 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG IHDR chunk is invalid.");
  }

  uint32_t width = 0;
  uint32_t height = 0;
  uint8_t ihdrRest[5];
  if (!readU32BE(r, &width) || !readU32BE(r, &height) || !readExact(r, ihdrRest, 5)) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG IHDR data is truncated.");
  }
  if (!skipBytes(r, 4)) { // IHDR CRC
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG IHDR CRC is truncated.");
  }
  if (width == 0 || height == 0 ||
      width > VLUU_MAX_MEDIA_DIMENSION || height > VLUU_MAX_MEDIA_DIMENSION) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG dimensions are out of range.");
  }

  // Walk remaining chunks to verify framing and presence of IDAT + IEND.
  bool sawIdat = false;
  bool sawIend = false;
  while (r.position() < r.size()) {
    uint32_t chunkLen = 0;
    if (!readU32BE(r, &chunkLen) || !readExact(r, chunkType, 4)) {
      return makeApiError(ApiErrorCode::InvalidMedia, "PNG chunk header is truncated.");
    }
    if (chunkLen > r.size()) {
      return makeApiError(ApiErrorCode::InvalidMedia, "PNG chunk length exceeds file size.");
    }
    if (memcmp(chunkType, "IDAT", 4) == 0) sawIdat = true;
    if (!skipBytes(r, static_cast<size_t>(chunkLen) + 4U)) { // data + CRC
      return makeApiError(ApiErrorCode::InvalidMedia, "PNG chunk data is truncated.");
    }
    if (memcmp(chunkType, "IEND", 4) == 0) {
      sawIend = true;
      break;
    }
  }

  if (!sawIdat || !sawIend) {
    return makeApiError(ApiErrorCode::InvalidMedia, "PNG is incomplete or missing IEND.");
  }

  *widthOut = static_cast<uint16_t>(width);
  *heightOut = static_cast<uint16_t>(height);
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError parseGifStream(ByteReader& r, uint16_t* widthOut, uint16_t* heightOut, GifMeta* gifOut) {
  if (!r.seek(0) || r.size() < 14) {
    return makeApiError(ApiErrorCode::InvalidMedia, "GIF data is too short.");
  }

  uint8_t header[13];
  if (!readExact(r, header, 13)) {
    return makeApiError(ApiErrorCode::InvalidMedia, "GIF header is truncated.");
  }
  if (memcmp(header, "GIF87a", 6) != 0 && memcmp(header, "GIF89a", 6) != 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Not a GIF87a or GIF89a file.");
  }

  uint16_t width = static_cast<uint16_t>(header[6] | (static_cast<uint16_t>(header[7]) << 8));
  uint16_t height = static_cast<uint16_t>(header[8] | (static_cast<uint16_t>(header[9]) << 8));
  if (width == 0 || height == 0 ||
      width > VLUU_MAX_MEDIA_DIMENSION || height > VLUU_MAX_MEDIA_DIMENSION) {
    return makeApiError(ApiErrorCode::InvalidMedia, "GIF dimensions are invalid.");
  }

  uint8_t packed = header[10];
  if ((packed & 0x80U) != 0) {
    size_t gctBytes = 3U * (static_cast<size_t>(1U) << ((packed & 0x07U) + 1U));
    if (!skipBytes(r, gctBytes)) {
      return makeApiError(ApiErrorCode::InvalidMedia, "GIF global colour table is truncated.");
    }
  }

  uint32_t frameCount = 0;
  uint32_t durationCs = 0;
  uint16_t pendingDelayCs = 0;
  int32_t loopCount = -1;
  bool sawTrailer = false;

  while (r.position() < r.size()) {
    uint8_t introducer = 0;
    if (!readU8(r, &introducer)) break;

    if (introducer == 0x3B) {
      sawTrailer = true;
      break;
    }

    if (introducer == 0x21) {
      uint8_t label = 0;
      if (!readU8(r, &label)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF extension is truncated.");
      }

      if (label == 0xF9) {
        uint8_t blockSize = 0;
        if (!readU8(r, &blockSize) || blockSize < 4) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF graphic control block is malformed.");
        }
        uint8_t gce[4];
        if (!readExact(r, gce, 4)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF graphic control block is truncated.");
        }
        pendingDelayCs = static_cast<uint16_t>(gce[1] | (static_cast<uint16_t>(gce[2]) << 8));
        if (blockSize > 4 && !skipBytes(r, static_cast<size_t>(blockSize - 4))) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF graphic control block is truncated.");
        }
        if (!skipGifSubBlocks(r)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF graphic control terminator is missing.");
        }
      } else if (label == 0xFF) {
        uint8_t blockSize = 0;
        if (!readU8(r, &blockSize)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF application block is truncated.");
        }
        uint8_t appBuf[11] = {};
        if (blockSize >= 11) {
          if (!readExact(r, appBuf, 11)) {
            return makeApiError(ApiErrorCode::InvalidMedia, "GIF application ID is truncated.");
          }
          if (blockSize > 11 && !skipBytes(r, static_cast<size_t>(blockSize - 11))) {
            return makeApiError(ApiErrorCode::InvalidMedia, "GIF application block is truncated.");
          }
        } else if (!skipBytes(r, blockSize)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF application block is truncated.");
        }

        bool isNetscape = (blockSize >= 11) &&
                          (memcmp(appBuf, "NETSCAPE2.0", 11) == 0 ||
                           memcmp(appBuf, "ANIMEXTS1.0", 11) == 0);
        if (isNetscape) {
          for (uint32_t guard = 0; guard < kMaxGifSubBlocks; ++guard) {
            uint8_t subSize = 0;
            if (!readU8(r, &subSize)) {
              return makeApiError(ApiErrorCode::InvalidMedia, "GIF loop block is truncated.");
            }
            if (subSize == 0) break;
            if (subSize >= 3) {
              uint8_t sub[3];
              if (!readExact(r, sub, 3)) {
                return makeApiError(ApiErrorCode::InvalidMedia, "GIF loop block is truncated.");
              }
              if (sub[0] == 0x01) {
                loopCount = static_cast<int32_t>(sub[1] | (static_cast<uint16_t>(sub[2]) << 8));
              }
              if (subSize > 3 && !skipBytes(r, static_cast<size_t>(subSize - 3))) {
                return makeApiError(ApiErrorCode::InvalidMedia, "GIF loop block is truncated.");
              }
            } else if (!skipBytes(r, subSize)) {
              return makeApiError(ApiErrorCode::InvalidMedia, "GIF loop block is truncated.");
            }
          }
        } else {
          if (!skipGifSubBlocks(r)) {
            return makeApiError(ApiErrorCode::InvalidMedia, "GIF extension sub-blocks are truncated.");
          }
        }
      } else {
        if (!skipGifSubBlocks(r)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF extension sub-blocks are truncated.");
        }
      }
      continue;
    }

    if (introducer == 0x2C) {
      uint8_t desc[9];
      if (!readExact(r, desc, 9)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF image descriptor is truncated.");
      }
      uint16_t fx = static_cast<uint16_t>(desc[0] | (static_cast<uint16_t>(desc[1]) << 8));
      uint16_t fy = static_cast<uint16_t>(desc[2] | (static_cast<uint16_t>(desc[3]) << 8));
      uint16_t fw = static_cast<uint16_t>(desc[4] | (static_cast<uint16_t>(desc[5]) << 8));
      uint16_t fh = static_cast<uint16_t>(desc[6] | (static_cast<uint16_t>(desc[7]) << 8));
      uint8_t imgPacked = desc[8];

      if (fw == 0 || fh == 0 ||
          static_cast<uint32_t>(fx) + fw > width ||
          static_cast<uint32_t>(fy) + fh > height) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF frame rectangle exceeds screen bounds.");
      }

      if ((imgPacked & 0x80U) != 0) {
        size_t lctBytes = 3U * (static_cast<size_t>(1U) << ((imgPacked & 0x07U) + 1U));
        if (!skipBytes(r, lctBytes)) {
          return makeApiError(ApiErrorCode::InvalidMedia, "GIF local colour table is truncated.");
        }
      }

      uint8_t lzwMinCodeSize = 0;
      if (!readU8(r, &lzwMinCodeSize) || lzwMinCodeSize < 2 || lzwMinCodeSize > 8) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF LZW code size is invalid.");
      }
      if (!skipGifSubBlocks(r)) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF image data is truncated.");
      }

      frameCount += 1;
      durationCs += pendingDelayCs;
      pendingDelayCs = 0;
      if (frameCount > VLUU_MAX_GIF_FRAMES) {
        return makeApiError(ApiErrorCode::InvalidMedia, "GIF contains too many frames.");
      }
      continue;
    }

    return makeApiError(ApiErrorCode::InvalidMedia, "Unexpected block in GIF stream.");
  }

  if (!sawTrailer) {
    return makeApiError(ApiErrorCode::InvalidMedia, "GIF is missing its trailer (file may be truncated).");
  }
  if (frameCount == 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "GIF contains no image frames.");
  }

  *widthOut = width;
  *heightOut = height;
  gifOut->frameCount = frameCount;
  gifOut->durationMs = durationCs * 10U;
  gifOut->loopCount = loopCount;
  return makeApiError(ApiErrorCode::Ok, "");
}

bool asciiStartsWithNoCase(const char* str, const char* prefix) {
  if (!str || !prefix) return false;
  while (*prefix) {
    if (!*str) return false;
    if (tolower(static_cast<unsigned char>(*str)) != tolower(static_cast<unsigned char>(*prefix))) {
      return false;
    }
    ++str;
    ++prefix;
  }
  return *str == '\0' || *str == ';' || *str == ' ' || *str == '\t';
}

} // namespace

MediaKind detectMediaKind(const uint8_t* header, size_t len) {
  if (!header) return MediaKind::Unknown;
  if (len >= 3 && header[0] == 0xFF && header[1] == 0xD8 && header[2] == 0xFF) {
    return MediaKind::Jpeg;
  }
  if (len >= 8 && memcmp(header, kPngSignature, 8) == 0) {
    return MediaKind::Png;
  }
  if (len >= 6 && (memcmp(header, "GIF87a", 6) == 0 || memcmp(header, "GIF89a", 6) == 0)) {
    return MediaKind::Gif;
  }
  return MediaKind::Unknown;
}

MediaKind mimeToMediaKind(const char* contentType) {
  if (!contentType) return MediaKind::Unknown;
  while (*contentType == ' ' || *contentType == '\t') ++contentType;
  if (asciiStartsWithNoCase(contentType, "image/jpeg")) return MediaKind::Jpeg;
  if (asciiStartsWithNoCase(contentType, "image/png")) return MediaKind::Png;
  if (asciiStartsWithNoCase(contentType, "image/gif")) return MediaKind::Gif;
  return MediaKind::Unknown;
}

bool isValidMediaId(const char* id) {
  if (!id || id[0] == '\0') return false;
  size_t len = 0;
  for (const char* p = id; *p != '\0'; ++p) {
    unsigned char c = static_cast<unsigned char>(*p);
    bool ok = (c >= 'A' && c <= 'Z') ||
              (c >= 'a' && c <= 'z') ||
              (c >= '0' && c <= '9') ||
              c == '_' || c == '-';
    if (!ok) return false;
    ++len;
    if (len > VLUU_MAX_ID_LENGTH) return false;
  }
  return len >= 1;
}

bool isValidBrightness(int32_t value) {
  return value >= VLUU_MIN_BRIGHTNESS && value <= VLUU_MAX_BRIGHTNESS;
}

bool isValidSleepTimeout(int32_t value) {
  return value == 0 || value == 15 || value == 30 || value == 60 || value == 300;
}

bool isValidSlideshowInterval(int32_t value) {
  return value == 3 || value == 5 || value == 10 || value == 30;
}

bool isValidApPassword(const char* password) {
  if (!password) return false;
  size_t len = strlen(password);
  if (len < 8 || len > 63) return false;
  for (size_t i = 0; i < len; ++i) {
    unsigned char c = static_cast<unsigned char>(password[i]);
    if (c < 0x20 || c > 0x7E) return false;
  }
  return true;
}

void normalizeName(const char* raw, char* out, size_t outSize, const char* fallback) {
  if (!out || outSize == 0) return;
  size_t maxChars = outSize - 1;
  if (maxChars > VLUU_MAX_NAME_LENGTH) maxChars = VLUU_MAX_NAME_LENGTH;

  size_t w = 0;
  bool pendingSpace = false;
  if (raw) {
    for (const char* p = raw; *p != '\0'; ++p) {
      unsigned char c = static_cast<unsigned char>(*p);
      bool isSpaceOrCtrl = (c <= 0x20 || c == 0x7F);
      if (isSpaceOrCtrl) {
        if (w > 0) pendingSpace = true;
        continue;
      }
      if (pendingSpace) {
        if (w >= maxChars) break;
        out[w++] = ' ';
        pendingSpace = false;
      }
      if (w >= maxChars) break;
      out[w++] = static_cast<char>(c);
    }
  }
  while (w > 0 && out[w - 1] == ' ') --w;
  out[w] = '\0';

  if (w == 0 && fallback) {
    size_t fbLen = strlen(fallback);
    if (fbLen > maxChars) fbLen = maxChars;
    memcpy(out, fallback, fbLen);
    out[fbLen] = '\0';
  }
}

ApiError validateStrictName(const char* raw, char* out, size_t outSize) {
  if (!raw || !out || outSize == 0) {
    return makeApiError(ApiErrorCode::InvalidName, "Name cannot be empty.");
  }

  // Collapse whitespace and check exact length without silently truncating >40 chars.
  char temp[VLUU_MAX_NAME_LENGTH + 4];
  size_t w = 0;
  bool pendingSpace = false;
  bool overflow = false;

  for (const char* p = raw; *p != '\0'; ++p) {
    unsigned char c = static_cast<unsigned char>(*p);
    bool isSpaceOrCtrl = (c <= 0x20 || c == 0x7F);
    if (isSpaceOrCtrl) {
      if (w > 0) pendingSpace = true;
      continue;
    }
    if (pendingSpace) {
      if (w >= VLUU_MAX_NAME_LENGTH) {
        overflow = true;
        break;
      }
      temp[w++] = ' ';
      pendingSpace = false;
    }
    if (w >= VLUU_MAX_NAME_LENGTH) {
      overflow = true;
      break;
    }
    temp[w++] = static_cast<char>(c);
  }
  while (w > 0 && temp[w - 1] == ' ') --w;
  temp[w] = '\0';

  if (overflow) {
    return makeApiError(ApiErrorCode::InvalidName, "Name must be 40 characters or fewer.");
  }
  if (w == 0) {
    return makeApiError(ApiErrorCode::InvalidName, "Name cannot be empty.");
  }
  if (w >= outSize) w = outSize - 1;
  memcpy(out, temp, w);
  out[w] = '\0';
  return makeApiError(ApiErrorCode::Ok, "");
}

void nameFromFileName(const char* fileName, char* out, size_t outSize) {
  if (!fileName || fileName[0] == '\0') {
    normalizeName("", out, outSize, "Untitled");
    return;
  }
  const char* base = fileName;
  for (const char* p = fileName; *p != '\0'; ++p) {
    if (*p == '/' || *p == '\\') base = p + 1;
  }
  const char* lastDot = strrchr(base, '.');
  size_t stemLen = (lastDot && lastDot > base) ? static_cast<size_t>(lastDot - base) : strlen(base);
  char stem[VLUU_MAX_FILENAME_LENGTH + 1];
  if (stemLen > VLUU_MAX_FILENAME_LENGTH) stemLen = VLUU_MAX_FILENAME_LENGTH;
  memcpy(stem, base, stemLen);
  stem[stemLen] = '\0';
  normalizeName(stem, out, outSize, "Untitled");
}

void sanitizeFileName(const char* raw, MediaKind kind, const char* idFallback, char* out, size_t outSize) {
  if (!out || outSize == 0) return;
  size_t maxLen = outSize - 1;
  if (maxLen > VLUU_MAX_FILENAME_LENGTH) maxLen = VLUU_MAX_FILENAME_LENGTH;

  size_t w = 0;
  if (raw && raw[0] != '\0') {
    const char* base = raw;
    for (const char* p = raw; *p != '\0'; ++p) {
      if (*p == '/' || *p == '\\') base = p + 1;
    }
    for (const char* p = base; *p != '\0' && w < maxLen; ++p) {
      unsigned char c = static_cast<unsigned char>(*p);
      if (c < 0x20 || c == 0x7F || c == '"' || c == '\\' || c == '/') continue;
      out[w++] = static_cast<char>(c);
    }
  }
  while (w > 0 && out[w - 1] == ' ') --w;
  out[w] = '\0';

  if (w == 0) {
    const char* id = (idFallback && idFallback[0] != '\0') ? idFallback : "media";
    const char* ext = mediaKindToExt(kind);
    size_t idLen = strlen(id);
    size_t extLen = strlen(ext);
    if (idLen + 1 + extLen > maxLen) {
      idLen = maxLen > (extLen + 1) ? maxLen - extLen - 1 : 0;
    }
    memcpy(out, id, idLen);
    w = idLen;
    if (w < maxLen) out[w++] = '.';
    size_t copyExt = (w + extLen <= maxLen) ? extLen : (maxLen - w);
    memcpy(out + w, ext, copyExt);
    out[w + copyExt] = '\0';
  }
}

ApiError validateMediaStream(ByteReader& reader, MediaKind expectedKind, ValidatedMediaInfo* out) {
  if (!out) {
    return makeApiError(ApiErrorCode::BadRequest, "Missing output metadata target.");
  }
  *out = {};

  size_t totalSize = reader.size();
  if (totalSize == 0) {
    return makeApiError(ApiErrorCode::InvalidMedia, "Media file is empty.");
  }
  if (totalSize > VLUU_MAX_FILE_BYTES) {
    return makeApiError(ApiErrorCode::PayloadTooLarge, "Media file exceeds the 512 KiB per-file limit.");
  }

  if (!reader.seek(0)) {
    return makeApiError(ApiErrorCode::StorageError, "Could not seek media stream.");
  }
  uint8_t header[16] = {};
  size_t headerLen = reader.read(header, sizeof(header));
  MediaKind detected = detectMediaKind(header, headerLen);
  if (detected == MediaKind::Unknown) {
    return makeApiError(ApiErrorCode::InvalidMedia, "File bytes do not match JPEG, PNG or GIF.");
  }
  if (expectedKind != MediaKind::Unknown && detected != expectedKind) {
    return makeApiError(ApiErrorCode::InvalidMedia, "File signature does not match Content-Type.");
  }

  uint16_t w = 0;
  uint16_t h = 0;
  GifMeta gif = {};
  ApiError err = makeApiError(ApiErrorCode::Ok, "");

  if (detected == MediaKind::Jpeg) {
    err = parseJpegStream(reader, &w, &h);
  } else if (detected == MediaKind::Png) {
    err = parsePngStream(reader, &w, &h);
  } else if (detected == MediaKind::Gif) {
    err = parseGifStream(reader, &w, &h, &gif);
  }

  if (!err.ok()) return err;

  out->kind = detected;
  out->size = static_cast<uint32_t>(totalSize);
  out->width = w;
  out->height = h;
  out->hasGif = (detected == MediaKind::Gif);
  out->gif = gif;
  return makeApiError(ApiErrorCode::Ok, "");
}

ApiError validateMediaBuffer(const uint8_t* data, size_t len, MediaKind expectedKind, ValidatedMediaInfo* out) {
  MemoryByteReader reader(data, len);
  return validateMediaStream(reader, expectedKind, out);
}

ApiError applySettingsPatch(
    const DeviceSettings& current,
    const SettingsPatch& patch,
    size_t libraryCount,
    DeviceSettings* nextOut) {
  if (!nextOut) return makeApiError(ApiErrorCode::BadRequest, "Missing output settings.");

  bool anyField = patch.hasBrightness || patch.hasSleepTimeoutSec ||
                  patch.hasSlideshowEnabled || patch.hasSlideshowIntervalSec;
  if (!anyField) {
    return makeApiError(ApiErrorCode::InvalidSettings, "No settings were provided.");
  }

  DeviceSettings next = current;

  if (patch.hasBrightness) {
    if (!isValidBrightness(patch.brightness)) {
      return makeApiError(ApiErrorCode::InvalidSettings, "Brightness must be an integer 20-100.");
    }
    next.brightness = patch.brightness;
  }

  if (patch.hasSleepTimeoutSec) {
    if (!isValidSleepTimeout(patch.sleepTimeoutSec)) {
      return makeApiError(ApiErrorCode::InvalidSettings, "Sleep timeout is not an allowed value.");
    }
    next.sleepTimeoutSec = patch.sleepTimeoutSec;
  }

  if (patch.hasSlideshowEnabled) {
    if (patch.slideshowEnabled && libraryCount < 2) {
      return makeApiError(ApiErrorCode::InvalidSettings, "Add at least two media items before enabling slideshow.");
    }
    next.slideshowEnabled = patch.slideshowEnabled;
  }

  if (patch.hasSlideshowIntervalSec) {
    if (!isValidSlideshowInterval(patch.slideshowIntervalSec)) {
      return makeApiError(ApiErrorCode::InvalidSettings, "Slideshow interval is not an allowed value.");
    }
    next.slideshowIntervalSec = patch.slideshowIntervalSec;
  }

  *nextOut = next;
  return makeApiError(ApiErrorCode::Ok, "");
}

DeviceSettings sanitizePersistedSettings(const DeviceSettings& raw, size_t libraryCount) {
  DeviceSettings clean = {};
  clean.brightness = isValidBrightness(raw.brightness) ? raw.brightness : VLUU_DEFAULT_BRIGHTNESS;
  clean.sleepTimeoutSec = isValidSleepTimeout(raw.sleepTimeoutSec) ? raw.sleepTimeoutSec : VLUU_DEFAULT_SLEEP_TIMEOUT_SEC;
  clean.slideshowIntervalSec = isValidSlideshowInterval(raw.slideshowIntervalSec) ? raw.slideshowIntervalSec : VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC;
  clean.slideshowEnabled = raw.slideshowEnabled && (libraryCount >= 2);
  return clean;
}

bool validateBoardConfig(const char** errorOut) {
  if (VLUU_DISPLAY_WIDTH != 240 || VLUU_DISPLAY_HEIGHT != 240) {
    if (errorOut) *errorOut = "Display dimensions must be 240x240.";
    return false;
  }
  if (VLUU_BTN_DEBOUNCE_MS == 0 || VLUU_BTN_DEBOUNCE_MS >= VLUU_BTN_DOUBLE_CLICK_MS ||
      VLUU_BTN_DOUBLE_CLICK_MS >= VLUU_BTN_LONG_PRESS_MS) {
    if (errorOut) *errorOut = "Button timings must satisfy 0 < debounce < doubleClick < longPress.";
    return false;
  }
  if (VLUU_MAX_MEDIA_ITEMS < 1 || VLUU_MAX_FILE_BYTES == 0 ||
      VLUU_MEDIA_BUDGET_BYTES < VLUU_MAX_FILE_BYTES) {
    if (errorOut) *errorOut = "Storage limits are inconsistent.";
    return false;
  }
  if (!isValidApPassword(VLUU_AP_DEFAULT_PASSWORD)) {
    if (errorOut) *errorOut = "Default WPA2 AP password must be 8-63 printable ASCII characters.";
    return false;
  }
  if (!isValidBrightness(VLUU_DEFAULT_BRIGHTNESS) ||
      !isValidSleepTimeout(VLUU_DEFAULT_SLEEP_TIMEOUT_SEC) ||
      !isValidSlideshowInterval(VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC)) {
    if (errorOut) *errorOut = "Default settings violate allowed API bounds.";
    return false;
  }
  if (errorOut) *errorOut = "";
  return true;
}

} // namespace vluu
