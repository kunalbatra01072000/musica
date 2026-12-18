"""Renders musica's icon set (gradient + equalizer mark). Run: python scripts/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent / "assets"
SS = 4  # supersampling factor for smooth edges

STOPS = [(0.0, (43, 27, 122)), (0.55, (123, 92, 255)), (1.0, (255, 111, 216))]
BARS = [0.42, 0.78, 1.0, 0.62, 0.34]  # relative heights


def lerp(a, b, t):
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))


def gradient(size):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = x / size * 0.45 + y / size * 0.55
            for (t0, c0), (t1, c1) in zip(STOPS, STOPS[1:]):
                if t <= t1:
                    px[x, y] = lerp(c0, c1, (t - t0) / (t1 - t0))
                    break
    return img


def bars(size, scale, color=(255, 255, 255, 255), shadow=True):
    """Equalizer mark centered in a transparent canvas; `scale` = mark height / canvas."""
    big = size * SS
    layer = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    mark_h = big * scale
    bar_w = mark_h * 0.13
    gap = bar_w * 0.75
    total_w = len(BARS) * bar_w + (len(BARS) - 1) * gap
    x = (big - total_w) / 2
    cy = big / 2
    for r in BARS:
        bh = mark_h * r
        d.rounded_rectangle([x, cy - bh / 2, x + bar_w, cy + bh / 2], radius=bar_w / 2, fill=color)
        x += bar_w + gap
    layer = layer.resize((size, size), Image.LANCZOS)
    if not shadow:
        return layer
    sh = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    sh.putalpha(layer.getchannel("A").point(lambda a: int(a * 0.28)))
    sh = sh.filter(ImageFilter.GaussianBlur(size * 0.02))
    out = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    out.alpha_composite(sh, (0, round(size * 0.012)))
    out.alpha_composite(layer)
    return out


def main():
    bg = gradient(1024)
    icon = bg.convert("RGBA")
    icon.alpha_composite(bars(1024, 0.46))
    icon.convert("RGB").save(ROOT / "icon.png")

    bg.save(ROOT / "android-icon-background.png")
    bars(1024, 0.34).save(ROOT / "android-icon-foreground.png")
    bars(1024, 0.34, shadow=False).save(ROOT / "android-icon-monochrome.png")

    # Splash: rounded gradient tile with the mark, shown on the themed splash background.
    tile = gradient(512).convert("RGBA")
    tile.alpha_composite(bars(512, 0.46))
    mask = Image.new("L", (512 * SS, 512 * SS), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, 512 * SS, 512 * SS], radius=512 * SS * 0.225, fill=255)
    tile.putalpha(mask.resize((512, 512), Image.LANCZOS))
    tile.save(ROOT / "splash-icon.png")

    icon.convert("RGB").resize((48, 48), Image.LANCZOS).save(ROOT / "favicon.png")
    print("icons written to", ROOT)


if __name__ == "__main__":
    main()
