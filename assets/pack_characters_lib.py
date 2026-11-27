# Shared by pack_characters.py and pack_swings.py: the PixelLab characters and the palette reduction.
import os

from PIL import Image

CHARS = {  # game id -> PixelLab character id (docs/phase-2.md)
    "tennis_boy": "9026418d-409b-41fa-9cbf-de875b4169b5",
    "ponytail_girl": "a70af0d0-a816-452b-afab-d0a62bcc4e44",
    "football_teen": "b615bf5d-3ec2-467d-b271-630d7429e2e9",
    "runner": "340c6c9e-5eeb-4f17-80c3-4e9958c87f50",
    "club_dad": "2c280003-e7b1-4aaf-9a85-8320d0095028",
    "hijabi_girl": "d2abf6ee-eb4a-445a-b9c2-99a18b99b3e5",  # v2: orange outfit (no purple on the palette)
}
pal = [tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) for h in open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "palette.hex")).read().split() if len(h) == 6]
cache = {}


def reduce(im):
    """Every pixel to the nearest palette colour; alpha to fully on or off."""
    im = im.convert("RGBA")
    px = im.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a < 128:
                px[x, y] = (0, 0, 0, 0)
                continue
            c = cache.get((r, g, b))
            if c is None:
                c = cache[(r, g, b)] = min(pal, key=lambda p: (p[0] - r) ** 2 + (p[1] - g) ** 2 + (p[2] - b) ** 2)
            px[x, y] = c + (255,)
    return im
