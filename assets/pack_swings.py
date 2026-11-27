# Batch 3.6: the tennis swing (facing south and north) for the six characters, from PixelLab.
# Downloads each character's export, colour-reduces the swing frames onto the palette and packs one sheet per
# character: public/sprites/swing_<id>.png, rows swing_south then swing_north, listed in assets/manifest.json.
#
# Swing canvases are bigger than the 48 px walk frames (room for the racket) and differ per character, so every
# frame is lined up with the character's 48 px rotation: the swing sheet's feet sit 12 px lower than the walk
# sheet's, in a 72 px cell, and the sprite can use the same origin rules.
# Usage: python assets/pack_swings.py <repo root>
import io
import json
import os
import subprocess
import sys
import zipfile

from PIL import Image

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
A = lambda *p: os.path.join(ROOT, *p)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pack_characters_lib import CHARS, reduce  # noqa: E402

CELL, PAD = 72, 12  # the 48 px rotation sits at (12, 12) in every cell
# which PixelLab clip to use per direction (tennis_boy north was redone as swing_v2: the racket showed too late)
CLIP = {("tennis_boy", "north"): "swing_v2"}
# frame 0 is the standing reference pose; football_teen's north swing turns sideways on its last frame
FRAMES = {("football_teen", "north"): range(1, 8)}
DIRS = ["south", "north"]


def offset(canvas, rot):
    """Where the 48 px rotation sits inside a swing canvas: the shift where their outlines overlap most."""
    ca, ra = canvas.getchannel("A").load(), rot.getchannel("A").load()
    pts = [(x, y) for y in range(rot.height) for x in range(rot.width) if ra[x, y] > 128]
    best = max(((dx, dy) for dy in range(canvas.height - rot.height + 1) for dx in range(canvas.width - rot.width + 1)),
               key=lambda d: sum(ca[x + d[0], y + d[1]] > 128 for x, y in pts))
    return best


manifest = json.load(open(A("assets/manifest.json")))
for name, pid in CHARS.items():
    data = subprocess.run(["curl", "-sfL", "--retry", "3", f"https://api.pixellab.ai/mcp/characters/{pid}/download"],
                          capture_output=True, check=True).stdout
    open(A("assets/raw/characters", name + ".zip"), "wb").write(data)
    z = zipfile.ZipFile(io.BytesIO(data))
    names = z.namelist()
    sheet = Image.new("RGBA", (CELL * 8, CELL * len(DIRS)))
    counts = {}
    for ri, d in enumerate(DIRS):
        clip = CLIP.get((name, d), "swing")
        files = sorted(f for f in names if f.split("/")[2:4] == [clip, d] and f.endswith(".png") and "/animations/" in f)
        rot = Image.open(io.BytesIO(z.read(next(f for f in names if f.endswith(f"rotations/{d}.png"))))).convert("RGBA")
        first = Image.open(io.BytesIO(z.read(files[0]))).convert("RGBA")
        dx, dy = offset(first, rot)
        keep = list(FRAMES.get((name, d), range(1, len(files))))
        for ci, fi in enumerate(keep):
            f = reduce(Image.open(io.BytesIO(z.read(files[fi]))))
            sheet.paste(f, (ci * CELL + PAD - dx, ri * CELL + PAD - dy), f)
        counts[f"swing_{d}"] = len(keep)
        print(name, d, clip, "canvas", first.size, "rotation at", (dx, dy), "frames", len(keep))
    sheet.save(A("public/sprites", f"swing_{name}.png"))
    walk = manifest["spritesheets"][f"char_{name}"]
    manifest["spritesheets"][f"swing_{name}"] = dict(path=f"sprites/swing_{name}.png", frameWidth=CELL, frameHeight=CELL,
                                                     columns=8, frames=counts, feet=walk["feet"] + PAD)
json.dump(manifest, open(A("assets/manifest.json"), "w"), indent=2)
