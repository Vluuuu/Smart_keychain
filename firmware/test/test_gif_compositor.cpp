#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <fstream>
#include <string>
#include <vector>

#ifdef _MSC_VER
#define __builtin_bswap16 _byteswap_ushort
#endif

#include "AnimatedGIF.h"
#include "vluu/gif_compositor.h"
#include "vluu/validation.h"

using namespace vluu;

namespace {

struct DrawContext {
  GifCompositor* compositor = nullptr;
  bool drewAnyLine = false;
};

void onGifDraw(GIFDRAW* pDraw) {
  auto* ctx = static_cast<DrawContext*>(pDraw->pUser);
  if (!ctx || !ctx->compositor) return;
  ctx->drewAnyLine = true;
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

bool readAllBytes(const char* path, std::vector<uint8_t>* out) {
  std::ifstream f(path, std::ios::binary);
  if (!f.is_open()) return false;
  f.seekg(0, std::ios::end);
  std::streamoff sz = f.tellg();
  if (sz <= 0) return false;
  f.seekg(0, std::ios::beg);
  out->resize(static_cast<size_t>(sz));
  f.read(reinterpret_cast<char*>(out->data()), sz);
  return f.good() || f.eof();
}

} // namespace

int main(int argc, char** argv) {
  if (argc >= 2 && strcmp(argv[1], "--self-check") == 0) {
    printf("{\"ok\":true}\n");
    return 0;
  }
  if (argc < 3) {
    fprintf(stderr, "Usage: test_gif_compositor <input.gif> <output_frames.bin>\n");
    return 2;
  }

  std::vector<uint8_t> raw;
  if (!readAllBytes(argv[1], &raw)) {
    fprintf(stderr, "Failed to read GIF: %s\n", argv[1]);
    return 1;
  }

  std::vector<uint16_t> canvas(GifCompositor::kPixelCount);
  std::vector<uint8_t> alpha(GifCompositor::kAlphaMaskBytes);
  std::vector<uint16_t> backup(GifCompositor::kPixelCount);
  std::vector<uint8_t> backupAlpha(GifCompositor::kAlphaMaskBytes);

  GifCompositor compositor;
  compositor.attachBuffers(
      canvas.data(),
      alpha.data(),
      backup.data(),
      backupAlpha.data(),
      GifCompositor::kPixelCount);

  AnimatedGIF gif;
  gif.begin(GIF_PALETTE_RGB565_LE);
  if (!gif.open(raw.data(), static_cast<int>(raw.size()), onGifDraw)) {
    fprintf(stderr, "AnimatedGIF::open failed (err=%d)\n", gif.getLastError());
    return 1;
  }

  const uint16_t gifW = static_cast<uint16_t>(gif.getCanvasWidth());
  const uint16_t gifH = static_cast<uint16_t>(gif.getCanvasHeight());
  compositor.reset(gifW, gifH, 0x0000);

  std::ofstream dump(argv[2], std::ios::binary);
  if (!dump.is_open()) {
    fprintf(stderr, "Failed to open dump output: %s\n", argv[2]);
    gif.close();
    return 1;
  }

  struct FrameMeta {
    uint32_t delayMs;
    uint32_t transparentPixels;
  };
  std::vector<FrameMeta> frames;

  for (int guard = 0; guard < 2000; ++guard) {
    DrawContext ctx = {&compositor, false};
    int rawDelayMs = 0;
    int rc = gif.playFrame(false, &rawDelayMs, &ctx);
    if (ctx.drewAnyLine) {
      compositor.endFrame();
      dump.write(reinterpret_cast<const char*>(compositor.framebuffer()),
                 static_cast<std::streamsize>(GifCompositor::kPixelCount * sizeof(uint16_t)));
      dump.write(reinterpret_cast<const char*>(compositor.alphaMask()),
                 static_cast<std::streamsize>(GifCompositor::kAlphaMaskBytes));
      frames.push_back({
          normalizeGifDelayMs(static_cast<uint32_t>(rawDelayMs < 0 ? 0 : rawDelayMs)),
          compositor.countTransparentPixelsInLogicalScreen(),
      });
    }
    if (rc <= 0) break;
  }

  gif.close();
  dump.close();

  printf("{\"width\":%u,\"height\":%u,\"disposal3Degraded\":%u,\"frames\":[",
         static_cast<unsigned>(gifW),
         static_cast<unsigned>(gifH),
         static_cast<unsigned>(compositor.disposal3DegradedCount()));
  for (size_t i = 0; i < frames.size(); ++i) {
    if (i > 0) printf(",");
    printf("{\"delayMs\":%u,\"transparentPixels\":%u}",
           static_cast<unsigned>(frames[i].delayMs),
           static_cast<unsigned>(frames[i].transparentPixels));
  }
  printf("]}\n");
  return 0;
}
