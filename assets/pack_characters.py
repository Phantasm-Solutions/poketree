import io, json, os, subprocess, sys, zipfile
from PIL import Image

# Batch 2.5: downloads the six PixelLab characters, colour-reduces every frame onto the palette and
# packs one sprite sheet per character (rows: idle S/E/N/W, then walk S/E/N/W) into public/sprites/.
# Adds them to assets/manifest.json under "spritesheets".
# Usage: python assets/pack_characters.py <repo root>
root = sys.argv[1]
A = lambda *p: os.path.join(root, *p)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pack_characters_lib import CHARS, reduce  # noqa: E402

DIRS = ["south", "east", "north", "west"]
ANIMS = ["idle", "walk"]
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
m.setdefault("spritesheets", {}).update(sheets)  # keeps the swing sheets (pack_swings.py)
json.dump(m, open(A("assets/manifest.json"), "w"), indent=2)
