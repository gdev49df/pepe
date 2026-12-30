import bpy, numpy as np, sys, math
from mathutils import Vector, Matrix
name, layer, W, spp = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
H=round(W*9/16)
rng=np.random.default_rng(7)
def hexc(h):
    c=np.array([int(h[i:i+2],16)/255 for i in (0,2,4)]); return np.where(c<=.04045,c/12.92,((c+.055)/1.055)**2.4)
S={ # grass a/b, dirt a/b, stone a/b, leaves, trunk, far grass, far stone, haze, sun(col,str,dir), amb(col,str)
'winter':dict(g=['f4f8ff','dfeaf8'],d=['7a5b48','5f4638'],s=['8d96a6','6f7888'],l=['f6faff','cfe0f2','3f6a5c'],t=['5a4335','463328'],fg=['eef4fd','d6e4f5'],fs=['8a99b3','70809c'],pine=['3d6660','eaf2fc'],haze='bcd3f0',hz=.62,sun=('ffe9d2',4.0),amb=('b9d2ff',.95)),
'spring':dict(g=['8ed35a','6fbd4a'],d=['8d6240','6f4a30'],s=['9a9a98','7e7e80'],l=['ffb7d8','ff93c4','ffd6e8'],t=['5d4038','4a322c'],fg=['86c95c','6db552'],fs=['a59fa8','8a8594'],pine=['f3a3c8','ffc6de'],haze='cfe4f7',hz=.55,sun=('fff0d8',4.4),amb=('c4dcff',.95)),
'summer':dict(g=['6cc043','4fa535'],d=['8d6240','6f4a30'],s=['959a96','777c7c'],l=['4fae3a','3a9433','74c94e'],t=['6b4c33','553a27'],fg=['62b440','4c9c38'],fs=['a09c94','837f7c'],pine=['2f7d3c','3f9345'],haze='b4dafa',hz=.5,sun=('fff3d6',4.9),amb=('b8d8ff',.95)),
'autumn':dict(g=['d0a23e','b5832f'],d=['80573a','63422c'],s=['94897c','786e66'],l=['f0842a','dc5a22','f7b53a'],t=['5b4030','483125'],fg=['cd9440','b27a34'],fs=['a48f80','8a7669'],pine=['d96a26','eda035'],haze='f7d3aa',hz=.6,sun=('ffd29a',4.6),amb=('d8cdee',.85)),
'space':dict(g=['8a7fc0','6d62a6'],d=['574b8a','463c74'],s=['7a70a8','5f568c'],l=['b98cff','8a5cff','e0c8ff'],t=['574b8a','463c74'],fg=['6c60a4','574c8c'],fs=['5e5494','4a4180'],pine=['9a6bff','7a4cf0'],haze='2a1f5c',hz=.55,sun=('dcd0ff',3.4),amb=('7a66e0',.7)),
'underwater':dict(g=['e8d9a4','d6c48a'],d=['c2aa72','a8905c'],s=['6f9a9c','54807f'],l=['ff7d8f','ff5f9e','ffb163'],t=['c2aa72','a8905c'],fg=['9fd0b8','7fb8a8'],fs=['4f9aa8','3c8496'],pine=['2fa08a','3fc09a'],haze='2f9cc4',hz=.78,sun=('c8fbff',3.6),amb=('58c4ea',1.1)),
'volcano':dict(g=['4a4248','3a3439'],d=['3a3236','2c262a'],s=['544a50','40383e'],l=['3a3236','2c262a','ff7a2a'],t=['2e2628','221c1e'],fg=['4a3c40','3a2f33'],fs=['5a464a','44363a'],pine=['2c2427','3a2f33'],haze='8c3a2c',hz=.6,sun=('ffb27a',3.4),amb=('ff8a6a',.6)),
}[name]
B=[] # boxes: cx,cy,cz,sx,sy,sz,  rot(9), r,g,b, emit
def add(c,s,col,emit=0,rot=None):
    c=np.atleast_2d(np.asarray(c,float)); n=len(c); s=np.broadcast_to(np.asarray(s,float),(n,3)); col=np.broadcast_to(np.asarray(col,float),(n,3))
    e=np.broadcast_to(np.asarray(emit,float),(n,)); R=np.broadcast_to(np.eye(3) if rot is None else np.asarray(rot),(n,3,3))
    B.append((c,s,R,col,e))
def pick(keys,n,j=.07,p=None):
    C=np.stack([hexc(k) for k in keys]); c=C[rng.choice(len(C),n,p=p)]; return np.clip(c*(1+rng.normal(0,j,(n,1))),0,1)
def noise(x,y,seed,f):
    r=np.random.default_rng(seed); g=r.random((256,256)); x=x*f+50; y=y*f+50; xi=np.floor(x).astype(int); yi=np.floor(y).astype(int); u=x-xi; v=y-yi; u=u*u*(3-2*u); v=v*v*(3-2*v)
    a=lambda i,k:g[i%256,k%256]
    return (a(xi,yi)*(1-u)+a(xi+1,yi)*u)*(1-v)+(a(xi,yi+1)*(1-u)+a(xi+1,yi+1)*u)*v
def fbm(x,y,seed,f): return sum(noise(x,y,seed+i,f*2**i)/2**(i+1) for i in range(4))
V=1/8
def blob(c,r,keys,vox=.25,keep=.72,j=.08,squash=.8,emit=0):
    n=int(r/vox)+1; g=np.stack(np.meshgrid(*[np.arange(-n,n+1)]*3,indexing='ij'),-1).reshape(-1,3)*vox
    d=np.sqrt(g[:,0]**2+g[:,1]**2+(g[:,2]/squash)**2)/r+rng.normal(0,.06,len(g)); m=(d<1)&(d>.55)&(rng.random(len(g))<keep); g=g[m]
    col=pick(keys,len(g),j); add(g+np.array(c),vox*1.02,col,emit); return g+np.array(c)
if layer=='hill':
    # terraced dome of one metre blocks, faced with 1/8 m voxels
    bx=np.arange(-15,16); by=np.arange(-5,9)
    hh={}
    for x in bx:
        for y in by:
            r=math.hypot(x*.80,(y-0.3)*1.05)+ (noise(np.array([x]),np.array([y]),3,.45)[0]-.5)*1.6
            h=0 if r<3.3 else -math.floor((r-3.3)/1.55+1)
            hh[x,y]=h
    for (x,y),h in hh.items():
        gx,gy=np.meshgrid((np.arange(8)+.5)*V-.5,(np.arange(8)+.5)*V-.5); n=64
        t=np.stack([gx.ravel()+x,gy.ravel()+y,np.full(n,float(h))],1)
        big=noise(t[:,0],t[:,1],11,.6)[:,None]
        ca,cb=hexc(S['g'][0]),hexc(S['g'][1]); col=np.clip((ca*big+cb*(1-big))*(1+rng.normal(0,.09,(n,1))),0,1)
        em=0
        if name=='volcano':
            crack=np.abs(fbm(t[:,0],t[:,1],21,.5)-.47)<.012; col[crack]=hexc('ff4a08'); em=np.where(crack,2.2,0.); t[crack,2]-=.09
        jz=rng.choice([0,.02,.05,.09],n)
        t[:,2]+=jz-V/2; add(t,(V,V,V*2),col,em)
        low=min(hh.get((x+a,y+b),h-3) for a,b in((1,0),(-1,0),(0,-1),(0,1)))
        dep=h-low
        if dep>0:
            zs=np.arange(int(dep*8))
            for a,b in((1,0),(-1,0),(0,-1)):
                hn=hh.get((x+a,y+b),h-3)
                if hn>=h: continue
                k=(h-hn)*8; u,z=np.meshgrid((np.arange(8)+.5)*V-.5,np.arange(k)); u=u.ravel(); z=z.ravel(); m=len(u)
                p=np.zeros((m,3)); p[:,2]=h-(z+.5)*V-.1
                if a: p[:,0]=x+a*(.5-V/2); p[:,1]=y+u
                else: p[:,0]=x+u; p[:,1]=y+b*(.5-V/2)
                over=z<(1.5+2.2*rng.random(m)*(rng.random(m)<.7)+.6)
                col=pick(S['d'],m,.10); st=noise(p[:,0]*1.0+p[:,1],p[:,2],31,1.7)>.72; col[st]=pick(S['s'],m,.08)[st]; col[over]=pick(S['g'],m,.08)[over]
                off=np.zeros(3); off[0]=a; off[1]=b; p+=np.where(over,.04,rng.choice([0,.012],m))[:,None]*off
                add(p,V*1.01,col)
            add([[x,y,h-dep/2-.2]],(.98-2*V,.98-2*V,dep),hexc(S['d'][1]))
    def top(x,y): return hh.get((round(x),round(y)),-4)
    # stones
    for x,y,s in((-2.6,-1.6,.55),(-3.05,-1.2,.35),(2.75,-1.9,.42),(3.7,.4,.7),(-4.6,.6,.8),(5.6,-1.3,.5)):
        blob((x,y,top(x,y)+s*.25),s,S['s'],V,1,.07,.75); 
        if name=='winter': blob((x,y,top(x,y)+s*.62),s*.72,S['g'],V,1,.03,.4)
        if name in('summer','spring'): blob((x-.1,y,top(x,y)+s*.6),s*.45,['5f8f3c','709f45'],V,.6,.08,.4)
    # ground cover
    N=1500
    px=rng.uniform(-13,13,N); py=rng.uniform(-4.5,6,N); dens=noise(px,py,41,.8)
    for x,y,dn in zip(px,py,dens):
        z=top(x,y)+.04
        if abs(x-.1)<.5 and abs(y)<.55: continue
        k=rng.random()
        if name in('summer','spring','autumn'):
            if dn>.42:
                nb=rng.integers(3,7)
                for _ in range(nb):
                    hgt=rng.uniform(.14,.42); a=rng.uniform(-.22,.22,2); R=Matrix.Rotation(a[0],3,'X')@Matrix.Rotation(a[1],3,'Y')
                    add([[x+rng.uniform(-.12,.12),y+rng.uniform(-.12,.12),z+hgt/2]],(.035,.035,hgt),pick(S['g'],1,.16)[0]*(1.15),0,np.array(R))
            if k<(.17 if name=='spring' else .11):
                pal={'spring':['ffffff','ffd84a','ff8fc4','b18cff'],'summer':['ff5a4e','ffffff','ffd23f','6aa7ff'],'autumn':['f0842a','b8431f','f7c33a','d9d0c0']}[name]
                hgt=rng.uniform(.28,.5); c=hexc(pal[rng.integers(4)])
                add([[x,y,z+hgt/2]],(.04,.04,hgt),hexc('4a8f35')); o=.075
                add([[x+o,y,z+hgt],[x-o,y,z+hgt],[x,y+o,z+hgt],[x,y-o,z+hgt],[x,y,z+hgt+.06]],.08,c); add([[x,y,z+hgt]],.09,hexc('ffd23f'))
            if name=='autumn' and k>.3: add([[x,y,z+.03]],(.13,.13,.03),pick(S['l'],1)[0],0,np.array(Matrix.Rotation(rng.uniform(0,3),3,'Z')))
            if name=='spring' and k>.6: add([[x,y,z+.03]],(.08,.08,.025),pick(S['l'],1)[0],0,np.array(Matrix.Rotation(rng.uniform(0,3),3,'Z')))
        elif name=='winter':
            if dn>.62 and k<.35:
                for _ in range(3): 
                    hgt=rng.uniform(.12,.3); add([[x+rng.uniform(-.1,.1),y+rng.uniform(-.1,.1),z+hgt/2]],(.03,.03,hgt),pick(['8fa6a0','b9c9d6'],1)[0])
            elif k>.93: blob((x,y,z+.02),rng.uniform(.18,.4),S['g'],V,1,.02,.6)
        elif name=='space':
            if k<.09:
                hgt=rng.uniform(.25,.95); R=np.array(Matrix.Rotation(rng.uniform(-.4,.4),3,'X')@Matrix.Rotation(rng.uniform(-.4,.4),3,'Y')@Matrix.Rotation(rng.uniform(0,3),3,'Z'))
                add([[x,y,z+hgt/2-.05]],(.11,.11,hgt),hexc(['a06bff','6e7bff','d59bff'][rng.integers(3)]),1.6,R)
            elif k>.9: blob((x,y,z),rng.uniform(.12,.28),S['s'],V,1,.08,.7)
        elif name=='underwater':
            if k<.05:
                c=['ff6f91','ff9a5a','c86bff','ffd35a','ff5fae'][rng.integers(5)]; hgt=rng.uniform(.4,1.0)
                for q in range(rng.integers(4,8)):
                    a=rng.uniform(-.55,.55,2); R=Matrix.Rotation(a[0],3,'X')@Matrix.Rotation(a[1],3,'Y'); L=hgt*rng.uniform(.6,1); v=np.array(R@Vector((0,0,L/2)))
                    add([[x+v[0],y+v[1],z+v[2]]],(.1,.1,L),hexc(c)*rng.uniform(.85,1.1),.12,np.array(R)); add([[x+2*v[0],y+2*v[1],z+2*v[2]]],.17,np.clip(hexc(c)*1.25,0,1),.25)
            elif k<.12 and dn>.45:
                hgt=rng.uniform(.8,2.3); ph=rng.uniform(0,6)
                for q in range(int(hgt/.14)): add([[x+.09*math.sin(ph+q*.55),y,z+q*.14]],(.12+.06*(q%2),.05,.15),pick(['2f9f6a','49bf7c','1f8a62'],1)[0])
            elif k>.95: blob((x,y,z),rng.uniform(.1,.2),['f3e6bb','ffd6c0'],V/1.5,1,.05,.6)
        elif name=='volcano':
            if k<.05: 
                hgt=rng.uniform(.2,.7); add([[x,y,z+hgt/2]],(.22,.22,hgt),pick(S['s'],1)[0]*.8); add([[x+.16,y+.05,z+hgt/3]],(.2,.2,hgt*.66),pick(S['s'],1)[0]*.8)
            elif k>.95: add([[x,y,z+.03]],.08,hexc('ff8a2a'),6)
    # hero tree, right and behind the character
    tx,ty=5.0,3.2; tz=top(tx,ty)
    if name in('spring','summer','autumn','winter','volcano'):
        px0=np.array([tx,ty,tz],float)
        for q in range(34):
            zz=q*V; w=.36-.0045*q+(.16 if q<2 else 0); cx=tx-.018*q*(1 if q>8 else .5)
            for a in np.arange(-w,w+.01,V):
                for b in np.arange(-w,w+.01,V):
                    if max(abs(a),abs(b))>w-V*1.1: add([[cx+a,ty+b,tz+zz]],V*1.01,pick(S['t'],1,.1)[0])
        crown=np.array([tx-.6,ty,tz+4.6])
        for dx,dy,dz,L in((-1.7,-.3,.9,1),(1.6,0,.7,1),(-.4,.6,1.5,1),(.5,-.8,1.0,1)):
            for q in np.linspace(0,1,14): add([crown+np.array([dx,dy,dz])*q-np.array([0,0,.5])],V*(2.2-q),pick(S['t'],1,.1)[0])
        if name!='volcano':
            keys=S['l'] if name!='winter' else ['f6faff','e2ecf8']
            for dx,dy,dz,r in((0,0,1.0,1.75),(-1.9,-.3,.6,1.35),(1.8,0,.5,1.35),(-.7,-.8,1.9,1.2),(.9,.2,1.9,1.15),(-2.7,.2,.05,.8),(2.6,-.3,0,.85),(.2,-1.2,.3,1.1)):
                if name=='winter': blob(crown+[dx,dy,dz],r*.92,['4d7a68','3f6a5c','5b8a76'],.2,.75,.1,.78); blob(crown+[dx,dy,dz+r*.33],r*.86,keys,.2,.9,.03,.62)
                else: blob(crown+[dx,dy,dz],r,keys,.2,.78,.1,.8)
    if name=='space':
        for dx,dy,h,w,a in((0,0,4.8,.8,.1),(-1.1,-.3,3.0,.55,-.28),(1.2,.1,3.4,.6,.33),(.5,-.8,1.9,.45,.12),(-.5,-.9,1.4,.4,-.2)):
            R=Matrix.Rotation(a,3,'Y')@Matrix.Rotation(.5,3,'Z'); v=np.array(R@Vector((0,0,h/2)))
            add([np.array([tx+dx,ty+dy,tz])+v],(w,w,h),hexc('8d5cff'),.55,np.array(R)); add([np.array([tx+dx,ty+dy,tz])+v*2],(w*.62,w*.62,w*.9),hexc('c8a4ff'),.9,np.array(R))
    if name=='underwater':
        for dx,h,c in((0,3.6,'ff6f91'),(-1.6,2.4,'c86bff'),(1.7,2.7,'ff9a5a')):
            for q in range(9):
                a=(q-4)*.17; R=Matrix.Rotation(a,3,'Y')@Matrix.Rotation(rng.uniform(-.2,.2),3,'X'); L=h*(1-.05*abs(q-4)); 
                for k in range(int(L/.2)):
                    v=np.array(R@Vector((.12*math.sin(k*.6+q),0,k*.2))); add([np.array([tx+dx,ty,tz])+v],.2+.05*((k+q)%3==0),pick([c],1,.12)[0],.1,np.array(R))
    # left: lantern post
    lx,ly=-3.6,.9; lz=top(lx,ly)
    wood=pick(S['t'],1)[0]
    for q in range(17): add([[lx,ly,lz+q*V]],V*1.5,pick(['6b4c33','553a27'],1,.1)[0])
    add([[lx+.3,ly,lz+2.05]],(.7,.14,.14),hexc('553a27')); add([[lx+.55,ly,lz+1.88]],(.04,.04,.25),hexc('30303a'))
    add([[lx+.55,ly,lz+1.58]],(.26,.26,.3),hexc('ffcf7a') if name!='space' else hexc('c8a4ff'),9)
    for a,b in((1,1),(1,-1),(-1,1),(-1,-1)): add([[lx+.55+a*.15,ly+b*.15,lz+1.58]],(.05,.05,.38),hexc('2b2b34'))
    add([[lx+.55,ly,lz+1.78],[lx+.55,ly,lz+1.38]],(.38,.38,.06),hexc('2b2b34'))
    # crystal sword stuck in the ground (own design)
    R=Matrix.Rotation(-.22,3,'Y')@Matrix.Rotation(.08,3,'X'); o=np.array([1.75,-.55,0.0])
    def sw(x,z,sx,sz,c,e=0,sy=.09): add([o+np.array(R@Vector((x,0,z)))],(sx,sy,sz),hexc(c),e,np.array(R))
    sw(0,.42,.17,1.0,'8f6bff',.8); sw(-.045,.42,.05,1.0,'d8c8ff',1.3,.1); sw(0,.98,.62,.12,'2a2340',0,.16); sw(.31,1.03,.1,.2,'f2c14e',.2,.16); sw(-.31,1.03,.1,.2,'f2c14e',.2,.16)
    sw(0,.98,.14,.16,'b79bff',2.5,.2); sw(0,1.2,.1,.34,'4a3a6a'); sw(0,1.42,.17,.15,'f2c14e',.2,.17)
else:
    # far blocky mountains
    step=1.0
    xs=np.arange(-95,96,step); ys=np.arange(30,125,step); X,Y=np.meshgrid(xs,ys); x=X.ravel(); y=Y.ravel()
    d=(y-30)/95
    side=np.clip(np.abs(x+6)/52,0,1)**1.3
    h=-15+d*13+side*13*(.35+d)+ (fbm(x,y,5,.045)-.45)*(10+44*d)+np.maximum(0,fbm(x,y,77,.03)-.52)*95*d
    if name=='volcano':
        r=np.hypot(x-30,(y-100)*.9); cone=40-r*1.0; cone=np.where(r<8,30+r*.25,cone); h=np.maximum(h*.55-4,cone-3)
    if name=='underwater': h=h*.6-3
    if name=='space': h=h*.55-5+np.maximum(0,.5-fbm(x,y,99,.07))*-12
    h=np.floor(h)
    slope=np.maximum(np.abs(np.gradient(h.reshape(X.shape),axis=1)),np.abs(np.gradient(h.reshape(X.shape),axis=0))).ravel()
    n=len(x); rock=(slope>1.6)|((h>30)&(name!='winter')&(rng.random(n)<.0))
    ctop=np.where(rock[:,None],pick(S['fs'],n,.06),pick(S['fg'],n,.05))
    if name in('spring','summer','autumn'): 
        snow=h>34+rng.normal(0,2,n); ctop[snow]=pick(['f4f8ff','e4eefb'],n,.02)[snow]
    em=np.zeros(n)
    if name=='volcano':
        lava=((np.abs(x-30+4*np.sin(y*.13))<2.2)&(y<100)&(h>-2))|(r<8)|((np.abs(fbm(x,y,55,.05)-.48)<.018)&(h<0)); ctop[lava]=hexc('ff4a08'); em[lava]=1.5
    add(np.stack([x,y,h-.5],1),step,ctop,em)
    add(np.stack([x,y,h-1-15],1),(step,step,30),np.clip(pick(S['fs'],n,.09)*(1+.12*(np.floor(h)%2)[:,None]),0,1))
    m=(~rock)&(rng.random(n)<np.clip((fbm(x,y,61,.06)-.40)*.75,0,.2))&(h<30)&(em==0)
    for a,b,c in zip(x[m],y[m],h[m]):
        t=rng.uniform(.8,1.35)
        if name in('space',):
            if rng.random()<.35: add([[a,b,c+2*t]],(1,1,4.5*t),hexc(S['pine'][rng.integers(2)]),.7,np.array(Matrix.Rotation(rng.uniform(-.3,.3),3,'Y')))
            continue
        if name=='underwater':
            for q in range(int(7*t)): add([[a+.4*math.sin(q*.7+a),b,c+q]],(.6,.6,1),pick(S['pine'],1)[0])
            continue
        if name=='volcano':
            if rng.random()<.4: add([[a,b,c+2*t]],(.4,.4,4*t),hexc('241d20'))
            continue
        add([[a,b,c+.8]],(.5,.5,1.8),hexc(S['t'][0]))
        if name in('winter','summer') :
            for q,w in enumerate((3.2,2.5,1.7,.9)): 
                add([[a,b,c+(1.7+q*1.15)*t]],(w*t,w*t,.95*t),pick(S['pine'][:1] if name=='winter' else S['pine'],1,.1)[0])
                if name=='winter': add([[a,b,c+(1.7+q*1.15+.5)*t]],(w*t*.86,w*t*.86,.25),hexc('f4f8ff'))
        else:
            cc=pick(S['pine'],1,.1)[0]; add([[a,b,c+2.7*t]],(3.2*t,3.2*t,1.9*t),cc); add([[a,b,c+4.0*t]],(2.0*t,2.0*t,1.2*t),np.clip(cc*1.08,0,1))
c=np.concatenate([b[0] for b in B]); s=np.concatenate([b[1] for b in B]); R=np.concatenate([b[2] for b in B]); col=np.concatenate([b[3] for b in B]); em=np.concatenate([b[4] for b in B])
if layer=='hill': # curve everything over a sphere
    Rad=17.0; ax=c[:,0]/Rad; ay=c[:,1]/(Rad*1.15); rr=Rad+c[:,2]
    ca,sa,cb,sb=np.cos(ax),np.sin(ax),np.cos(ay),np.sin(ay)
    P=np.stack([rr*sa,rr*ca*sb,rr*ca*cb-Rad],1)
    ex=np.stack([ca,-sa*sb,-sa*cb],1); ey=np.stack([0*ca,cb,-sb],1); ez=np.stack([sa,ca*sb,ca*cb],1)
    M=np.stack([ex,ey,ez],2); R=M@R; c=P
corner=np.array([[a,b,d] for a in(-.5,.5) for b in(-.5,.5) for d in(-.5,.5)])
vv=np.einsum('nij,nkj->nki',R,corner[None]*s[:,None])+c[:,None]
F=np.array([[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]])
nb=len(c); print(name,layer,'boxes',nb,flush=True)
faces=(F[None]+np.arange(nb)[:,None,None]*8).reshape(-1)
bpy.ops.wm.read_factory_settings(use_empty=True)
me=bpy.data.meshes.new('m'); me.vertices.add(nb*8); me.vertices.foreach_set('co',vv.reshape(-1)); me.loops.add(nb*24); me.loops.foreach_set('vertex_index',faces)
me.polygons.add(nb*6); me.polygons.foreach_set('loop_start',np.arange(nb*6)*4); me.polygons.foreach_set('use_smooth',np.zeros(nb*6,bool)); me.update(calc_edges=True)
a=me.attributes.new('Col','FLOAT_COLOR','POINT'); a.data.foreach_set('color',np.repeat(np.concatenate([col,np.ones((nb,1))],1),8,0).reshape(-1))
a=me.attributes.new('Em','FLOAT','POINT'); a.data.foreach_set('value',np.repeat(em,8))
ob=bpy.data.objects.new('m',me); sc=bpy.context.scene; sc.collection.objects.link(ob)
mt=bpy.data.materials.new('v'); mt.use_nodes=True; nt=mt.node_tree; N=nt.nodes; L=nt.links; bs=N.get('Principled BSDF') or N.new('ShaderNodeBsdfPrincipled'); out=N.get('Material Output') or N.new('ShaderNodeOutputMaterial')
at=N.new('ShaderNodeAttribute'); at.attribute_name='Col'; ae=N.new('ShaderNodeAttribute'); ae.attribute_name='Em'
L.new(at.outputs['Color'],bs.inputs['Base Color']); L.new(at.outputs['Color'],bs.inputs['Emission Color']); L.new(ae.outputs['Fac'],bs.inputs['Emission Strength']); bs.inputs['Roughness'].default_value=.75
haze=hexc(S['haze'])
if layer=='far':
    cd=N.new('ShaderNodeCameraData'); mr=N.new('ShaderNodeMapRange'); mr.inputs[1].default_value=30; mr.inputs[2].default_value=140; mr.inputs[3].default_value=S['hz']*.10; mr.inputs[4].default_value=min(.93,S['hz']*1.2)
    if name=='volcano': mr.inputs[4].default_value=.55
    e=N.new('ShaderNodeEmission'); e.inputs[0].default_value=(*haze,1); mx=N.new('ShaderNodeMixShader'); L.new(cd.outputs['View Distance'],mr.inputs[0]); L.new(mr.outputs[0],mx.inputs[0]); L.new(bs.outputs[0],mx.inputs[1]); L.new(e.outputs[0],mx.inputs[2]); L.new(mx.outputs[0],out.inputs[0])
else: L.new(bs.outputs[0],out.inputs[0])
me.materials.append(mt)
w=bpy.data.worlds.new('w'); sc.world=w; w.use_nodes=True; bg=[n for n in w.node_tree.nodes if n.type=='BACKGROUND']
bg=bg[0] if bg else w.node_tree.nodes.new('ShaderNodeBackground')
wo=[n for n in w.node_tree.nodes if n.type=='OUTPUT_WORLD']; wo=wo[0] if wo else w.node_tree.nodes.new('ShaderNodeOutputWorld'); w.node_tree.links.new(bg.outputs[0],wo.inputs[0])
bg.inputs[0].default_value=(*hexc(S['amb'][0]),1); bg.inputs[1].default_value=S['amb'][1]*.8
def sun(col,st,d,ang):
    l=bpy.data.lights.new('s','SUN'); l.color=tuple(hexc(col)); l.energy=st; l.angle=ang; o=bpy.data.objects.new('s',l); o.rotation_euler=Vector(d).to_track_quat('-Z','Y').to_euler(); sc.collection.objects.link(o)
sun(S['sun'][0],S['sun'][1]*.85,(-.75,.55,-.62) ,.05)      # key: from upper left, towards the right and away
sun(S['sun'][0],S['sun'][1]*.45,(-.5,-.9,-.5) if layer=='hill' else (-.6,-.2,-.5),.2) # rim
cam=bpy.data.cameras.new('c'); co=bpy.data.objects.new('c',cam); sc.collection.objects.link(co); sc.camera=co
cam.sensor_width=36; cam.lens=40; cam.clip_end=500
co.location=(-.55,-11.2,2.15); co.rotation_euler=(Vector((-.55,0,1.62))-co.location).to_track_quat('-Z','Y').to_euler()
r=sc.render; r.engine='CYCLES'; r.resolution_x=W; r.resolution_y=H; r.film_transparent=True; r.image_settings.file_format='PNG'; r.image_settings.color_mode='RGBA'; r.image_settings.color_depth='16'
cy=sc.cycles; cy.samples=spp; cy.use_denoising=True; cy.denoiser='OPENIMAGEDENOISE'; cy.max_bounces=5; cy.device='CPU'; cy.use_adaptive_sampling=True
sc.view_settings.view_transform='AgX'
try: sc.view_settings.look='AgX - Medium High Contrast'
except Exception as e: print(e)
sc.view_settings.exposure={'volcano':.15,'space':.25,'winter':.42}.get(name,.12)
r.filepath=f'/home/claude/menuart/raw/{name}_{layer}.png'
bpy.context.view_layer.update()
if layer=='hill':
    from bpy_extras.object_utils import world_to_camera_view as wc
    for p in((0,0,0),(0,0,1.8),(1.75,-.55,0)): q=wc(sc,co,Vector(p)); print('PT',p,round(q.x,4),round(1-q.y,4))
bpy.ops.render.render(write_still=True)
