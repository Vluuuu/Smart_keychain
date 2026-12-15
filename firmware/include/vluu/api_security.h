#pragma once

#include <stddef.h>
#include <stdint.h>

#include "vluu/types.h"

namespace vluu {

// Validates HTTP Host, Origin, and Sec-Fetch-Site headers to protect device
// APIs from cross-origin CSRF and DNS-rebinding attacks while allowing
// same-origin browser requests from http://192.168.4.1 and direct local tools.
ApiError validateApiRequestOrigin(
    bool isMutatingMethod,
    const char* hostHeader,
    const char* originHeader,
    const char* secFetchSiteHeader,
    const char* allowedHost = VLUU_AP_HOST_NAME);

// Extracts and URL-decodes a single query parameter into `out`.
// Returns true if parameter key was present in `query`.
bool extractQueryParam(const char* query, const char* key, char* out, size_t outSize);

// Extracts the `{id}` segment from `/api/v1/media/{id}` or `/api/v1/media/{id}/content`.
bool extractMediaIdFromPath(
    const char* uriPath,
    char* idOut,
    size_t idOutSize,
    bool* isContentPathOut);

// Maps a static web asset path (without `.gz`) to its HTTP Content-Type.
const char* contentTypeForWebPath(const char* path);

// Returns true if the web asset path is content-hashed (immutable caching).
bool isImmutableAssetPath(const char* path);

// Validates that a requested static path is safe (no `..`, NUL, or API prefix).
bool isSafeWebAssetPath(const char* path);

} // namespace vluu
