#!/usr/bin/env python3
"""From the renders of ermine-render.py to the pictures of the app: whiter, with snow
that fades out below. python scripts/ermine-finish.py <folder with hello.png ...> hello listen think"""
import os
import sys
import numpy as np
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
G = f"{ROOT}/gui/media/"
R = f"{ROOT}/android/app/src/main/res/drawable-nodpi/"
hexc=lambda h:np.array([int(h[i:i+2],16) for i in(1,3,5)],float)/255
def graded(n):
    a=np.asarray(Image.open(f'{sys.argv[1]}/{n}.png').convert('RGBA')).astype(float)/255; rgb,al=a[...,:3],a[...,3:]
    rgb=np.clip((rgb-.5)*1.13+.575,0,1); l=rgb.mean(-1,keepdims=True); sh=np.clip(1-l/.7,0,1); rgb=rgb*(1-sh*.22)+rgb*np.array([.72,.87,1.12])*sh*.22
    H=a.shape[0]; y=np.linspace(0,1,H)[:,None,None]; x=np.linspace(-1,1,H)[None,:,None]; fade=np.clip((.985-y)/.20,0,1)**1.1; low=np.clip((y-.72)/.25,0,1); rgb=rgb*(1-low*.30)+rgb*hexc('#8dbcf2')*low*.30
    return np.clip(rgb,0,1),np.clip(al*fade,0,1)
def cut(rgb,al,box,size):
    i=Image.fromarray((np.concatenate([rgb,al],-1)*255).round().astype('uint8'),'RGBA'); H=i.height; return i.crop([round(v*H) for v in box]).resize(size,Image.LANCZOS)
def ground(n,glow=(.5,.42)):
    y,x=np.mgrid[0:n,0:n]/n; t=np.clip(y*1.05,0,1)[...,None]; s=hexc('#0b1c4a')*(1-t)+hexc('#1c56b4')*t; g=np.exp(-(np.hypot(x-glow[0],y-glow[1])/.40)**2)[...,None]*.75; s=s*(1-g)+hexc('#4d9bee')*g
    r=np.random.default_rng(4)
    for _ in range(26):
        cx,cy,R=r.uniform(0,1),r.uniform(0,.8),r.uniform(.004,.013); d=np.hypot(x-cx,y-cy)/R; s=1-(1-s)*(1-(np.clip((1-d)/.5+.4,0,1)*r.uniform(.3,.8))[...,None])
    return Image.fromarray((np.clip(s,0,1)*255).astype('uint8')).convert('RGBA')
def on(rgb,al,box,n):
    b=ground(n*2); f=cut(rgb,al,box,(n*2,n*2)); b.alpha_composite(f); return b.resize((n,n),Image.LANCZOS).convert('RGB')
for n in sys.argv[2:]:
    rgb,al=graded(n)
    cut(rgb,al,(.10,.06,.90,1) if n=='listen' else (.10,.10,.90,1),(560,658) if n=='listen' else (560,630)).save(G+f'ermine-{n}.webp',quality=88,method=6)
    if n=='hello':
        on(rgb,al,(.17,.13,.83,.79),160).save(G+'ermine-face.webp',quality=90,method=6)
        on(rgb,al,(.10,.10,.90,.90),320).save(R+'ermine_cover.webp',quality=90,method=6)
        cut(rgb,al,(.10,.10,.90,1),(480,540)).save(R+'ermine.webp',quality=90,method=6)
