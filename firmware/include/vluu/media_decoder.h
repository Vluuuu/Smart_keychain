#pragma once

#include <stdint.h>

#include "vluu/gif_compositor.h"
#include "vluu/types.h"

namespace vluu {

class DisplayDriver;
class StorageManager;

struct GifStepResult {
  bool ok = false;
  bool frameRendered = false;
  bool endOfStream = false;
  uint32_t rawDelayMs = 100;
};

// Bounded-memory media renderer supporting RGB565 static images (JPEGDEC, PNGdec)
// and streaming animated GIF playback (AnimatedGIF + GifCompositor).
//
// Allocates a single reusable 240x240 RGB565 framebuffer (115,200 B) + 7,200 B
// alpha mask in PSRAM when available (falling back gracefully to internal RAM),
// plus a bounded disposal-3 backup buffer when PSRAM/RAM permits. Never decodes
// entire GIF animations into RAM.
class MediaDecoder {
 public:
  MediaDecoder() = default;
  ~MediaDecoder();

  bool begin(bool psramAvailable);
  void end();

  bool ready() const { return compositor_.ready(); }
  bool usingPsram() const { return usingPsram_; }
  size_t allocatedBufferBytes() const { return allocatedBytes_; }

  // Close any open GIF stream safely (must be called before modifying/deleting active file).
  void closeActive();

  // Render a JPEG or PNG file from LittleFS onto the framebuffer and push to display.
  bool renderStaticMedia(StorageManager& storage, const MediaRecord& rec, DisplayDriver& display);

  // Open an animated GIF stream from LittleFS for step-by-step non-blocking playback.
  bool openGif(StorageManager& storage, const MediaRecord& rec);

  // Rewind the currently open GIF back to frame 0 and clear compositor canvas.
  bool rewindGif();

  // Decode and composite the next single GIF frame and push to display.
  GifStepResult stepGifFrame(DisplayDriver& display);

  const GifCompositor& compositor() const { return compositor_; }

 private:
  GifCompositor compositor_;
  uint16_t* canvasBuf_ = nullptr;
  uint8_t* alphaBuf_ = nullptr;
  uint16_t* backupBuf_ = nullptr;
  uint8_t* backupAlphaBuf_ = nullptr;
  size_t backupMaxPixels_ = 0;
  size_t allocatedBytes_ = 0;
  bool usingPsram_ = false;
  bool gifOpen_ = false;
  char activePath_[96] = {};
  uint16_t activeGifWidth_ = VLUU_DISPLAY_WIDTH;
  uint16_t activeGifHeight_ = VLUU_DISPLAY_HEIGHT;
};

} // namespace vluu
