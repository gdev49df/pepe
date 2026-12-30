import bpy, numpy as np, math
from mathutils import Vector
rng=np.random.default_rng(3); P=[]
for k in range(4):
    cx=(k%2)*26; cz=(k//2)*-11
    for j in range(7):
        r=rng.uniform(1.4,3.1); ox=(j-3)*2.5+rng.uniform(-.5,.5); r*=1-abs(j-3)*.13; oz=rng.uniform(-.2,.7)
        g=np.stack(np.meshgrid(*[np.arange(-4,4.01,.5)]*3,indexing='ij'),-1).reshape(-1,3); m=(g**2*[1,1,1.7]).sum(1)<r*r*(1+rng.normal(0,.05,len(g))); g=g[m]; g=g[g[:,2]>-.9]
        P.append(g+[cx+ox,0,cz+oz])
P=np.unique(np.round(np.concatenate(P)*2)/2,axis=0)
c=np.array([[a,b,d] for a in(-.25,.25) for b in(-.25,.25) for d in(-.25,.25)]); F=np.array([[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]])
v=(P[:,None]+c[None]).reshape(-1,3); f=(F[None]+np.arange(len(P))[:,None,None]*8).reshape(-1,4)
bpy.ops.wm.read_factory_settings(use_empty=True); me=bpy.data.meshes.new('m'); me.from_pydata(v.tolist(),[],f.tolist()); o=bpy.data.objects.new('m',me); sc=bpy.context.scene; sc.collection.objects.link(o)
mt=bpy.data.materials.new('v'); mt.use_nodes=True; b=[n for n in mt.node_tree.nodes if n.type=='BSDF_PRINCIPLED'][0]; b.inputs['Base Color'].default_value=(.93,.95,1,1); b.inputs['Roughness'].default_value=1; me.materials.append(mt)
w=bpy.data.worlds.new('w'); sc.world=w; w.use_nodes=True; g=[n for n in w.node_tree.nodes if n.type=='BACKGROUND'][0]; g.inputs[0].default_value=(.72,.82,1,1); g.inputs[1].default_value=.95
l=bpy.data.lights.new('s','SUN'); l.energy=2.4; l.angle=1.2; lo=bpy.data.objects.new('s',l); lo.rotation_euler=Vector((.5,.6,-.8)).to_track_quat('-Z','Y').to_euler(); sc.collection.objects.link(lo)
ca=bpy.data.cameras.new('c'); co=bpy.data.objects.new('c',ca); sc.collection.objects.link(co); sc.camera=co; ca.type='ORTHO'; ca.ortho_scale=52; co.location=(13,-60,-5); co.rotation_euler=(math.pi/2,0,0)
r=sc.render; r.engine='CYCLES'; r.resolution_x=1536; r.resolution_y=640; r.film_transparent=True; r.image_settings.color_mode='RGBA'; sc.cycles.samples=32; sc.cycles.use_denoising=True; sc.view_settings.view_transform='Standard'; r.filepath='/home/claude/menuart/clouds.png'; bpy.ops.render.render(write_still=True)
