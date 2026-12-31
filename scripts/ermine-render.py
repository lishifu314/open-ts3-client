#!/usr/bin/env python3
"""The ermine of TSnow, modelled and rendered with real fur. One picture without a
background: python scripts/ermine-render.py 44 880 hello.png 420000 hello
samples, edge in pixels, file, number of hairs, pose (hello, listen, think).
Needs bpy (pip), scikit-image and scipy. ermine-finish.py makes the pictures
of the app out of it."""
import bpy, sys, math, numpy as np
from mathutils import Vector
from skimage import measure
from scipy.spatial import cKDTree
S,R,OUT,N=int(sys.argv[1]),int(sys.argv[2]),sys.argv[3],int(sys.argv[4]); POSE=sys.argv[5]
ROLL,YAW,PITCH={'hello':(4,-8,8),'think':(-6,15,-1),'listen':(5,-9,7)}[POSE]
rng=np.random.default_rng(5)
nz=lambda v:v/np.maximum(np.linalg.norm(v,axis=-1,keepdims=True),1e-9)
def rot(ax,deg):
    a=math.radians(deg); c,s=math.cos(a),math.sin(a)
    return np.array({'x':[[1,0,0],[0,c,-s],[0,s,c]],'y':[[c,0,s],[0,1,0],[-s,0,c]],'z':[[c,-s,0],[s,c,0],[0,0,1]]}[ax])
def ell(P,c,r,M=None):
    q=P-np.array(c); q=q@M if M is not None else q; r=np.array(r); k0=np.linalg.norm(q/r,axis=-1); k1=np.linalg.norm(q/(r*r),axis=-1); return k0*(k0-1)/np.maximum(k1,1e-6)
def cap(P,a,b,ra,rb):
    a,b=np.array(a),np.array(b); t=np.clip(((P-a)@(b-a))/((b-a)@(b-a)),0,1); return np.linalg.norm(P-a-t[...,None]*(b-a),axis=-1)-(ra+(rb-ra)*t)
def su(a,b,k): h=np.clip(.5+.5*(b-a)/k,0,1); return b+(a-b)*h-k*h*(1-h)
def sd(a,b,k): h=np.clip(.5-.5*(a+b)/k,0,1); return a+(-b-a)*h+k*h*(1-h)
EAR=[(s,np.array([s*.400,.20,.255]),rot('z',s*24)@rot('y',s*33)@rot('x',-8)) for s in(-1,1)]
EYE=[np.array([s*.248,-.405,.068]) for s in(-1,1)]; ER=.099
NOSE=np.array([0,-.905,-.095])
def sdf(P):
    d=ell(P,(0,.12,.03),(.455,.56,.335))
    d=su(d,ell(P,(0,-.30,-.02),(.335,.42,.265)),.16)
    for s in(-1,1): d=su(d,ell(P,(s*.255,-.02,-.12),(.235,.34,.235)),.14)
    d=su(d,ell(P,(0,-.60,-.11),(.175,.30,.135)),.13)
    for s in(-1,1): d=su(d,ell(P,(s*.092,-.735,-.165),(.115,.135,.095)),.05)
    d=su(d,ell(P,(0,-.63,-.265),(.115,.19,.06)),.045)
    for s in(-1,1): d=su(d,ell(P,(s*.235,-.31,.165),(.12,.15,.065)),.10)
    for e in EYE: d=sd(d,np.linalg.norm(P-e*np.array([1.03,1.03,1]),axis=-1)-ER*1.05,.022)
    d=su(d,cap(P,(0,.22,-.18),(0,.30,-1.05),.345,.395),.24)
    d=su(d,cap(P,(0,.30,-1.05),(0,.36,-1.5),.395,.43),.2)
    for s,c,M in EAR:
        e=ell(P,c,(.160,.059,.172),M); e=sd(e,ell(P,c+M@np.array([0,-.066,.010]),(.108,.074,.117),M),.03); d=su(d,e,.05)
    return d
h=.0135; lo=np.array([-1.05,-1.1,-2.0]); n=(np.array([2.1,2.2,2.75])/h).astype(int)
G=np.stack(np.meshgrid(*[lo[i]+h*np.arange(n[i]) for i in range(3)],indexing='ij'),-1).astype('float32')
F=np.concatenate([sdf(g) for g in np.array_split(G,24)]); v,f,nn,_=measure.marching_cubes(F,0,spacing=(h,)*3); v=v+lo; f=f[:,::-1]
def grad(P,e=.006): return nz(np.stack([sdf(P+np.eye(3)[i]*e)-sdf(P-np.eye(3)[i]*e) for i in range(3)],-1))
# ---- scene
bpy.ops.wm.read_factory_settings(use_empty=True); sc=bpy.context.scene; r=sc.render; r.engine='CYCLES'; cy=sc.cycles; cy.device='CPU'; cy.samples=S; cy.use_denoising=True; cy.max_bounces=12; cy.transmission_bounces=10; cy.glossy_bounces=6; cy.diffuse_bounces=5; cy.transparent_max_bounces=12; cy.sample_clamp_indirect=6
r.resolution_x=r.resolution_y=R; r.film_transparent=True; r.image_settings.file_format='PNG'; r.image_settings.color_mode='RGBA'; sc.view_settings.view_transform='AgX'; sc.view_settings.look='AgX - Medium High Contrast'; sc.view_settings.exposure=.42; sc.cycles_curves.shape='RIBBONS'
def link(o): sc.collection.objects.link(o); return o
def mat(name,**k):
    m=bpy.data.materials.new(name); m.use_nodes=True; b=m.node_tree.nodes['Principled BSDF']
    for a,x in k.items(): b.inputs[a.replace('_',' ')].default_value=x
    return m
rig=link(bpy.data.objects.new('rig',None)); rig.rotation_euler=(math.radians(PITCH),math.radians(ROLL),math.radians(YAW))
def mesh(name,v,f,m,parent=True):
    d=bpy.data.meshes.new(name); d.from_pydata(v.tolist() if hasattr(v,'tolist') else v,[],f.tolist() if hasattr(f,'tolist') else f); d.materials.append(m); d.polygons.foreach_set('use_smooth',[True]*len(d.polygons)); d.update(); o=link(bpy.data.objects.new(name,d))
    if parent: o.parent=rig
    return o
skin=mat('skin',Base_Color=(.74,.62,.60,1),Roughness=.6); skin.node_tree.nodes['Principled BSDF'].inputs['Subsurface Weight'].default_value=.3
mesh('body',v,f,skin)
def ball(name,c,rr,m,M=None,seg=48):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=seg,ring_count=seg//2,radius=1,location=(0,0,0)); o=bpy.context.object; o.name=name; o.scale=rr if hasattr(rr,'__len__') else (rr,)*3; o.location=c; o.data.materials.append(m); o.parent=rig; bpy.ops.object.shade_smooth(); return o
eye=mat('eye',Base_Color=(.006,.004,.004,1),Roughness=.05,Coat_Weight=.0,IOR=1.36)
rim=mat('rim',Base_Color=(.022,.015,.015,1),Roughness=.38)
if True:
  for e in EYE:
    ball('eye',e,ER,eye)
    d=nz(e-np.array([0,.25,.05])); bpy.ops.mesh.primitive_torus_add(major_radius=ER*.93,minor_radius=.0105,major_segments=64,minor_segments=16,location=e+d*ER*.30); o=bpy.context.object; o.rotation_euler=Vector(d).to_track_quat('Z','Y').to_euler(); o.data.materials.append(rim); o.parent=rig; bpy.ops.object.shade_smooth()
if POSE=='listen':
    band=mat('band',Base_Color=(.30,.62,.98,1),Roughness=.22,Coat_Weight=.6,Coat_Roughness=.08); pad=mat('pad',Base_Color=(.80,.92,1,1),Roughness=.35,Coat_Weight=.4)
    for m in(band,pad): m.node_tree.nodes['Principled BSDF'].inputs['Subsurface Weight'].default_value=.25
    t=np.linspace(math.radians(-6),math.radians(186),70); q=np.stack([.585*np.cos(t),np.full(70,.10),.06+.60*np.sin(t)],-1)
    cv=bpy.data.curves.new('band','CURVE'); cv.dimensions='3D'; cv.bevel_depth=.052; cv.bevel_resolution=8; cv.use_fill_caps=True; sp=cv.splines.new('POLY'); sp.points.add(69)
    for i,p in enumerate(q): sp.points[i].co=(*p,1)
    cv.materials.append(band); o=link(bpy.data.objects.new('band',cv)); o.parent=rig; o.scale=(1,1.5,1); o.location=(0,-.05,0)
    for sgn in(-1,1):
        ball('cup',(sgn*.600,.04,-.035),(.105,.205,.235),band); ball('pad',(sgn*.525,.03,-.035),(.075,.195,.225),pad)
# the nose: two wings and a tip, with nostrils
nh=.0045; gl=NOSE+np.array([-.14,-.13,-.13]); gn=(np.array([.28,.24,.25])/nh).astype(int); g=np.stack(np.meshgrid(*[gl[i]+nh*np.arange(gn[i]) for i in range(3)],indexing='ij'),-1)
q=g-NOSE; d=ell(q,(0,0,.012),(.070,.052,.044))
for s in(-1,1): d=su(d,ell(q,(s*.046,.012,-.006),(.036,.042,.036)),.02)
d=su(d,ell(q,(0,.012,-.034),(.020,.036,.036)),.018)
for s in(-1,1): d=sd(d,ell(q,(s*.040,-.048,-.004),(.0165,.030,.014),rot('y',s*24)),.008)
d=sd(d,ell(q,(0,-.056,-.03),(.0045,.02,.05)),.006)
a,b,_,_=measure.marching_cubes(d,0,spacing=(nh,)*3); nose=mat('nose',Base_Color=(.050,.026,.026,1),Roughness=.30,Coat_Weight=.35,Coat_Roughness=.18)
t=nose.node_tree; no=t.nodes.new('ShaderNodeTexVoronoi'); no.inputs['Scale'].default_value=95; tc=t.nodes.new('ShaderNodeTexCoord'); t.links.new(tc.outputs['Object'],no.inputs['Vector']); bp=t.nodes.new('ShaderNodeBump'); bp.inputs['Strength'].default_value=.28; bp.inputs['Distance'].default_value=.004; t.links.new(no.outputs['Distance'],bp.inputs['Height']); t.links.new(bp.outputs['Normal'],t.nodes['Principled BSDF'].inputs['Normal'])
mesh('nose',a+gl,b[:,::-1],nose)
# ---- fur
def fur(name,P,Nn,D,L,lift,rad,m,pts=6,clump=.55,wild=.10,every=70,droop=0.):
    k=len(P); T=np.linspace(0,1,pts); D=nz(D-(D*Nn).sum(-1,keepdims=True)*Nn); D=nz(D+wild*rng.normal(size=(k,3))); D=nz(D-(D*Nn).sum(-1,keepdims=True)*Nn)
    X=np.zeros((k,pts,3)); X[:,0]=P-Nn*.004
    for i in range(1,pts):
        up=(lift*(1-.75*T[i]))[:,None]; d=nz(D*(1-up)+Nn*up+np.array([0,0,-droop*T[i]])); X[:,i]=X[:,i-1]+d*(L/(pts-1))[:,None]
    if clump:
        c=rng.choice(k,max(4,k//every),replace=False); _,j=cKDTree(P[c]).query(P); own=c[j]; off=(P-P[own])
        for i in range(pts): X[:,i]+=(X[own,i]+off*.35-X[:,i])*(clump*T[i]**1.6)*rng.uniform(.5,1,(k,1))
    cu=bpy.data.hair_curves.new(name); cu.add_curves([pts]*k); cu.attributes['position'].data.foreach_set('vector',X.astype('float32').ravel())
    ra=cu.attributes.get('radius') or cu.attributes.new('radius','FLOAT','POINT'); prof=np.array([1,1,.92,.75,.5,.12]) if pts==6 else np.linspace(1,.12,pts); ra.data.foreach_set('value',(np.broadcast_to(rad,(k,))[:,None]*prof[None]).astype('float32').ravel())
    cu.materials.append(m); o=link(bpy.data.objects.new(name,cu)); o.parent=rig; return o
def hair(name,col,rough=.32,rr=.45,rand=.12):
    m=bpy.data.materials.new(name); m.use_nodes=True; t=m.node_tree; t.nodes.remove(t.nodes['Principled BSDF']); a=t.nodes.new('ShaderNodeBsdfHairPrincipled'); a.model='CHIANG'; a.parametrization='COLOR'; a.inputs['Color'].default_value=(*col,1); a.inputs['Roughness'].default_value=rough; a.inputs['Radial Roughness'].default_value=rr; a.inputs['Coat'].default_value=0; a.inputs['Random Roughness'].default_value=.2
    df=t.nodes.new('ShaderNodeBsdfDiffuse'); df.inputs[0].default_value=(*[min(1,c*1.02) for c in col],1); mx=t.nodes.new('ShaderNodeMixShader'); mx.inputs[0].default_value=.30; t.links.new(a.outputs[0],mx.inputs[1]); t.links.new(df.outputs[0],mx.inputs[2]); t.links.new(mx.outputs[0],t.nodes['Material Output'].inputs['Surface']); return m
white=hair('fur',(.93,.93,.925)); whisk=hair('whisk',(.95,.95,.95),.2,.3)
tri=v[f]; ar=np.linalg.norm(np.cross(tri[:,1]-tri[:,0],tri[:,2]-tri[:,0]),axis=-1); ce=tri.mean(1); fn=grad(ce)
near=np.linalg.norm(ce-NOSE,axis=1); w=ar*np.where(near<.5,5.0,np.where(near<.9,2.4,1.2))*(ce[:,2]>-1.42)*(1-.75*((fn[:,1]>.35)&(ce[:,1]>.2)))
j=rng.choice(len(f),N,p=w/w.sum()); u=rng.random((N,2)); u=np.where(u.sum(1,keepdims=True)>1,1-u,u); t=tri[j]; P=t[:,0]+u[:,:1]*(t[:,1]-t[:,0])+u[:,1:]*(t[:,2]-t[:,0]); Nn=grad(P)
de=np.min([np.linalg.norm(P-e,axis=1) for e in EYE],0); dn=np.linalg.norm((P-NOSE)*np.array([1,1,1.15]),axis=1)
inear=np.zeros(N,bool); one=np.zeros(N,bool)
for s,c,M in EAR:
    q=(P-c)@M; one|=(np.abs(q)<np.array([.21,.12,.235])).all(1)&(q[:,2]>-.12); inear|=((q/np.array([.125,.2,.145]))**2).sum(1)<1
    inear&=True
front=np.zeros(N,bool)
for s,c,M in EAR: front|=((Nn@M)[:,1]<-.25)&((((P-c)@M)/np.array([.13,.2,.15]))**2).sum(1).__lt__(1)
keep=(de>ER*1.10)&(dn>.085)&~(front&(rng.random(N)<.45)); P,Nn,de,dn,one,front=[x[keep] for x in(P,Nn,de,dn,one,front)]
sm=lambda x,a,b:np.clip((x-a)/(b-a),0,1)**2*(3-2*np.clip((x-a)/(b-a),0,1))
back=np.array([0,-1.0,-.13]); D=nz(P-back); down=np.array([0,.12,-1.]); k=sm(-P[:,2],.18,.62)*sm(P[:,1],-.45,.05); D=nz(D*(1-k)[:,None]+down*k[:,None])
for e in EYE: # around the eye it parts
    a=P-e; g=np.exp(-(np.linalg.norm(a,axis=1)/.19)**2)[:,None]; D=nz(D+g*nz(a)*2.4)
for s,c,M in EAR:
    q=(P-c)@M; m=one&(np.sign(P[:,0])==s); D[m]=nz((q[m]*np.array([1,.2,1])+np.array([0,0,.10]))@M.T)
L=.024+.032*sm(dn,.06,.36)+.055*sm(dn,.36,.85)+.075*sm(dn,.9,1.5); L*=1-.72*np.exp(-(np.maximum(de-ER,0)/.075)**2)
cheek=sm(np.abs(P[:,0]),.22,.45)*sm(P[:,1],-.35,.05)*(P[:,2]<.12); L+=.05*cheek; L=np.where(one,np.where(front,.075,.050),L)*rng.uniform(.6,1.25,len(P))
low=np.sin(P*np.array([9,7,8])+1.3).sum(1)+np.sin(P@np.array([13.,-11,17])+.4)
lift=np.clip(.20+.10*cheek+.05*low+rng.normal(0,.05,len(P)),.06,.6); lift*=1-.75*np.exp(-(np.maximum(de-ER,0)/.09)**2); lift=np.where(front,.55,np.where(one,.28,lift))
fur('coat',P,Nn,D,L,lift,.00150*(.62+.7*sm(L,.03,.12))*math.sqrt(420000/N),white,clump=.80,wild=.15,every=46)
# single long hairs stand out of it
s=rng.choice(len(P),len(P)//22,replace=False); s=s[(dn[s]>.45)&(de[s]>.16)]; fur('guard',P[s],Nn[s],D[s],L[s]*1.5,lift[s]*1.25+.05,.0014,white,clump=0,wild=.22)
# whiskers
W=[];
for sgn in(-1,1):
    for i in range(24):
        a=rng.uniform(0,1); b=rng.uniform(0,1); W.append((np.array([sgn*(.10+.075*a),-.80+.17*a,-.135-.085*b]),np.array([sgn*(1.0+.25*a),-.25+.95*a+rng.normal(0,.12),-.10+.32*(.5-b)+rng.normal(0,.10)]),rng.uniform(.36,.80)*(.62+.38*a)))
    for i in range(4): W.append((np.array([sgn*rng.uniform(.19,.27),-.36,.185]),np.array([sgn*rng.uniform(.3,.9),-.35,1.]),rng.uniform(.2,.34)))
wp,wd,wl=[np.array(x) for x in zip(*W)]; pts=14; X=np.zeros((len(W),pts,3)); X[:,0]=wp; wd=nz(wd); sag=rng.uniform(.25,.8,len(W))
for i in range(1,pts): t=i/(pts-1); X[:,i]=X[:,i-1]+nz(wd+np.array([0,.25,-1.])*(sag*t*.62)[:,None])*(wl/(pts-1))[:,None]
cu=bpy.data.hair_curves.new('w'); cu.add_curves([pts]*len(W)); cu.attributes['position'].data.foreach_set('vector',X.astype('float32').ravel()); ra=cu.attributes.get('radius') or cu.attributes.new('radius','FLOAT','POINT'); ra.data.foreach_set('value',np.tile(np.linspace(.0034,.0006,pts),len(W)).astype('float32')); cu.materials.append(whisk); link(bpy.data.objects.new('w',cu)).parent=rig
# ---- snow
snow=mat('snow',Base_Color=(.90,.94,1,1),Roughness=.55); b=snow.node_tree.nodes['Principled BSDF']; b.inputs['Subsurface Weight'].default_value=.6; b.inputs['Subsurface Radius'].default_value=(.25,.4,.6); b.inputs['Subsurface Scale'].default_value=.12
from skimage.transform import resize
def field(n,seed,octs):
    g=np.random.default_rng(seed); o=np.zeros((n,n))
    for i,a in octs: o+=a*resize(g.random((i,i)),(n,n),order=3,mode='reflect')
    return o
m,k=200,520; RR,TT=np.meshgrid(np.linspace(0,1,m)**.72,np.linspace(0,2*np.pi,k,endpoint=False),indexing='ij'); XX=1.03*RR*np.cos(TT); YY=.26+.86*RR*np.sin(TT)
F=field(460,3,((4,.20),(9,.14),(24,.055),(70,.022),(190,.010)))-.21; from scipy.ndimage import map_coordinates
bump=map_coordinates(F,[(XX+1.2)/2.4*459,(YY+1.2)/2.8*459],order=1,mode='nearest')
Z=-1.66+.52*np.sqrt(np.clip(1-RR**2.6,0,1))+bump*(1-RR**6)*.95+.10*np.exp(-(((np.hypot(XX,YY-.30)-.58)/.15)**2))
V=np.stack([XX,YY,Z],-1).reshape(-1,3); I=np.arange(m*k).reshape(m,k); J=np.roll(I,-1,1); Q=np.stack([I[:-1],I[1:],J[1:],J[:-1]],-1).reshape(-1,4); mesh('ground',V,Q,snow,False)
g=np.random.default_rng(12)
def crumb(c,rr,seed,parent=True):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3,radius=rr,location=(0,0,0)); o=bpy.context.object; q=np.array([p.co[:] for p in o.data.vertices]); a=np.random.default_rng(seed).normal(size=(9,3))*4.2/rr*.33; ph=np.arange(9); q*=(1+.16*np.sin(q@a.T+ph).mean(1,keepdims=True)*6.5); q[:,2]*=.78; q[:,0]*=np.random.default_rng(seed+500).uniform(.8,1.35); o.data.vertices.foreach_set('co',q.ravel()); o.location=c; o.data.materials.append(snow); bpy.ops.object.shade_smooth()
    if parent: o.parent=rig
top=v[(np.abs(v[:,0])<.34)&(v[:,2]>.26)&(v[:,1]>-.35)&(v[:,1]<.35)]
for i in range(150): p=top[g.integers(len(top))]; crumb(p+np.array([0,0,.026])+g.normal(0,.012,3),g.uniform(.004,.013)*(1.9 if i<14 else 1),i)
mz=v[(np.abs(v[:,0])<.10)&(v[:,2]>-.02)&(v[:,1]<-.42)&(v[:,1]>-.86)]
for i in range(16): p=mz[g.integers(len(mz))]; crumb(p+np.array([0,0,.016]),g.uniform(.003,.008),90+i)
# ---- light: a low cold sky, a soft window in front, an edge from behind
wo=bpy.data.worlds.new('w'); sc.world=wo; wo.use_nodes=True; bg=wo.node_tree.nodes['Background']; bg.inputs[0].default_value=(.16,.30,.62,1); bg.inputs[1].default_value=.30
def area(loc,size,power,col,target=(0,0,-.1),sy=None):
    l=bpy.data.lights.new('l','AREA'); l.energy=power; l.color=col; l.size=size
    if sy: l.shape='RECTANGLE'; l.size_y=sy
    o=link(bpy.data.objects.new('l',l)); o.location=loc; o.rotation_euler=(Vector(target)-Vector(loc)).to_track_quat('-Z','Y').to_euler()
area((-3.4,-2.6,3.4),1.1,300,(1,.95,.88)); area((3.2,-4.5,.4),2.6,26,(.70,.84,1)); area((2.8,2.6,2.2),1.2,430,(.55,.78,1)); area((-3.0,3.4,1.4),1.4,160,(.60,.80,1)); area((-1.6,-7,3.4),.62,60,(1,1,1)); area((2.6,-7,3.6),.5,34,(.92,.96,1))
c=bpy.data.cameras.new('c'); co=link(bpy.data.objects.new('c',c)); c.lens=172; c.sensor_width=36; co.location=(0,-13.2,.35); co.rotation_euler=(Vector((.0,0,-.36))-Vector(co.location)).to_track_quat('-Z','Y').to_euler(); c.dof.use_dof=False; sc.camera=co
r.filepath=OUT; bpy.ops.render.render(write_still=True)
