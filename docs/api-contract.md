# VLUU Firmware ↔ Studio API Contract (v1)

Status: **implemented in M3 firmware (`firmware/src/net/http_server.cpp`) and Studio (`studio/src/transport/http/httpGateway.ts`), validated against the host-side HTTP mock server and ESP32-S3 compile; physical hardware verification pending M4.** Simulator mode (`SimulatorGateway`) remains active by default for browser-only use without hardware.

## 1. Transport & conventions

- **Base URL:** `http://192.168.4.1/api/v1` while the device AP is active.
- **AP SSID:** `VLUU-XXXX` (four uppercase hex characters derived from the ESP32-S3 SoftAP MAC address).
- **AP security:** WPA2-PSK (`WIFI_AUTH_WPA2_PSK`, configurable 8–63 char password persisted in NVS; default build value `vluu-setup`, overridable via build flags). AP is **off by default at boot** and toggled on demand via Button 2 long press, with a 15-minute inactivity auto-shutdown.
- **Address:** `192.168.4.1` is the device's AP gateway address. The AP does not provide internet routing.
- **Encoding:** JSON bodies are UTF-8 with `Content-Type: application/json; charset=utf-8`. Binary content uses `image/jpeg`, `image/png`, or `image/gif`.
- **Cross-origin / DNS-rebinding protection:** Studio is served by the device itself at `http://192.168.4.1`, so requests are same-origin and no permissive CORS (`Access-Control-Allow-Origin: *`) is emitted. Firmware validates `Host`, `Origin`, and `Sec-Fetch-Site` headers and rejects mismatched hosts or cross-origin/cross-site requests with `403 forbidden`.
- **Caching:** all API responses set `Cache-Control: no-store`. Static Studio assets under `/assets/*` use `Cache-Control: public, max-age=31536000, immutable` with pre-compressed `Content-Encoding: gzip`; `index.html` uses `Cache-Control: no-cache`.
- **JSON body limit:** 4 KiB. Larger JSON bodies → `413 payload_too_large`.
- **Timeouts (Studio client policy):** 5 s for control requests, 15 s for binary content. Safe `GET` requests retry once on transient network/503 failure; mutations (`POST`/`PUT`/`PATCH`/`DELETE`) are never auto-retried.
- **Concurrency:** one content write (`POST /media`, `PUT /media/{id}/content`) at a time. A second concurrent write → `409 busy`.
- **Timestamps:** `createdAt` / `updatedAt` are integer milliseconds. The device has no guaranteed wall clock; values are uptime-based (`millis()`) on ESP32. Clients must treat them as opaque ordering hints, not absolute time.

### Error shape

Every non-2xx JSON response:

```json
{ "error": { "code": "quota_exceeded", "message": "Not enough device storage." } }
```

| HTTP | `error.code` | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | Malformed JSON, missing/invalid query parameter, or missing confirmation token |
| 400 | `invalid_media` | Bytes do not match a supported image/GIF or fail decode/structure checks |
| 400 | `invalid_name` | Name empty after trimming or longer than 40 characters |
| 400 | `invalid_order` | Order array is not an exact permutation of stored ids |
| 400 | `invalid_settings` | Unknown field or value outside the allowed set |
| 403 | `forbidden` | Cross-origin, cross-site, or mismatched `Host` header blocked |
| 404 | `not_found` | Unknown media id or route |
| 405 | `method_not_allowed` | Unsupported method for a known route |
| 409 | `library_full` | 24-item limit reached |
| 409 | `quota_exceeded` | Media storage budget would be exceeded |
| 409 | `busy` | Another content write is in progress |
| 413 | `payload_too_large` | Binary or JSON body exceeds its limit |
| 415 | `unsupported_media_type` | `Content-Type` is not JPEG, PNG or GIF |
| 500 | `storage_error` | LittleFS/NVS write or read failure |
| 503 | `unavailable` | Subsystem temporarily unavailable (e.g. memory/low-power transition) |

Unknown routes return `404 not_found`. Unsupported methods on known routes return `405 method_not_allowed`.

## 2. Limits (M3 reconciled with 4 MiB flash layout)

| Limit | Value | Source of truth |
| --- | --- | --- |
| Display | 240 × 240 px | Fixed product requirement (`VLUU_DISPLAY_WIDTH/HEIGHT`) |
| Max media items | 24 | `VLUU_MAX_MEDIA_ITEMS` / `MAX_MEDIA_ITEMS` |
| Max per-file bytes | 524 288 (512 KiB) | `VLUU_MAX_FILE_BYTES` / `MAX_FILE_BYTES` |
| Media storage budget | 2 097 152 bytes (2.00 MiB) configured, dynamically capped to mounted LittleFS usable space | `VLUU_MEDIA_BUDGET_BYTES` / `MAX_TOTAL_BYTES` (2.625 MiB LittleFS − 208 KiB `/www` Studio − metadata/reserve) |
| Name length | 1–40 characters after trim | `VLUU_MAX_NAME_LENGTH` / `MAX_NAME_LENGTH` |
| Brightness | Integer 20–100 (%) | Stored in NVS; hardware PWM gated by `VLUU_BACKLIGHT_PWM_VERIFIED` until M4 |
| Sleep timeout | `0` (never), `15`, `30`, `60`, `300` seconds | `SLEEP_OPTIONS` |
| Slideshow interval | `3`, `5`, `10`, `30` seconds | `SLIDESHOW_OPTIONS` |

Firmware dynamically caps the configured 2.00 MiB budget against `LittleFS.totalBytes() - webAssetsBytes - VLUU_FS_RESERVE_BYTES` on boot so actual available capacity is always reported honestly once hardware is mounted.

## 3. Resource schemas

### 3.1 `MediaJson`

```json
{
  "id": "demo-orbit-loop",
  "name": "Orbit Loop",
  "fileName": "orbit-loop.gif",
  "kind": "gif",
  "mimeType": "image/gif",
  "size": 217190,
  "width": 240,
  "height": 240,
  "createdAt": 1797315600000,
  "updatedAt": 1797315600000,
  "gif": {
    "frameCount": 16,
    "durationMs": 1440,
    "loopCount": 0
  }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Stable, URL-safe (`[A-Za-z0-9_-]{1,40}`). Generated by the device; never reused after deletion. |
| `name` | string | Display name, 1–40 characters, trimmed. Duplicates allowed. |
| `fileName` | string | Original or generated file name, informational only. |
| `kind` | `"jpeg" \| "png" \| "gif"` | Detected from bytes, not from extension. |
| `mimeType` | string | Canonical MIME for `kind`. |
| `size` | integer | Stored byte length. |
| `width`, `height` | integer | Intrinsic pixel dimensions, 1–4096. |
| `createdAt`, `updatedAt` | integer | Milliseconds; opaque ordering hint. |
| `gif` | object? | Present only when `kind == "gif"`. `frameCount ≥ 1`; `durationMs` is the sum of frame delays (may be 0); `loopCount` is the raw NETSCAPE/ANIMEXTS value (`0` = infinite), or `null` if no loop extension is present. |

### 3.2 `DeviceJson`

```json
{
  "id": "VLUU-7F3A",
  "ssid": "VLUU-7F3A",
  "firmwareVersion": "0.3.0",
  "apiVersion": "v1",
  "display": { "width": 240, "height": 240 },
  "storage": {
    "totalBytes": 2097152,
    "usedBytes": 340848,
    "maxItems": 24,
    "fsTotalBytes": 2752512,
    "fsUsedBytes": 553853,
    "webAssetsBytes": 213005
  },
  "capabilities": {
    "gpioMapVerified": false,
    "backlightPwmVerified": false,
    "batteryMonitorVerified": false,
    "chargerVerified": false,
    "psramAvailable": true,
    "psramBytes": 2097152,
    "flashBytes": 4194304,
    "displayInitialized": true,
    "storageMounted": true,
    "wifiOnDemand": true,
    "factoryResetSupported": true
  }
}
```

`storage.usedBytes` is the sum of stored media `size` values. `capabilities` explicitly reports hardware verification gates and boot-probed flash/PSRAM capacity; battery percentage and charging state are **never** fabricated. Studio adds `transport: "device"` and derives `targetAddress` from the gateway base URL; those are not wire fields.

### 3.3 `SettingsJson`

```json
{
  "brightness": 85,
  "sleepTimeoutSec": 60,
  "slideshowEnabled": false,
  "slideshowIntervalSec": 5
}
```

All fields are required in responses. `PATCH /settings` accepts any non-empty subset; unknown fields are rejected.

### 3.4 `StateJson` (aggregate read model)

```json
{
  "device": { "...": "DeviceJson" },
  "settings": { "...": "SettingsJson" },
  "activeId": "m_000001",
  "items": [ { "...": "MediaJson" } ],
  "playback": {
    "asleep": false,
    "paused": false,
    "slideshowActive": false,
    "currentGifFrame": 4,
    "currentGifLoop": 0,
    "gifFinished": false
  }
}
```

- `items` is the **explicit playback order**. Clients must not re-sort it for storage.
- `activeId` is `null` only when the library is empty; otherwise it must reference an item in `items`.
- `items.length ≤ 24`; `sum(items[].size) == device.storage.usedBytes ≤ device.storage.totalBytes`.
- On boot the device restores `activeId` from NVS if the referenced media still exists; otherwise it selects the first item.

## 4. Endpoints

### `GET /api/v1/health`

No auth, no state change. Used to confirm the AP/HTTP server is reachable.

```json
{ "ok": true, "uptimeMs": 123456, "wifiActive": true, "storageMounted": true }
```

### `GET /api/v1/state`

Returns `200` + `StateJson`. This is the single source of truth for Studio's snapshot.

### `GET /api/v1/storage`

Returns `200` + the `device.storage` object (`totalBytes`, `usedBytes`, `maxItems`, `fsTotalBytes`, `fsUsedBytes`, `webAssetsBytes`).

### `GET /api/v1/media`

Returns `200` + `{ "activeId": string | null, "items": MediaJson[] }`.

### `GET /api/v1/settings`

Returns `200` + `SettingsJson`.

### `GET /api/v1/playback` and `POST /api/v1/playback`

`GET` returns `200` + `playback` state object. `POST` accepts `{ "action": "play" | "pause" | "toggle_pause" | "next" | "prev" | "wake" | "sleep" }` and returns `200` + `{ "activeId": string | null, "playback": { ... } }`.

### `POST /api/v1/factory-reset`

Clears all stored media files in `/media`, resets `/meta/index.json`, and restores default NVS settings (never deletes embedded Studio `/www` assets). Requires explicit confirmation body:

```json
{ "confirm": "RESET-VLUU" }
```

Missing or incorrect token returns `400 bad_request`. Success returns `200` + `{ "ok": true, "reset": true }`.

### `GET /api/v1/media/{id}/content`

Returns the raw stored bytes.

- `200` with canonical `Content-Type`, `Content-Length`, `Cache-Control: no-store`.
- `404 not_found` if the item does not exist.
- Bytes are returned exactly as stored; no on-the-fly transcoding.

### `POST /api/v1/media?name={name}&filename={filename}`

Uploads a new media item. `name` and `filename` are URL-encoded UTF-8 query parameters; `name` may be omitted and is then derived from `filename` (or `"Untitled"`). Request body is the raw file bytes. Multipart is deliberately not used: it keeps the ESP32 HTTP handler small and lets the body stream to a temporary file.

```http
POST /api/v1/media?name=Orbit%20Loop&filename=orbit-loop.gif HTTP/1.1
Host: 192.168.4.1
Content-Type: image/gif
Content-Length: 217190

<binary>
```

Validation order:

1. `Content-Type` must be `image/jpeg`, `image/png`, or `image/gif` → else `415 unsupported_media_type`.
2. `Content-Length` must be present, `> 0`, and `≤ 524288` → else `413 payload_too_large` (empty body → `400 invalid_media`).
3. Library count `< 24` → else `409 library_full`.
4. `usedBytes + bodyLength ≤ storage.totalBytes` → else `409 quota_exceeded`.
5. Bytes must match the declared signature, decode successfully, and (for GIF) parse with ≥ 1 frame and a trailer → else `400 invalid_media`.
6. Write temp file, verify length, atomically move into LittleFS, update index, then return.

Responses:

- `201 Created`, `Location: /api/v1/media/{id}/content`, body `MediaJson`.
- The new item is appended to the end of `items`. It does **not** become active automatically.

### `PUT /api/v1/media/{id}/content?name={optionalName}`

Replaces an existing item's bytes (used by the Studio editor's “save 240 × 240 copy”). Same headers and validation as `POST`, except:

- The storage check is `usedBytes - oldSize + newSize ≤ totalBytes`.
- The item keeps its `id`, `fileName`, `createdAt` and position in `items`; `name` changes only if the query parameter is supplied; `updatedAt` is refreshed.
- If the replaced item is active, playback reloads it; if the active GIF was mid-loop, playback restarts at frame 0 (documented behaviour, not a guarantee of seamlessness).

Responses: `200 OK` + updated `MediaJson`; `404 not_found`; error cases as above.

### `PATCH /api/v1/media/{id}`

```json
{ "name": "Dusk Ridge — evening" }
```

Trims whitespace, rejects empty or > 40 characters (`400 invalid_name`), returns `200` + updated `MediaJson`. Duplicate names are allowed. `404 not_found` if missing.

### `DELETE /api/v1/media/{id}`

Returns `204 No Content`. If the deleted item was active, the device selects its successor in playback order, or its predecessor if it was last; if the library becomes empty, `activeId` becomes `null`. Deletion is persisted before `204` is returned. `404 not_found` if missing.

### `PUT /api/v1/media/order`

```json
{ "ids": ["demo-paper-cat", "demo-orbit-loop", "demo-dusk-ridge"] }
```

`ids` must contain every stored id exactly once. Unknown ids, duplicates, or missing ids → `400 invalid_order`; the existing order is unchanged. Returns `200` + `{ "ids": [...] }`.

### `PUT /api/v1/active`

```json
{ "mediaId": "demo-dusk-ridge" }
```

Sets the displayed item. `mediaId: null` is accepted only when the library is empty; otherwise `400 invalid_media`. Unknown id → `404 not_found`. Returns `200` + `{ "activeId": "demo-dusk-ridge" }`. The selection is persisted to NVS before responding.

### `PATCH /api/v1/settings`

Any non-empty subset of `SettingsJson`, for example `{ "slideshowEnabled": true, "slideshowIntervalSec": 10 }`.

- Brightness must be an integer 20–100.
- `sleepTimeoutSec` ∈ `{0, 15, 30, 60, 300}`.
- `slideshowEnabled` boolean.
- `slideshowIntervalSec` ∈ `{3, 5, 10, 30}`.
- Unknown keys or wrong types → `400 invalid_settings`; nothing is applied.
- Returns `200` + the complete updated `SettingsJson`. Settings are persisted to NVS before responding. Brightness is applied immediately (actual backlight hardware pending M4).

## 5. Device behaviour implied by the contract (for M3)

These behaviours are design intent; none is implemented or verified yet.

- **Standalone playback:** after Wi-Fi is off, the device continues GIF playback, slideshow, button navigation, sleep and brightness using stored media/settings.
- **GIF timing:** frame delays come from the file's Graphic Control Extension; disposal methods and transparency must be honoured by the decoder configuration. Loop count 0 means loop forever; a positive count repeats accordingly. Per-asset loop override is not in v1.
- **Slideshow:** advances `activeId` every `slideshowIntervalSec` when enabled and more than one item exists, wrapping from last to first. Manual previous/next restarts the interval timer. Playback pauses while the screen is asleep.
- **Sleep:** after `sleepTimeoutSec` without a key press, the display and backlight turn off and GIF decoding pauses. `0` means never sleep. Any key press wakes the screen **without** changing media; the next key press navigates. Slideshow auto-advances do not count as user activity, so the screen still sleeps on schedule and playback resumes on wake.
- **Keys:** KEY_PREV and KEY_NEXT, debounced; wrap around the ends of the playback order.
- **Wi-Fi lifecycle:** AP is **off by default**. A session (trigger and credential policy TBD) enables `VLUU-XXXX` at `192.168.4.1` for a bounded window, after which it shuts down. Studio does not need Wi-Fi for the device to keep playing.
- **Power-loss safety:** writes use temp-file + rename semantics; on boot, orphan temp files are removed and the index is reconciled with LittleFS.

## 6. Studio transport mapping

| Gateway method | HTTP call(s) |
| --- | --- |
| `init()` | `GET /state`, then `GET /media/{id}/content` for each item |
| `addMedia(input)` | `POST /media?name=…&filename=…` with raw blob, then refresh |
| `replaceMedia(id, input)` | `PUT /media/{id}/content` with raw blob, then refresh |
| `renameMedia(id, name)` | `PATCH /media/{id}` JSON, then refresh |
| `deleteMedia(id)` | `DELETE /media/{id}`, then refresh |
| `reorderMedia(ids)` | `PUT /media/order` JSON, then refresh |
| `setActiveMedia(id)` | `PUT /active` JSON, then refresh |
| `updateSettings(patch)` | `PATCH /settings` JSON, then refresh |
| `controlPlayback(action)` | `POST /playback` JSON, then refresh |
| `factoryReset(confirm)` | `POST /factory-reset` JSON with explicit token, clear blob cache, then refresh |
| `checkHealth()` | `GET /health` |
| `reset()` | Simulator-only operation → `GatewayError('unsupported')` |

`HttpGateway` caches downloaded media blobs by `(id, size, updatedAt, kind)` across refreshes so metadata/settings mutations do not re-download unchanged media over the ESP32 AP, and reports upload progress via `XMLHttpRequest` when requested.

## 7. Versioning

- The path version (`/api/v1`) is bumped on breaking changes to routes, required fields, or semantics.
- Additive optional response fields are allowed within v1; clients must ignore unknown response fields. Unknown **request** fields in `PATCH /settings` and `PUT` bodies are rejected.
- This contract is a draft until exercised against firmware in M3; changes must update `docs/api-contract.md`, `studio/src/transport/http/httpGateway.ts`, and firmware handlers together.
