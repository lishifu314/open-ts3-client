"""The icon of TSnow: a T with snow on it, and an ermine that looks over the top. 1000 units of which
all are seen in the icon; Android wants half as much again around it. Used by make-android-art.py."""
T = "M150 296H846V390C846 426 818 454 780 454H618C604 454 598 461 598 474V828C598 868 570 895 530 895H468C428 895 400 868 400 828V474C400 461 394 454 380 454H214C178 454 150 426 150 390Z"
SNOW = "M128 345C132 300 160 262 205 238C270 204 345 206 402 224C452 240 484 249 540 248H772C822 252 862 296 868 345C870 368 858 380 842 378C818 374 800 345 752 346C720 348 705 358 668 352C625 345 590 322 520 322C470 324 440 342 398 343C350 342 330 322 280 322C225 325 205 380 155 380C138 378 126 365 128 345Z"
TAIL = "M588 440H640C642 484 654 520 678 554C708 598 728 636 722 690C716 706 700 712 680 712C660 712 644 704 638 688C628 660 612 640 588 616Z"
TIP = "M636 694C646 658 710 656 723 690C716 732 694 784 668 784C646 782 646 738 636 694Z"
HEAD = "M541 262C534 224 541 180 566 146C590 114 624 103 661 103C698 103 732 114 756 146C781 180 788 224 781 262Z"
EARS = [(566, 148, 37), (756, 148, 37)]
EYES = [(608, 184, 14.5), (714, 184, 14.5)]
NOSE = (661, 216, 19, 13.5)
PAWS = [(546, 252, 39, 26), (780, 256, 39, 26)]
TILT = "rotate(3 661 250)"

GROUND = '<linearGradient id="b" x1=".36" y1=".08" x2=".64" y2=".92"><stop offset="0" stop-color="#3a9cff"/><stop offset=".5" stop-color="#1877fb"/><stop offset="1" stop-color="#0a55ea"/></linearGradient>'


def disc(x, y, rx, ry=None):
    ry = ry or rx
    return f"M{x - rx} {y}a{rx} {ry} 0 1 0 {2 * rx} 0a{rx} {ry} 0 1 0 {-2 * rx} 0Z"


def drawing(ground=True, around=250):
    """`around`: how much there is beside the 1000 units."""
    box = f"{-around} {-around} {1000 + 2 * around} {1000 + 2 * around}"
    inner = lambda i, blur, dx, dy, strength: (f'<filter id="{i}" x="-12%" y="-12%" width="124%" height="124%" color-interpolation-filters="sRGB"><feGaussianBlur in="SourceAlpha" stdDeviation="{blur}"/><feOffset dx="{dx}" dy="{dy}"/><feComposite in2="SourceAlpha" operator="arithmetic" k2="-1" k3="1"/>'
                                               f'<feColorMatrix values="0 0 0 0 .36 0 0 0 0 .53 0 0 0 0 .88 0 0 0 {strength} 0"/><feBlend in2="SourceGraphic" mode="multiply"/><feComposite in2="SourceAlpha" operator="in"/></filter>')
    ears = "".join(f'<path d="{disc(*e)}"/>' for e in EARS)
    dots = "".join(f'<path d="{disc(*e)}"/>' for e in [*EYES, NOSE])
    shine = "".join(f'<path d="{disc(x + 4.5, y - 5, 4.2)}"/>' for x, y, _ in EYES)
    paws = "".join(f'<path d="{disc(*p)}"/>' for p in PAWS)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}"><defs>
{GROUND}
<linearGradient id="w" gradientUnits="userSpaceOnUse" x1="450" y1="100" x2="560" y2="900"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#f1f6ff"/></linearGradient>
{inner("in", 18, -5, -12, .34)}{inner("cap", 17, 0, -21, .52)}{inner("small", 9, -3, -9, .4)}
<filter id="out" x="-15%" y="-15%" width="130%" height="130%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="15" stdDeviation="20" flood-color="#02318f" flood-opacity=".36"/></filter>
<filter id="on" x="-15%" y="-30%" width="130%" height="170%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="9" stdDeviation="9" flood-color="#4f7fd2" flood-opacity=".42"/></filter></defs>
{f'<rect x="{-around}" y="{-around}" width="{1000 + 2 * around}" height="{1000 + 2 * around}" fill="url(#b)"/>' if ground else ''}
<g filter="url(#out)" fill="url(#w)"><g filter="url(#small)"><path d="{TAIL}"/></g><path d="{TIP}" fill="#12151d"/>
<g transform="{TILT}"><g filter="url(#small)">{ears}</g><path d="{HEAD}" filter="url(#in)"/><g fill="#12151d">{dots}</g><g fill="#fff">{shine}</g></g>
<g filter="url(#on)"><path d="{T}" filter="url(#in)"/></g><g filter="url(#on)"><path d="{SNOW}" filter="url(#cap)"/></g><g filter="url(#on)"><g filter="url(#small)">{paws}</g></g></g></svg>"""


def one_colour():
    """For Android's tinted icons, in its 108 units: the white parts in one, with the eyes, the snow's edge and the tail's tip cut out."""
    path = lambda d, more="": f'        <path android:fillColor="#FFFFFFFF"{more}\n            android:pathData="{d}" />\n'
    k = 72 / 1000
    face = HEAD + "".join(disc(*e) for e in [*EYES, NOSE])
    return (f'    <group android:scaleX="{k}" android:scaleY="{k}" android:translateX="18" android:translateY="18">\n'
            + path("".join(disc(*e) for e in EARS)) + path(face, ' android:fillType="evenOdd"') + path("".join(disc(*p) for p in PAWS)) + path(SNOW) + path("M168 392C176 428 194 454 232 454H380C394 454 400 461 400 474V828C400 868 428 895 468 895H530C570 895 598 868 598 828V474C598 461 604 454 618 454H764C802 454 822 428 830 392C800 398 786 372 752 374C720 376 705 386 668 380C625 373 590 350 520 350C470 352 440 370 398 371C350 370 330 350 280 350C225 353 205 400 168 392Z") + path(TAIL.replace("C716 706 700 712 680 712C660 712 644 704 638 688", "C708 650 650 650 638 688")) + path(TIP, ' android:fillAlpha="0.55"')
            + "    </group>\n")
