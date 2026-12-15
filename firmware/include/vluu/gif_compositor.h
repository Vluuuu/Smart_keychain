#pragma once

#include <stddef.h>
#include <stdint.h>

#include "board_config.h"

namespace vluu {

struct ClipRect {
  uint16_t x = 0;
  uint16_t y = 0;
  uint16_t w = 0;
  uint16_t h = 0;
  bool empty() const { return w == 0 || h == 0; }
};

// Bounded-memory 240x240 RGB565 GIF frame compositor.
//
// Implements browser-verified GIF89a compositing rules (matching M2.1):
// - Logical screen starts transparent (rendered onto canvasBgRgb565_).
// - Previous frame disposal runs BEFORE the next frame is drawn:
//   - 0 / 1 (and reserved 4..7): keep canvas untouched.
//   - 2: clear ONLY previous frame rect to transparent/bg.
//   - 3: restore ONLY previous frame rect from pre-frame snapshot.
// - Frame rectangles are NEVER cleared before blitting scanlines, so
//   transparent delta pixels retain the pixels underneath.
// - Tracks a 7,200-byte 1-bit opacity mask alongside the 115,200-byte RGB565
//   framebuffer so transparent pixels remain distinct from opaque black and
//   can be verified pixel-for-pixel in host tests.
class GifCompositor {
 public:
  static constexpr uint16_t kWidth = VLUU_DISPLAY_WIDTH;
  static constexpr uint16_t kHeight = VLUU_DISPLAY_HEIGHT;
  static constexpr size_t kPixelCount = static_cast<size_t>(kWidth) * kHeight;
  static constexpr size_t kAlphaMaskBytes = (kPixelCount + 7U) / 8U; // 7,200 bytes

  GifCompositor() = default;

  // Bind externally managed buffers (e.g. PSRAM or static/heap) to avoid
  // hidden allocations and fragmentation.
  // - canvasBuf: required, kPixelCount uint16_t entries (115,200 B).
  // - alphaBuf: optional (recommended), kAlphaMaskBytes bytes (7,200 B).
  // - backupBuf / backupAlphaBuf: optional for disposal 3; backupMaxPixels
  //   can be kPixelCount (115,200 B in PSRAM) or smaller / 0 if RAM-constrained.
  bool attachBuffers(
      uint16_t* canvasBuf,
      uint8_t* alphaBuf,
      uint16_t* backupBuf,
      uint8_t* backupAlphaBuf,
      size_t backupMaxPixels);

  bool ready() const { return canvas_ != nullptr; }

  // Reset compositor for a new GIF stream or loop rewind.
  void reset(uint16_t gifWidth, uint16_t gifHeight, uint16_t bgRgb565 = VLUU_CANVAS_BG_RGB565);

  // Called per scanline from AnimatedGIF's GIFDraw callback.
  void drawScanline(
      int frameX,
      int frameY,
      int frameW,
      int frameH,
      int lineY,
      uint8_t disposalMethod,
      bool hasTransparency,
      uint8_t transparentIndex,
      const uint8_t* indexedPixels,
      const uint16_t* paletteRgb565);

  // Called once AnimatedGIF::playFrame() finishes emitting all scanlines of a frame.
  void endFrame();

  const uint16_t* framebuffer() const { return canvas_; }
  uint16_t* mutableFramebuffer() { return canvas_; }
  const uint8_t* alphaMask() const { return alpha_; }

  bool isPixelOpaque(uint16_t x, uint16_t y) const;
  uint32_t countTransparentPixels() const;
  uint32_t countTransparentPixelsInLogicalScreen() const;
  uint32_t frameIndex() const { return frameIndex_; }
  uint32_t disposal3DegradedCount() const { return disposal3Degraded_; }
  int16_t offsetX() const { return offsetX_; }
  int16_t offsetY() const { return offsetY_; }
  uint16_t gifWidth() const { return gifWidth_; }
  uint16_t gifHeight() const { return gifHeight_; }

  // Convert 8-bit RGB to native little-endian RGB565.
  static inline uint16_t rgb888ToRgb565(uint8_t r, uint8_t g, uint8_t b) {
    return static_cast<uint16_t>(
        ((static_cast<uint16_t>(r) & 0xF8U) << 8) |
        ((static_cast<uint16_t>(g) & 0xFCU) << 3) |
        (static_cast<uint16_t>(b) >> 3));
  }

 private:
  void beginFrame(int frameX, int frameY, int frameW, int frameH, uint8_t disposalMethod);
  void clearRect(const ClipRect& rect);
  void saveBackup(const ClipRect& rect);
  void restoreBackup(const ClipRect& rect);
  ClipRect clipToDisplay(int x, int y, int w, int h) const;

  inline void setAlphaBit(size_t idx, bool opaque) {
    if (!alpha_) return;
    if (opaque) alpha_[idx >> 3] |= static_cast<uint8_t>(1U << (idx & 7U));
    else alpha_[idx >> 3] &= static_cast<uint8_t>(~(1U << (idx & 7U)));
  }

  inline bool getAlphaBit(size_t idx) const {
    if (!alpha_) return true;
    return (alpha_[idx >> 3] & static_cast<uint8_t>(1U << (idx & 7U))) != 0;
  }

  uint16_t* canvas_ = nullptr;
  uint8_t* alpha_ = nullptr;
  uint16_t* backup_ = nullptr;
  uint8_t* backupAlpha_ = nullptr;
  size_t backupMaxPixels_ = 0;

  uint16_t gifWidth_ = kWidth;
  uint16_t gifHeight_ = kHeight;
  int16_t offsetX_ = 0;
  int16_t offsetY_ = 0;
  uint16_t bgRgb565_ = VLUU_CANVAS_BG_RGB565;

  uint32_t frameIndex_ = 0;
  bool frameActive_ = false;
  uint8_t prevDisposal_ = 0;
  ClipRect prevRect_ = {};
  uint8_t curDisposal_ = 0;
  ClipRect curRect_ = {};
  bool hasBackup_ = false;
  uint32_t disposal3Degraded_ = 0;
};

} // namespace vluu
