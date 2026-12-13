"""Pixel-art copies of the official game covers, for the Glitch Alley arcade.

Every game with game.cover (official store art, set by find-covers.js --all)
gets docs/games/pix/<id>.png: shrunk to 96x72 and cut to a small flat palette,
so the arcade can blow it up with image-rendering: pixelated.
Usage: python tools/pixel_covers.py
"""
import glob
import json
import os

from PIL import Image, ImageOps

DOCS = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs")
SIZE = (96, 72)  # shown at about 2x in the arcade grid
COLORS = 40

catalog = json.load(open(os.path.join(DOCS, "games", "catalog.json"), encoding="utf-8"))
out = os.path.join(DOCS, "games", "pix")
os.makedirs(out, exist_ok=True)
for old in glob.glob(os.path.join(out, "*.png")):
    os.remove(old)

done = 0
for game in catalog["games"]:
    if not game.get("cover"):
        continue
    with Image.open(os.path.join(DOCS, game["thumb"])) as im:
        im = ImageOps.fit(im.convert("RGB"), SIZE, Image.LANCZOS)
        im = im.quantize(COLORS, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        im.save(os.path.join(out, game["id"] + ".png"), optimize=True)
        done += 1
print(f"{done} pixel covers written")
