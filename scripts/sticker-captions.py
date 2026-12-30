# Outlines of the characters on the stickers, from ZCOOL KuaiLe (SIL OFL 1.1,
# zcool-kuaile-LICENSE.txt). Only needed for characters that are not there yet:
#   npm pack @fontsource/zcool-kuaile, unpack it, pip install fonttools brotli
#   python3 scripts/sticker-captions.py package/files 收到 谢谢 … > scripts/sticker-captions.json
import glob, json, sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen

TEXTS = sys.argv[2:]
need = {c for t in TEXTS for c in t if c != " "}
glyphs = {}
for path in sorted(glob.glob(f"{sys.argv[1]}/*.woff2")):
    font = TTFont(path)
    cmap = font.getBestCmap()
    here = [c for c in need if ord(c) in cmap and c not in glyphs]
    if not here: continue
    shapes = font.getGlyphSet()
    em = font["head"].unitsPerEm
    for c in here:
        g = shapes[cmap[ord(c)]]
        pen = SVGPathPen(shapes, ntos=lambda v: format(round(v, 1), "g"))
        k = 100 / em
        g.draw(TransformPen(pen, (k, 0, 0, -k, 0, 0)))
        glyphs[c] = {"w": round(g.width * k, 1), "d": pen.getCommands()}
print("missing:", sorted(need - set(glyphs)), file=sys.stderr)
json.dump(glyphs, sys.stdout, ensure_ascii=False, separators=(",", ":"))
