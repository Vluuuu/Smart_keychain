#include "vluu/api_security.h"

#include <ctype.h>
#include <string.h>

#include "vluu/validation.h"

namespace vluu {
namespace {

bool equalsNoCase(const char* a, const char* b) {
  if (!a || !b) return false;
  while (*a && *b) {
    if (tolower(static_cast<unsigned char>(*a)) != tolower(static_cast<unsigned char>(*b))) {
      return false;
    }
    ++a;
    ++b;
  }
  return *a == '\0' && *b == '\0';
}

bool endsWithNoCase(const char* str, const char* suffix) {
  if (!str || !suffix) return false;
  size_t sLen = strlen(str);
  size_t sufLen = strlen(suffix);
  if (sufLen > sLen) return false;
  return equalsNoCase(str + (sLen - sufLen), suffix);
}

int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool hostMatchesAllowed(const char* hostHeader, const char* allowedHost) {
  if (!hostHeader || hostHeader[0] == '\0' || !allowedHost || allowedHost[0] == '\0') {
    return false;
  }
  // Strip optional `:80` default port when comparing against bare IP/hostname.
  size_t allowedLen = strlen(allowedHost);
  if (strncmp(hostHeader, allowedHost, allowedLen) != 0) return false;
  const char* rest = hostHeader + allowedLen;
  return *rest == '\0' || strcmp(rest, ":80") == 0;
}

bool originMatchesAllowed(const char* originHeader, const char* allowedHost) {
  if (!originHeader || originHeader[0] == '\0') return true;
  if (strncmp(originHeader, "http://", 7) != 0) return false;
  return hostMatchesAllowed(originHeader + 7, allowedHost);
}

} // namespace

ApiError validateApiRequestOrigin(
    bool isMutatingMethod,
    const char* hostHeader,
    const char* originHeader,
    const char* secFetchSiteHeader,
    const char* allowedHost) {
  // Always guard against DNS rebinding via Host header when present.
  if (hostHeader && hostHeader[0] != '\0' && !hostMatchesAllowed(hostHeader, allowedHost)) {
    return makeApiError(ApiErrorCode::Forbidden, "Request Host header does not match device AP address.");
  }

  // Reject explicit cross-origin requests (browsers always attach Origin on cross-origin
  // fetches and mutating requests, and Sec-Fetch-Site on modern browsers).
  if (originHeader && originHeader[0] != '\0' && !originMatchesAllowed(originHeader, allowedHost)) {
    return makeApiError(ApiErrorCode::Forbidden, "Cross-origin requests to the device API are blocked.");
  }

  if (secFetchSiteHeader && secFetchSiteHeader[0] != '\0') {
    bool allowedSite = equalsNoCase(secFetchSiteHeader, "same-origin") ||
                       equalsNoCase(secFetchSiteHeader, "none");
    if (!allowedSite && isMutatingMethod) {
      return makeApiError(ApiErrorCode::Forbidden, "Cross-site mutation requests are blocked.");
    }
    if (equalsNoCase(secFetchSiteHeader, "cross-site")) {
      return makeApiError(ApiErrorCode::Forbidden, "Cross-site requests to the device API are blocked.");
    }
  }

  return makeApiError(ApiErrorCode::Ok, "");
}

bool extractQueryParam(const char* query, const char* key, char* out, size_t outSize) {
  if (!query || !key || !out || outSize == 0) return false;
  out[0] = '\0';
  size_t keyLen = strlen(key);
  if (keyLen == 0) return false;

  const char* p = query;
  if (*p == '?') ++p;

  while (*p != '\0') {
    const char* amp = strchr(p, '&');
    size_t pairLen = amp ? static_cast<size_t>(amp - p) : strlen(p);
    const char* eq = static_cast<const char*>(memchr(p, '=', pairLen));
    size_t kLen = eq ? static_cast<size_t>(eq - p) : pairLen;

    if (kLen == keyLen && memcmp(p, key, keyLen) == 0) {
      if (!eq) return true;
      const char* v = eq + 1;
      const char* vEnd = p + pairLen;
      size_t w = 0;
      while (v < vEnd && w + 1 < outSize) {
        if (*v == '%' && (v + 2) < vEnd) {
          int hi = hexVal(v[1]);
          int lo = hexVal(v[2]);
          if (hi >= 0 && lo >= 0) {
            out[w++] = static_cast<char>((hi << 4) | lo);
            v += 3;
            continue;
          }
        } else if (*v == '+') {
          out[w++] = ' ';
          ++v;
          continue;
        }
        out[w++] = *v++;
      }
      out[w] = '\0';
      return true;
    }

    if (!amp) break;
    p = amp + 1;
  }
  return false;
}

bool extractMediaIdFromPath(
    const char* uriPath,
    char* idOut,
    size_t idOutSize,
    bool* isContentPathOut) {
  if (!uriPath || !idOut || idOutSize == 0 || !isContentPathOut) return false;
  idOut[0] = '\0';
  *isContentPathOut = false;

  constexpr const char* kPrefix = "/api/v1/media/";
  const size_t prefixLen = strlen(kPrefix);
  if (strncmp(uriPath, kPrefix, prefixLen) != 0) return false;

  const char* rest = uriPath + prefixLen;
  const char* q = strchr(rest, '?');
  size_t restLen = q ? static_cast<size_t>(q - rest) : strlen(rest);
  if (restLen == 0) return false;

  const char* slash = static_cast<const char*>(memchr(rest, '/', restLen));
  size_t idLen = 0;
  if (!slash) {
    idLen = restLen;
    *isContentPathOut = false;
  } else {
    idLen = static_cast<size_t>(slash - rest);
    size_t tailLen = restLen - idLen;
    if (tailLen == 8 && memcmp(slash, "/content", 8) == 0) {
      *isContentPathOut = true;
    } else {
      return false;
    }
  }

  if (idLen == 0 || idLen >= idOutSize || idLen > VLUU_MAX_ID_LENGTH) return false;
  memcpy(idOut, rest, idLen);
  idOut[idLen] = '\0';
  return isValidMediaId(idOut);
}

const char* contentTypeForWebPath(const char* path) {
  if (!path) return "application/octet-stream";
  if (endsWithNoCase(path, ".html")) return "text/html; charset=utf-8";
  if (endsWithNoCase(path, ".js") || endsWithNoCase(path, ".mjs")) {
    return "application/javascript; charset=utf-8";
  }
  if (endsWithNoCase(path, ".css")) return "text/css; charset=utf-8";
  if (endsWithNoCase(path, ".svg")) return "image/svg+xml";
  if (endsWithNoCase(path, ".woff2")) return "font/woff2";
  if (endsWithNoCase(path, ".json")) return "application/json; charset=utf-8";
  if (endsWithNoCase(path, ".png")) return "image/png";
  if (endsWithNoCase(path, ".jpg") || endsWithNoCase(path, ".jpeg")) return "image/jpeg";
  if (endsWithNoCase(path, ".gif")) return "image/gif";
  if (endsWithNoCase(path, ".ico")) return "image/x-icon";
  return "application/octet-stream";
}

bool isImmutableAssetPath(const char* path) {
  return path != nullptr && strncmp(path, "/assets/", 8) == 0;
}

bool isSafeWebAssetPath(const char* path) {
  if (!path || path[0] != '/') return false;
  if (strncmp(path, "/api/", 5) == 0 || strcmp(path, "/api") == 0) return false;
  if (strstr(path, "..") != nullptr) return false;
  if (strchr(path, '\\') != nullptr) return false;
  return strlen(path) <= 128;
}

} // namespace vluu
