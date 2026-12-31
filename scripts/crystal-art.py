"""Snow crystals, grown and lit by hand-written rules: thin plates with bevelled edges and ridges, light from the upper left.
Every picture is white with transparency only, so that it takes the colour of whatever lies under it."""
import math, random
from pathlib import Path
import numpy as np
from shapely.geometry import Polygon, MultiPolygon
from shapely.ops import unary_union
from shapely import affinity
from scipy import ndimage as nd
from PIL import Image, ImageDraw
P=lambda r,a:(r*math.cos(a),r*math.sin(a))
def blade(p,ang,L,w0,w1,tip=1.0):
    """A thin blade with a pointed, six-sided end."""
    c,s=math.cos(ang),math.sin(ang); q=[(0,-w0),(L-w1*tip*1.73*.58,-w1),(L,0),(L-w1*tip*1.73*.58,w1),(0,w0)]
    return Polygon([(p[0]+x*c-y*s,p[1]+x*s+y*c) for x,y in q])
def hexa(p,r,ang=0): return Polygon([(p[0]+r*math.cos(ang+i*math.pi/3),p[1]+r*math.sin(ang+i*math.pi/3)) for i in range(6)])
def arm(kind,seed):
    """One arm along +x, from the middle to 1. Returns shapes and the ridges on them."""
    R=random.Random(seed); S=[]; D=[]
    def branch(p,a,L,w,depth):
        S.append(blade(p,a,L,w,w*.62)); D.append((p,(p[0]+L*math.cos(a),p[1]+L*math.sin(a))))
        if depth and L>.07:
            n=max(1,int(L/.062))
            for k in range(1,n+1):
                f=k/(n+1); q=(p[0]+L*f*math.cos(a),p[1]+L*f*math.sin(a)); l=L*(1-f)*.52*(.8+.3*((k*7+seed)%5)/5)
                if l<.022: continue
                for s in(1,-1): branch(q,a+s*math.pi/3,l,w*.62,depth-1)
    def twig(p,a,L,w,deep):
        S.append(blade(p,a,L,w,w*.72,1.5)); D.append((p,(p[0]+L*math.cos(a),p[1]+L*math.sin(a))))
        if deep:
            for f,g in(((.36,.34),(.60,.30),(.80,.17)) if deep==1 else ((.52,.36),)):
                q=(p[0]+L*f*math.cos(a),p[1]+L*f*math.sin(a))
                for s in(1,-1): S.append(blade(q,a+s*math.pi/3,L*g,w*.62,w*.48,1.4))
    if kind=='fern':
        S.append(blade((0,0),0,1,.019,.010)); D.append(((0,0),(1,0)))
        for x,l,w,d in((.20,.075,.012,0),(.285,.16,.0135,1),(.375,.10,.011,0),(.455,.285,.0145,1),(.545,.13,.011,0),(.625,.245,.0135,1),(.705,.10,.010,0),(.775,.15,.011,1),(.845,.07,.009,0),(.90,.05,.008,0)):
            for s in(1,-1): twig((x,0),s*math.pi/3,l,w,d)
    elif kind=='seat': # what people sit around: few, clear branches
        S.append(blade((0,0),0,1,.024,.016)); D.append(((0,0),(1,0)))
        for x,l,w,d in((.44,.115,.016,0),(.545,.235,.019,2),(.665,.16,.016,0),(.77,.09,.014,0)):
            for s in(1,-1): twig((x,0),s*math.pi/3,l,w,d)
        S.append(hexa((.545,0),.042))
    elif kind=='halo': # grown around something round: long arms, plates where they fork
        S.append(blade((0,0),0,1,.017,.010)); D.append(((0,0),(1,0)))
        for x,l,w,d in((.40,.10,.011,0),(.475,.215,.0135,1),(.56,.12,.0105,0),(.64,.20,.0125,1),(.725,.09,.0095,0),(.80,.125,.010,1),(.875,.055,.008,0)):
            for s in(1,-1): twig((x,0),s*math.pi/3,l,w,d)
        for x,r in((.475,.030),(.64,.024),(.80,.018)): S.append(hexa((x,0),r))
    elif kind=='star':
        S.append(blade((0,0),0,1,.030,.020)); D.append(((0,0),(1,0)))
        for x,l,w in((.34,.20,.015),(.50,.30,.018),(.66,.22,.015),(.80,.12,.012)):
            for s in(1,-1): branch((x,0),s*math.pi/3,l,w,0)
        S.append(blade((.80,0),0,.20,.030,.036,1.3))
    else: # plate: broad ends
        S.append(blade((0,0),0,.8,.034,.03)); D.append(((0,0),(1,0)))
        S.append(Polygon([(.50,0),(.66,.155),(.86,.155),(1,0),(.86,-.155),(.66,-.155)]))
        for s in(1,-1): D.append(((.60,0),(.78,s*.15))); branch((.36,0),s*math.pi/3,.17,.017,0)
    return S,D
def grow(kind,seed=1,core=.20):
    S,D=arm(kind,seed); one=unary_union(S); parts=[]; ridges=[]
    for i in range(6):
        parts.append(affinity.rotate(one,60*i,origin=(0,0))); c,s=math.cos(i*math.pi/3),math.sin(i*math.pi/3)
        ridges+=[((a[0]*c-a[1]*s,a[0]*s+a[1]*c),(b[0]*c-b[1]*s,b[0]*s+b[1]*c)) for a,b in D]
    if core: parts.append(hexa((0,0),core,math.pi/6 if kind=='plate' else 0))
    rings=[(core*f,math.pi/6 if (kind=='plate') else 0) for f in(.42,.70)] if core else []
    return unary_union(parts),ridges,rings
def render(kind,size=1400,seed=1,core=.20,turn=0.,bev=.0135,light=(-.55,-.70,.46),ss=2,fill=.10,edge=.62,gain=.9,pad=.03):
    shape,ridges,rings=grow(kind,seed,core); n=size*ss; k=n/2*(1-pad); m=lambda p:(n/2+p[0]*k,n/2+p[1]*k)
    shape=affinity.rotate(shape,turn,origin=(0,0)); t=math.radians(turn); rot=lambda p:(p[0]*math.cos(t)-p[1]*math.sin(t),p[0]*math.sin(t)+p[1]*math.cos(t))
    M=Image.new('L',(n,n)); d=ImageDraw.Draw(M)
    for g in (shape.geoms if isinstance(shape,MultiPolygon) else [shape]):
        d.polygon([m(p) for p in g.exterior.coords],fill=255)
        for h in g.interiors: d.polygon([m(p) for p in h.coords],fill=0)
    mask=np.asarray(M)>127; dist=nd.distance_transform_edt(mask).astype(np.float32)
    bevel=bev*k; H=np.minimum(dist,bevel)/bevel; H=H*(2-H)
    # what is etched on the plate: ridges from the middle outward, and hexagons one inside the other
    L=Image.new('L',(n,n)); e=ImageDraw.Draw(L); w=max(2,int(.0045*k))
    for a,b in ridges: e.line([m(rot(a)),m(rot(b))],fill=255,width=w)
    for r,a in rings: q=[m(rot(p)) for p in hexa((0,0),r,a).exterior.coords]; e.line(q,fill=255,width=w,joint='curve')
    E=nd.gaussian_filter(np.asarray(L).astype(np.float32)/255,w*.55); H=nd.gaussian_filter(H,ss*.55)+E*.34*mask
    gy,gx=np.gradient(H*bevel*1.15); nz=1/np.sqrt(gx*gx+gy*gy+1); nx,ny=-gx*nz,-gy*nz
    lx,ly,lz=light; q=math.sqrt(lx*lx+ly*ly+lz*lz); lx,ly,lz=lx/q,ly/q,lz/q
    lam=np.clip(nx*lx+ny*ly+nz*lz,0,1); hz=lz+1; hl=math.sqrt(lx*lx+ly*ly+hz*hz); sp=np.clip((nx*lx+ny*ly+nz*hz)/hl,0,1)**26
    slope=1-nz; back=np.clip(-(nx*lx+ny*ly),0,1)
    A=fill+gain*np.clip(lam-lz,0,1)*1.15+sp*.0+back*slope*.55
    A+=edge*np.exp(-((dist-ss*.9)/(ss*.95))**2)*(.42+.58*np.clip(nx*lx+ny*ly+.25,0,1))
    r=np.hypot(*np.mgrid[-1:1:n*1j,-1:1:n*1j]); A=np.clip(A,0,1)*mask*(1.05-.22*r)
    a=Image.fromarray((np.clip(A,0,1)*255).astype(np.uint8)).resize((size,size),Image.LANCZOS)
    o=Image.new('RGBA',(size,size),(255,255,255,0)); o.putalpha(a); return o

def main():
    """python3 scripts/crystal-art.py: writes gui/media/crystal-*.webp (needs shapely)."""
    out=Path(__file__).resolve().parent.parent/'gui'/'media'
    def save(name,im): im.save(out/f'crystal-{name}.webp',quality=80,alpha_quality=86,method=6); print(name,im.size,(out/f'crystal-{name}.webp').stat().st_size)
    save('seat',render('seat',640,2,.33,turn=30,bev=.017,ss=4,fill=.17,edge=1.,gain=1.75))
    save('fern',render('fern',960,1,.12,turn=30,ss=3,fill=.17,edge=1.,gain=1.8,bev=.0125))
    save('small',render('fern',96,1,.12,turn=30,ss=8,fill=.42,edge=1.,gain=2.,bev=.03))
    save('star',render('star',96,2,.17,turn=8,ss=8,fill=.42,edge=1.,gain=2.,bev=.03))
    save('plate',render('plate',96,3,.24,turn=12,ss=8,fill=.34,edge=1.,gain=2.,bev=.03))
if __name__=='__main__': main()
