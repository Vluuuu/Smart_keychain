"""Generate the small, original demo assets shipped with VLUU Studio.

Run from the repository root:
    python tools/generate_demo_media.py

Requires Pillow. Outputs are deterministic and intended to stay well below the
512 KiB per-file simulator limit.
"""

from __future__ import annotations

import math
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 240
SS = 4  # supersampling factor for crisp antialiased edges
OUT = Path(__file__).resolve().parents[1] / "studio" / "public" / "demo"


def lerp(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def radial_background(top: tuple[int, int, int], bottom: tuple[int, int, int], glow: tuple[int, int, int] | None = None) -> Image.Image:
    img = Image.new("RGB", (SIZE, SIZE), top)
    px = img.load()
    assert px is not None
    for y in range(SIZE):
        for x in range(SIZE):
            t = y / (SIZE - 1)
            color = lerp(top, bottom, t)
            if glow is not None:
                d = math.hypot((x - SIZE * 0.5) / SIZE, (y - SIZE * 0.46) / SIZE)
                g = max(0.0, 1.0 - d / 0.55) ** 2 * 0.22
                color = tuple(round(color[i] + (glow[i] - color[i]) * g) for i in range(3))
            px[x, y] = color
    return img


def orbit_loop() -> None:
    frames: list[Image.Image] = []
    count = 16
    for f in range(count):
        angle = 2 * math.pi * f / count
        base = radial_background((8, 10, 9), (13, 15, 12), (170, 220, 70))
        big = base.resize((SIZE * SS, SIZE * SS), Image.Resampling.BICUBIC)
        draw = ImageDraw.Draw(big, "RGBA")
        c = SIZE * SS / 2

        # Faint orbit guides.
        for radius, alpha in ((92, 26), (68, 16)):
            r = radius * SS
            draw.ellipse((c - r, c - r, c + r, c + r), outline=(235, 239, 225, alpha), width=SS)

        # Tick marks on the outer orbit.
        for i in range(24):
            a = 2 * math.pi * i / 24
            r1, r2 = 92 * SS, 96 * SS
            draw.line(
                (c + math.cos(a) * r1, c + math.sin(a) * r1, c + math.cos(a) * r2, c + math.sin(a) * r2),
                fill=(235, 239, 225, 44 if i % 6 else 100),
                width=SS,
            )

        # Lime arc trail.
        trail = 78
        steps = 30
        for s in range(steps):
            a0 = angle - math.radians(trail) + math.radians(trail) * s / steps
            a1 = a0 + math.radians(trail) / steps + 0.012
            alpha = int(20 + 225 * (s / steps) ** 1.5)
            r = 70 * SS
            draw.arc(
                (c - r, c - r, c + r, c + r),
                math.degrees(a0),
                math.degrees(a1),
                fill=(215, 255, 99, alpha),
                width=int(8 * SS),
            )

        # Orbiting dot.
        ox = c + math.cos(angle) * 70 * SS
        oy = c + math.sin(angle) * 70 * SS
        draw.ellipse((ox - 9 * SS, oy - 9 * SS, ox + 9 * SS, oy + 9 * SS), fill=(215, 255, 99, 255))

        # Central disc.
        core = 27 * SS
        draw.ellipse((c - core, c - core, c + core, c + core), fill=(238, 235, 224, 255))
        inner = 10 * SS
        draw.ellipse((c - inner, c - inner, c + inner, c + inner), fill=(16, 18, 15, 255))

        frame = big.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
        frames.append(frame.convert("P", palette=Image.Palette.ADAPTIVE, colors=64))

    OUT.mkdir(parents=True, exist_ok=True)
    frames[0].save(
        OUT / "orbit-loop.gif",
        save_all=True,
        append_images=frames[1:],
        duration=90,
        loop=0,
        optimize=True,
        disposal=2,
    )


def signal_waves() -> None:
    frames: list[Image.Image] = []
    count = 16
    bars = 7
    for f in range(count):
        t = 2 * math.pi * f / count
        img = Image.new("RGB", (SIZE, SIZE), (10, 11, 12))
        big = img.resize((SIZE * SS, SIZE * SS), Image.Resampling.NEAREST)
        draw = ImageDraw.Draw(big, "RGBA")
        c = SIZE * SS / 2

        # Baseline.
        draw.line((34 * SS, c, 206 * SS, c), fill=(255, 255, 255, 26), width=SS)

        spacing = 22 * SS
        total = (bars - 1) * spacing
        for i in range(bars):
            phase = t + i * 0.72
            amp = 0.5 + 0.5 * math.sin(phase)
            h = (22 + 118 * amp**1.4) * SS
            x = c - total / 2 + i * spacing
            w = 11 * SS
            color = (215, 255, 99, 255) if i % 2 == 0 else (236, 233, 222, 235)
            draw.rounded_rectangle((x - w / 2, c - h / 2, x + w / 2, c + h / 2), radius=w / 2, fill=color)

        # Small caps and corner ticks.
        draw.ellipse((c - 3 * SS, 30 * SS, c + 3 * SS, 36 * SS), fill=(215, 255, 99, 255))
        for cx, cy in ((30, 30), (210, 30), (30, 210), (210, 210)):
            draw.line((cx * SS - 5 * SS, cy * SS, cx * SS + 5 * SS, cy * SS), fill=(255, 255, 255, 60), width=SS)
            draw.line((cx * SS, cy * SS - 5 * SS, cx * SS, cy * SS + 5 * SS), fill=(255, 255, 255, 60), width=SS)

        frames.append(big.resize((SIZE, SIZE), Image.Resampling.LANCZOS).convert("P", palette=Image.Palette.ADAPTIVE, colors=64))

    frames[0].save(
        OUT / "signal-waves.gif",
        save_all=True,
        append_images=frames[1:],
        duration=80,
        loop=0,
        optimize=True,
        disposal=2,
    )


def dusk_ridge() -> None:
    # Sky gradient with a warm horizon.
    img = Image.new("RGB", (SIZE, SIZE))
    px = img.load()
    assert px is not None
    stops = [
        (0.00, (18, 22, 44)),
        (0.38, (68, 52, 86)),
        (0.62, (176, 88, 80)),
        (0.76, (240, 158, 102)),
        (1.00, (250, 196, 128)),
    ]
    for y in range(SIZE):
        t = y / (SIZE - 1)
        for i in range(len(stops) - 1):
            t0, c0 = stops[i]
            t1, c1 = stops[i + 1]
            if t0 <= t <= t1:
                k = (t - t0) / (t1 - t0)
                color = lerp(c0, c1, k)
                break
        else:
            color = stops[-1][1]
        for x in range(SIZE):
            # Subtle horizontal warmth towards the sun.
            glow = max(0.0, 1.0 - math.hypot((x - 148) / 150, (y - 150) / 120)) * 0.16
            px[x, y] = tuple(min(255, round(color[i] + (255, 214, 160)[i] * glow)) for i in range(3))

    big = img.resize((SIZE * SS, SIZE * SS), Image.Resampling.BICUBIC)
    draw = ImageDraw.Draw(big, "RGBA")

    # Stars.
    for sx, sy, r, a in ((38, 34, 1.4, 180), (72, 22, 1.0, 120), (110, 46, 1.2, 140), (186, 28, 1.5, 170), (208, 58, 1.0, 110), (56, 70, 1.0, 90)):
        draw.ellipse(((sx - r) * SS, (sy - r) * SS, (sx + r) * SS, (sy + r) * SS), fill=(255, 246, 230, a))

    # Sun.
    sun_r = 34 * SS
    draw.ellipse((148 * SS - sun_r, 142 * SS - sun_r, 148 * SS + sun_r, 142 * SS + sun_r), fill=(255, 226, 184, 255))

    # Mountain layers.
    back = [(0, 240), (0, 172), (28, 154), (54, 166), (86, 140), (118, 164), (150, 146), (186, 168), (214, 152), (240, 164), (240, 240)]
    draw.polygon([(x * SS, y * SS) for x, y in back], fill=(86, 62, 92, 255))
    mid = [(0, 240), (0, 190), (30, 176), (62, 192), (96, 168), (128, 190), (164, 172), (198, 194), (222, 180), (240, 188), (240, 240)]
    draw.polygon([(x * SS, y * SS) for x, y in mid], fill=(42, 34, 56, 255))
    front = [(0, 240), (0, 208), (34, 196), (74, 212), (108, 196), (142, 216), (180, 200), (212, 214), (240, 204), (240, 240)]
    draw.polygon([(x * SS, y * SS) for x, y in front], fill=(14, 13, 20, 255))

    # Faint reflection line under the sun.
    draw.line((118 * SS, 225 * SS, 178 * SS, 225 * SS), fill=(250, 196, 128, 44), width=SS)

    final = big.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    final.save(OUT / "dusk-ridge.jpg", "JPEG", quality=88, optimize=True, progressive=True)


def mono_bloom() -> None:
    canvas = Image.new("RGBA", (SIZE * SS, SIZE * SS), (17, 18, 21, 255))
    draw = ImageDraw.Draw(canvas, "RGBA")
    c = SIZE * SS / 2

    petals = 8
    petal_len = 62 * SS
    petal_w = 22 * SS

    # Soft concentric guides.
    for r, alpha in ((104, 22), (84, 14)):
        rr = r * SS
        draw.ellipse((c - rr, c - rr, c + rr, c + rr), outline=(237, 233, 223, alpha), width=SS)

    for offset, scale, fill in ((0, 1.0, (237, 233, 223)), (math.pi / petals, 0.6, (48, 51, 57))):
        for i in range(petals):
            a = 2 * math.pi * i / petals + offset
            petal = Image.new("RGBA", (int(petal_len * 2.6), int(petal_w * 2.6)), (0, 0, 0, 0))
            pd = ImageDraw.Draw(petal)
            pw, ph = petal.size
            pd.ellipse(
                (pw / 2 - petal_len * scale, ph / 2 - petal_w * scale, pw / 2 + petal_len * scale, ph / 2 + petal_w * scale),
                fill=fill + (255,),
            )
            petal = petal.rotate(-math.degrees(a), resample=Image.Resampling.BICUBIC, expand=True)
            px = int(c + math.cos(a) * petal_len * 0.62 * scale - petal.width / 2)
            py = int(c + math.sin(a) * petal_len * 0.62 * scale - petal.height / 2)
            canvas.alpha_composite(petal, (px, py))

    draw = ImageDraw.Draw(canvas, "RGBA")
    core = 19 * SS
    draw.ellipse((c - core, c - core, c + core, c + core), fill=(215, 255, 99, 255))
    core_inner = 7 * SS
    draw.ellipse((c - core_inner, c - core_inner, c + core_inner, c + core_inner), fill=(17, 18, 21, 255))

    final = canvas.convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    final.save(OUT / "mono-bloom.png", "PNG", optimize=True)


def paper_cat() -> None:
    img = Image.new("RGB", (SIZE, SIZE), (232, 226, 214))
    px = img.load()
    assert px is not None
    # Gentle paper grain and vignette.
    for y in range(SIZE):
        for x in range(SIZE):
            n = (x * 37 + y * 91 + (x * y) % 17) % 13 - 6
            d = math.hypot((x - 120) / 170, (y - 120) / 170)
            shade = round(n * 0.9 - d * 10)
            r, g, b = (232, 226, 214)
            px[x, y] = (max(0, min(255, r + shade)), max(0, min(255, g + shade)), max(0, min(255, b + shade)))

    big = img.resize((SIZE * SS, SIZE * SS), Image.Resampling.BICUBIC)
    draw = ImageDraw.Draw(big, "RGBA")

    # Backdrop circle.
    r = 92 * SS
    draw.ellipse((120 * SS - r, 122 * SS - r, 120 * SS + r, 122 * SS + r), fill=(21, 22, 25, 255))

    # Cat head silhouette.
    ink = (21, 22, 25, 255)
    draw.polygon([(62 * SS, 122 * SS), (58 * SS, 62 * SS), (100 * SS, 92 * SS)], fill=ink)
    draw.polygon([(178 * SS, 122 * SS), (182 * SS, 62 * SS), (140 * SS, 92 * SS)], fill=ink)
    draw.ellipse((56 * SS, 82 * SS, 184 * SS, 190 * SS), fill=ink)

    # Lime inner ears.
    draw.polygon([(69 * SS, 108 * SS), (67 * SS, 77 * SS), (90 * SS, 95 * SS)], fill=(215, 255, 99, 255))
    draw.polygon([(171 * SS, 108 * SS), (173 * SS, 77 * SS), (150 * SS, 95 * SS)], fill=(215, 255, 99, 255))

    # Eyes, nose and whiskers.
    for ex in (92, 148):
        draw.rounded_rectangle(((ex - 7) * SS, 124 * SS, (ex + 7) * SS, 148 * SS), radius=7 * SS, fill=(215, 255, 99, 255))
    draw.polygon([(113 * SS, 158 * SS), (127 * SS, 158 * SS), (120 * SS, 166 * SS)], fill=(232, 226, 214, 255))
    for y, tilt in ((156, -4), (166, 2)):
        draw.line((78 * SS, y * SS, 104 * SS, (y + tilt) * SS), fill=(232, 226, 214, 180), width=2 * SS)
        draw.line((162 * SS, y * SS, 136 * SS, (y + tilt) * SS), fill=(232, 226, 214, 180), width=2 * SS)

    final = big.resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    final.save(OUT / "paper-cat.png", "PNG", optimize=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    orbit_loop()
    signal_waves()
    dusk_ridge()
    mono_bloom()
    paper_cat()
    for path in sorted(OUT.glob("*")):
        print(f"{path.name:20s} {path.stat().st_size / 1024:6.1f} KiB")


if __name__ == "__main__":
    main()
