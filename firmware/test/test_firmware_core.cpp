#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <fstream>
#include <string>
#include <vector>

#include "board_config.h"
#include "vluu/api_security.h"
#include "vluu/button_fsm.h"
#include "vluu/gif_compositor.h"
#include "vluu/media_index.h"
#include "vluu/playback_fsm.h"
#include "vluu/validation.h"

using namespace vluu;

namespace {

int gTestsRun = 0;
int gTestsFailed = 0;

#define CHECK(cond, msg)                                                           \
  do {                                                                             \
    if (!(cond)) {                                                                 \
      fprintf(stderr, "  FAIL [%s:%d]: %s\n", __FILE__, __LINE__, msg);           \
      gTestsFailed++;                                                              \
      return;                                                                      \
    }                                                                              \
  } while (0)

#define RUN_TEST(fn)                     \
  do {                                   \
    int before = gTestsFailed;           \
    gTestsRun++;                         \
    fn();                                \
    if (gTestsFailed == before) {        \
      printf("  PASS  %s\n", #fn);       \
    }                                    \
  } while (0)

std::string gFixturesDir;

bool readFile(const std::string& path, std::vector<uint8_t>* out) {
  std::ifstream f(path, std::ios::binary);
  if (!f.is_open()) return false;
  f.seekg(0, std::ios::end);
  std::streamoff sz = f.tellg();
  if (sz < 0) return false;
  f.seekg(0, std::ios::beg);
  out->resize(static_cast<size_t>(sz));
  if (sz > 0) {
    f.read(reinterpret_cast<char*>(out->data()), sz);
  }
  return f.good() || f.eof();
}

void testConfigValidation() {
  const char* err = nullptr;
  CHECK(validateBoardConfig(&err), "Default board config should be valid");
  CHECK(VLUU_GPIO_MAP_VERIFIED == 0, "GPIO map must stay explicitly unverified in M3");
  CHECK(VLUU_BACKLIGHT_PWM_VERIFIED == 0, "Backlight PWM must stay unverified in M3");
  CHECK(VLUU_BATTERY_MONITOR_VERIFIED == 0, "Battery monitor must stay unverified in M3");
  CHECK(VLUU_CHARGER_VERIFIED == 0, "Charger must stay unverified in M3");
  CHECK(isValidApPassword("vluu-setup"), "Default WPA2 password should be valid");
  CHECK(!isValidApPassword("short"), "Password < 8 chars must be rejected");
  CHECK(!isValidApPassword("bad\npass123"), "Control chars in password must be rejected");
}

void testButtonGesturesAndDebounce() {
  ButtonConfig cfg = {30, 320, 800};
  ButtonFsm btn(cfg);
  btn.reset(0, false);

  // Glitch shorter than 30 ms debounce must be ignored.
  CHECK(btn.update(true, 10) == ButtonEvent::None, "Initial press edge");
  CHECK(btn.update(true, 25) == ButtonEvent::None, "Still bouncing");
  CHECK(btn.update(false, 30) == ButtonEvent::None, "Released before debounce");
  CHECK(btn.update(false, 500) == ButtonEvent::None, "No event after bounce");

  // Single press: press at 1000, stable at 1030, release at 1100, stable release at 1130,
  // double-click window expires at 1130 + 320 = 1450.
  CHECK(btn.update(true, 1000) == ButtonEvent::None, "Press start");
  CHECK(btn.update(true, 1030) == ButtonEvent::None, "Press debounced");
  CHECK(btn.isPressed(), "Button should be pressed");
  CHECK(btn.update(false, 1100) == ButtonEvent::None, "Release edge");
  CHECK(btn.update(false, 1130) == ButtonEvent::None, "Release debounced, waiting double-click");
  CHECK(btn.update(false, 1440) == ButtonEvent::None, "Not yet expired");
  CHECK(btn.update(false, 1450) == ButtonEvent::SinglePress, "Single press emitted at expiry");
  CHECK(btn.update(false, 2000) == ButtonEvent::None, "No duplicate single press");

  // Double press: two short clicks within 320 ms -> emits ONLY DoublePress.
  CHECK(btn.update(true, 3000) == ButtonEvent::None, "Click 1 press");
  CHECK(btn.update(true, 3030) == ButtonEvent::None, "Click 1 stable");
  CHECK(btn.update(false, 3080) == ButtonEvent::None, "Click 1 release");
  CHECK(btn.update(false, 3110) == ButtonEvent::None, "Click 1 debounced release");
  CHECK(btn.update(true, 3200) == ButtonEvent::None, "Click 2 press");
  CHECK(btn.update(true, 3230) == ButtonEvent::None, "Click 2 stable");
  CHECK(btn.update(false, 3280) == ButtonEvent::None, "Click 2 release");
  CHECK(btn.update(false, 3310) == ButtonEvent::DoublePress, "DoublePress emitted on second release");
  CHECK(btn.update(false, 4000) == ButtonEvent::None, "No trailing SinglePress after DoublePress");

  // Long press: held >= 800 ms -> emits LongPress; releasing emits NOTHING.
  CHECK(btn.update(true, 5000) == ButtonEvent::None, "Long press edge");
  CHECK(btn.update(true, 5030) == ButtonEvent::None, "Long press debounced (pressStart=5030)");
  CHECK(btn.update(true, 5820) == ButtonEvent::None, "Before 800ms");
  CHECK(btn.update(true, 5830) == ButtonEvent::LongPress, "LongPress at +800ms");
  CHECK(btn.update(true, 6500) == ButtonEvent::None, "Holding does not repeat LongPress");
  CHECK(btn.update(false, 6600) == ButtonEvent::None, "Release edge after long press");
  CHECK(btn.update(false, 6630) == ButtonEvent::None, "Release consumed cleanly");
  CHECK(btn.update(false, 7500) == ButtonEvent::None, "No single press after long release");

  // Click followed by a long hold -> emits LongPress only, never DoublePress.
  CHECK(btn.update(true, 8000) == ButtonEvent::None, "First tap down");
  CHECK(btn.update(true, 8030) == ButtonEvent::None, "First tap stable");
  CHECK(btn.update(false, 8070) == ButtonEvent::None, "First tap up");
  CHECK(btn.update(false, 8100) == ButtonEvent::None, "First tap stable up");
  CHECK(btn.update(true, 8200) == ButtonEvent::None, "Second press down");
  CHECK(btn.update(true, 8230) == ButtonEvent::None, "Second press stable");
  CHECK(btn.update(true, 9030) == ButtonEvent::LongPress, "LongPress cancels pending click");
  CHECK(btn.update(false, 9100) == ButtonEvent::None, "Release edge");
  CHECK(btn.update(false, 9130) == ButtonEvent::None, "No DoublePress on release");

  // Button held across boot must not fire spurious event on release.
  btn.reset(10000, true);
  CHECK(btn.update(true, 11500) == ButtonEvent::None, "Held across boot does not fire LongPress");
  CHECK(btn.update(false, 11600) == ButtonEvent::None, "Boot release edge");
  CHECK(btn.update(false, 11630) == ButtonEvent::None, "Boot release stable");
  CHECK(btn.update(false, 12500) == ButtonEvent::None, "No click after boot release");

  // Mapping checks.
  CHECK(mapButton1Event(ButtonEvent::SinglePress) == ButtonAction::PrevMedia, "Btn1 single -> Prev");
  CHECK(mapButton1Event(ButtonEvent::DoublePress) == ButtonAction::CycleBrightness, "Btn1 double -> Brightness");
  CHECK(mapButton1Event(ButtonEvent::LongPress) == ButtonAction::ToggleSleep, "Btn1 long -> Sleep/Wake");
  CHECK(mapButton2Event(ButtonEvent::SinglePress) == ButtonAction::NextMedia, "Btn2 single -> Next");
  CHECK(mapButton2Event(ButtonEvent::DoublePress) == ButtonAction::TogglePlayPause, "Btn2 double -> Play/Pause");
  CHECK(mapButton2Event(ButtonEvent::LongPress) == ButtonAction::ToggleWifiAp, "Btn2 long -> Wi-Fi AP");
}

void testMediaNavigationAndIndexQuotas() {
  CHECK(PlaybackFsm::stepIndex(0, 1, 0) == -1, "Empty library step returns -1");
  CHECK(PlaybackFsm::stepIndex(0, 1, 1) == 0, "Single item stays at 0");
  CHECK(PlaybackFsm::stepIndex(0, -1, 3) == 2, "Prev wraps 0 -> 2");
  CHECK(PlaybackFsm::stepIndex(2, 1, 3) == 0, "Next wraps 2 -> 0");

  MediaIndex idx;
  idx.setBudgetBytes(10000);

  MediaRecord a = {};
  MediaIndex::formatMediaId(1, a.id, sizeof(a.id));
  strncpy(a.name, "Alpha", sizeof(a.name) - 1);
  a.kind = MediaKind::Jpeg;
  a.size = 4000;
  a.width = 240;
  a.height = 240;

  MediaRecord b = a;
  MediaIndex::formatMediaId(2, b.id, sizeof(b.id));
  strncpy(b.name, "Beta", sizeof(b.name) - 1);
  b.size = 4000;

  MediaRecord c = a;
  MediaIndex::formatMediaId(3, c.id, sizeof(c.id));
  strncpy(c.name, "Gamma", sizeof(c.name) - 1);
  c.size = 3000; // 4000+4000+3000 > 10000 -> quota_exceeded

  CHECK(idx.addItem(a).ok(), "Add Alpha");
  CHECK(idx.addItem(b).ok(), "Add Beta");
  CHECK(strcmp(idx.activeId(), a.id) == 0, "First item becomes active; second does not steal active");
  CHECK(idx.addItem(c).code == ApiErrorCode::QuotaExceeded, "Quota enforced on add");

  // Atomic replace delta check: replacing 4000 B with 6000 B fits (4000 + 6000 == 10000).
  MediaRecord bBig = b;
  bBig.size = 6000;
  CHECK(idx.replaceItem(b.id, bBig).ok(), "Replace fits within delta budget");
  CHECK(idx.usedBytes() == 10000, "Used bytes updated");

  // Replacing with 6001 B fails quota.
  bBig.size = 6001;
  CHECK(idx.replaceItem(b.id, bBig).code == ApiErrorCode::QuotaExceeded, "Replace over budget rejected");

  // Rename strict validation.
  CHECK(idx.renameItem(a.id, "   ", 10).code == ApiErrorCode::InvalidName, "Blank name rejected");
  CHECK(idx.renameItem(a.id, "12345678901234567890123456789012345678901", 10).code == ApiErrorCode::InvalidName,
        "41-char name rejected");
  CHECK(idx.renameItem(a.id, "  Alpha   Two ", 10).ok(), "Valid rename succeeds");
  CHECK(strcmp(idx.findById(a.id)->name, "Alpha Two") == 0, "Whitespace collapsed");

  // Reorder permutation validation.
  const char* badDup[] = {a.id, a.id};
  CHECK(idx.reorderItems(badDup, 2).code == ApiErrorCode::InvalidOrder, "Duplicate IDs rejected");
  const char* badMissing[] = {a.id};
  CHECK(idx.reorderItems(badMissing, 1).code == ApiErrorCode::InvalidOrder, "Missing IDs rejected");
  const char* goodOrder[] = {b.id, a.id};
  CHECK(idx.reorderItems(goodOrder, 2).ok(), "Valid permutation succeeds");
  CHECK(strcmp(idx.itemAt(0)->id, b.id) == 0, "Order updated");

  // Active null rejected when non-empty.
  CHECK(idx.setActiveId(nullptr).code == ApiErrorCode::InvalidMedia, "Null active rejected when non-empty");

  // Delete active selects predecessor/successor properly.
  CHECK(idx.setActiveId(b.id).ok(), "Select first item b");
  bool activeChanged = false;
  CHECK(idx.deleteItem(b.id, &activeChanged).ok(), "Delete active first item");
  CHECK(activeChanged && strcmp(idx.activeId(), a.id) == 0, "Successor selected");
  CHECK(idx.deleteItem(a.id, &activeChanged).ok(), "Delete last remaining item");
  CHECK(activeChanged && idx.activeId() == nullptr, "Active becomes null when empty");
  CHECK(idx.setActiveId(nullptr).ok(), "Null active allowed when empty");

  // Library 24-item cap enforcement.
  idx.setBudgetBytes(10 * 1024 * 1024);
  for (uint32_t i = 1; i <= VLUU_MAX_MEDIA_ITEMS; ++i) {
    MediaRecord r = a;
    MediaIndex::formatMediaId(100 + i, r.id, sizeof(r.id));
    r.size = 100;
    CHECK(idx.addItem(r).ok(), "Add up to 24 items");
  }
  MediaRecord overflow = a;
  MediaIndex::formatMediaId(999, overflow.id, sizeof(overflow.id));
  overflow.size = 100;
  CHECK(idx.addItem(overflow).code == ApiErrorCode::LibraryFull, "25th item rejected as library_full");
}

void testInterruptedUploadAndBootReconciliation() {
  MediaIndex idx;
  idx.setBudgetBytes(100000);

  MediaRecord okRec = {};
  strncpy(okRec.id, "m_000001", sizeof(okRec.id) - 1);
  strncpy(okRec.name, "Good", sizeof(okRec.name) - 1);
  okRec.kind = MediaKind::Gif;
  okRec.size = 5000;
  okRec.width = 240;
  okRec.height = 240;

  MediaRecord missingRec = okRec;
  strncpy(missingRec.id, "m_000002", sizeof(missingRec.id) - 1);

  MediaRecord truncatedRec = okRec;
  strncpy(truncatedRec.id, "m_000003", sizeof(truncatedRec.id) - 1);
  truncatedRec.size = 8000;

  CHECK(idx.addItem(okRec).ok(), "Add okRec");
  CHECK(idx.addItem(missingRec).ok(), "Add missingRec");
  CHECK(idx.addItem(truncatedRec).ok(), "Add truncatedRec");

  auto lookup = [](const char* id, MediaKind, uint32_t* sizeOut, void*) -> bool {
    if (strcmp(id, "m_000001") == 0) {
      *sizeOut = 5000;
      return true;
    }
    if (strcmp(id, "m_000003") == 0) {
      *sizeOut = 1234; // Interrupted write mismatch!
      return true;
    }
    return false; // m_000002 missing on disk
  };

  size_t dropped = idx.reconcile(lookup, nullptr, "m_000002");
  CHECK(dropped == 2, "Reconcile must drop missing and size-mismatched entries");
  CHECK(idx.count() == 1, "Only verified file survives");
  CHECK(strcmp(idx.activeId(), "m_000001") == 0, "Fallback activeId selects surviving item");
}

void testPlaybackStateMachineAndGifLoops() {
  DeviceSettings settings = {};
  settings.brightness = 50;
  settings.sleepTimeoutSec = 15;
  settings.slideshowEnabled = true;
  settings.slideshowIntervalSec = 5;

  PlaybackFsm fsm;
  fsm.init(1000, settings, 3);
  fsm.onMediaLoaded(1000, true, 0); // Infinite loop GIF

  // First frame due immediately.
  auto fx = fsm.tick(1000);
  CHECK(fx.shouldAdvanceGifFrame && !fx.requestGifRewind, "First GIF frame due immediately");

  // Zero-delay frame normalized to 100 ms.
  fsm.onGifFrameDecoded(1000, 0, false);
  CHECK(!fsm.tick(1099).shouldAdvanceGifFrame, "Zero delay normalized to 100 ms (not due at 99 ms)");
  CHECK(fsm.tick(1100).shouldAdvanceGifFrame, "Due at +100 ms");

  // Variable delay (60 ms) + end of stream on infinite loop -> holds 60 ms then rewinds.
  fsm.onGifFrameDecoded(1100, 60, true);
  CHECK(!fsm.tick(1159).shouldAdvanceGifFrame, "Holds last frame for full 60 ms");
  fx = fsm.tick(1160);
  CHECK(fx.shouldAdvanceGifFrame && fx.requestGifRewind, "Infinite loop rewinds after final frame delay");

  // Slideshow advances at +5000 ms (t=6000) without resetting sleep timer!
  fx = fsm.tick(6000);
  CHECK(fx.mediaStep == 1, "Slideshow advances at 5s interval");

  // Sleep still fires at 1000 + 15000 = 16000 despite slideshow advance at 6000!
  fx = fsm.tick(16000);
  CHECK(fx.sleepChanged && fx.asleep, "Sleep fires on schedule even during slideshow");

  // While asleep, tick neither advances slideshow nor GIF.
  fx = fsm.tick(25000);
  CHECK(fx.mediaStep == 0 && !fx.shouldAdvanceGifFrame, "Paused while asleep");

  // Button Next while asleep wakes WITHOUT changing media!
  fx = fsm.handleButtonAction(ButtonAction::NextMedia, 26000);
  CHECK(fx.sleepChanged && !fx.asleep && fx.mediaStep == 0, "Key wakes without navigating");

  // Next press while awake navigates normally.
  fx = fsm.handleButtonAction(ButtonAction::NextMedia, 26500);
  CHECK(fx.mediaStep == 1 && !fx.sleepChanged, "Second key navigates");

  // Play/pause toggle.
  fx = fsm.handleButtonAction(ButtonAction::TogglePlayPause, 27000);
  CHECK(fx.pauseChanged && fx.paused, "Double-click Btn2 pauses playback");
  CHECK(!fsm.tick(35000).shouldAdvanceGifFrame, "No GIF frames while paused");
  CHECK(fsm.tick(35000).mediaStep == 0, "No slideshow while paused");

  // Brightness cycle.
  fx = fsm.handleButtonAction(ButtonAction::CycleBrightness, 36000);
  CHECK(fx.brightnessChanged && fx.nextBrightness == 75, "50 -> 75");
  fx = fsm.handleButtonAction(ButtonAction::CycleBrightness, 36100);
  CHECK(fx.brightnessChanged && fx.nextBrightness == 100, "75 -> 100");
  fx = fsm.handleButtonAction(ButtonAction::CycleBrightness, 36200);
  CHECK(fx.brightnessChanged && fx.nextBrightness == 25, "100 -> 25 wrap");

  // Finite loop count N = 2 -> 3 total passes (1 initial + 2 repeats), then gifFinished.
  fsm.setPaused(false, 37000);
  fsm.onMediaLoaded(37000, true, 2);
  uint32_t t = 37000;
  for (int pass = 0; pass < 3; ++pass) {
    fx = fsm.tick(t);
    CHECK(fx.shouldAdvanceGifFrame, "Finite loop pass advances");
    fsm.onGifFrameDecoded(t, 50, true);
    t += 50;
  }
  CHECK(fsm.status().gifFinished, "Finite loop finishes after 1 + N passes");
  CHECK(!fsm.tick(t + 1000).shouldAdvanceGifFrame, "Finished finite GIF stops advancing");

  // Play-once GIF (loopCount = -1).
  fsm.onMediaLoaded(40000, true, -1);
  fsm.onGifFrameDecoded(40000, 50, true);
  CHECK(fsm.status().gifFinished, "No-loop-ext GIF finishes after 1 pass");

  // Cross-task timestamp skew: httpd calling onLibraryChanged/registerUserActivity
  // slightly ahead of loop()'s snapshot nowMs must not underflow and trigger sleep or slideshow.
  fsm.onLibraryChanged(50010, 3);
  fsm.registerUserActivity(50020);
  fx = fsm.tick(50000);
  CHECK(!fx.asleep && !fx.sleepChanged && fx.mediaStep == 0,
        "Fresher cross-task timestamp must not underflow into false sleep or slideshow");
}

void testInvalidSettings() {
  DeviceSettings cur = {};
  DeviceSettings next = {};

  SettingsPatch emptyPatch = {};
  CHECK(applySettingsPatch(cur, emptyPatch, 3, &next).code == ApiErrorCode::InvalidSettings,
        "Empty settings patch rejected");

  SettingsPatch badBright = {};
  badBright.hasBrightness = true;
  badBright.brightness = 19;
  CHECK(applySettingsPatch(cur, badBright, 3, &next).code == ApiErrorCode::InvalidSettings,
        "Brightness < 20 rejected");

  SettingsPatch badSleep = {};
  badSleep.hasSleepTimeoutSec = true;
  badSleep.sleepTimeoutSec = 45;
  CHECK(applySettingsPatch(cur, badSleep, 3, &next).code == ApiErrorCode::InvalidSettings,
        "Invalid sleep timeout rejected");

  SettingsPatch badSlide = {};
  badSlide.hasSlideshowEnabled = true;
  badSlide.slideshowEnabled = true;
  CHECK(applySettingsPatch(cur, badSlide, 1, &next).code == ApiErrorCode::InvalidSettings,
        "Slideshow with < 2 items rejected");

  SettingsPatch good = {};
  good.hasBrightness = true;
  good.brightness = 70;
  good.hasSleepTimeoutSec = true;
  good.sleepTimeoutSec = 0;
  good.hasSlideshowEnabled = true;
  good.slideshowEnabled = true;
  good.hasSlideshowIntervalSec = true;
  good.slideshowIntervalSec = 10;
  CHECK(applySettingsPatch(cur, good, 2, &next).ok(), "Valid settings patch applied");
  CHECK(next.brightness == 70 && next.sleepTimeoutSec == 0 && next.slideshowEnabled && next.slideshowIntervalSec == 10,
        "Patched fields match");

  DeviceSettings corrupt = {999, 999, true, 999};
  DeviceSettings sanitized = sanitizePersistedSettings(corrupt, 1);
  CHECK(sanitized.brightness == VLUU_DEFAULT_BRIGHTNESS &&
            sanitized.sleepTimeoutSec == VLUU_DEFAULT_SLEEP_TIMEOUT_SEC &&
            !sanitized.slideshowEnabled &&
            sanitized.slideshowIntervalSec == VLUU_DEFAULT_SLIDESHOW_INTERVAL_SEC,
        "Corrupt persisted settings sanitized to defaults");
}

void testUploadValidationAgainstFixtures() {
  std::vector<uint8_t> buf;
  ValidatedMediaInfo info = {};

  // Valid JPEG
  CHECK(readFile(gFixturesDir + "/photo-small-240.jpg", &buf), "Read photo-small-240.jpg");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Jpeg, &info).ok(), "Valid JPEG accepted");
  CHECK(info.width == 240 && info.height == 240 && !info.hasGif, "JPEG 240x240 parsed");

  // Signature mismatch
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Png, &info).code == ApiErrorCode::InvalidMedia,
        "MIME/signature mismatch rejected");

  // Valid PNG
  CHECK(readFile(gFixturesDir + "/photo-pixel-96.png", &buf), "Read photo-pixel-96.png");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Png, &info).ok(), "Valid PNG accepted");
  CHECK(info.width == 96 && info.height == 96, "PNG 96x96 parsed");

  // Valid delta GIF
  CHECK(readFile(gFixturesDir + "/delta-transparency-240.gif", &buf), "Read delta-transparency-240.gif");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Gif, &info).ok(), "Valid GIF accepted");
  CHECK(info.width == 240 && info.height == 240 && info.hasGif && info.gif.frameCount == 12 &&
            info.gif.durationMs == 960 && info.gif.loopCount == 0,
        "Delta GIF metadata matches");

  // Corrupt / truncated / too-many-frames GIFs
  CHECK(readFile(gFixturesDir + "/corrupt.gif", &buf), "Read corrupt.gif");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Gif, &info).code == ApiErrorCode::InvalidMedia,
        "Corrupt GIF rejected");

  CHECK(readFile(gFixturesDir + "/truncated.gif", &buf), "Read truncated.gif");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Gif, &info).code == ApiErrorCode::InvalidMedia,
        "Truncated GIF rejected");

  CHECK(readFile(gFixturesDir + "/too-many-frames.gif", &buf), "Read too-many-frames.gif");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Gif, &info).code == ApiErrorCode::InvalidMedia,
        "Too-many-frames GIF rejected");

  // Corrupt JPEG
  CHECK(readFile(gFixturesDir + "/photo-corrupt.jpg", &buf), "Read photo-corrupt.jpg");
  CHECK(validateMediaBuffer(buf.data(), buf.size(), MediaKind::Jpeg, &info).code == ApiErrorCode::InvalidMedia,
        "Corrupt JPEG rejected");

  // Over 512 KiB file rejected with PayloadTooLarge
  std::vector<uint8_t> huge(VLUU_MAX_FILE_BYTES + 1, 0);
  CHECK(validateMediaBuffer(huge.data(), huge.size(), MediaKind::Gif, &info).code == ApiErrorCode::PayloadTooLarge,
        ">512 KiB file rejected");
}

void testApiSecurityAndRouting() {
  CHECK(validateApiRequestOrigin(true, "192.168.4.1", "http://192.168.4.1", "same-origin").ok(),
        "Same-origin AP request allowed");
  CHECK(validateApiRequestOrigin(true, "192.168.4.1", nullptr, nullptr).ok(),
        "Direct local CLI/tool request with valid Host allowed");
  CHECK(validateApiRequestOrigin(true, "evil.example", "http://evil.example", "cross-site").code ==
            ApiErrorCode::Forbidden,
        "DNS rebinding Host blocked");
  CHECK(validateApiRequestOrigin(true, "192.168.4.1", "http://evil.example", "same-origin").code ==
            ApiErrorCode::Forbidden,
        "Cross-origin Origin header blocked");
  CHECK(validateApiRequestOrigin(true, "192.168.4.1", nullptr, "cross-site").code == ApiErrorCode::Forbidden,
        "Sec-Fetch-Site cross-site blocked");

  char val[64] = {};
  CHECK(extractQueryParam("name=Orbit%20Loop&filename=orbit+1.gif", "name", val, sizeof(val)),
        "Extract name param");
  CHECK(strcmp(val, "Orbit Loop") == 0, "Percent-decoded query value");
  CHECK(extractQueryParam("name=Orbit%20Loop&filename=orbit+1.gif", "filename", val, sizeof(val)),
        "Extract filename param");
  CHECK(strcmp(val, "orbit 1.gif") == 0, "Plus-decoded query value");

  char id[64] = {};
  bool isContent = false;
  CHECK(extractMediaIdFromPath("/api/v1/media/m_000001/content", id, sizeof(id), &isContent),
        "Parse media content path");
  CHECK(strcmp(id, "m_000001") == 0 && isContent, "ID & content flag match");
  CHECK(extractMediaIdFromPath("/api/v1/media/m_000001", id, sizeof(id), &isContent),
        "Parse media item path");
  CHECK(strcmp(id, "m_000001") == 0 && !isContent, "ID & non-content flag match");
  CHECK(!extractMediaIdFromPath("/api/v1/media/../evil/content", id, sizeof(id), &isContent),
        "Traversal rejected in media ID");

  CHECK(isSafeWebAssetPath("/assets/index-abc.js"), "Valid static asset path");
  CHECK(isImmutableAssetPath("/assets/index-abc.js"), "Assets dir is immutable");
  CHECK(!isImmutableAssetPath("/index.html"), "index.html is not immutable");
  CHECK(!isSafeWebAssetPath("/../meta/index.json"), "Traversal blocked");
  CHECK(!isSafeWebAssetPath("/api/v1/state"), "API path blocked in static handler");
}

void testGifCompositorDisposalAndTransparency() {
  std::vector<uint16_t> canvas(GifCompositor::kPixelCount);
  std::vector<uint8_t> alpha(GifCompositor::kAlphaMaskBytes);
  std::vector<uint16_t> backup(GifCompositor::kPixelCount);
  std::vector<uint8_t> backupAlpha(GifCompositor::kAlphaMaskBytes);

  GifCompositor comp;
  CHECK(comp.attachBuffers(canvas.data(), alpha.data(), backup.data(), backupAlpha.data(),
                           GifCompositor::kPixelCount),
        "Attach buffers");
  comp.reset(240, 240, 0x0000);

  uint16_t palette[4] = {0x0000, 0xF800, 0x07E0, 0x001F}; // black, red, green, blue

  // Frame 0: full 240x240 filled with red (index 1), disposal 1.
  std::vector<uint8_t> redLine(240, 1);
  for (int y = 0; y < 240; ++y) {
    comp.drawScanline(0, 0, 240, 240, y, 1, false, 0, redLine.data(), palette);
  }
  comp.endFrame();
  CHECK(comp.countTransparentPixels() == 0, "Frame 0 fully opaque");
  CHECK(comp.framebuffer()[10 * 240 + 10] == 0xF800, "Frame 0 pixel red");

  // Frame 1: partial delta rect (10,10,20,20) with transparent index 0 and green pixel at col 0; disposal 3.
  // Transparent pixels MUST keep red underneath!
  std::vector<uint8_t> deltaLine(20, 0);
  deltaLine[0] = 2; // green
  for (int y = 0; y < 20; ++y) {
    comp.drawScanline(10, 10, 20, 20, y, 3, true, 0, deltaLine.data(), palette);
  }
  comp.endFrame();
  CHECK(comp.countTransparentPixels() == 0, "Delta transparent pixels keep opaque red underneath");
  CHECK(comp.framebuffer()[10 * 240 + 10] == 0x07E0, "Opaque delta pixel painted green");
  CHECK(comp.framebuffer()[10 * 240 + 15] == 0xF800, "Transparent delta pixel retained red");

  // Frame 2: disposal 3 from Frame 1 must restore (10,10) back to red before painting (100,100) blue, disposal 2.
  uint8_t bluePx = 3;
  comp.drawScanline(100, 100, 1, 1, 0, 2, false, 0, &bluePx, palette);
  comp.endFrame();
  CHECK(comp.framebuffer()[10 * 240 + 10] == 0xF800, "Disposal 3 restored previous red pixel");
  CHECK(comp.framebuffer()[100 * 240 + 100] == 0x001F, "Frame 2 painted blue");

  // Frame 3: disposal 2 from Frame 2 must clear (100,100) back to transparent/bg.
  uint8_t greenPx = 2;
  comp.drawScanline(200, 200, 1, 1, 0, 1, false, 0, &greenPx, palette);
  comp.endFrame();
  CHECK(!comp.isPixelOpaque(100, 100) && comp.framebuffer()[100 * 240 + 100] == 0x0000,
        "Disposal 2 cleared previous frame rect to transparent/bg");
  CHECK(comp.isPixelOpaque(200, 200) && comp.framebuffer()[200 * 240 + 200] == 0x07E0,
        "Frame 3 painted green");
}

} // namespace

int main(int argc, char** argv) {
  gFixturesDir = (argc > 1 && argv[1][0] != '\0') ? argv[1] : "../studio/tests/fixtures";
  printf("[vluu-host-test] Running firmware core unit tests (fixtures: %s)\n", gFixturesDir.c_str());

  RUN_TEST(testConfigValidation);
  RUN_TEST(testButtonGesturesAndDebounce);
  RUN_TEST(testMediaNavigationAndIndexQuotas);
  RUN_TEST(testInterruptedUploadAndBootReconciliation);
  RUN_TEST(testPlaybackStateMachineAndGifLoops);
  RUN_TEST(testInvalidSettings);
  RUN_TEST(testUploadValidationAgainstFixtures);
  RUN_TEST(testApiSecurityAndRouting);
  RUN_TEST(testGifCompositorDisposalAndTransparency);

  printf("\n[vluu-host-test] %d tests run, %d failed.\n", gTestsRun, gTestsFailed);
  return gTestsFailed == 0 ? 0 : 1;
}
