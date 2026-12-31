#!/usr/bin/env python3
"""The drawn stickers as still pictures, for Android's notifications: it shows no SVG there.
Run after make-stickers.mjs. Needs playwright with a Chrome, and Pillow."""
import glob, io, os, sys
from PIL import Image
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = f"{ROOT}/android/app/src/main/res/drawable-nodpi"
SIZE = 288
os.makedirs(OUT, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=sys.argv[1] if len(sys.argv) > 1 else None)
    page = browser.new_page(viewport={"width": SIZE, "height": SIZE})
    for file in sorted(glob.glob(f"{ROOT}/gui/stickers/*.svg")):
        name = os.path.splitext(os.path.basename(file))[0]
        page.set_content(f'<style>*{{margin:0}}svg{{display:block;width:{SIZE}px;height:{SIZE}px}}</style>' + open(file, encoding="utf-8").read())
        picture = Image.open(io.BytesIO(page.screenshot(omit_background=True))).convert("RGBA")
        picture.save(f"{OUT}/sticker_{name}.webp", quality=88, method=6)
