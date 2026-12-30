import json,re,numpy as np
from PIL import Image, ImageFilter
R='/home/claude/menuart/raw/'; T='/home/claude/pepe/menu-mod/common/src/main/resources/assets/exclusivemenu/textures/menu/'
src=open('/home/claude/pepe/menu-mod/common/src/main/java/dev/gdev/exclusivemenu/core/Scene.java').read()
sky={m[0]:[tuple(int(c[i:i+2],16) for i in(0,2,4)) for c in m[1:]] for m in re.findall(r'\("(\w+)", "[^"]+", "[^"]+", 0x(\w+), 0x(\w+), 0x(\w+)',src)}
def pre(im): a=np.asarray(im).astype(np.float32); a[...,:3]*=a[...,3:]/255; return a
def blur(a,r):
    n=int(r*3)+1; k=np.exp(-np.arange(-n,n+1)**2/(2*r*r)); k=(k/k.sum()).astype(np.float32)
    for ax in(0,1):
        q=np.pad(a,[(n,n) if i==ax else (0,0) for i in range(3)],mode='edge'); L=a.shape[ax]
        a=sum(w*np.take(q,range(i,i+L),axis=ax) for i,w in enumerate(k))
    return a
def un(a): 
    al=a[...,3:]; b=blur(a,6); base=np.where(b[...,3:]>.05,b[...,:3]/np.maximum(b[...,3:],.05)*255,150)
    rgb=np.where(al>2,a[...,:3]/np.maximum(al,1e-3)*255,base); return Image.fromarray(np.clip(np.concatenate([rgb,al],-1)+.5,0,255).astype('uint8'))
th=Image.new('RGB',(1024,288))
for i,n in enumerate(sky):
    hill=Image.open(R+n+'_hill.png').convert('RGBA'); far=Image.open(R+n+'_far.png').convert('RGBA')
    hw=min(2048,hill.width); hill=un(pre(hill.resize((hw,hw*9//16),Image.LANCZOS))); f=pre(far.resize((min(1600,far.width),min(1600,far.width)*9//16),Image.LANCZOS)); far=un(blur(f,far.width/1000*1.1))
    hill.save(T+n+'_hill.png',optimize=True); far.save(T+n+'_far.png',optimize=True)
    t=np.linspace(0,1,144)[:,None]; s=np.array(sky[n],float); g=np.where(t<.27,s[0]+(s[1]-s[0])*t/.27,np.where(t<.52,s[1]+(s[2]-s[1])*(t-.27)/.25,s[2])); im=Image.fromarray(np.repeat(g[:,None],256,1).astype('uint8')).convert('RGBA')
    for l in(far,hill): im.alpha_composite(l.resize((256,144),Image.LANCZOS))
    th.paste(im.convert('RGB'),(i%4*256,i//4*144))
th.save(T+'thumbs.png',optimize=True)
