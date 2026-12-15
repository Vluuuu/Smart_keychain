#include "vluu/gif_compositor.h"

#include <string.h>

namespace vluu {

bool GifCompositor::attachBuffers(
    uint16_t* canvasBuf,
    uint8_t* alphaBuf,
    uint16_t* backupBuf,
    uint8_t* backupAlphaBuf,
    size_t backupMaxPixels) {
  if (!canvasBuf) return false;
  canvas_ = canvasBuf;
  alpha_ = alphaBuf;
  backup_ = backupBuf;
  backupAlpha_ = backupAlphaBuf;
  backupMaxPixels_ = backupBuf ? backupMaxPixels : 0;
  reset(kWidth, kHeight, bgRgb565_);
  return true;
}

void GifCompositor::reset(uint16_t gifWidth, uint16_t gifHeight, uint16_t bgRgb565) {
  gifWidth_ = gifWidth > 0 ? gifWidth : kWidth;
  gifHeight_ = gifHeight > 0 ? gifHeight : kHeight;
  offsetX_ = (gifWidth_ < kWidth) ? static_cast<int16_t>((kWidth - gifWidth_) / 2U) : 0;
  offsetY_ = (gifHeight_ < kHeight) ? static_cast<int16_t>((kHeight - gifHeight_) / 2U) : 0;
  bgRgb565_ = bgRgb565;

  frameIndex_ = 0;
  frameActive_ = false;
  prevDisposal_ = 0;
  prevRect_ = {};
  curDisposal_ = 0;
  curRect_ = {};
  hasBackup_ = false;
  disposal3Degraded_ = 0;

  if (canvas_) {
    for (size_t i = 0; i < kPixelCount; ++i) {
      canvas_[i] = bgRgb565_;
    }
  }
  if (alpha_) {
    memset(alpha_, 0, kAlphaMaskBytes);
  }
}

ClipRect GifCompositor::clipToDisplay(int x, int y, int w, int h) const {
  if (w <= 0 || h <= 0) return {};
  int x0 = x;
  int y0 = y;
  int x1 = x + w;
  int y1 = y + h;
  if (x0 < 0) x0 = 0;
  if (y0 < 0) y0 = 0;
  if (x1 > static_cast<int>(kWidth)) x1 = kWidth;
  if (y1 > static_cast<int>(kHeight)) y1 = kHeight;
  if (x1 <= x0 || y1 <= y0) return {};
  return {
      static_cast<uint16_t>(x0),
      static_cast<uint16_t>(y0),
      static_cast<uint16_t>(x1 - x0),
      static_cast<uint16_t>(y1 - y0),
  };
}

void GifCompositor::clearRect(const ClipRect& rect) {
  if (!canvas_ || rect.empty()) return;
  for (uint16_t row = 0; row < rect.h; ++row) {
    size_t rowStart = static_cast<size_t>(rect.y + row) * kWidth + rect.x;
    for (uint16_t col = 0; col < rect.w; ++col) {
      canvas_[rowStart + col] = bgRgb565_;
      setAlphaBit(rowStart + col, false);
    }
  }
}

void GifCompositor::saveBackup(const ClipRect& rect) {
  hasBackup_ = false;
  if (!canvas_ || !backup_ || rect.empty()) return;
  size_t needed = static_cast<size_t>(rect.w) * rect.h;
  if (needed > backupMaxPixels_) {
    return; // Caller will degrade cleanly if disposal-3 backup does not fit.
  }

  size_t dstIdx = 0;
  if (backupAlpha_) {
    size_t alphaBytes = (needed + 7U) / 8U;
    memset(backupAlpha_, 0, alphaBytes);
  }

  for (uint16_t row = 0; row < rect.h; ++row) {
    size_t rowStart = static_cast<size_t>(rect.y + row) * kWidth + rect.x;
    memcpy(backup_ + dstIdx, canvas_ + rowStart, static_cast<size_t>(rect.w) * sizeof(uint16_t));
    if (backupAlpha_) {
      for (uint16_t col = 0; col < rect.w; ++col) {
        if (getAlphaBit(rowStart + col)) {
          size_t bit = dstIdx + col;
          backupAlpha_[bit >> 3] |= static_cast<uint8_t>(1U << (bit & 7U));
        }
      }
    }
    dstIdx += rect.w;
  }
  hasBackup_ = true;
}

void GifCompositor::restoreBackup(const ClipRect& rect) {
  if (!canvas_ || rect.empty()) return;
  if (!hasBackup_ || !backup_) {
    clearRect(rect);
    disposal3Degraded_ += 1;
    return;
  }

  size_t srcIdx = 0;
  for (uint16_t row = 0; row < rect.h; ++row) {
    size_t rowStart = static_cast<size_t>(rect.y + row) * kWidth + rect.x;
    memcpy(canvas_ + rowStart, backup_ + srcIdx, static_cast<size_t>(rect.w) * sizeof(uint16_t));
    if (backupAlpha_) {
      for (uint16_t col = 0; col < rect.w; ++col) {
        size_t bit = srcIdx + col;
        bool opaque = (backupAlpha_[bit >> 3] & static_cast<uint8_t>(1U << (bit & 7U))) != 0;
        setAlphaBit(rowStart + col, opaque);
      }
    }
    srcIdx += rect.w;
  }
  hasBackup_ = false;
}

void GifCompositor::beginFrame(int frameX, int frameY, int frameW, int frameH, uint8_t disposalMethod) {
  if (frameIndex_ > 0) {
    if (prevDisposal_ == 2) {
      clearRect(prevRect_);
    } else if (prevDisposal_ == 3) {
      restoreBackup(prevRect_);
    }
    // Disposal 0, 1, and reserved 4..7 leave canvas intact.
  }

  curRect_ = clipToDisplay(offsetX_ + frameX, offsetY_ + frameY, frameW, frameH);
  curDisposal_ = disposalMethod;

  if (curDisposal_ == 3) {
    saveBackup(curRect_);
  }

  frameActive_ = true;
}

void GifCompositor::drawScanline(
    int frameX,
    int frameY,
    int frameW,
    int frameH,
    int lineY,
    uint8_t disposalMethod,
    bool hasTransparency,
    uint8_t transparentIndex,
    const uint8_t* indexedPixels,
    const uint16_t* paletteRgb565) {
  if (!canvas_ || !indexedPixels || !paletteRgb565) return;

  if (!frameActive_) {
    beginFrame(frameX, frameY, frameW, frameH, disposalMethod);
  }

  int dstY = static_cast<int>(offsetY_) + frameY + lineY;
  if (dstY < 0 || dstY >= static_cast<int>(kHeight)) return;

  int baseX = static_cast<int>(offsetX_) + frameX;
  int colStart = 0;
  int colEnd = frameW;
  if (baseX < 0) colStart = -baseX;
  if (baseX + colEnd > static_cast<int>(kWidth)) colEnd = static_cast<int>(kWidth) - baseX;
  if (colStart >= colEnd) return;

  size_t rowOffset = static_cast<size_t>(dstY) * kWidth;
  for (int col = colStart; col < colEnd; ++col) {
    uint8_t idx = indexedPixels[col];
    if (hasTransparency && idx == transparentIndex) {
      // Retain underlying canvas pixel verbatim (prevents M2 transparency holes).
      continue;
    }
    size_t dstIdx = rowOffset + static_cast<size_t>(baseX + col);
    canvas_[dstIdx] = paletteRgb565[idx];
    setAlphaBit(dstIdx, true);
  }
}

void GifCompositor::endFrame() {
  if (!frameActive_) return;
  prevDisposal_ = curDisposal_;
  prevRect_ = curRect_;
  frameActive_ = false;
  frameIndex_ += 1;
}

bool GifCompositor::isPixelOpaque(uint16_t x, uint16_t y) const {
  if (x >= kWidth || y >= kHeight) return false;
  return getAlphaBit(static_cast<size_t>(y) * kWidth + x);
}

uint32_t GifCompositor::countTransparentPixels() const {
  if (!alpha_) return 0;
  uint32_t transparent = 0;
  for (size_t i = 0; i < kPixelCount; ++i) {
    if (!getAlphaBit(i)) ++transparent;
  }
  return transparent;
}

uint32_t GifCompositor::countTransparentPixelsInLogicalScreen() const {
  if (!alpha_) return 0;
  ClipRect screen = clipToDisplay(offsetX_, offsetY_, gifWidth_, gifHeight_);
  uint32_t transparent = 0;
  for (uint16_t row = 0; row < screen.h; ++row) {
    size_t rowStart = static_cast<size_t>(screen.y + row) * kWidth + screen.x;
    for (uint16_t col = 0; col < screen.w; ++col) {
      if (!getAlphaBit(rowStart + col)) ++transparent;
    }
  }
  return transparent;
}

} // namespace vluu
