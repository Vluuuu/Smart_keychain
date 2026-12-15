# M2 media-engine fixtures

Deterministic, original synthetic fixtures used by the M2 unit/E2E tests and the
benchmark harness. Nothing in this folder is third-party artwork.

Regenerate everything from the repository root:

```bash
node tools/generate_m2_fixtures.mjs   # GIF fixtures (Node + omggif, seeded)
python tools/generate_m2_photos.py    # JPG/PNG fixtures (Pillow, seeded)
```

Both generators are deterministic: re-running them reproduces the same files
byte-for-byte on the pinned toolchain (Node 22, Python 3.13, Pillow 11).

## Important note about `emerald-doom-synthetic.gif`

The project owner uses a 240 × 240 Emerald Doom GIF (~84.9 KiB, 48 frames,
3.0 s) that is third-party character media and is **not** committed here. To
benchmark that profile without fabricating results for the owner's file,
`emerald-doom-synthetic.gif` is an original, procedurally generated stand-in
with the same display profile: 240 × 240, 48 frames, 3.0 s (durations
60/60/70/60 ms repeated 12×), 16-colour global palette, loop forever. Its byte
size differs from the owner's file; benchmark rows label it as synthetic.

## GIF fixtures (`tools/generate_m2_fixtures.mjs`)

| File | Profile | Purpose |
| --- | --- | --- |
| `emerald-doom-synthetic.gif` | 240×240, 48 f, 3.0 s, ~105 KiB, loop ∞ | Synthetic equivalent of the owner's compliant benchmark profile (pass-through) and forced re-encode target |
| `large-1080.gif` | 1080×1080, 24 f, 1.44 s, ~927 KiB, loop ∞ | Oversized GIF source that must be resized/optimized to 240×240 |
| `noisy-240-over512.gif` | 240×240, 16 f, 1.28 s, ~920 KiB, loop ∞ | Right dimensions but above the 512 KiB device limit → real re-encode required |
| `variable-delays.gif` | 160×160, 6 f, delays 40/120/200/60/300/80 ms = 800 ms | Variable frame timing, trim, FPS resampling duration preservation |
| `transparent-240.gif` | 240×240, 8 f, 1-bit transparency, disposal 2, loop ∞ | Transparency preservation and flattening |
| `partial-disposal-finite.gif` | 240×240, 8 f, partial frame rects, disposal 0/1/2/3, loop 2 | Disposal-correct compositing and finite loop preservation |
| `high-frame-count.gif` | 240×240, 200 f, 20 ms each = 4.0 s | High frame count and FPS reduction with duration preservation |
| `pixel-art-96.gif` | 96×96, 4 f, 8 colours | Nearest-neighbour pixel-art scaling to 240×240 |
| `zero-delay.gif` | 120×120, 3 f, delays 0/1/10 cs | Browser 100 ms fallback for 0/1 cs delays |
| `corrupt.gif` | 96 bytes of malformed data | Corrupt input rejection |
| `truncated.gif` | 60% of `variable-delays.gif` | Truncated GIF rejection |
| `oversized-memory.gif` | 4096×4096 screen, 875 tiny frames (~20 KiB) | Decoded-memory guardrail (≈335 MB estimate > 320 MB limit) |
| `too-many-frames.gif` | 240×240 screen, 1201 tiny frames | Frame-count guardrail (limit 1200) |
| `delta-transparency-240.gif` | 240×240, 12 f, 960 ms, 16-colour global palette, transparent index 15 | M2.1 transparent delta frames: full opaque frame 0 then 11 partial `{32,24,176,144}` frames (disposal 1) that retain untouched pixels |
| `delta-disposal-mixed.gif` | 240×240, 11 f, 1100 ms, global palette, transparent index 15 | M2.1 mixed disposal modes `[0,0,2,3,1,1,3,1,0,2,1]` with partial transparent frames, clear-to-transparent and restore-snapshot |
| `delta-local-palettes.gif` | 240×240, 8 f, 640 ms, per-frame local palettes | M2.1 local colour tables with different transparent indices `[3,7,1,9,2,11,5]` and rotated palettes |
| `delta-transparent-base.gif` | 240×240, 6 f, 600 ms, global palette, transparent index 0 | M2.1 transparent logical-screen base with partial delta frames painting opaque shapes |

## Photo fixtures (`tools/generate_m2_photos.py`)

| File | Profile | Purpose |
| --- | --- | --- |
| `photo-large.jpg` | 1600×1200 JPEG, ~753 KiB | Oversized JPEG crop/resize + JPEG quality auto-tuning |
| `photo-large.png` | 1080×1080 PNG, ~2.4 MiB | Large PNG; PNG target-unreachable messaging and PNG→JPEG conversion |
| `photo-alpha.png` | 512×512 RGBA PNG, ~12 KiB | Transparency kept vs flattened onto a background colour |
| `photo-pixel-96.png` | 96×96 RGBA PNG, 8 colours | Pixel-art nearest-neighbour vs smooth resampling |
| `photo-small-240.jpg` | 240×240 JPEG, ~7 KiB | Compliant JPEG preserved byte-for-byte |
| `photo-portrait.jpg` | 480×720 JPEG, ~51 KiB | Fill/fit framing, rotation, background letterboxing |
| `photo-too-wide.png` | 5000×200 PNG, ~4 KiB | Source dimension guardrail (4096 px limit) |
| `photo-corrupt.jpg` | 420 bytes | Corrupt image rejection |
