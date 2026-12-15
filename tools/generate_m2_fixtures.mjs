#!/usr/bin/env node
/**
 * Generates the deterministic GIF fixtures used by the M2 media-engine tests
 * and benchmarks. Everything here is original synthetic content produced by
 * seeded procedural code — no third-party artwork is included.
 *
 * Usage: node tools/generate_m2_fixtures.mjs
 * Output: studio/tests/fixtures/*.gif
 *
 * Note: emerald-doom-synthetic.gif is a synthetic stand-in matching the
 * benchmark profile reported by the project owner (240 × 240, 48 frames,
 * 3.0 s, ~85 KiB). It is NOT the owner's Emerald Doom character media and is
 * not derived from it.
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const studioDir = resolve(here, '..', 'studio');
const outDir = join(studioDir, 'tests', 'fixtures');
mkdirSync(outDir, { recursive: true });

const require = createRequire(join(studioDir, 'package.json'));
const { GifWriter } = require('omggif');

// ---------------------------------------------------------------------------
// Deterministic PRNG + helpers
// ---------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function padPalette(colors) {
  let size = 2;
  while (size < colors.length) size *= 2;
  const out = colors.slice();
  while (out.length < size) out.push([0, 0, 0]);
  return out.map(([r, g, b]) => ((r & 255) << 16) | ((g & 255) << 8) | (b & 255));
}

function writeGif(fileName, { width, height, loop, palette, frames }) {
  const padded = padPalette(palette);
  let totalPixels = 0;
  for (const frame of frames) totalPixels += frame.w * frame.h;
  // Worst-case LZW output is comfortably below 1.6 bytes per pixel.
  const capacity = Math.ceil(totalPixels * 1.7) + frames.length * 4096 + 65536;
  const buffer = Buffer.alloc(capacity);
  const writer = new GifWriter(buffer, width, height, {
    loop,
    palette: padded,
  });
  for (const frame of frames) {
    const options = {
      delay: frame.delayCs ?? 0,
      disposal: frame.disposal ?? 1,
    };
    if (frame.palette) options.palette = padPalette(frame.palette);
    if (frame.transparentIndex !== undefined) options.transparent = frame.transparentIndex;
    writer.addFrame(frame.x ?? 0, frame.y ?? 0, frame.w, frame.h, frame.pixels, options);
  }
  const length = writer.end();
  if (length >= capacity) throw new Error(`GIF buffer overflow for ${fileName}`);
  const bytes = buffer.subarray(0, length);
  writeFileSync(join(outDir, fileName), bytes);
  console.log(
    `${fileName.padEnd(32)} ${String(width).padStart(4)}x${String(height).padEnd(4)} ${String(frames.length).padStart(4)}f ${(bytes.length / 1024).toFixed(1).padStart(8)} KiB`,
  );
  return bytes;
}

function fill(w, h, index) {
  const pixels = new Uint8Array(w * h);
  pixels.fill(index);
  return pixels;
}

// ---------------------------------------------------------------------------
// 1. Synthetic Emerald-Doom-equivalent benchmark clip
//    240 × 240, 48 frames, 3000 ms, 16-colour global palette, loop forever.
// ---------------------------------------------------------------------------

function buildEmeraldSynthetic() {
  const SIZE = 240;
  const LOGICAL = 120; // drawn at half resolution, upscaled 2× for chunky pixels
  const FRAMES = 48;
  const palette = [
    [0, 0, 0], // 0 black
    [6, 16, 12], // 1 deepest green
    [12, 34, 22], // 2 dark aura
    [20, 62, 34], // 3 aura
    [28, 104, 52], // 4 hood shadow
    [40, 150, 70], // 5 hood mid
    [92, 220, 108], // 6 emerald highlight
    [198, 255, 176], // 7 pale glow
    [60, 68, 72], // 8 metal shadow
    [120, 130, 134], // 9 metal mid
    [196, 204, 204], // 10 metal light
    [236, 244, 240], // 11 metal highlight
    [255, 214, 84], // 12 clasp gold
    [255, 255, 255], // 13 eye white-hot
    [80, 255, 140], // 14 eye green
    [150, 40, 34], // 15 clasp gem
  ];

  const rand = mulberry32(0x5eed1234);
  // Pre-generate static aura dither texture so frames stay coherent.
  const texture = new Float32Array(LOGICAL * LOGICAL);
  for (let i = 0; i < texture.length; i += 1) texture[i] = rand();

  const embers = Array.from({ length: 4 }, (_, i) => ({
    radius: 40 + (i * 7) % 16,
    speed: 0.35 + ((i * 37) % 100) / 260,
    phase: (i * Math.PI * 2) / 14,
    size: i % 3 === 0 ? 2 : 1,
  }));

  const delays = [6, 6, 7, 6];
  const frames = [];

  for (let f = 0; f < FRAMES; f += 1) {
    const t = f / FRAMES;
    const angle = t * Math.PI * 2;
    const buffer = new Uint8Array(LOGICAL * LOGICAL); // index 0 black
    const put = (x, y, index) => {
      const px = Math.round(x);
      const py = Math.round(y);
      if (px < 0 || py < 0 || px >= LOGICAL || py >= LOGICAL) return;
      buffer[py * LOGICAL + px] = index;
    };

    const cx = LOGICAL / 2;
    const cy = LOGICAL / 2 + 4;
    const pulse = 0.5 + 0.5 * Math.sin(angle);
    const sway = Math.round(Math.sin(angle) * 2);

    // Pulsing emerald aura: clean concentric arcs (kept run-length friendly so
    // the encoded clip lands in the ~85 KiB benchmark profile).
    for (let y = 0; y < LOGICAL; y += 1) {
      for (let x = 0; x < LOGICAL; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const ringRadius = 44 + pulse * 5;
        const ringDelta = Math.abs(dist - ringRadius);
        if (ringDelta < 2) {
          const theta = Math.atan2(dy, dx);
          const arc = Math.sin(theta * 3 + angle * 2);
          if (arc > 0.55) {
            buffer[y * LOGICAL + x] = ringDelta < 0.9 ? 4 : 2;
          }
        }
      }
    }

    // Hood / cowl silhouette (thick draped folds).
    for (let y = 34; y <= 104; y += 1) {
      for (let x = 30; x <= 90; x += 1) {
        const nx = (x - 60) / 26;
        const ny = (y - 62) / 34;
        const shape = nx * nx + ny * ny;
        if (shape > 1) continue;
        const edge = 1 - shape;
        if (y > 84) {
          // Cape bottom sways with the loop.
          const localX = x + sway * ((y - 84) / 20);
          if (Math.abs(localX - 60) > 30) continue;
        }
        let index = 4;
        if (edge > 0.5) index = 5;
        if (Math.abs(nx) > 0.72) index = 3;
        put(x, y, index);
      }
    }

    // Inner hood opening (dark void around the mask).
    for (let y = 44; y <= 84; y += 1) {
      for (let x = 46; x <= 74; x += 1) {
        const nx = (x - 60) / 13;
        const ny = (y - 63) / 19;
        if (nx * nx + ny * ny <= 1) put(x, y, 1);
      }
    }

    // Metallic mask with brow ridge, cheek plates and mouth grille.
    for (let y = 48; y <= 82; y += 1) {
      for (let x = 50; x <= 70; x += 1) {
        const nx = (x - 60) / 9.5;
        const ny = (y - 64) / 16;
        if (nx * nx + ny * ny > 1) continue;
        let index = 9;
        if (nx < -0.3) index = 10;
        if (y > 74) index = 8; // chin guard shadow
        // Vertical mouth grille.
        if (y >= 71 && y <= 77 && (x - 60) % 2 === 0 && Math.abs(x - 60) <= 4) index = 1;
        // Nose guard ridge.
        if (Math.abs(x - 60) <= 1 && y >= 56 && y <= 70) index = 11;
        put(x, y, index);
      }
    }

    // Glowing eyes (pulse between emerald and white-hot).
    const eyeIndex = pulse > 0.72 ? 13 : 14;
    for (const ex of [55, 65]) {
      put(ex - 1, 59, eyeIndex);
      put(ex, 59, eyeIndex);
      put(ex + 1, 59, eyeIndex);
      put(ex, 60, eyeIndex);
      put(ex - 2, 59, 6);
      put(ex + 2, 59, 6);
    }

    // Hood brow trim above the eyes.
    for (let x = 48; x <= 72; x += 1) {
      const y = 53 + Math.round(Math.abs(x - 60) * 0.22);
      put(x, y, 6);
      put(x, y + 1, 5);
    }

    // Small emerald highlight on the hood.
    for (let i = 0; i < 6; i += 1) put(42 + i, 44 + i, 6);

    // Clasp at the collar: gold ring + gem.
    for (let y = 88; y <= 96; y += 1) {
      for (let x = 52; x <= 68; x += 1) {
        const dx = x - 60;
        const dy = y - 92;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= 5.4) put(x, y, 12);
        if (d <= 3.4) put(x, y, 15);
        if (d <= 1.5) put(x, y, 13);
      }
    }

    // Drifting embers.
    for (const ember of embers) {
      const a = ember.phase + angle * ember.speed * 2;
      const r = ember.radius + Math.sin(angle + ember.phase) * 5;
      const ex = cx + Math.cos(a) * r;
      const ey = cy + Math.sin(a) * r * 0.9;
      const color = pulse > 0.6 ? 7 : 6;
      for (let sy = 0; sy < ember.size; sy += 1) {
        for (let sx = 0; sx < ember.size; sx += 1) put(ex + sx, ey + sy, color);
      }
    }

    // Downsample to 60 × 60 then 4× nearest-neighbour upscale to 240 × 240,
    // giving chunky pixel-art blocks and run-friendly LZW output.
    const pixels = new Uint8Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y += 1) {
      const srcRow = ((y >> 2) * 2) * LOGICAL;
      const dstRow = y * SIZE;
      for (let x = 0; x < SIZE; x += 1) {
        pixels[dstRow + x] = buffer[srcRow + (x >> 2) * 2];
      }
    }

    frames.push({ w: SIZE, h: SIZE, delayCs: delays[f % delays.length], disposal: 1, pixels });
  }

  return writeGif('emerald-doom-synthetic.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 2. Large 1080 × 1080 animated GIF
// ---------------------------------------------------------------------------

function buildLarge1080() {
  const SIZE = 1080;
  const FRAMES = 24;
  const palette = [];
  for (let r = 0; r < 4; r += 1) {
    for (let g = 0; g < 4; g += 1) {
      for (let b = 0; b < 4; b += 1) {
        palette.push([r * 85, g * 85, b * 85]);
      }
    }
  }
  const idx = (r, g, b) => (r << 4) | (g << 2) | b;
  const frames = [];
  for (let f = 0; f < FRAMES; f += 1) {
    const t = (f / FRAMES) * Math.PI * 2;
    const pixels = new Uint8Array(SIZE * SIZE);
    const orbX = 540 + Math.cos(t) * 300;
    const orbY = 540 + Math.sin(t) * 300;
    for (let y = 0; y < SIZE; y += 1) {
      const row = y * SIZE;
      for (let x = 0; x < SIZE; x += 1) {
        const wave = Math.sin((x + y) / 130 + t) * 0.5 + 0.5;
        const grad = (x / SIZE) * 0.6 + (y / SIZE) * 0.4;
        let r = Math.min(3, Math.floor(wave * 2.2 + grad * 1.4));
        let g = Math.min(3, Math.floor(grad * 2.4 + Math.sin(t + x / 300) * 0.6 + 0.4));
        let b = Math.min(3, Math.floor((1 - grad) * 2.2 + wave * 0.8));
        const dx = x - orbX;
        const dy = y - orbY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < 210) {
          r = dist < 120 ? 3 : 2;
          g = dist < 170 ? 3 : 2;
          b = dist < 90 ? 2 : 1;
        }
        if ((x % 90 === 0 || y % 90 === 0) && Math.abs(x - orbX) > 230) {
          r = Math.min(3, r + 1);
          g = Math.min(3, g + 1);
        }
        pixels[row + x] = idx(r, g, b);
      }
    }
    frames.push({ w: SIZE, h: SIZE, delayCs: 6, disposal: 1, pixels });
  }
  return writeGif('large-1080.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 3. Noisy 240 × 240 GIF above the 512 KiB device limit
// ---------------------------------------------------------------------------

function buildNoisyOver512() {
  const SIZE = 240;
  const FRAMES = 16;
  const palette = [];
  for (let r = 0; r < 4; r += 1) {
    for (let g = 0; g < 4; g += 1) {
      for (let b = 0; b < 4; b += 1) {
        palette.push([r * 85, g * 85, b * 85]);
      }
    }
  }
  const rand = mulberry32(0xc0ffee);
  const frames = [];
  for (let f = 0; f < FRAMES; f += 1) {
    const pixels = new Uint8Array(SIZE * SIZE);
    for (let i = 0; i < pixels.length; i += 1) pixels[i] = Math.floor(rand() * 64);
    frames.push({ w: SIZE, h: SIZE, delayCs: 8, disposal: 1, pixels });
  }
  return writeGif('noisy-240-over512.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 4. Variable frame durations (40, 120, 200, 60, 300, 80 ms = 800 ms)
// ---------------------------------------------------------------------------

function buildVariableDelays() {
  const SIZE = 160;
  const palette = [
    [10, 12, 18],
    [215, 255, 99],
    [90, 170, 255],
    [255, 111, 97],
    [255, 180, 84],
    [60, 220, 170],
    [150, 100, 255],
    [240, 240, 235],
    [30, 36, 48],
    [50, 60, 80],
    [80, 95, 120],
    [120, 140, 170],
    [170, 190, 215],
    [200, 220, 240],
    [250, 230, 160],
    [110, 60, 30],
  ];
  const delays = [4, 12, 20, 6, 30, 8];
  const frames = delays.map((delayCs, f) => {
    const pixels = fill(SIZE, SIZE, 0);
    const barWidth = 20 + f * 12;
    for (let y = 30 + f * 6; y < 60 + f * 6; y += 1) {
      for (let x = 12; x < Math.min(SIZE - 12, 12 + barWidth); x += 1) pixels[y * SIZE + x] = 1;
    }
    for (let y = 80; y < 130; y += 1) {
      for (let x = 20 + f * 14; x < 44 + f * 14 && x < SIZE - 20; x += 1) pixels[y * SIZE + x] = (f % 3) + 2;
    }
    return { w: SIZE, h: SIZE, delayCs, disposal: 1, pixels };
  });
  return writeGif('variable-delays.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 5. Transparent GIF (1-bit transparency, disposal 2, loop forever)
// ---------------------------------------------------------------------------

function buildTransparent() {
  const SIZE = 240;
  const palette = [
    [0, 0, 0], // 0 = transparent index (unused colour)
    [215, 255, 99],
    [60, 220, 170],
    [255, 180, 84],
    [255, 111, 97],
    [242, 242, 238],
    [30, 36, 48],
    [90, 170, 255],
    [150, 100, 255],
    [60, 68, 72],
    [120, 130, 134],
    [196, 204, 204],
    [6, 16, 12],
    [40, 150, 70],
    [92, 220, 108],
    [198, 255, 176],
  ];
  const frames = [];
  for (let f = 0; f < 8; f += 1) {
    const pixels = fill(SIZE, SIZE, 0); // transparent background
    const cx = 60 + f * 16;
    const cy = 80 + Math.round(Math.sin((f / 8) * Math.PI * 2) * 24);
    for (let y = cy - 34; y <= cy + 34; y += 1) {
      for (let x = cx - 34; x <= cx + 34; x += 1) {
        if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= 34) pixels[y * SIZE + x] = d > 28 ? 5 : d > 18 ? 1 : 2;
        if (d <= 10) pixels[y * SIZE + x] = 3;
      }
    }
    // Opaque frame border strip so transparency is visible next to solid pixels.
    for (let x = 0; x < SIZE; x += 1) {
      pixels[x] = 6;
      pixels[(SIZE - 1) * SIZE + x] = 6;
    }
    frames.push({ w: SIZE, h: SIZE, delayCs: 10, disposal: 2, pixels, transparentIndex: 0 });
  }
  return writeGif('transparent-240.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 6. Partial frames with mixed disposal modes and a finite loop (loop = 2)
// ---------------------------------------------------------------------------

function buildPartialDisposalFinite() {
  const SIZE = 240;
  const palette = [
    [0, 0, 0], // 0 transparent in partial frames
    [16, 22, 34], // 1 background
    [34, 48, 72], // 2 grid
    [215, 255, 99], // 3 lime
    [255, 111, 97], // 4 coral
    [90, 170, 255], // 5 blue
    [255, 180, 84], // 6 amber
    [60, 220, 170], // 7 teal
    [150, 100, 255], // 8 violet
    [242, 242, 238], // 9 white
    [120, 130, 134], // 10 grey
    [196, 204, 204], // 11 light grey
    [92, 220, 108], // 12 green
    [198, 255, 176], // 13 pale green
    [150, 40, 34], // 14 dark red
    [80, 95, 120], // 15 slate
  ];
  const frames = [];
  // Frame 0: full opaque background with a grid.
  {
    const pixels = fill(SIZE, SIZE, 1);
    for (let i = 0; i < SIZE; i += 1) {
      for (let j = 0; j < SIZE; j += 20) {
        pixels[j * SIZE + i] = 2;
        pixels[i * SIZE + j] = 2;
      }
    }
    frames.push({ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 12, disposal: 1, pixels });
  }
  // Frames 1..7: partial rectangles with disposal 0,1,2,3 cycling.
  const disposals = [1, 2, 3, 0, 1, 2, 3];
  for (let i = 0; i < 7; i += 1) {
    const w = 80 + (i % 3) * 16;
    const h = 56 + (i % 2) * 24;
    const x = 20 + i * 18;
    const y = 24 + ((i * 37) % 90);
    const pixels = fill(w, h, 0); // transparent outside the drawn shape
    const cx = w / 2;
    const cy = h / 2;
    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        const dx = px - cx;
        const dy = py - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= Math.min(w, h) / 2 - 4) {
          const ring = Math.floor(d / 6) % 4;
          pixels[py * w + px] = [3, 4, 5, 6][ring] + (i % 4);
        }
      }
    }
    frames.push({
      x,
      y,
      w,
      h,
      delayCs: 12,
      disposal: disposals[i],
      pixels,
      transparentIndex: 0,
    });
  }
  return writeGif('partial-disposal-finite.gif', {
    width: SIZE,
    height: SIZE,
    loop: 2,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 6a. Delta-transparency regression fixture (the M2.1 compositing bug)
//     240 × 240, 12 frames, 960 ms, 16-colour global palette, loop forever.
//     Frame 0 is a full opaque scene. Frames 1..11 are partial rectangles that
//     paint only moving shapes; every other pixel in the rectangle uses the
//     reserved transparent index 15, so it must RETAIN what is underneath.
//     A bottom panel is never covered by delta frames and must survive too.
// ---------------------------------------------------------------------------

function buildDeltaTransparency240() {
  const SIZE = 240;
  const palette = [
    [10, 14, 24], // 0 deep navy background
    [18, 28, 46], // 1 panel
    [28, 44, 70], // 2 grid line
    [90, 170, 255], // 3 sky blue
    [60, 220, 170], // 4 teal
    [215, 255, 99], // 5 lime
    [255, 180, 84], // 6 amber
    [255, 111, 97], // 7 coral
    [242, 242, 238], // 8 white
    [150, 100, 255], // 9 violet
    [196, 204, 204], // 10 light grey
    [120, 130, 134], // 11 grey
    [30, 80, 54], // 12 deep green
    [92, 220, 108], // 13 green
    [150, 40, 34], // 14 dark red
    [255, 0, 255], // 15 reserved transparent index (never painted)
  ];
  const FRAMES = 12;
  const cx = 120;
  const cy = 100;

  const base = fill(SIZE, SIZE, 0);
  for (let i = 0; i < SIZE; i += 1) {
    for (let j = 0; j < SIZE; j += 16) {
      base[j * SIZE + i] = 2;
      base[i * SIZE + j] = 2;
    }
  }
  // Static concentric emblem in the top area — the content the rect-clear bug
  // used to punch out to transparency.
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= 58) base[y * SIZE + x] = 1;
      if (d <= 52 && d > 46) base[y * SIZE + x] = 4;
      if (d <= 40) base[y * SIZE + x] = 3;
      if (d <= 28) base[y * SIZE + x] = 8;
      if (d <= 16) base[y * SIZE + x] = 9;
    }
  }
  // Bottom panel, never touched after frame 0 (must be retained from frame 0).
  for (let y = 176; y < 232; y += 1) {
    for (let x = 20; x < 220; x += 1) {
      base[y * SIZE + x] = ((x >> 3) + (y >> 3)) % 2 === 0 ? 12 : 13;
    }
  }
  for (let y = 176; y < 232; y += 1) {
    for (let x = 20; x < 220; x += 1) {
      if (y === 176 || y === 231 || x === 20 || x === 219) base[y * SIZE + x] = 10;
    }
  }

  const frames = [{ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 8, disposal: 1, pixels: base }];
  const rect = { x: 32, y: 24, w: 176, h: 144 };
  for (let f = 1; f < FRAMES; f += 1) {
    const angle = (f / (FRAMES - 1)) * Math.PI * 2;
    const pixels = fill(rect.w, rect.h, 15); // transparent index: retain previous pixels
    const put = (gx, gy, index) => {
      const px = gx - rect.x;
      const py = gy - rect.y;
      if (px >= 0 && py >= 0 && px < rect.w && py < rect.h) pixels[py * rect.w + px] = index;
    };
    // Rotating pointer from the emblem centre.
    for (let r = 20; r < 64; r += 1) {
      const px = Math.round(cx + Math.cos(angle) * r);
      const py = Math.round(cy + Math.sin(angle) * r);
      put(px, py, 7);
      put(px + 1, py, 6);
    }
    // Orbiting dot.
    const ox = Math.round(cx + Math.cos(angle * 2) * 66);
    const oy = Math.round(cy + Math.sin(angle * 2) * 52);
    for (let sy = -5; sy <= 5; sy += 1) {
      for (let sx = -5; sx <= 5; sx += 1) {
        if (sx * sx + sy * sy <= 25) put(ox + sx, oy + sy, 5);
      }
    }
    // Pulsing arc with transparent gaps inside the rectangle.
    for (let a = 0; a < 20; a += 1) {
      const t = angle + a * 0.05;
      put(Math.round(cx + Math.cos(t) * 48), Math.round(cy + Math.sin(t) * 48), 10);
    }
    frames.push({ ...rect, delayCs: 8, disposal: 1, pixels, transparentIndex: 15 });
  }
  return writeGif('delta-transparency-240.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 6b. Delta frames with mixed disposal modes 0, 1, 2 and 3
//     240 × 240, 10 frames, 1000 ms, global palette, loop forever.
//     Exercises disposal-2 clear-to-transparent, disposal-3 restore-to-previous
//     (including restoring a state that contains transparent areas), and
//     transparent-index retention across overlapping partial rectangles.
// ---------------------------------------------------------------------------

function buildDeltaDisposalMixed() {
  const SIZE = 240;
  const palette = [
    [12, 16, 28], // 0 background
    [22, 34, 54], // 1 panel
    [40, 60, 90], // 2 grid
    [90, 170, 255], // 3 blue
    [60, 220, 170], // 4 teal
    [215, 255, 99], // 5 lime
    [255, 180, 84], // 6 amber
    [255, 111, 97], // 7 coral
    [242, 242, 238], // 8 white
    [150, 100, 255], // 9 violet
    [196, 204, 204], // 10 light grey
    [120, 130, 134], // 11 grey
    [92, 220, 108], // 12 green
    [198, 255, 176], // 13 pale green
    [150, 40, 34], // 14 dark red
    [255, 0, 255], // 15 transparent index (never painted)
  ];
  const T = 15;
  const frames = [];

  const drawDisc = (pixels, w, h, cx, cy, radius, ring, fillIndex) => {
    for (let py = 0; py < h; py += 1) {
      for (let px = 0; px < w; px += 1) {
        const dx = px - cx;
        const dy = py - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d <= radius) pixels[py * w + px] = d > radius - 6 ? ring : fillIndex;
      }
    }
  };

  // Frame 0: full opaque background with grid (disposal 0 = leave).
  {
    const pixels = fill(SIZE, SIZE, 0);
    for (let i = 0; i < SIZE; i += 1) {
      for (let j = 0; j < SIZE; j += 20) {
        pixels[j * SIZE + i] = 2;
        pixels[i * SIZE + j] = 2;
      }
    }
    frames.push({ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 10, disposal: 0, pixels });
  }
  // Frame 1: partial rect A with transparent index, disposal 0 (leave).
  {
    const rect = { x: 40, y: 30, w: 110, h: 90 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 55, 45, 30, 7, 3);
    frames.push({ ...rect, delayCs: 10, disposal: 0, pixels, transparentIndex: T });
  }
  // Frame 2: partial rect B, disposal 2 (clear B to transparent afterwards).
  {
    const rect = { x: 100, y: 80, w: 110, h: 100 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 55, 50, 34, 5, 4);
    frames.push({ ...rect, delayCs: 10, disposal: 2, pixels, transparentIndex: T });
  }
  // Frame 3: partial rect C drawn over the cleared area, disposal 3. The
  // snapshot is taken before frame 3 (i.e. after frame 2's disposal 2), so
  // after frame 3 the cleared-to-transparent area is restored for frame 4.
  {
    const rect = { x: 130, y: 120, w: 70, h: 60 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 35, 30, 24, 6, 9);
    frames.push({ ...rect, delayCs: 10, disposal: 3, pixels, transparentIndex: T });
  }
  // Frame 4: partial rect C2 over the restored (partly transparent) state.
  {
    const rect = { x: 50, y: 40, w: 100, h: 70 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 50, 35, 28, 6, 3);
    frames.push({ ...rect, delayCs: 10, disposal: 1, pixels, transparentIndex: T });
  }
  // Frame 5: full opaque frame, disposal 1 (left in place).
  {
    const pixels = fill(SIZE, SIZE, 1);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        if ((x + y) % 24 < 2) pixels[y * SIZE + x] = 2;
      }
    }
    for (let y = 60; y < 180; y += 1) {
      for (let x = 60; x < 180; x += 1) {
        const d = Math.sqrt((x - 120) ** 2 + (y - 120) ** 2);
        if (d < 48) pixels[y * SIZE + x] = d < 20 ? 8 : 3;
      }
    }
    frames.push({ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 10, disposal: 1, pixels });
  }
  // Frame 6: partial rect D over frame 5, disposal 3. The snapshot is frame 5's
  // fully opaque state, so frame 7 must see frame 5 again, not this disc.
  {
    const rect = { x: 60, y: 60, w: 120, h: 80 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 60, 40, 28, 10, 5);
    frames.push({ ...rect, delayCs: 10, disposal: 3, pixels, transparentIndex: T });
  }
  // Frame 7: partial rect E over the restored opaque frame-5 state.
  {
    const rect = { x: 30, y: 150, w: 180, h: 60 };
    const pixels = fill(rect.w, rect.h, T);
    for (let py = 8; py < 52; py += 1) {
      for (let px = 10; px < 170; px += 1) {
        if ((px + py) % 16 < 4) pixels[py * rect.w + px] = 12;
        if (py > 40) pixels[py * rect.w + px] = 13;
      }
    }
    frames.push({ ...rect, delayCs: 10, disposal: 1, pixels, transparentIndex: T });
  }
  // Frame 8: partial rect F with disposal 0.
  {
    const rect = { x: 50, y: 40, w: 140, h: 120 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 70, 60, 40, 14, 6);
    frames.push({ ...rect, delayCs: 10, disposal: 0, pixels, transparentIndex: T });
  }
  // Frame 9: partial rect G, disposal 2 (clear G afterwards).
  {
    const rect = { x: 140, y: 40, w: 80, h: 80 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 40, 40, 30, 9, 5);
    frames.push({ ...rect, delayCs: 10, disposal: 2, pixels, transparentIndex: T });
  }
  // Frame 10: partial rect H overlapping the cleared G area, disposal 1.
  {
    const rect = { x: 160, y: 60, w: 60, h: 60 };
    const pixels = fill(rect.w, rect.h, T);
    drawDisc(pixels, rect.w, rect.h, 30, 30, 20, 8, 4);
    frames.push({ ...rect, delayCs: 10, disposal: 1, pixels, transparentIndex: T });
  }

  return writeGif('delta-disposal-mixed.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 6c. Delta frames using per-frame local palettes with different transparent
//     indices (frame 1: index 3, frame 2: index 7, frame 3: index 1, …).
//     240 × 240, 8 frames, 640 ms, loop forever.
// ---------------------------------------------------------------------------

function buildDeltaLocalPalettes() {
  const SIZE = 240;
  const globalPalette = [
    [14, 18, 30], // 0
    [26, 38, 60], // 1
    [44, 66, 98], // 2
    [90, 170, 255], // 3
    [60, 220, 170], // 4
    [215, 255, 99], // 5
    [255, 180, 84], // 6
    [255, 111, 97], // 7
    [242, 242, 238], // 8
    [150, 100, 255], // 9
    [196, 204, 204], // 10
    [120, 130, 134], // 11
    [92, 220, 108], // 12
    [198, 255, 176], // 13
    [150, 40, 34], // 14
    [80, 95, 120], // 15
  ];
  const frames = [];
  // Frame 0: full opaque scene using the global palette.
  {
    const pixels = fill(SIZE, SIZE, 0);
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const d = Math.sqrt((x - 120) ** 2 + (y - 120) ** 2);
        if (d < 90) pixels[y * SIZE + x] = 1;
        if (d < 70) pixels[y * SIZE + x] = 2;
        if (d < 50) pixels[y * SIZE + x] = 4;
        if (d < 26) pixels[y * SIZE + x] = 8;
      }
    }
    frames.push({ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 8, disposal: 1, pixels });
  }
  // Frames 1..7: local palettes with a different ordering/transparent index.
  const transparentIndices = [3, 7, 1, 9, 2, 11, 5];
  const rects = [
    { x: 20, y: 20, w: 130, h: 100 },
    { x: 90, y: 70, w: 130, h: 110 },
    { x: 40, y: 110, w: 140, h: 100 },
    { x: 100, y: 30, w: 110, h: 120 },
    { x: 30, y: 60, w: 150, h: 120 },
    { x: 70, y: 90, w: 140, h: 110 },
    { x: 50, y: 40, w: 140, h: 140 },
  ];
  for (let f = 1; f < 8; f += 1) {
    const ti = transparentIndices[f - 1];
    // Local palette: same 16 colours rotated so the transparent slot differs.
    const local = globalPalette.map((_, i) => globalPalette[(i + f) % 16]);
    // Keep index `ti` unused by painting (its colour is arbitrary; reserve magenta).
    local[ti] = [255, 0, 255];
    const rect = rects[f - 1];
    const pixels = fill(rect.w, rect.h, ti);
    const cx = Math.round(rect.w / 2);
    const cy = Math.round(rect.h / 2);
    const angle = (f / 7) * Math.PI * 2;
    for (let py = 0; py < rect.h; py += 1) {
      for (let px = 0; px < rect.w; px += 1) {
        const dx = px - cx;
        const dy = py - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (Math.abs(d - 30) < 5) pixels[py * rect.w + px] = (ti + 1) % 16;
        if (d < 12) pixels[py * rect.w + px] = (ti + 2) % 16;
      }
    }
    for (let r = 8; r < 44; r += 1) {
      const px = Math.round(cx + Math.cos(angle) * r);
      const py = Math.round(cy + Math.sin(angle) * r);
      if (px >= 0 && py >= 0 && px < rect.w && py < rect.h) pixels[py * rect.w + px] = (ti + 3) % 16;
    }
    frames.push({ ...rect, delayCs: 8, disposal: 1, pixels, transparentIndex: ti, palette: local });
  }
  return writeGif('delta-local-palettes.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette: globalPalette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 6d. Delta frames over a genuinely transparent base
//     240 × 240, 6 frames, 600 ms, global palette with transparent index 0.
//     Frame 0 is full-frame with transparent background + opaque frame/shape;
//     later partial frames retain both transparent and opaque pixels.
// ---------------------------------------------------------------------------

function buildDeltaTransparentBase() {
  const SIZE = 240;
  const palette = [
    [0, 0, 0], // 0 transparent (unused colour)
    [20, 26, 40], // 1 dark outline
    [90, 170, 255], // 2 blue
    [60, 220, 170], // 3 teal
    [215, 255, 99], // 4 lime
    [255, 180, 84], // 5 amber
    [255, 111, 97], // 6 coral
    [242, 242, 238], // 7 white
    [150, 100, 255], // 8 violet
    [196, 204, 204], // 9 light grey
    [120, 130, 134], // 10 grey
    [92, 220, 108], // 11 green
    [198, 255, 176], // 12 pale green
    [150, 40, 34], // 13 dark red
    [30, 80, 54], // 14 deep green
    [80, 95, 120], // 15 slate
  ];
  const frames = [];
  // Frame 0: transparent background, opaque square ring and central diamond.
  {
    const pixels = fill(SIZE, SIZE, 0);
    for (let y = 40; y < 200; y += 1) {
      for (let x = 40; x < 200; x += 1) {
        const edge = x < 52 || x >= 188 || y < 52 || y >= 188;
        if (edge) pixels[y * SIZE + x] = 1;
        else if ((x + y) % 32 === 0) pixels[y * SIZE + x] = 2;
      }
    }
    for (let y = 84; y < 156; y += 1) {
      for (let x = 84; x < 156; x += 1) {
        const d = Math.abs(x - 120) + Math.abs(y - 120);
        if (d < 30) pixels[y * SIZE + x] = d < 14 ? 7 : 4;
      }
    }
    frames.push({ x: 0, y: 0, w: SIZE, h: SIZE, delayCs: 10, disposal: 1, pixels, transparentIndex: 0 });
  }
  // Frames 1..5: partial rect with transparent index 0; transparent pixels
  // retain the transparent base or the opaque shapes from earlier frames.
  const rect = { x: 56, y: 56, w: 128, h: 128 };
  for (let f = 1; f < 6; f += 1) {
    const angle = (f / 5) * Math.PI * 2;
    const pixels = fill(rect.w, rect.h, 0);
    const put = (gx, gy, index) => {
      const px = gx - rect.x;
      const py = gy - rect.y;
      if (px >= 0 && py >= 0 && px < rect.w && py < rect.h) pixels[py * rect.w + px] = index;
    };
    // Orbiting block (opaque) moving inside the rectangle.
    const ox = Math.round(120 + Math.cos(angle) * 40);
    const oy = Math.round(120 + Math.sin(angle) * 40);
    for (let sy = -8; sy <= 8; sy += 1) {
      for (let sx = -8; sx <= 8; sx += 1) {
        put(ox + sx, oy + sy, Math.abs(sx) === 8 || Math.abs(sy) === 8 ? 8 : 5);
      }
    }
    // Crosshair lines through the transparent background (retains elsewhere).
    for (let r = 0; r < 58; r += 1) {
      put(120 + r, 120, 3);
      put(120 - r, 120, 3);
    }
    frames.push({ ...rect, delayCs: 10, disposal: 1, pixels, transparentIndex: 0 });
  }
  return writeGif('delta-transparent-base.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 7. High frame count GIF (200 frames, 20 ms each = 4 s)
// ---------------------------------------------------------------------------

function buildHighFrameCount() {
  const SIZE = 240;
  const palette = [
    [8, 9, 10],
    [20, 34, 28],
    [30, 80, 54],
    [215, 255, 99],
    [92, 220, 108],
    [90, 170, 255],
    [242, 242, 238],
    [120, 130, 134],
  ];
  const FRAMES = 200;
  const frames = [];
  for (let f = 0; f < FRAMES; f += 1) {
    const pixels = fill(SIZE, SIZE, 0);
    const angle = (f / FRAMES) * Math.PI * 2;
    const cx = 120;
    const cy = 120;
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (Math.abs(d - 84) < 1.6) pixels[y * SIZE + x] = 2;
      }
    }
    // Rotating hand.
    for (let r = 10; r < 100; r += 1) {
      const x = Math.round(cx + Math.cos(angle) * r);
      const y = Math.round(cy + Math.sin(angle) * r);
      if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) pixels[y * SIZE + x] = 3;
    }
    // Orbiting satellite.
    const ox = Math.round(cx + Math.cos(angle * 2) * 84);
    const oy = Math.round(cy + Math.sin(angle * 2) * 84);
    for (let sy = -5; sy <= 5; sy += 1) {
      for (let sx = -5; sx <= 5; sx += 1) {
        if (sx * sx + sy * sy <= 25) {
          const px = ox + sx;
          const py = oy + sy;
          if (px >= 0 && py >= 0 && px < SIZE && py < SIZE) pixels[py * SIZE + px] = 5;
        }
      }
    }
    // Centre dot.
    for (let sy = -6; sy <= 6; sy += 1) {
      for (let sx = -6; sx <= 6; sx += 1) {
        if (sx * sx + sy * sy <= 36) pixels[(cy + sy) * SIZE + (cx + sx)] = 6;
      }
    }
    frames.push({ w: SIZE, h: SIZE, delayCs: 2, disposal: 1, pixels });
  }
  return writeGif('high-frame-count.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 8. Pixel-art 96 × 96 GIF (nearest-neighbour scaling test)
// ---------------------------------------------------------------------------

function buildPixelArtGif() {
  const SIZE = 96;
  const palette = [
    [8, 9, 10],
    [215, 255, 99],
    [60, 220, 170],
    [90, 170, 255],
    [255, 180, 84],
    [255, 111, 97],
    [242, 242, 238],
    [120, 130, 134],
  ];
  const frames = [];
  for (let f = 0; f < 4; f += 1) {
    const pixels = fill(SIZE, SIZE, 0);
    // Hard-edged 8×8 pixel blocks with a 1-pixel outline so resampling is visible.
    for (let by = 0; by < 12; by += 1) {
      for (let bx = 0; bx < 12; bx += 1) {
        const shade = (bx + by + f) % 5;
        const color = shade === 0 ? 0 : shade + 1;
        for (let py = 0; py < 8; py += 1) {
          for (let px = 0; px < 8; px += 1) {
            const edge = px === 0 || py === 0 || px === 7 || py === 7;
            pixels[(by * 8 + py) * SIZE + (bx * 8 + px)] = edge ? 7 : color;
          }
        }
      }
    }
    // Bright 1-pixel diagonal.
    for (let i = 0; i < SIZE; i += 1) {
      pixels[((i + f * 8) % SIZE) * SIZE + i] = 6;
    }
    frames.push({ w: SIZE, h: SIZE, delayCs: 10, disposal: 1, pixels });
  }
  return writeGif('pixel-art-96.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 9. Zero / one-centisecond delays (browser 100 ms fallback)
// ---------------------------------------------------------------------------

function buildZeroDelay() {
  const SIZE = 120;
  const palette = [
    [8, 9, 10],
    [215, 255, 99],
    [255, 111, 97],
    [90, 170, 255],
  ];
  const delays = [0, 1, 10];
  const frames = delays.map((delayCs, f) => {
    const pixels = fill(SIZE, SIZE, 0);
    for (let y = 20 + f * 20; y < 60 + f * 20; y += 1) {
      for (let x = 20; x < 100; x += 1) pixels[y * SIZE + x] = f + 1;
    }
    return { w: SIZE, h: SIZE, delayCs, disposal: 1, pixels };
  });
  return writeGif('zero-delay.gif', {
    width: SIZE,
    height: SIZE,
    loop: 0,
    palette,
    frames,
  });
}

// ---------------------------------------------------------------------------
// 10. Malformed / limit fixtures
// ---------------------------------------------------------------------------

function buildMalformed() {
  // Corrupt: valid signature followed by deterministic garbage.
  const rand = mulberry32(0xbadc0de);
  const corrupt = Buffer.alloc(96);
  Buffer.from('GIF89a', 'ascii').copy(corrupt, 0);
  for (let i = 6; i < corrupt.length; i += 1) corrupt[i] = Math.floor(rand() * 256);
  writeFileSync(join(outDir, 'corrupt.gif'), corrupt);
  console.log(`${'corrupt.gif'.padEnd(32)} ${corrupt.length} bytes of malformed data`);

  // Truncated: a real GIF cut off before its trailer.
  const source = buildVariableDelays();
  const cut = source.subarray(0, Math.floor(source.length * 0.6));
  writeFileSync(join(outDir, 'truncated.gif'), cut);
  console.log(`${'truncated.gif'.padEnd(32)} ${cut.length} bytes (60% of variable-delays.gif)`);

  // Oversized decoded memory: 4096 × 4096 canvas with 875 tiny frames.
  const tinyPalette = [
    [0, 0, 0],
    [255, 255, 255],
  ];
  const memoryFrames = Array.from({ length: 875 }, (_, i) => ({
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    delayCs: 2,
    disposal: 1,
    pixels: new Uint8Array([i % 2]),
  }));
  writeGif('oversized-memory.gif', {
    width: 4096,
    height: 4096,
    loop: 0,
    palette: tinyPalette,
    frames: memoryFrames,
  });

  // Frame-count limit: 1201 frames on a 240 × 240 screen.
  const limitFrames = Array.from({ length: 1201 }, (_, i) => ({
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    delayCs: 2,
    disposal: 1,
    pixels: new Uint8Array([i % 2]),
  }));
  writeGif('too-many-frames.gif', {
    width: 240,
    height: 240,
    loop: 0,
    palette: tinyPalette,
    frames: limitFrames,
  });
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

console.log(`Writing GIF fixtures to ${outDir}`);
const emerald = buildEmeraldSynthetic();
buildLarge1080();
buildNoisyOver512();
buildVariableDelays();
buildTransparent();
buildPartialDisposalFinite();
buildDeltaTransparency240();
buildDeltaDisposalMixed();
buildDeltaLocalPalettes();
buildDeltaTransparentBase();
buildHighFrameCount();
buildPixelArtGif();
buildZeroDelay();
buildMalformed();

const emeraldKb = emerald.length / 1024;
console.log(`\nEmerald synthetic profile: 240 × 240, 48 frames, 3.0 s, ${emeraldKb.toFixed(1)} KiB`);
if (emeraldKb < 70 || emeraldKb > 110) {
  console.warn('Warning: emerald synthetic size drifted from the ~85 KiB benchmark profile.');
}
