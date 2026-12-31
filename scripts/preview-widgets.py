#!/usr/bin/env python3
"""Draws the home screen widgets without a phone: the layouts of res/layout as a
web page, with the backgrounds of WidgetArt.java done again. Writes the pictures
that Android shows when somebody picks a widget, and with `--sheet out.png` one
picture with all states, for looking at them. Needs playwright, numpy, Pillow."""
import base64
import io
import os
import sys
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

RES = f"{os.path.dirname(os.path.dirname(os.path.abspath(__file__)))}/android/app/src/main/res"
A = "{http://schemas.android.com/apk/res/android}"
STYLES = {s.get("name"): {i.get("name").replace("android:", A): i.text for i in s} for s in ET.parse(f"{RES}/values/themes.xml").getroot().iter("style")}


def uri(image):
    out = io.BytesIO()
    image.save(out, "PNG")
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode()


def drawable(name):
    return Image.open(f"{RES}/drawable-nodpi/{name}.webp").convert("RGBA")


def rgba(argb):
    return np.array([argb >> 16 & 255, argb >> 8 & 255, argb & 255, argb >> 24 & 255], float) / 255


def over(base, colour, alpha):
    return base * (1 - alpha[..., None]) + colour[:3] * alpha[..., None]


def back(w, h, cover, whole, k=3):
    W, H = w * k, h * k
    y, x = np.mgrid[0:H, 0:W].astype(float)
    if cover is not None:
        n = 48
        small = np.asarray(cover.convert("RGB").resize((n, n), Image.BILINEAR)).astype(float) / 255
        for _ in range(6):
            small = np.stack([np.pad(small, ((0, 0), (5, 5), (0, 0)), mode="edge")[:, i:i + n] for i in range(11)]).mean(0).transpose(1, 0, 2)
        fill = lambda im: np.asarray((lambda s: im.resize((round(im.width * s), round(im.height * s)), Image.BICUBIC).crop((round((im.width * s - W) / 2), round((im.height * s - H) / 2), round((im.width * s - W) / 2) + W, round((im.height * s - H) / 2) + H)))(max(W / im.width, H / im.height))).astype(float) / 255
        out = fill(Image.fromarray((small * 255).astype("uint8")))
        grey = (out @ np.array([.213, .715, .072]))[..., None]
        out = np.clip(grey + (out - grey) * 1.35, 0, 1)
        if whole:
            m = np.clip(1 - (y - H * .42) / (H * .36), 0, 1)[..., None]
            out = fill(cover.convert("RGB")) * m + out * (1 - m)
            stops, alphas = [0, .34, .62, 1], [0x59, 0x14, 0x73, 0xb8]
        else:
            stops, alphas = [0, 1], [0x66, 0xa8]
        out = over(out, rgba(0xff050a18), np.interp(y / H, stops, alphas) / 255)
    else:
        t = np.clip((x * W * .4 + y * H) / ((W * .4) ** 2 + H ** 2), 0, 1)[..., None]
        out = rgba(0xff16305f)[:3] * (1 - t) + rgba(0xff070f22)[:3] * t
        out = over(out, rgba(0xff5f9cff), np.clip(1 - np.hypot(x - W * .12, y) / max(W * .6, H), 0, 1) * .5)
    picture = Image.fromarray((np.clip(out, 0, 1) * 255).astype("uint8")).convert("RGBA")
    if cover is None or not whole:
        size = h * 1.15 if whole else max(h * 1.35, 190)
        cx, cy = (w * .68, h * .30) if whole else (w - size * .34, h * .36)
        flake = drawable("widget_flake").resize((round(size * k),) * 2, Image.LANCZOS)
        flake.putalpha(flake.getchannel("A").point(lambda a: a * (72 if cover is None else 50) // 255))
        layer = Image.new("RGBA", picture.size)
        layer.paste(flake, (round((cx - size / 2) * k), round((cy - size / 2) * k)))
        picture.alpha_composite(layer)
    mask = Image.new("L", (W * 2, H * 2))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, W * 2 - 1, H * 2 - 1), 24 * k * 2, fill=255)
    rim = Image.new("L", mask.size)
    ImageDraw.Draw(rim).rounded_rectangle((0, 0, W * 2 - 1, H * 2 - 1), 24 * k * 2, outline=255, width=k * 2)
    light = Image.new("RGBA", picture.size, (255, 255, 255, 0))
    light.putalpha(Image.fromarray((np.asarray(rim.resize((W, H), Image.LANCZOS)) * np.interp(y / H, [0, 1], [.32, .09])).astype("uint8")))
    picture.alpha_composite(light)
    picture.putalpha(mask.resize((W, H), Image.LANCZOS))
    return picture


FONT = os.environ.get("FONT", "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc")
TINTS = [(0x5fb2ff, 0x2a63cf), (0x44c3c5, 0x1a7a93), (0x8d98ff, 0x4a4fd0), (0xbb97ff, 0x7747ce), (0xffb65a, 0xd9702c), (0xff929b, 0xc94257), (0x63d3a0, 0x228a66)]


def faces(names, more, size=96):
    step, count = size * .72, len(names) + (1 if more else 0)
    out = Image.new("RGBA", (round(size + step * (count - 1)), size))
    for i in range(count):
        a, b = TINTS[(i * 3 + 1) % 7]
        t = np.linspace(0, 1, size)[:, None, None]
        c = lambda v: np.array([v >> 16 & 255, v >> 8 & 255, v & 255], float)
        disc = Image.fromarray(np.broadcast_to(c(a) * (1 - t) + c(b) * t, (size, size, 3)).astype("uint8")).convert("RGBA")
        if i == len(names):
            disc = Image.new("RGBA", (size, size), (207, 226, 255, 64))
        ImageDraw.Draw(disc).text((size / 2, size / 2), names[i][0] if i < len(names) else f"+{more}", font=ImageFont.truetype(FONT, round(size * (.44 if i < len(names) else .34))), fill="white", anchor="mm")
        big = Image.new("L", (size * 4, size * 4))
        ImageDraw.Draw(big).ellipse((0, 0, size * 4 - 1, size * 4 - 1), fill=255)
        alpha = np.asarray(big.resize((size, size), Image.LANCZOS)).astype(float) / 255 * np.asarray(disc.getchannel("A"))
        disc.putalpha(Image.fromarray(alpha.astype("uint8")))
        px = np.asarray(out).copy()
        yy, xx = np.mgrid[0:size, 0:out.width]
        if i:
            px[np.hypot(xx - step * i - size / 2, yy - size / 2) < size * .555] = 0
        out = Image.fromarray(px)
        out.alpha_composite(disc, (round(step * i), 0))
    return out


def rounded(picture, size=240):
    picture = picture.convert("RGBA").resize((size, size), Image.LANCZOS)
    mask = Image.new("L", (size * 4, size * 4))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), size * .17 * 4, fill=255)
    picture.putalpha(mask.resize((size, size), Image.LANCZOS))
    return picture


def html(node, content, parent="frame"):
    at = {**STYLES.get((node.get("style") or "").replace("@style/", ""), {}), **node.attrib}
    get = lambda name, other=None: at.get(A + name, other)
    dp = lambda v: v.replace("dp", "px").replace("sp", "px")
    name = (get("id") or "").replace("@+id/", "")
    if content.get(name, "") is None:
        return ""
    css = ["box-sizing:border-box", "min-width:0", "min-height:0"]
    width, height = get("layout_width"), get("layout_height")
    if get("layout_weight"):
        css.append("flex:1 1 0")
    for edge, value in (("width", width), ("height", height)):
        if value == "match_parent":
            css.append("align-self:stretch" if parent == ("column" if edge == "width" else "row") else f"{edge}:100%")
        elif value.endswith("dp") and value != "0dp":
            css.append(f"{edge}:{dp(value)};flex:none")
    for a, c in (("layout_margin", "margin"), ("layout_marginTop", "margin-top"), ("layout_marginStart", "margin-left"), ("layout_marginEnd", "margin-right"), ("layout_marginBottom", "margin-bottom"), ("padding", "padding"), ("paddingStart", "padding-left"), ("paddingTop", "padding-top"), ("paddingEnd", "padding-right"), ("paddingBottom", "padding-bottom"), ("maxWidth", "max-width")):
        if get(a):
            css.append(f"{c}:{dp(get(a))}")
    if parent == "frame":
        spot = get("layout_gravity", "")
        css.append("position:absolute;left:0;" + ("bottom:0" if "bottom" in spot else "top:0"))
    if node.tag == "TextView":
        css.append(f"font-size:{dp(get('textSize'))};color:#{get('textColor')[3:]}{get('textColor')[1:3]};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.17;font-weight:{500 if 'medium' in get('fontFamily', '') else 400}")
        return f'<div style="{";".join(css)}">{content.get(name, "")}</div>'
    if node.tag == "ImageView":
        picture = content.get(name) or (uri(drawable(get("src").split("/")[1])) if get("src") else "")
        fit = {"fitXY": "fill", "fitStart": "contain;object-position:0 50%"}.get(get("scaleType"), "contain")
        return f'<img src="{picture}" style="{";".join(css)};object-fit:{fit}">'
    kind = "frame" if node.tag == "FrameLayout" else "column" if get("orientation") == "vertical" else "row"
    css.append("position:relative" if kind == "frame" else f"display:flex;flex-direction:{kind};align-items:{'center' if kind == 'row' and 'center_vertical' in get('gravity', '') else 'stretch' if kind == 'column' else 'flex-start'}")
    return f'<div style="{";".join(css)}">{"".join(html(child, content, kind) for child in node)}</div>'


def widget(kind, w, h, song=None, awake=True, muted=True):
    """As Widgets.java fills them."""
    small, cover = kind == "small", song and song[2]
    ball = lambda n: uri(drawable(f"ball_{n}"))
    people = ["李", "夜航", "北窗", "糖"]
    c = {"widget_back": uri(back(w, h, cover or (drawable("ermine_cover") if small and not awake else None), small)), "widget_cover": uri(rounded(cover or drawable("ermine_cover"))),
         "widget_title": song[0] if song else "大厅" if awake else "TSnow",
         "widget_under": (song[1] if kind != "strip" else "大厅，6 人在") if song else "我们的服务器" if awake else "点一下，回到上次的频道",
         "widget_play": ball("pause") if song else None, "widget_prev": ball("prev"), "widget_next": ball("next") if song else None, "widget_buttons": "" if song else None,
         "widget_mic": ball("mic_off" if muted else "mic") if awake else None, "widget_people": "" if awake else None,
         "widget_room": "大厅" if song else "现在没在放歌", "widget_count": "6 人在" + ("，麦克风关着" if muted else ""), "widget_faces": uri(faces(people[:3 if small else 4], 3 if small else 2)) if awake else None}
    if kind == "wide" and song and h < 152:
        c["widget_under"] = None
    return f'<div style="position:relative;width:{w}px;height:{h}px">{html(ET.parse(f"{RES}/layout/widget_{kind}.xml").getroot(), c)}</div>'


def cover_picture(size=480):
    """A cover of our own: a night over hills."""
    y, x = np.mgrid[0:size, 0:size] / size
    top, mid, low = np.array([24, 22, 74]), np.array([125, 60, 140]), np.array([246, 140, 128])
    t = y[..., None] / .72
    sky = np.where(t < .55, top + (mid - top) * t / .55, mid + (low - mid) * np.clip((t - .55) / .45, 0, 1))
    moon = np.clip((.075 - np.hypot(x - .72, y - .24)) * size / 2, 0, 1)[..., None]
    sky = sky * (1 - moon) + np.array([255, 246, 226]) * moon
    for base, wave, colour in ((.62, 9, (70, 38, 104)), (.72, 6, (38, 22, 70)), (.83, 11, (17, 12, 40))):
        m = np.clip((y - base - .045 * np.sin(x * wave) - .02 * np.sin(x * wave * 2.7 + 1)) * size / 2, 0, 1)[..., None]
        sky = sky * (1 - m) + np.array(colour) * m
    return Image.fromarray(sky.astype("uint8"))


def main():
    song = ("雪落下的声音", "北窗、远山", cover_picture())
    sizes = {"wide": (328, 164), "strip": (328, 72), "small": (156, 156)}
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=os.environ.get("CHROME") or None)
        page = browser.new_page(viewport={"width": 1100, "height": 1000}, device_scale_factor=2)
        style = '<style>body{margin:0;background:none;font-family:Roboto,"Noto Sans CJK SC",sans-serif}img{display:block}</style>'
        for kind, (w, h) in sizes.items():
            page.set_content(style + f'<div id="w" style="width:max-content">{widget(kind, w, h, song)}</div>')
            Image.open(io.BytesIO(page.locator("#w").screenshot(omit_background=True))).save(f"{RES}/drawable-nodpi/widget_{kind}_preview.webp", quality=90, method=6)
        if "--sheet" in sys.argv:
            column = lambda *cells: f'<div style="display:flex;flex-direction:column;gap:22px;filter:drop-shadow(0 8px 18px rgba(0,10,40,.4))">{"".join(cells)}</div>'
            row = lambda *cells: f'<div style="display:flex;gap:16px">{"".join(cells)}</div>'
            states = [{"song": song}, {"muted": False}, {"awake": False}]
            page.set_content(style + '<div id="w" style="display:flex;gap:26px;padding:28px;width:max-content;background:linear-gradient(170deg,#33517f,#7fa1c9 60%,#c9d8e8)">'
                             + "".join(column(widget("wide", *sizes["wide"], **s), widget("strip", *sizes["strip"], **s), row(widget("small", *sizes["small"], **s), widget("small", 156, 120, **s)), widget("wide", 300, 128, **s)) for s in states) + "</div>")
            page.locator("#w").screenshot(path=sys.argv[sys.argv.index("--sheet") + 1])
        browser.close()


if __name__ == "__main__":
    main()
