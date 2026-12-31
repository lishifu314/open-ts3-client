"""Sheets of ice for the interface, worked out by rule and not drawn: a surface with broken edges, splits and
shells struck out of it, looked at in a dark room with a few lights. Two things are kept: where light arrives
(white) and where it is missing (dark blue), both see-through, so that a sheet takes any colour laid under it."""
import math
from pathlib import Path
import numpy as np
from scipy import ndimage as nd
from PIL import Image, ImageDraw
SS = 2
def noise(h, w, cell, rng, octaves=4):
    out = np.zeros((h, w), np.float32); a, total = 1.0, 0.0
    for _ in range(octaves):
        c = max(1.5, cell); g = rng.random((int(h / c) + 4, int(w / c) + 4)).astype(np.float32)
        yy, xx = np.mgrid[0:h, 0:w].astype(np.float32); out += a * nd.map_coordinates(g, [yy / c + 1, xx / c + 1], order=2 if c > 4 else 1, mode='nearest'); total += a; a *= .5; cell /= 2.03
    return out / total
def outline(w, h, r, rng, step, jag):
    P = []
    def side(a, b):
        L = math.dist(a, b); x = rng.uniform(6, step[1] * .7)
        while x < L - 7: f = x / L; P.append((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)); x += rng.uniform(*step)
    def corner(cx, cy, a0):
        n = max(2, round(r / 7)) if 2 * r < min(w, h) - 6 else max(4, round(r / 4.6))
        for i in range(n + 1): a = math.radians(a0 + 90 * (i + rng.uniform(-.2, .2) * (0 < i < n)) / n); P.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    side((r, 0), (w - r, 0)); corner(w - r, r, -90); side((w, r), (w, h - r)); corner(w - r, h - r, 0); side((w - r, h), (r, h)); corner(r, h - r, 90); side((0, h - r), (0, r)); corner(r, r, 180)
    c = (w / 2, h / 2); return [(x + (c[0] - x) / math.dist((x, y), c) * (j := rng.uniform(0, jag)), y + (c[1] - y) / math.dist((x, y), c) * j) for x, y in P]
def box(x, y, cx, cy, sx, sy, soft=.25, turn=0.):
    c, s = math.cos(turn), math.sin(turn); u = ((x - cx) * c + (y - cy) * s) / sx; v = (-(x - cx) * s + (y - cy) * c) / sy; d = np.maximum(np.abs(u), np.abs(v)); return np.clip((1 + soft - d) / soft, 0, 1) ** 1.5
def room(x, y):
    """The lights, by the direction a ray leaves in: a long window above to the left, a lamp to the right, snow light from below."""
    return 1.15 * box(x, y, -.30, -.62, .50, .16, .35, -.12) + .55 * box(x, y, .62, -.30, .10, .34, .5, .2) + .40 * box(x, y, .10, .80, .70, .16, .6) + .16 * np.clip(-y * .8 - x * .3 + .1, 0, 1)
def sheet(w, h, r=22, seed=1, k=2, thick=7., bevel=4.2, step=(22, 84), jag=1.1, splits=5, tilt=.055, shells=1., bubbles=8, frost=1., calm=0., rows=(), glint=1., clear=1., wet=1., corners=()):
    rng = np.random.default_rng(seed); W, H = round(w * k), round(h * k); w2, h2 = W * SS, H * SS; s = k * SS
    yy, xx = np.mgrid[0:h2, 0:w2].astype(np.float32); X, Y = (xx + .5) / s, (yy + .5) / s
    pts = outline(w - 1, h - 1, r, rng, step, jag); pts = [(x + .5, y + .5) for x, y in pts]; n = len(pts)
    M = Image.new('L', (w2, h2)); ImageDraw.Draw(M).polygon([(x * s, y * s) for x, y in pts], fill=255); m = np.asarray(M) > 127
    # every straight piece of the edge is struck at its own angle
    D = np.full((h2, w2), 1e9, np.float32); lab = np.zeros((h2, w2), np.int32)
    for i in range(n):
        (ax, ay), (bx, by) = pts[i], pts[(i + 1) % n]; dx, dy = bx - ax, by - ay; L2 = dx * dx + dy * dy
        pad = 26; x0, x1, y0, y1 = [int(max(0, v * s)) for v in (min(ax, bx) - pad, max(ax, bx) + pad, min(ay, by) - pad, max(ay, by) + pad)]
        qx, qy = X[y0:y1, x0:x1], Y[y0:y1, x0:x1]; t = np.clip(((qx - ax) * dx + (qy - ay) * dy) / L2, 0, 1); d = np.hypot(qx - ax - t * dx, qy - ay - t * dy); c = d < D[y0:y1, x0:x1]; D[y0:y1, x0:x1][c] = d[c]; lab[y0:y1, x0:x1][c] = i
    big, mid, fine = noise(h2, w2, 80 * s, rng, 3), noise(h2, w2, 17 * s, rng, 4), noise(h2, w2, 3.4 * s, rng, 3)
    disc = 2 * r > min(w, h) - 6; spread = .45 if disc else 1.; melt = lambda v: nd.gaussian_filter(v[lab].astype(np.float32), (2.4 if disc else 1.5) * s)
    wide = melt(bevel * (1 + spread * rng.uniform(-.55, .55, n))) * (.62 + .85 * mid); steep = melt(1 + spread * rng.uniform(-.35, .3, n))
    z = -np.clip(1 - D / wide, 0, 1) ** 1.35 * wide * steep * .92                    # chiselled edge
    z += (big - .5) * 2.6 * (1 - calm) + (mid - .5) * .42 * (1 - .6 * calm) + (fine - .5) * .03
    line = np.zeros((h2, w2), np.float32); plane = np.zeros((h2, w2), np.float32)
    # shells struck out of the rim, with the ripples that a blow leaves
    per = np.array([math.dist(pts[i], pts[(i + 1) % n]) for i in range(n)])
    for _ in range(rng.poisson(shells * per.sum() / 26)):
        i = rng.choice(n, p=per / per.sum()); f = rng.random(); (ax, ay), (bx, by) = pts[i], pts[(i + 1) % n]; nx, ny = (by - ay) / per[i], -(bx - ax) / per[i]
        R = rng.uniform(2.6, 7) * (2.1 if rng.random() < .13 else 1); o = R * rng.uniform(.30, .72); px, py = ax + (bx - ax) * f + nx * o, ay + (by - ay) * f + ny * o; st = rng.uniform(.8, 1.7); a = math.atan2(by - ay, bx - ax)
        u, v = (X - px) * math.cos(a) + (Y - py) * math.sin(a), -(X - px) * math.sin(a) + (Y - py) * math.cos(a); d = np.hypot(u / st, v) * (1 + .12 * (mid - .5)) / R
        z -= np.where(d < 1, (1 - d * d) * R * .30 + .05 * np.sin(d * 13) * (1 - d), 0)
    # splits right through: each part lies a hair differently from its neighbour
    side = np.zeros((h2, w2), np.float32)
    def split(q, lean, bright, reach):
        nonlocal z
        C = Image.new('L', (w2, h2)); ImageDraw.Draw(C).line([(x * s, y * s) for x, y in q], fill=255, width=2); d, (jy, jx) = nd.distance_transform_edt(np.asarray(C) < 128, return_indices=True); d = d.astype(np.float32) / s
        a = math.atan2(q[-1][1] - q[0][1], q[-1][0] - q[0][0]); up = (-(xx - jx) * math.sin(a) + (yy - jy) * math.cos(a)) * (1 if lean > 0 else -1) > 0
        f = np.clip(noise(h2, w2, 38 * s, rng, 2) * 2.6 - .62, .0, 1); line[:] = np.maximum(line, np.exp(-(d / .30) ** 2) * bright * (.25 + .75 * f))
        re = reach * (.55 + .9 * noise(h2, w2, 22 * s, rng, 2)); g = up * np.clip(1 - d / re, 0, 1); streaks = .55 + .9 * nd.gaussian_filter1d(rng.random((h2, w2)).astype(np.float32), 5 * s, axis=0 if abs(math.cos(a)) > .7 else 1) * 1.
        plane[:] += g ** 1.7 * .30 * bright * f * (.5 + 1. * fine) * streaks
        z += np.where(up, d, -d * .4) * abs(lean) * np.exp(-d / (reach * 2.6))
    def path(p, a, L):
        x, y = p; q = [(x, y)]; t = 0
        while t < L: g = rng.uniform(9, 44); a += rng.normal(0, .13); x += g * math.cos(a); y += g * math.sin(a); q.append((x, y)); t += g
        return q
    for yv in rows:
        q = [(-2, yv + rng.uniform(-1.6, 1.6))]; x = 0
        while x < w: x += rng.uniform(16, 66); q.append((min(x, w + 2), yv + rng.uniform(-1.7, 1.7)))
        split(q, tilt * rng.uniform(.5, 1.), .95, rng.uniform(9, 15))
    for corner, along, down in corners:     # a corner that is cracked off, and still in its place
        fx, fy = corner in (1, 2), corner in (2, 3); q = []; n_ = 5; bend = rng.uniform(-.10, .10)
        for i in range(n_ + 1):
            f = i / n_; x, y = along * (1 - f) + (0 if i in (0, n_) else rng.uniform(-1.5, 1.5)), down * f + math.sin(math.pi * f) * bend * down; q.append((w - x if fx else x, h - y if fy else y))
        split(q, tilt * rng.choice([-1, 1]), .75 * clear, rng.uniform(9, 15))
    for i in range(splits):
        t = rng.uniform(0, 2 * (w + h)); p = (t, 0) if t < w else (w, t - w) if t < w + h else (t - w - h, h) if t < 2 * w + h else (0, t - 2 * w - h); a = math.atan2(h / 2 - p[1] + rng.uniform(-.3, .3) * h, w / 2 - p[0] + rng.uniform(-.35, .35) * w)
        split(path(p, a, rng.uniform(.25, .75) * min(max(w, h), min(w, h) * 2.2)), rng.choice([-1, 1]) * tilt * rng.uniform(.5, 1.2), rng.uniform(.35, .8) * clear, rng.uniform(8, 24))
    z = nd.gaussian_filter(z, .55 * SS); gy, gx = np.gradient(z * s); nz = 1 / np.sqrt(gx * gx + gy * gy + 1); nx, ny = -gx * nz, -gy * nz
    # what the face mirrors, and what comes through it from behind, bent
    mir = room(2 * nx * nz, 2 * ny * nz); fr = .055 + .945 * (1 - np.clip(2 * nz * nz - 1, 0, 1)) ** 3.2; through = room(-nx * 1.25 + (big - .5) * .10, -ny * 1.25) - room(np.float32(0), np.float32(0))
    L = .026 + mir * (fr * .85 + .10) + np.clip(through, 0, 2) * .52 * (1 - nz) ** .55
    K = np.clip(1 - nz, 0, 1) ** .8 * np.clip(.55 - mir - through * .8, 0, 1) * .62
    L += line * .80 + plane
    # the window again, lying across the face where the ice is wet and nearly flat
    t = X * .50 + Y * .87 + (big - .5) * 46 + (mid - .5) * 9; sheen = lambda at, wide_, soft: np.clip((wide_ - np.abs(t - at)) / soft + .5, 0, 1); q = w * .50 + h * .87
    L += wet * (.050 * sheen(q * .30, q * .11, 16) + .030 * sheen(q * .47, q * .025, 7))
    # the far face, a little aside: this is what makes it thick
    of = (thick * .16, thick * .34); sh = lambda a, c: nd.shift(a, (-of[1] * s, -of[0] * s), order=1, cval=c); far = sh(D * m, 0); L += np.exp(-((far - .55) / .34) ** 2) * sh(m.astype(np.float32), 0) * (.10 + .26 * mid) * (D > 1.2) * np.clip(noise(h2, w2, 30 * s, rng, 2) * 2 - .5, 0, 1)
    # a bright, uneven line where the ice ends
    e = np.exp(-((D - .42) / .40) ** 2); turn = np.array([math.atan2(pts[(i + 1) % n][1] - pts[i][1], pts[(i + 1) % n][0] - pts[i][0]) for i in range(n)]); g = (-np.cos(turn) * -.86 + np.sin(turn) * -.40)[lab]
    L += e * (.20 + .62 * np.clip(g, 0, 1) + .22 * np.clip(-g, 0, 1)) * np.clip(mid * 2.2 - .42, .25, 1.1)
    # frost has crept in from the rim: needles, not clouds
    nee = np.zeros((h2, w2), np.float32); im = Image.new('L', (w2, h2)); d = ImageDraw.Draw(im)
    for _ in range(int(frost * per.sum() * 1.5)):
        i = rng.choice(n, p=per / per.sum()); f = rng.random(); (ax, ay), (bx, by) = pts[i], pts[(i + 1) % n]; x, y = ax + (bx - ax) * f, ay + (by - ay) * f; cl = noise_at(mid, x * s, y * s)
        if cl < .47: continue
        a = math.atan2(-(bx - ax), (by - ay)) + math.pi + rng.normal(0, .55); L0 = rng.gamma(2.0, 3.1) * (cl - .42) * 9; d.line([(x * s, y * s), ((x + L0 * math.cos(a)) * s, (y + L0 * math.sin(a)) * s)], fill=int(rng.uniform(40, 150)), width=1)
    nee = nd.gaussian_filter(np.asarray(im).astype(np.float32) / 255, .7); L += nee * .55 * frost * np.exp(-D / 15)
    L += np.exp(-D / 7) * np.clip(mid - .40, 0, 1) * .55 * frost
    for _ in range(bubbles):
        bx, by, R = rng.uniform(7, w - 7), rng.uniform(6, h - 6), .35 + 1.5 * rng.random() ** 4; d = np.hypot(X - bx, (Y - by) * .94); L += np.exp(-((d - R) / .17) ** 2) * (.14 + .42 * np.clip((-(X - bx) - (Y - by)) / (R * 1.4 + .3), -.3, 1)) + np.exp(-(np.hypot(X - bx - R * .3, Y - by - R * .35) / (R * .35)) ** 2) * .22
    for i in rng.permutation(n)[:int(glint * n * .16)]:
        gx0, gy0 = pts[i]; q = rng.uniform(.5, 1.); L += np.exp(-(np.hypot(X - gx0, Y - gy0) / (.75 * q)) ** 2) * .9 * q
    L = np.clip(L * m, 0, 1); L = L / (1 + .12 * L); K = np.clip(K * m, 0, .55); A = L + K * (1 - L)
    down = lambda a: np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).resize((W, H), Image.LANCZOS)).astype(np.float32) / 255
    A, P, S = down(A), down(L), down(m.astype(np.float32)); c = np.where(A > .004, np.clip(P / np.maximum(A, .004), 0, 1), 1)[..., None]; dark = np.array([4, 14, 36]); rgb = dark + (np.array([255, 255, 255]) - dark) * c
    return Image.fromarray(np.dstack([rgb, A * 255]).round().astype(np.uint8), 'RGBA'), Image.fromarray((S * 255).astype(np.uint8))
def noise_at(a, x, y): return float(a[int(min(max(y, 0), a.shape[0] - 1)), int(min(max(x, 0), a.shape[1] - 1))])

def splits(w=360, up=7, down=19, k=2):
    """Four cracks from side to side, one under the other: they part the rows of a list."""
    parts = []
    for i in range(4):
        im = sheet(w + 40, 120, 2, 70 + i, k=k, rows=(48,), splits=0, bubbles=0, shells=0, frost=0, wet=0, bevel=.01, thick=0, glint=0)[0]
        a = np.asarray(im).astype(np.float32)[(48 - up) * k:(48 + down) * k, 20 * k:(w + 20) * k]; y, x = np.arange(a.shape[0]), np.arange(a.shape[1])
        fade = np.clip(np.minimum(y / 8, (a.shape[0] - 1 - y) / 14), 0, 1)[:, None] * np.clip(np.minimum(x, a.shape[1] - 1 - x) / 6, 0, 1)[None]
        a[..., 3] = np.clip(a[..., 3] - 255 * .026, 0, 255) * fade; parts.append(a)
    return Image.fromarray(np.vstack(parts).round().astype(np.uint8), 'RGBA')

def main():
    """python3 scripts/ice-art.py: writes gui/media/ice-*.webp. How they are cut in nine is in gui/ice.css."""
    out = Path(__file__).resolve().parent.parent / 'gui' / 'media'
    def save(name, im): im.save(out / f'ice-{name}.webp', quality=82, alpha_quality=88, method=6); print(name, im.size, (out / f'ice-{name}.webp').stat().st_size)
    save('sheet', sheet(360, 300, 24, 62, splits=0, bubbles=9, shells=1.1, jag=.8, clear=.85, corners=((1, 58, 44), (3, 52, 60), (0, 26, 40)))[0])
    save('piece', sheet(220, 96, 19, 57, splits=0, bubbles=4, step=(20, 60), frost=.8, wet=.8, jag=.7)[0])
    save('disc', sheet(76, 76, 37.5, 5, k=3, splits=2, bubbles=4, thick=11, bevel=4.6, frost=.9, wet=1.3)[0])
    save('splits', splits())

if __name__ == '__main__':
    main()
