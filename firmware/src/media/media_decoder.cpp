#include "vluu/media_decoder.h"

#include <AnimatedGIF.h>
#include <Arduino.h>
#include <JPEGDEC.h>
#include <LittleFS.h>
#undef INTELSHORT
#undef INTELLONG
#undef MOTOSHORT
#undef MOTOLONG
#include <PNGdec.h>
#include <esp_heap_caps.h>
#include <new>
#include <string.h>

#include "vluu/display_driver.h"
#include "vluu/storage_manager.h"

namespace vluu {
namespace {

void* allocPreferPsram(size_t bytes, bool allowPsram, bool* usedPsramOut) {
  if (allowPsram) {
    void* p = heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT);
    if (p) {
      if (usedPsramOut) *usedPsramOut = true;
      return p;
    }
  }
  if (usedPsramOut) *usedPsramOut = false;
  return heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
}

// ----------------------------------------------------------------------------
// LittleFS streaming callbacks shared by AnimatedGIF, JPEGDEC, and PNGdec
// ----------------------------------------------------------------------------

struct StreamFileHandle {
  File file;
};

void* fsOpenCallback(const char* filename, int32_t* pFileSize) {
  File f = LittleFS.open(filename, "r");
  if (!f || f.isDirectory()) {
    if (f) f.close();
    return nullptr;
  }
  auto* h = new (std::nothrow) StreamFileHandle();
  if (!h) {
    f.close();
    return nullptr;
  }
  h->file = f;
  if (pFileSize) *pFileSize = static_cast<int32_t>(f.size());
  return h;
}

void fsCloseCallback(void* pHandle) {
  auto* h = static_cast<StreamFileHandle*>(pHandle);
  if (!h) return;
  h->file.close();
  delete h;
}

int32_t gifReadCallback(GIFFILE* pFile, uint8_t* pBuf, int32_t iLen) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  int32_t n = static_cast<int32_t>(h->file.read(pBuf, static_cast<size_t>(iLen)));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return n;
}

int32_t gifSeekCallback(GIFFILE* pFile, int32_t iPosition) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  h->file.seek(static_cast<size_t>(iPosition));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return pFile->iPos;
}

int32_t jpegReadCallback(JPEGFILE* pFile, uint8_t* pBuf, int32_t iLen) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  int32_t n = static_cast<int32_t>(h->file.read(pBuf, static_cast<size_t>(iLen)));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return n;
}

int32_t jpegSeekCallback(JPEGFILE* pFile, int32_t iPosition) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  h->file.seek(static_cast<size_t>(iPosition));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return pFile->iPos;
}

int32_t pngReadCallback(PNGFILE* pFile, uint8_t* pBuf, int32_t iLen) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  int32_t n = static_cast<int32_t>(h->file.read(pBuf, static_cast<size_t>(iLen)));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return n;
}

int32_t pngSeekCallback(PNGFILE* pFile, int32_t iPosition) {
  auto* h = static_cast<StreamFileHandle*>(pFile->fHandle);
  if (!h) return 0;
  h->file.seek(static_cast<size_t>(iPosition));
  pFile->iPos = static_cast<int32_t>(h->file.position());
  return pFile->iPos;
}

// ----------------------------------------------------------------------------
// Draw callbacks
// ----------------------------------------------------------------------------

struct GifDrawCtx {
  GifCompositor* compositor = nullptr;
  bool drewLines = false;
};

void onGifDraw(GIFDRAW* pDraw) {
  auto* ctx = static_cast<GifDrawCtx*>(pDraw->pUser);
  if (!ctx || !ctx->compositor) return;
  ctx->drewLines = true;
  ctx->compositor->drawScanline(
      pDraw->iX,
      pDraw->iY,
      pDraw->iWidth,
      pDraw->iHeight,
      pDraw->y,
      pDraw->ucDisposalMethod,
      pDraw->ucHasTransparency != 0,
      pDraw->ucTransparent,
      pDraw->pPixels,
      pDraw->pPalette);
}

struct StaticBlitCtx {
  uint16_t* canvas = nullptr;
  int16_t offsetX = 0;
  int16_t offsetY = 0;
  PNG* png = nullptr;
};

int onJpegDraw(JPEGDRAW* pDraw) {
  auto* ctx = static_cast<StaticBlitCtx*>(pDraw->pUser);
  if (!ctx || !ctx->canvas || !pDraw->pPixels) return 0;

  const int srcStride = pDraw->iWidth;
  const int drawW = pDraw->iWidthUsed > 0 ? pDraw->iWidthUsed : pDraw->iWidth;
  for (int row = 0; row < pDraw->iHeight; ++row) {
    int dstY = ctx->offsetY + pDraw->y + row;
    if (dstY < 0 || dstY >= VLUU_DISPLAY_HEIGHT) continue;
    for (int col = 0; col < drawW; ++col) {
      int dstX = ctx->offsetX + pDraw->x + col;
      if (dstX < 0 || dstX >= VLUU_DISPLAY_WIDTH) continue;
      ctx->canvas[static_cast<size_t>(dstY) * VLUU_DISPLAY_WIDTH + static_cast<size_t>(dstX)] =
          pDraw->pPixels[row * srcStride + col];
    }
  }
  return 1;
}

int onPngDraw(PNGDRAW* pDraw) {
  auto* ctx = static_cast<StaticBlitCtx*>(pDraw->pUser);
  if (!ctx || !ctx->canvas || !ctx->png) return 0;

  int dstY = ctx->offsetY + pDraw->y;
  if (dstY < 0 || dstY >= VLUU_DISPLAY_HEIGHT) return 1;

  uint16_t lineBuf[320];
  if (pDraw->iWidth <= 0 || pDraw->iWidth > 320) return 0;
  ctx->png->getLineAsRGB565(pDraw, lineBuf, PNG_RGB565_LITTLE_ENDIAN, 0x000000);

  for (int col = 0; col < pDraw->iWidth; ++col) {
    int dstX = ctx->offsetX + col;
    if (dstX < 0 || dstX >= VLUU_DISPLAY_WIDTH) continue;
    ctx->canvas[static_cast<size_t>(dstY) * VLUU_DISPLAY_WIDTH + static_cast<size_t>(dstX)] = lineBuf[col];
  }
  return 1;
}

// Persistent AnimatedGIF instance pointer (allocated in begin() to keep static .bss clean).
AnimatedGIF* gGifDecoder = nullptr;

} // namespace

MediaDecoder::~MediaDecoder() {
  end();
}

bool MediaDecoder::begin(bool psramAvailable) {
  end();

  bool canvasInPsram = false;
  canvasBuf_ = static_cast<uint16_t*>(
      allocPreferPsram(GifCompositor::kPixelCount * sizeof(uint16_t), psramAvailable, &canvasInPsram));
  if (!canvasBuf_) {
    Serial.println("[decoder] ERROR: Failed to allocate 115,200 B RGB565 framebuffer.");
    return false;
  }
  allocatedBytes_ += GifCompositor::kPixelCount * sizeof(uint16_t);
  usingPsram_ = canvasInPsram;

  alphaBuf_ = static_cast<uint8_t*>(
      allocPreferPsram(GifCompositor::kAlphaMaskBytes, psramAvailable, nullptr));
  if (alphaBuf_) {
    allocatedBytes_ += GifCompositor::kAlphaMaskBytes;
  }

  // Disposal-3 snapshot buffer: full 240x240 in PSRAM if available, else bounded
  // 8,192-pixel (16 KiB) partial-rect backup in internal RAM so we never OOM.
  if (psramAvailable) {
    backupBuf_ = static_cast<uint16_t*>(
        heap_caps_malloc(GifCompositor::kPixelCount * sizeof(uint16_t), MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    backupAlphaBuf_ = static_cast<uint8_t*>(
        heap_caps_malloc(GifCompositor::kAlphaMaskBytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (backupBuf_) {
      backupMaxPixels_ = GifCompositor::kPixelCount;
      allocatedBytes_ += GifCompositor::kPixelCount * sizeof(uint16_t);
      if (backupAlphaBuf_) allocatedBytes_ += GifCompositor::kAlphaMaskBytes;
    }
  } else {
    constexpr size_t kFallbackBackupPixels = 8192U; // 16 KiB
    backupBuf_ = static_cast<uint16_t*>(
        heap_caps_malloc(kFallbackBackupPixels * sizeof(uint16_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
    backupAlphaBuf_ = static_cast<uint8_t*>(
        heap_caps_malloc((kFallbackBackupPixels + 7U) / 8U, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
    if (backupBuf_) {
      backupMaxPixels_ = kFallbackBackupPixels;
      allocatedBytes_ += kFallbackBackupPixels * sizeof(uint16_t);
      if (backupAlphaBuf_) allocatedBytes_ += (kFallbackBackupPixels + 7U) / 8U;
    }
  }

  void* gifMem = allocPreferPsram(sizeof(AnimatedGIF), psramAvailable, nullptr);
  if (!gifMem) {
    Serial.println("[decoder] ERROR: Failed to allocate AnimatedGIF decoder.");
    end();
    return false;
  }
  gGifDecoder = new (gifMem) AnimatedGIF();
  allocatedBytes_ += sizeof(AnimatedGIF);

  compositor_.attachBuffers(canvasBuf_, alphaBuf_, backupBuf_, backupAlphaBuf_, backupMaxPixels_);
  Serial.printf("[decoder] Ready (psram=%d, totalBuf=%lu B, disp3BackupPx=%lu)\n",
                usingPsram_ ? 1 : 0,
                static_cast<unsigned long>(allocatedBytes_),
                static_cast<unsigned long>(backupMaxPixels_));
  return true;
}

void MediaDecoder::end() {
  closeActive();
  if (gGifDecoder) {
    gGifDecoder->~AnimatedGIF();
    heap_caps_free(gGifDecoder);
    gGifDecoder = nullptr;
  }
  if (canvasBuf_) { heap_caps_free(canvasBuf_); canvasBuf_ = nullptr; }
  if (alphaBuf_) { heap_caps_free(alphaBuf_); alphaBuf_ = nullptr; }
  if (backupBuf_) { heap_caps_free(backupBuf_); backupBuf_ = nullptr; }
  if (backupAlphaBuf_) { heap_caps_free(backupAlphaBuf_); backupAlphaBuf_ = nullptr; }
  backupMaxPixels_ = 0;
  allocatedBytes_ = 0;
  usingPsram_ = false;
}

void MediaDecoder::closeActive() {
  if (gifOpen_ && gGifDecoder) {
    gGifDecoder->close();
    gifOpen_ = false;
  }
  activePath_[0] = '\0';
}

bool MediaDecoder::renderStaticMedia(StorageManager& storage, const MediaRecord& rec, DisplayDriver& display) {
  if (!ready() || !storage.isMounted()) return false;
  closeActive();

  char path[96];
  StorageManager::mediaFilePath(rec.id, rec.kind, path, sizeof(path));
  if (!LittleFS.exists(path)) return false;

  // Clear framebuffer to black matte before drawing.
  for (size_t i = 0; i < GifCompositor::kPixelCount; ++i) {
    canvasBuf_[i] = VLUU_CANVAS_BG_RGB565;
  }

  bool ok = false;
#if VLUU_HEADLESS_TEST
  const uint32_t decodeStartUs = micros();
  uint32_t liveHeapDuringDecode = 0;
  uint32_t livePsramDuringDecode = 0;
#endif
  if (rec.kind == MediaKind::Jpeg) {
    void* mem = allocPreferPsram(sizeof(JPEGDEC), usingPsram_, nullptr);
    if (!mem) return false;
    auto* jpeg = new (mem) JPEGDEC();
    if (jpeg->open(path, fsOpenCallback, fsCloseCallback, jpegReadCallback, jpegSeekCallback, onJpegDraw)) {
      jpeg->setPixelType(RGB565_LITTLE_ENDIAN);
      int scaleOpt = 0;
      int w = jpeg->getWidth();
      int h = jpeg->getHeight();
      if (w > VLUU_DISPLAY_WIDTH * 4 || h > VLUU_DISPLAY_HEIGHT * 4) { scaleOpt = JPEG_SCALE_EIGHTH; w /= 8; h /= 8; }
      else if (w > VLUU_DISPLAY_WIDTH * 2 || h > VLUU_DISPLAY_HEIGHT * 2) { scaleOpt = JPEG_SCALE_QUARTER; w /= 4; h /= 4; }
      else if (w > VLUU_DISPLAY_WIDTH || h > VLUU_DISPLAY_HEIGHT) { scaleOpt = JPEG_SCALE_HALF; w /= 2; h /= 2; }

      StaticBlitCtx ctx = {};
      ctx.canvas = canvasBuf_;
      ctx.offsetX = (w < VLUU_DISPLAY_WIDTH) ? static_cast<int16_t>((VLUU_DISPLAY_WIDTH - w) / 2) : 0;
      ctx.offsetY = (h < VLUU_DISPLAY_HEIGHT) ? static_cast<int16_t>((VLUU_DISPLAY_HEIGHT - h) / 2) : 0;
      jpeg->setUserPointer(&ctx);
      ok = (jpeg->decode(0, 0, scaleOpt) != 0);
#if VLUU_HEADLESS_TEST
      liveHeapDuringDecode = ESP.getFreeHeap();
      livePsramDuringDecode = ESP.getFreePsram();
#endif
      jpeg->close();
    }
    jpeg->~JPEGDEC();
    heap_caps_free(mem);
  } else if (rec.kind == MediaKind::Png) {
    void* mem = allocPreferPsram(sizeof(PNG), usingPsram_, nullptr);
    if (!mem) return false;
    auto* png = new (mem) PNG();
    if (png->open(path, fsOpenCallback, fsCloseCallback, pngReadCallback, pngSeekCallback, onPngDraw) == PNG_SUCCESS) {
      int w = png->getWidth();
      int h = png->getHeight();
      StaticBlitCtx ctx = {};
      ctx.canvas = canvasBuf_;
      ctx.offsetX = (w < VLUU_DISPLAY_WIDTH) ? static_cast<int16_t>((VLUU_DISPLAY_WIDTH - w) / 2) : 0;
      ctx.offsetY = (h < VLUU_DISPLAY_HEIGHT) ? static_cast<int16_t>((VLUU_DISPLAY_HEIGHT - h) / 2) : 0;
      ctx.png = png;
      ok = (png->decode(&ctx, 0) == PNG_SUCCESS);
#if VLUU_HEADLESS_TEST
      liveHeapDuringDecode = ESP.getFreeHeap();
      livePsramDuringDecode = ESP.getFreePsram();
#endif
      png->close();
    }
    png->~PNG();
    heap_caps_free(mem);
  }

#if VLUU_HEADLESS_TEST
  const uint32_t decodeUs = static_cast<uint32_t>(micros() - decodeStartUs);
  Serial.printf(
      "[headless-decode] static id=%s kind=%s ok=%d us=%lu liveHeap=%lu minHeap=%lu livePsram=%lu afterPsram=%lu\n",
      rec.id,
      mediaKindToString(rec.kind),
      ok ? 1 : 0,
      static_cast<unsigned long>(decodeUs),
      static_cast<unsigned long>(liveHeapDuringDecode),
      static_cast<unsigned long>(ESP.getMinFreeHeap()),
      static_cast<unsigned long>(livePsramDuringDecode),
      static_cast<unsigned long>(ESP.getFreePsram()));
#endif

  if (ok) {
    display.pushFramebuffer(canvasBuf_);
  }
  return ok;
}

bool MediaDecoder::openGif(StorageManager& storage, const MediaRecord& rec) {
  if (!ready() || !gGifDecoder || !storage.isMounted() || rec.kind != MediaKind::Gif) return false;
  closeActive();

  StorageManager::mediaFilePath(rec.id, rec.kind, activePath_, sizeof(activePath_));
  if (!LittleFS.exists(activePath_)) {
    activePath_[0] = '\0';
    return false;
  }

  gGifDecoder->begin(GIF_PALETTE_RGB565_LE);
  if (!gGifDecoder->open(activePath_, fsOpenCallback, fsCloseCallback, gifReadCallback, gifSeekCallback, onGifDraw)) {
    Serial.printf("[decoder] ERROR: AnimatedGIF::open(%s) failed (err=%d)\n",
                  activePath_,
                  gGifDecoder->getLastError());
    activePath_[0] = '\0';
    return false;
  }

  activeGifWidth_ = static_cast<uint16_t>(gGifDecoder->getCanvasWidth());
  activeGifHeight_ = static_cast<uint16_t>(gGifDecoder->getCanvasHeight());
  compositor_.reset(activeGifWidth_, activeGifHeight_, VLUU_CANVAS_BG_RGB565);
  gifOpen_ = true;
#if VLUU_HEADLESS_TEST
  Serial.printf("[headless-decode] gif-open id=%s %ux%u heap=%lu minHeap=%lu psram=%lu\n",
                rec.id,
                static_cast<unsigned>(activeGifWidth_),
                static_cast<unsigned>(activeGifHeight_),
                static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMinFreeHeap()),
                static_cast<unsigned long>(ESP.getFreePsram()));
#endif
  return true;
}

bool MediaDecoder::rewindGif() {
  if (!gifOpen_ || !gGifDecoder) return false;
  gGifDecoder->reset();
  compositor_.reset(activeGifWidth_, activeGifHeight_, VLUU_CANVAS_BG_RGB565);
  return true;
}

GifStepResult MediaDecoder::stepGifFrame(DisplayDriver& display) {
  GifStepResult res = {};
  if (!gifOpen_ || !gGifDecoder || !ready()) return res;

  GifDrawCtx ctx = {&compositor_, false};
  int rawDelayMs = 0;
  int rc = gGifDecoder->playFrame(false, &rawDelayMs, &ctx);

  if (rc < 0) {
    res.ok = false;
    return res;
  }

  res.ok = true;
  res.rawDelayMs = rawDelayMs > 0 ? static_cast<uint32_t>(rawDelayMs) : 0U;
  res.endOfStream = (rc == 0);

  if (ctx.drewLines) {
    compositor_.endFrame();
    display.pushFramebuffer(compositor_.framebuffer());
    res.frameRendered = true;
  }
  return res;
}

} // namespace vluu
