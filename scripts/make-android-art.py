#!/usr/bin/env python3
"""The pictures of the Android shell that no vector drawable can hold: the app
icon (icon.py) and what the home screen widgets are put together from, their
buttons above all, the same drawings as in gui/ui/crystals.js. Needs playwright
with a Chrome, and Pillow."""
import io
import math
import os
import re
from PIL import Image
import icon
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = f"{ROOT}/android/app/src/main/res"
LACE = re.search(r"<svg[^>]*>(.*)</svg>", open(f"{ROOT}/gui/media/flake-me.svg", encoding="utf-8").read(), re.S).group(1)


def step(x, y, length, angle):
    a = math.radians(angle)
    return x + math.sin(a) * length, y - math.cos(a) * length


def branch(x, y, length, angle, twigs, spread=55, relative=True):
    """An arm with pairs of twigs: [how far along, how long]."""
    line = lambda p, q: f"M{p[0]:.2f} {p[1]:.2f}L{q[0]:.2f} {q[1]:.2f}"
    out = line((x, y), step(x, y, length, angle))
    for along, long in twigs:
        p = step(x, y, length * along if relative else along, angle)
        for side in (-spread, spread):
            out += line(p, step(*p, length * long if relative else long, angle + side))
    return out


def star(x, y, radius, twigs, **more):
    return "".join(branch(x, y, radius, side * 60, twigs, **more) for side in range(6))


def svg(box, body, extra=""):
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}" {extra}>{body}</svg>'


# ---------------- the buttons: 24 units for the symbol ----------------


def wedge(left, right, top, bottom, q=1.6):
    y = (top + bottom) / 2
    return (f"M{left+q} {top}Q{left} {top-.4} {left} {top+q}V{bottom-q}Q{left} {bottom+.4} {left+q} {bottom}Q{left+q+.4} {bottom-.1} {left+q+1} {bottom-.5}L{right-1.2} {y+1.5}"
            f"Q{right} {y+.7} {right} {y}Q{right} {y-.7} {right-1.2} {y-1.5}L{left+q+1} {top+.5}Q{left+q+.4} {top+.1} {left+q} {top}Z")


def icicle(x, wide, top, bottom):
    return f"M{x} {top+wide/2}a{wide/2} {wide/2} 0 0 1 {wide} 0V{bottom-wide*.9}Q{x+wide} {bottom-wide*.2} {x+wide/2} {bottom}Q{x} {bottom-wide*.2} {x} {bottom-wide*.9}Z"


TWIGS = [(.4, .34), (.66, .24)]
MIC = "M12 2.6a3.4 3.4 0 0 1 3.4 3.4v5.4a3.4 3.4 0 0 1-6.8 0V6A3.4 3.4 0 0 1 12 2.6Z"
STAND = "M5.6 11.2a6.4 6.4 0 0 0 12.8 0M12 17.8V21"
SYMBOLS = {  # filled, frost on it, lines beside it
    "play": (wedge(7.2, 20, 4.2, 19.8), branch(7.2, 20.2, 9, 40, TWIGS) + branch(12.6, 18.4, 4.6, 14, TWIGS) + branch(6.8, 13.6, 4.4, 64, TWIGS), ""),
    "pause": (icicle(5.2, 5, 3.4, 20.8) + icicle(13.8, 5, 3.4, 20.8), branch(6.4, 21, 8.4, 8, TWIGS) + branch(9.9, 17.4, 4, -30, TWIGS) + branch(15, 21, 8.4, 8, TWIGS) + branch(18.5, 17.4, 4, -30, TWIGS), ""),
    "next": (wedge(3.6, 15.2, 5, 19, 1.5), branch(3.4, 19.4, 7.8, 42, TWIGS) + branch(8.6, 17.6, 3.8, 16, TWIGS), branch(19, 19.2, 14.4, 0, [(.2, .2), (.62, .2)])),
    "mic": (MIC, "", STAND),
    "mic_off": (MIC, "", STAND + "M4.2 3.4 19.8 20.6"),
}


def ball(name, size, rim, glow):
    """A ball of clear ice with a symbol in it; `size`: of the symbol, of 100."""
    fill, frost, lines = SYMBOLS["next" if name == "prev" else name]
    flip = ' transform="matrix(-1 0 0 1 24 0)"' if name == "prev" else ""
    cut = '<mask id="k" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><rect width="24" height="24" fill="#fff"/><path d="M4.2 3.4 19.8 20.6" stroke="#000" stroke-width="4.6" stroke-linecap="round"/></mask>' if name == "mic_off" else ""
    k = size / 24
    return svg("-9 -9 118 118", f"""<defs><linearGradient id="i" gradientUnits="userSpaceOnUse" x1="7" y1="2" x2="13" y2="22"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#f1f9ff"/><stop offset="1" stop-color="#a6d6ff"/></linearGradient>
<radialGradient id="r"><stop offset=".62" stop-color="#bee2ff" stop-opacity="0"/><stop offset=".82" stop-color="#bae0ff" stop-opacity=".13"/><stop offset="1" stop-color="#d2eeff" stop-opacity=".38"/></radialGradient>
<radialGradient id="t"><stop offset="0" stop-color="#ceeaff" stop-opacity=".5"/><stop offset="1" stop-color="#ceeaff" stop-opacity="0"/></radialGradient>
<linearGradient id="e" x1=".25" y1="0" x2=".75" y2="1"><stop offset="0" stop-color="#fff"/><stop offset=".42" stop-color="#bfe2ff" stop-opacity=".42"/><stop offset="1" stop-color="#f2faff" stop-opacity=".9"/></linearGradient>
<filter id="g" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="0" stdDeviation="4" flood-color="#82cdff" flood-opacity="{glow}"/></filter>
<filter id="s" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy=".6" stdDeviation=".7" flood-color="#06184a" flood-opacity=".5"/></filter>{f'<clipPath id="c"><path d="{fill}"/></clipPath>' if frost else ''}{cut}</defs>
<circle cx="50" cy="50" r="49" fill="url(#r)"/><ellipse cx="50" cy="13" rx="27" ry="10.5" fill="url(#t)"/><ellipse cx="60" cy="91" rx="17" ry="5" fill="url(#t)"/>
<circle cx="50" cy="50" r="{50 - rim / 2}" fill="none" stroke="url(#e)" stroke-width="{rim}" filter="url(#g)"/>
<g transform="translate({50 - size / 2} {50 - size / 2}) scale({k})" filter="url(#s)"><g{flip} fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="{fill}" fill="url(#i)"{' mask="url(#k)"' if cut else ''}/>
{f'<path d="{frost}" clip-path="url(#c)" stroke="#5aa6f2" stroke-opacity=".7" stroke-width=".48"/>' if frost else ''}{f'<path d="{lines}" stroke="url(#i)" stroke-width="1.75"/>' if lines else ''}</g></g>""")


PICTURES = {  # name: (drawing, edge in pixels)
    "ic_launcher_front": (icon.drawing(ground=False), 432),
    "ic_launcher_back": (svg("0 0 1 1", icon.GROUND + '<rect width="1" height="1" fill="url(#b)"/>'), 432),
    "ball_play": (ball("play", 46, 3.4, .5), 232), "ball_pause": (ball("pause", 46, 3.4, .5), 232),
    "ball_prev": (ball("prev", 52, 2.6, 0), 180), "ball_next": (ball("next", 52, 2.6, 0), 180),
    "ball_mic": (ball("mic", 46, 2.6, 0), 180), "ball_mic_off": (ball("mic_off", 46, 2.6, 0), 180),
    "widget_flake": (svg("0 0 260 260", f'<g fill="none" stroke="#d6edff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">{LACE}</g>'), 640),
    "icon": (svg("0 0 1000 1000", '<defs><clipPath id="round"><rect width="1000" height="1000" rx="270"/></clipPath></defs><g clip-path="url(#round)">' + icon.drawing(around=0) + "</g>"), 256),
}


def main():
    os.makedirs(f"{RES}/drawable-nodpi", exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
        for name, (drawing, edge) in PICTURES.items():
            page = browser.new_page(viewport={"width": edge, "height": edge})
            page.set_content(f"<style>body{{margin:0;background:none}}svg{{display:block;width:{edge}px;height:{edge}px}}</style>{drawing}")
            picture = Image.open(io.BytesIO(page.screenshot(omit_background=True)))
            picture.save(f"{ROOT}/gui/media/icon.webp" if name == "icon" else f"{RES}/drawable-nodpi/{name}.webp", quality=95, method=6)
            page.close()
        browser.close()
    # One colour, for the icons that Android tints: the T, and the flake for the status bar.
    small = star(12, 12, 9.6, [(.5, .34)])
    vector = lambda size, box, paths: f'<?xml version="1.0" encoding="utf-8"?>\n<!-- scripts/make-android-art.py -->\n<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="{size}dp" android:height="{size}dp" android:viewportWidth="{box}" android:viewportHeight="{box}">\n{paths}</vector>\n'
    line = lambda d, w: f'    <path android:strokeColor="#FFFFFFFF" android:strokeWidth="{w}" android:strokeLineCap="round" android:strokeLineJoin="round"\n        android:pathData="{d}" />\n'
    full = lambda d: f'    <path android:fillColor="#FFFFFFFF"\n        android:pathData="{d}" />\n'
    files = {
        "ic_launcher_mono": vector(108, 108, icon.one_colour()),
        "ic_stat_snow": vector(24, 24, line(small, 1.9)),
        "ic_ice_play": vector(24, 24, full(SYMBOLS["play"][0])), "ic_ice_pause": vector(24, 24, full(SYMBOLS["pause"][0])),
        "ic_ice_next": vector(24, 24, full(SYMBOLS["next"][0]) + line(SYMBOLS["next"][2], 1.75)),
        "ic_ice_prev": vector(24, 24, '    <group android:scaleX="-1" android:pivotX="12">\n' + full(SYMBOLS["next"][0]) + line(SYMBOLS["next"][2], 1.75) + "    </group>\n"),
        "ic_ice_mic": vector(24, 24, full(MIC) + line(STAND, 1.75)), "ic_ice_mic_off": vector(24, 24, full(MIC) + line(STAND + "M4.2 3.4 19.8 20.6", 1.75)),
    }
    for name, content in files.items():
        with open(f"{RES}/drawable/{name}.xml", "w", encoding="utf-8", newline="\n") as f:
            f.write(content)


if __name__ == "__main__":
    main()
