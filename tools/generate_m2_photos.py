#!/usr/bin/env python3
"""Generate deterministic JPG/PNG fixtures for the VLUU M2 media-engine tests.

Usage: python tools/generate_m2_photos.py
Output: studio/tests/fixtures/*.jpg|*.png

All fixtures are original synthetic images (procedural gradients, shapes and
seeded noise) — no third-party artwork.
"""
from __future__ import annotations

import math
import random
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "studio" / "tests" / "fixtures"
OUT.mkdir(parents=True, exist_ok=True)


def gradient(size: tuple[int, int], top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    width, height = size
    strip = Image.new("RGB", (1, height))
    pixels = strip.load()
    for y in range(height):
        t = y / max(1, height - 1)
        pixels[0, y] = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3))
    return strip.resize((width, height), Image.Resampling.BILINEAR)


def noise_layer(size: tuple[int, int], sigma: float, seed: int) -> Image.Image:
    random.seed(seed)
    layer = Image.effect_noise(size, sigma).convert("L")
    # Tint the noise into RGB so colour channels vary independently.
    random.seed(seed + 1)
    r = layer
    g = layer.filter(ImageFilter.GaussianBlur(0.4))
    b = Image.effect_noise(size, sigma * 0.8)
    return Image.merge("RGB", (r, g, b))


def report(name: str, image: Image.Image, **save_kwargs) -> None:
    path = OUT / name
    image.save(path, **save_kwargs)
    info = Image.open(path)
    print(f"{name:28s} {info.size[0]:5d}x{info.size[1]:<5d} {path.stat().st_size / 1024:9.1f} KiB  {info.mode}")


def make_photo_large_jpg() -> None:
    width, height = 1600, 1200
    base = gradient((width, height), (12, 26, 48), (120, 40, 90))
    draw = ImageDraw.Draw(base)
    for i in range(14):
        cx = int(width * (0.08 + 0.84 * ((i * 37) % 100) / 100))
        cy = int(height * (0.1 + 0.8 * ((i * 53) % 100) / 100))
        r = 70 + (i * 31) % 180
        color = (
            60 + (i * 40) % 190,
            80 + (i * 70) % 170,
            100 + (i * 90) % 150,
        )
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=color, width=14)
    for i in range(6):
        y = int(height * (0.12 + i * 0.14))
        draw.rectangle(
            (int(width * 0.06), y, int(width * (0.5 + i * 0.07)), y + 26),
            fill=(215 - i * 20, 255 - i * 12, 99 + i * 20),
        )
    noisy = noise_layer((width, height), 48, 2024)
    base = ImageChops.add(base, noisy, scale=3.2)
    report("photo-large.jpg", base, format="JPEG", quality=90, optimize=True)


def make_photo_large_png() -> None:
    width, height = 1080, 1080
    base = gradient((width, height), (8, 30, 24), (30, 90, 120)).convert("RGB")
    draw = ImageDraw.Draw(base)
    for i in range(9):
        cx = int(width * (0.15 + 0.7 * ((i * 29) % 100) / 100))
        cy = int(height * (0.15 + 0.7 * ((i * 71) % 100) / 100))
        r = 90 + (i * 47) % 150
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(215, 255, 99), width=10)
        draw.ellipse((cx - r // 2, cy - r // 2, cx + r // 2, cy + r // 2), fill=(20 + i * 18, 60 + i * 12, 50 + i * 20))
    noisy = noise_layer((width, height), 42, 909)
    base = ImageChops.add(base, noisy, scale=3.4)
    report("photo-large.png", base, format="PNG", optimize=True)


def make_photo_alpha_png() -> None:
    width, height = 512, 512
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    # Opaque rounded badge in the centre with soft translucent halo rings.
    for i in range(8):
        r = 230 - i * 16
        alpha = 26 + i * 8
        draw.ellipse((256 - r, 256 - r, 256 + r, 256 + r), fill=(60, 220, 170, min(255, alpha)))
    draw.rounded_rectangle((156, 156, 356, 356), radius=48, fill=(215, 255, 99, 255))
    draw.ellipse((206, 206, 306, 306), fill=(14, 18, 4, 255))
    draw.ellipse((236, 236, 276, 276), fill=(255, 180, 84, 255))
    # Sparse speckles with partial alpha to test flattening.
    random.seed(77)
    for _ in range(120):
        x = random.randint(20, width - 20)
        y = random.randint(20, height - 20)
        r = random.randint(2, 5)
        draw.ellipse((x - r, y - r, x + r, y + r), fill=(242, 242, 238, random.randint(90, 220)))
    report("photo-alpha.png", image, format="PNG", optimize=True)


def make_photo_pixel_art() -> None:
    size = 96
    palette = [
        (8, 9, 10, 255),
        (215, 255, 99, 255),
        (60, 220, 170, 255),
        (90, 170, 255, 255),
        (255, 180, 84, 255),
        (255, 111, 97, 255),
        (242, 242, 238, 255),
        (120, 130, 134, 255),
    ]
    image = Image.new("RGBA", (size, size), palette[0])
    px = image.load()
    # Hard-edged 6×6 blocks with 1px outlines (nearest-neighbour test target).
    for by in range(16):
        for bx in range(16):
            color = palette[1 + ((bx * 3 + by * 5) % 7)]
            for y in range(6):
                for x in range(6):
                    edge = x in (0, 5) or y in (0, 5)
                    px[bx * 6 + x, by * 6 + y] = palette[0] if edge else color
    # Bright diagonal and a small star sprite in the middle.
    for i in range(size):
        px[i, (size - 1 - i)] = palette[6]
    for d in range(-5, 6):
        px[48 + d, 48] = palette[6]
        px[48, 48 + d] = palette[6]
    report("photo-pixel-96.png", image, format="PNG", optimize=True)


def make_photo_small_jpg() -> None:
    width = height = 240
    base = gradient((width, height), (10, 18, 34), (60, 140, 120))
    draw = ImageDraw.Draw(base)
    draw.ellipse((40, 40, 200, 200), outline=(215, 255, 99), width=10)
    draw.rectangle((100, 100, 140, 140), fill=(255, 180, 84))
    noisy = noise_layer((width, height), 20, 55)
    base = ImageChops.add(base, noisy, scale=4.5)
    report("photo-small-240.jpg", base, format="JPEG", quality=82, optimize=True)


def make_photo_portrait() -> None:
    width, height = 480, 720
    base = gradient((width, height), (36, 18, 52), (230, 120, 70))
    draw = ImageDraw.Draw(base)
    draw.ellipse((110, 120, 370, 380), fill=(250, 220, 180))
    draw.pieslice((80, 80, 400, 460), 180, 360, fill=(30, 30, 46))
    draw.rectangle((120, 420, 360, 720), fill=(40, 120, 130))
    noisy = noise_layer((width, height), 26, 31)
    base = ImageChops.add(base, noisy, scale=4.2)
    report("photo-portrait.jpg", base, format="JPEG", quality=86, optimize=True)


def make_photo_too_wide() -> None:
    # Valid PNG whose width exceeds the 4096 px source limit (tiny on disk).
    image = gradient((5000, 200), (8, 9, 10), (215, 255, 99))
    report("photo-too-wide.png", image, format="PNG", optimize=True)


def make_photo_corrupt() -> None:
    path = OUT / "photo-corrupt.jpg"
    header = bytes([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    random.seed(1234)
    body = bytes(random.randrange(256) for _ in range(400))
    path.write_bytes(header + body)
    print(f"{'photo-corrupt.jpg':28s}  corrupt JPEG-like bytes {len(header + body)}")


if __name__ == "__main__":
    print(f"Writing photo fixtures to {OUT}")
    make_photo_large_jpg()
    make_photo_large_png()
    make_photo_alpha_png()
    make_photo_pixel_art()
    make_photo_small_jpg()
    make_photo_portrait()
    make_photo_too_wide()
    make_photo_corrupt()
