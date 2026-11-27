import io, json, os, subprocess, sys, zipfile
from PIL import Image

# Batch 2.5: downloads the six PixelLab characters, colour-reduces every frame onto the palette and
# packs one sprite sheet per character (rows: idle S/E/N/W, then walk S/E/N/W) into public/sprites/.
# Adds them to assets/manifest.json under "spritesheets".
# Usage: python assets/pack_characters.py <repo root>
root = sys.argv[1]
A = lambda *p: os.path.join(root, *p)
CHARS = {  # game id -> PixelLab character id (docs/phase-2.md)
    "tennis_boy": "9026418d-409b-41fa-9cbf-de875b4169b5",
    "ponytail_girl": "a70af0d0-a816-452b-afab-d0a62bcc4e44",
    "football_teen": "b615bf5d-3ec2-467d-b271-630d7429e2e9",
    "runner": "340c6c9e-5eeb-4f17-80c3-4e9958c87f50",
    "club_dad": "2c280003-e7b1-4aaf-9a85-8320d0095028",
    "hijabi_girl": "d2abf6ee-eb4a-445a-b9c2-99a18b99b3e5",  # v2: orange outfit (no purple on the palette)
}
DIRS = ["south", "east", "north", "west"]
ANIMS = ["idle", "walk"]
pal = [tuple(int(h[i:i + 2], 16) for i in (0, 2, 4)) for h in open(A("assets/palette.hex")).read().split() if len(h) == 6]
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


sheets = {}
for name, pid in CHARS.items():
    os.makedirs(A("assets/raw/characters"), exist_ok=True)
    # curl, not urllib: some bundled Pythons ship without CA certificates
    data = subprocess.run(["curl", "-sfL", "--retry", "3", f"https://api.pixellab.ai/mcp/characters/{pid}/download"],
                          capture_output=True, check=True).stdout
    open(A("assets/raw/characters", name + ".zip"), "wb").write(data)  # the raw export, kept whole (paths get too long to unpack on Windows)
    z = zipfile.ZipFile(io.BytesIO(data))
    # files look like <state>/animations/<clip>/<direction>/frame_000.png; match our clips by name
    files = [f for f in z.namelist() if "/animations/" in f and f.endswith(".png")]
    clips = {f.split("/")[2] for f in files}
    found = {a: next(c for c in clips if a in c or (a == "idle" and "breathing" in c) or (a == "walk" and "walking" in c)) for a in ANIMS}
    rows = []
    for a in ANIMS:
        for d in DIRS:
            frames = sorted(f for f in files if f.split("/")[2] == found[a] and f.split("/")[3] == d)
            rows.append([reduce(Image.open(io.BytesIO(z.read(f)))) for f in frames])
    cw = max(f.width for r in rows for f in r)
    ch = max(f.height for r in rows for f in r)
    cols = max(len(r) for r in rows)
    sheet = Image.new("RGBA", (cw * cols, ch * len(rows)))
    for ri, r in enumerate(rows):
        for ci, f in enumerate(r):
            sheet.paste(f, (ci * cw + (cw - f.width) // 2, ri * ch + (ch - f.height) // 2))
    # feet: lowest opaque row across all frames, so the sprite stands on its map position
    feet = max(sheet.crop((0, ri * ch, sheet.width, (ri + 1) * ch)).getbbox()[3] for ri in range(len(rows)))
    sheet.save(A("public/sprites", f"char_{name}.png"))
    sheets[f"char_{name}"] = dict(path=f"sprites/char_{name}.png", frameWidth=cw, frameHeight=ch, columns=cols,
                                  frames={f"{a}_{d}": len(rows[ai * 4 + di]) for ai, a in enumerate(ANIMS) for di, d in enumerate(DIRS)},
                                  feet=feet)
    print(name, sheet.size, "cell", (cw, ch), "feet", feet, {k: len(v) for k, v in zip([f"{a}_{d}" for a in ANIMS for d in DIRS], rows)})

m = json.load(open(A("assets/manifest.json")))
m["spritesheets"] = sheets
json.dump(m, open(A("assets/manifest.json"), "w"), indent=2)
