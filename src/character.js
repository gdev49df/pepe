"use strict";
const CharacterView=(()=>{
  // Pixel-textured 3D character and hats: one hidden WebGL canvas, copied to every canvas[data-character] on screen.
  const V={hat:'',accent:'#3358d4',skin:'',fps:60,look:{x:0,y:0},cam:{pitch:10,yaw:26,zoom:1.05,spin:false}};
  const rad=Math.PI/180;
  const mul=(a,b)=>{const o=new Float32Array(16);for(let c=0;c<4;c++)for(let r=0;r<4;r++)o[c*4+r]=a[r]*b[c*4]+a[4+r]*b[c*4+1]+a[8+r]*b[c*4+2]+a[12+r]*b[c*4+3];return o;};
  const T=(x,y,z)=>new Float32Array([1,0,0,0,0,1,0,0,0,0,1,0,x,y,z,1]);
  const RX=a=>{const c=Math.cos(a),s=Math.sin(a);return new Float32Array([1,0,0,0,0,c,s,0,0,-s,c,0,0,0,0,1]);};
  const RY=a=>{const c=Math.cos(a),s=Math.sin(a);return new Float32Array([c,0,-s,0,0,1,0,0,s,0,c,0,0,0,0,1]);};
  const RZ=a=>{const c=Math.cos(a),s=Math.sin(a);return new Float32Array([c,s,0,0,-s,c,0,0,0,0,1,0,0,0,0,1]);};
  const chain=(...m)=>m.reduce(mul);
  const at=(m,p,w=1)=>[0,1,2].map(i=>m[i]*p[0]+m[4+i]*p[1]+m[8+i]*p[2]+m[12+i]*w);
  // faces: north(-z) south west east up down; uv = [u0,v0,u1,v1] as seen from outside
  const NORM=[[0,0,-1],[0,0,1],[-1,0,0],[1,0,0],[0,1,0],[0,-1,0]];
  function box(out,a,b,uvs,m,em){
    const [x0,y0,z0]=a,[x1,y1,z1]=b;
    const P=[[[x1,y1,z0],[x0,y1,z0],[x0,y0,z0],[x1,y0,z0]],[[x0,y1,z1],[x1,y1,z1],[x1,y0,z1],[x0,y0,z1]],
      [[x0,y1,z0],[x0,y1,z1],[x0,y0,z1],[x0,y0,z0]],[[x1,y1,z1],[x1,y1,z0],[x1,y0,z0],[x1,y0,z1]],
      [[x0,y1,z0],[x1,y1,z0],[x1,y1,z1],[x0,y1,z1]],[[x0,y0,z1],[x1,y0,z1],[x1,y0,z0],[x0,y0,z0]]];
    for(let i=0;i<6;i++){const [u0,v0,u1,v1]=uvs[i];if(u0===u1||v0===v1)continue;
      const n=at(m,NORM[i],0),q=P[i].map(p=>at(m,p)),t=[[u0,v0],[u1,v0],[u1,v1],[u0,v1]];
      for(const k of [0,1,2,0,2,3])out.push(...q[k],...n,...t[k],em);}}
  const I=T(0,0,0);
  function skinBox(out,x,y,z,w,h,d,u,v,grow,mirror){
    const e=(a,b,ww,hh)=>[(a+.02)/64,(b+.02)/64,(a+ww-.02)/64,(b+hh-.02)/64], flip=q=>[q[2],q[1],q[0],q[3]];
    let right=e(u,v+d,d,h),front=e(u+d,v+d,w,h),left=e(u+d+w,v+d,d,h),back=e(u+2*d+w,v+d,w,h),top=e(u+d,v,w,d),bot=e(u+d+w,v,w,d);
    top=[top[2],top[3],top[0],top[1]];bot=flip(bot);
    if(mirror){[right,left]=[flip(left),flip(right)];front=flip(front);back=flip(back);top=flip(top);bot=flip(bot);}
    box(out,[x-grow,y-grow,z-grow],[x+w+grow,y+h+grow,z+d+grow],[front,back,left,right,top,bot],I,0);}
  function bodyParts(slim,old){
    const p={head:[],hair:[],body:[],armR:[],armL:[],legR:[],legL:[]},a=slim?3:4;
    skinBox(p.head,-4,0,-4,8,8,8,0,0,0);skinBox(p.hair,-4,0,-4,8,8,8,32,0,.45);
    skinBox(p.body,-4,12,-2,8,12,4,16,16,0);
    skinBox(p.armR,0,-10,-2,a,12,4,40,16,0);skinBox(p.legR,-2,-12,-2,4,12,4,0,16,0);
    if(old){skinBox(p.armL,-a,-10,-2,a,12,4,40,16,0,true);skinBox(p.legL,-2,-12,-2,4,12,4,0,16,0,true);}
    else{skinBox(p.armL,-a,-10,-2,a,12,4,32,48,0);skinBox(p.legL,-2,-12,-2,4,12,4,16,48,0);
      skinBox(p.body,-4,12,-2,8,12,4,16,32,.25);skinBox(p.armR,0,-10,-2,a,12,4,40,32,.25);skinBox(p.armL,-a,-10,-2,a,12,4,48,48,.25);
      skinBox(p.legR,-2,-12,-2,4,12,4,0,32,.22);skinBox(p.legL,-2,-12,-2,4,12,4,0,48,.22);}
    return p;}
  // Hats that look oversized on the player: [width and depth, height], shrunk around the upper head.
  const FIT={'sun-crown':[.84,.68],'magma-witch':[.8,.72]};
  function hatMesh(id){const out=[],[kx,ky]=FIT[id]||[1,1];
    for(const e of HAT_MODELS[id][1]){const o=e.slice(9,12),uv=[];for(let i=0;i<6;i++)uv.push(e.slice(13+i*4,17+i*4).map(x=>x/16));
      const m=chain(T(0,6,0),new Float32Array([kx,0,0,0,0,ky,0,0,0,0,kx,0,0,0,0,1]),T(0,-6,0),T(0,4,0),new Float32Array([1.075,0,0,0,0,1.075,0,0,0,0,1.075,0,0,0,0,1]),T(-8,-8,-8),T(...o),RZ(e[8]*rad),RY(e[7]*rad),RX(e[6]*rad),T(-o[0],-o[1],-o[2]));
      box(out,e.slice(0,3),e.slice(3,6),uv,m,e[12]/15);}
    return out;}
  // Own character: young pilot in a dark flight jacket. The star and trims follow the accent colour.
  function paintSkin(acc){
    const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d');let seed=7;
    const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;
    const hex=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16));
    const px=(x,y,col,vary=.05)=>{const k=1+(rnd()-.5)*2*vary,q=typeof col==='string'?hex(col):col;g.fillStyle='rgb('+q.map(v=>Math.max(0,Math.min(255,Math.round(v*k))))+')';g.fillRect(x,y,1,1);};
    const fill=(x,y,w,h,col,vary)=>{for(let j=0;j<h;j++)for(let i=0;i<w;i++)px(x+i,y+j,col,vary);};
    const art=(x,y,rows,pal,vary)=>rows.forEach((r,j)=>[...r].forEach((ch,i)=>{if(pal[ch])px(x+i,y+j,pal[ch],vary);}));
    const S='#e9b694',S2='#d79c7b',S3='#c98a6b',H='#3a4a72',H2='#2b3858',H3='#5a70a6',J='#3b4460',J2='#2f364d',W='#e4e7ee',W2='#c3c8d6',P='#4a5062',P2='#3d4252',B='#e2e5ec',B2='#4a5061';
    const pal={s:S,d:S2,n:S3,h:H,k:H2,l:H3,w:'#f7f8fb',e:'#2f6fd0',p:'#16305f',m:'#b5705a',j:J,q:J2,W,V:W2,a:acc,t:P,u:P2,b:B,c:B2};
    fill(8,0,8,8,H,.13);art(9,1,['llhhl','hlhll','hhlhh'],pal,.08);fill(16,0,8,8,S2,.04);
    art(0,8,['hhhhhhhh','hhkhhhhl','khhhhhhh','khhhhhhs','kkhhhsss','kkkhssds','kkkddsss','kkddddds'],pal,.06);
    art(8,8,['hhlhhhhh','hllhhhlh','hhhshhhh','hsssshsh','swpsspws','ssssdsss','dsmmmsss','ddsssssd'],{...pal,p:'#2f6fd0'},.04);
    art(16,8,['hhhhhhhh','lhhhhkhh','hhhhhhhk','shhhhhhk','ssshhhkk','sdsshkkk','sssddkkk','sdddddkk'],pal,.06);
    fill(24,8,8,5,H,.13);fill(24,13,8,2,H2,.1);fill(24,15,8,1,S2,.04);
    // fringe on the outer layer
    art(40,8,['hlhhhlhh','hhhlhhhh','h.hh.hhl','h....h.h'],pal,.08);art(32,8,['hhhhhhhh','hhhhhhhh','hhhhhhhh','hhhhhh..','hhhhh...'],pal,.1);art(48,8,['hhhhhhhh','hhhhhhhh','hhhhhhhh','..hhhhhh','...hhhhh'],pal,.1);
    fill(56,8,8,6,H,.13);fill(40,0,8,8,H,.13);art(41,2,['lh.lhl','hhlhhh'],pal,.08);
    // jacket
    fill(20,16,8,4,J,.08);fill(28,16,8,4,P2,.05);fill(16,20,4,12,J2,.09);fill(28,20,4,12,J2,.09);fill(32,20,8,12,J,.09);
    art(20,20,['WjVssVjW','WjjVVjjW','jjjWVjjj','jajWVjjj','aaaWVjqj','jajWVjjj','jjjWVjjj','qjjWVjjq','jjjWVjjj','jqqWVqqj','jjjWVjjj','cccaacca'.slice(0,8)],pal,.07);
    art(32,20,['WjjjjjjW','WjjjjjjW','jjjaajjj','jjjaajjj','jaaaaaaj','jjaaaajj','jjaaaajj','jjajjajj','jjjjjjjj','jqqqqqqj','jjjjjjjj','cccccccc'],pal,.07);
    for(const x of[16,28])fill(x,31,4,1,B2,.05);
    // arms
    const arm=(x,y)=>{fill(x+4,y,4,4,W,.05);fill(x+8,y,4,4,B2,.08);fill(x,y+4,16,12,J,.09);fill(x,y+4,16,2,W,.05);fill(x,y+6,16,1,acc,.06);fill(x,y+10,16,1,J2,.06);fill(x,y+12,16,1,W2,.04);fill(x,y+13,16,3,B2,.1);};
    arm(40,16);arm(32,48);
    const leg=(x,y)=>{fill(x+4,y,4,4,P,.07);fill(x+8,y,4,4,B2,.08);fill(x,y+4,16,12,P,.08);fill(x+3,y+4,1,8,P2,.05);fill(x+5,y+8,2,2,P2,.05);fill(x,y+12,16,1,acc,.06);fill(x,y+13,16,2,B,.05);fill(x,y+15,16,1,B2,.05);};
    leg(0,16);leg(16,48);
    return c;}
  let gl,cv,prog,shad,fbo,depth,locs={},meshes={},tex={},skinMesh=null,skinKey='',failed=false;
  const SIZE=1024;
  const HEAD='#version 300 es\nprecision highp float;precision highp sampler2DShadow;';
  function program(vs,fs){const p=gl.createProgram();for(const[t,s]of[[gl.VERTEX_SHADER,vs],[gl.FRAGMENT_SHADER,fs]]){const h=gl.createShader(t);gl.shaderSource(h,HEAD+s);gl.compileShader(h);if(!gl.getShaderParameter(h,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(h));gl.attachShader(p,h);}
    ['p','n','t','e'].forEach((a,i)=>gl.bindAttribLocation(p,i,a));gl.linkProgram(p);
    const l={};for(let i=0,n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i<n;i++){const u=gl.getActiveUniform(p,i).name;l[u]=gl.getUniformLocation(p,u);}return{p,l};}
  function init(){
    cv=document.createElement('canvas');gl=cv.getContext('webgl2',{alpha:true,antialias:true,premultipliedAlpha:true,preserveDrawingBuffer:true});
    if(!gl)throw new Error('no webgl2');
    prog=program('in vec3 p;in vec3 n;in vec2 t;in float e;uniform mat4 M,VV,PP,LL;out vec3 N,Q;out vec2 U;out float E;out vec4 S;void main(){vec4 w=M*vec4(p,1.);vec4 v=VV*w;N=mat3(VV)*mat3(M)*n;Q=v.xyz;U=t;E=e;S=LL*(w+vec4(normalize(mat3(M)*n)*.12,0.));gl_Position=PP*v;}',
      `in vec3 N,Q;in vec2 U;in float E;in vec4 S;uniform sampler2D tex;uniform sampler2DShadow sh;uniform vec3 L,rim;uniform float mode;out vec4 o;
      void main(){vec4 c=texture(tex,U);if(c.a<.1)discard;
        if(mode>.5){float k=E*c.a;o=vec4(c.rgb*k,k);return;}
        vec3 n=normalize(N),v=normalize(-Q);vec3 s=S.xyz/S.w*.5+.5;float lit=0.;
        for(int x=-1;x<=1;x++)for(int y=-1;y<=1;y++)lit+=texture(sh,vec3(s.xy+vec2(x,y)*1.3/${SIZE}.,s.z-.0012));lit/=9.;
        float key=max(dot(n,L),0.)*lit;
        vec3 amb=mix(vec3(.42,.43,.52),vec3(.70,.72,.80),n.y*.5+.5);
        float side=max(dot(n,normalize(vec3(.9,.15,.1))),0.);
        float r=pow(1.-max(dot(n,v),0.),3.);
        vec3 col=c.rgb*(amb+vec3(1.,.95,.86)*key*.95+rim*side*.28)+rim*r*.12*(.4+c.rgb);
        col=mix(col,c.rgb*1.12+.04,E);o=vec4(col,1.);}`);
    shad=program('in vec3 p;in vec3 n;in vec2 t;in float e;uniform mat4 M,LL;out vec2 U;void main(){U=t+(n.xy+e)*0.;gl_Position=LL*M*vec4(p,1.);}','in vec2 U;uniform sampler2D tex;out vec4 o;void main(){if(texture(tex,U).a<.1)discard;o=vec4(1.);}');
    depth=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,depth);gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,SIZE,SIZE);
    for(const[k,v]of[[gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE],[gl.TEXTURE_COMPARE_FUNC,gl.LEQUAL],[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],[gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]])gl.texParameteri(gl.TEXTURE_2D,k,v);
    fbo=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,depth,0);gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.enable(gl.DEPTH_TEST);}
  function upload(verts){const vao=gl.createVertexArray();gl.bindVertexArray(vao);gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(verts),gl.STATIC_DRAW);
    [[3,0],[3,12],[2,24],[1,32]].forEach(([n,o],i)=>{gl.enableVertexAttribArray(i);gl.vertexAttribPointer(i,n,gl.FLOAT,false,36,o);});return{vao,n:verts.length/9};}
  function texture(src){const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,src);
    for(const k of[gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,k,gl.NEAREST);for(const k of[gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,k,gl.CLAMP_TO_EDGE);return t;}
  function useHat(id){if(!id||!HAT_MODELS[id])return null;if(!meshes[id]){const verts=hatMesh(id);let top=8,bb=[-5,5,-5,5];for(let i=0;i<verts.length;i+=9){top=Math.max(top,verts[i+1]);bb=[Math.min(bb[0],verts[i]),Math.max(bb[1],verts[i]),Math.min(bb[2],verts[i+2]),Math.max(bb[3],verts[i+2])];}
      const h=meshes[id]={mesh:upload(verts),tex:null,top,bb};const im=new Image();im.onload=()=>{h.tex=texture(im);};im.src='data:image/png;base64,'+HAT_MODELS[id][0];}
    return meshes[id].tex?meshes[id]:null;}
  function setSkin(src,slim,old){const parts=bodyParts(slim,old);if(skinMesh){gl.deleteTexture(skinMesh.tex);}skinMesh={tex:texture(src)};for(const k in parts)skinMesh[k]=parts[k].length?upload(parts[k]):null;}
  function useSkin(){const key=V.skin?'s'+V.skin.length+V.skin.slice(-40):'a'+V.accent;if(key===skinKey)return;skinKey=key;
    if(!V.skin){setSkin(paintSkin(V.accent),false,false);return;}
    if(!skinMesh)setSkin(paintSkin(V.accent),false,false);
    const im=new Image();im.onload=()=>{if(key!==skinKey)return;const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d',{willReadFrequently:true});g.drawImage(im,0,0);
      const old=im.height<64;setSkin(c,!old&&g.getImageData(54,20,1,1).data[3]===0,old);};im.src=V.skin;}
  const hexRgb=h=>[1,3,5].map(i=>parseInt(h.substr(i,2),16)/255);
  const ease=new WeakMap(),calm=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches;
  function draw(c,now){
    const w=c.clientWidth,h=c.clientHeight;if(!w||!h)return;
    const k=Math.min(2,Math.max(1,window.devicePixelRatio||1)*1.25),W=Math.round(w*k),H=Math.round(h*k);
    if(c.width!==W||c.height!==H){c.width=W;c.height=H;}
    if(cv.width!==W||cv.height!==H){cv.width=W;cv.height=H;}
    useSkin();const hat=useHat(V.hat),home=c.dataset.character==='home',thumb=c.dataset.character==='thumb',t=calm||thumb?0:now/1000;
    let e=ease.get(c);if(!e){e={yaw:home?0:V.cam.yaw,pitch:home?0:V.cam.pitch,zoom:home?1:V.cam.zoom,top:hat?hat.top:9,spin:0,last:now};ease.set(c,e);}
    const dt=Math.min(.1,(now-e.last)/1000);e.last=now;const f=1-Math.exp(-dt*(home?9:16)),to=(key,v)=>e[key]+=(v-e[key])*f;
    to('yaw',home?V.look.y:V.cam.yaw);to('pitch',home?V.look.x:V.cam.pitch);to('zoom',home?1:V.cam.zoom);to('top',hat?hat.top:9);
    if(!home&&V.cam.spin)e.spin+=dt*45;
    // framing: home is a bust, the shop shows the whole figure when zoomed out
    const fov=26*rad,topY=24+e.top+1.2;let mid,span;
    if(home||thumb){const low=thumb?21:17,high=thumb?topY:topY-.6;span=(high-low)*(home?1.45:1);mid=(high+low)/2-(home?1.6:0);}
    else{const z=(e.zoom-.6)/.6,low=Math.max(-1.5,-1.5+Math.min(1.6,z)*17);span=topY-low+1;mid=(topY+low)/2;if(z>1)span/=1+(z-1)*.7;}
    const yaw=(home?e.yaw*.45-14:e.yaw+e.spin)*rad,pitch=(home?4+e.pitch*.25:e.pitch)*rad,rot=mul(RX(pitch),RY(yaw+Math.PI));
    const bb=hat?hat.bb:[-5,5,-5,5];let xl=-8.5,xr=8.5;for(const x of[bb[0],bb[1]])for(const z of[bb[2],bb[3]]){const q=rot[0]*x+rot[8]*z;xl=Math.min(xl,q);xr=Math.max(xr,q);}
    if(e.xl===undefined){e.xl=xl;e.xr=xr;}to('xl',xl);to('xr',xr);
    const asp=W/H,zoomed=!home&&!thumb&&e.zoom>1.2,cx=(e.xl+e.xr)/2,wide=(e.xr-e.xl)*(zoomed?.8:1.1),dist=Math.max(span,wide/asp)/2/Math.tan(fov/2)+6;
    const s=1/Math.tan(fov/2),n=4,fr=400,PP=new Float32Array([s/asp,0,0,0,0,s,0,0,0,0,(fr+n)/(n-fr),-1,0,0,2*fr*n/(n-fr),0]);
    const VV=chain(T(-cx,0,-dist),rot,T(0,-mid,0));
    const Lv=[-.34,.62,.72],ll=Math.hypot(...Lv),Ln=Lv.map(v=>v/ll);
    const Lw=[0,1,2].map(i=>rot[i*4]*Ln[0]+rot[i*4+1]*Ln[1]+rot[i*4+2]*Ln[2]);
    // light camera
    const up=Math.abs(Lw[1])>.95?[0,0,1]:[0,1,0],cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],norm=a=>{const q=Math.hypot(...a);return a.map(v=>v/q);};
    const X=norm(cross(up,Lw)),Y=cross(Lw,X),C=[0,26,0],R=34,dot=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
    const LL=new Float32Array([X[0]/R,Y[0]/R,-Lw[0]/R,0,X[1]/R,Y[1]/R,-Lw[1]/R,0,X[2]/R,Y[2]/R,-Lw[2]/R,0,-dot(X,C)/R,-dot(Y,C)/R,dot(Lw,C)/R,1]);
    const br=Math.sin(t*1.7),headM=chain(T(0,24+br*.12,0),RY((home?e.yaw*.55:Math.sin(t*.6)*4)*rad),RX((home?-e.pitch*.6:Math.sin(t*.9)*1.5)*rad));
    const sway=(2.5+br*1.6)*rad,swing=Math.sin(t*1.1)*2.5*rad;
    const list=[[skinMesh.body,T(0,br*.06,0)],[skinMesh.armR,chain(T(4,22+br*.1,0),RX(swing),RZ(sway))],[skinMesh.armL,chain(T(-4,22+br*.1,0),RX(-swing),RZ(-sway))],[skinMesh.legR,T(2,12,0)],[skinMesh.legL,T(-2,12,0)],[skinMesh.head,headM]].map(x=>[...x,skinMesh.tex]);
    if(hat)list.push([hat.mesh,headM,hat.tex]);else if(skinMesh.hair)list.push([skinMesh.hair,headM,skinMesh.tex]);
    const pass=q=>{for(const[m,M,tx]of list){if(!m)continue;gl.uniformMatrix4fv(q.l.M,false,M);gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tx);gl.bindVertexArray(m.vao);gl.drawArrays(gl.TRIANGLES,0,m.n);}};
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,null);
    gl.bindFramebuffer(gl.FRAMEBUFFER,fbo);gl.viewport(0,0,SIZE,SIZE);gl.clear(gl.DEPTH_BUFFER_BIT);gl.useProgram(shad.p);gl.uniformMatrix4fv(shad.l.LL,false,LL);gl.uniform1i(shad.l.tex,0);pass(shad);
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.viewport(0,0,W,H);gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
    gl.useProgram(prog.p);const l=prog.l;gl.uniformMatrix4fv(l.VV,false,VV);gl.uniformMatrix4fv(l.PP,false,PP);gl.uniformMatrix4fv(l.LL,false,LL);gl.uniform3fv(l.L,Ln);gl.uniform3fv(l.rim,hexRgb(V.accent).map(v=>.35+v*.65));gl.uniform1i(l.tex,0);gl.uniform1i(l.sh,1);gl.uniform1f(l.mode,0);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,depth);pass(prog);
    const g=c.getContext('2d');g.setTransform(1,0,0,1,0,0);g.globalCompositeOperation='source-over';g.clearRect(0,0,W,H);
    if(!home&&!thumb){const p=at(VV,[0,-.2,0]),q=s/-p[2]*H/2,fx=W/2+p[0]*q,fy=H/2-p[1]*q;if(fy<H+40){const r=10*q;g.save();g.translate(fx,fy);g.scale(1,Math.max(.12,Math.abs(Math.sin(pitch))));const gr=g.createRadialGradient(0,0,0,0,0,r);gr.addColorStop(0,'rgba(0,0,0,.75)');gr.addColorStop(1,'rgba(0,0,0,0)');g.fillStyle=gr;g.fillRect(-r,-r,2*r,2*r);g.restore();}}
    g.drawImage(cv,0,0);
    if(hat){gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);gl.uniform1f(l.mode,1);pass(prog);
      g.globalCompositeOperation='lighter';g.globalAlpha=.55;g.filter='blur('+Math.round(H/60)+'px)';g.drawImage(cv,0,0);g.filter='blur('+Math.round(H/20)+'px)';g.drawImage(cv,0,0);g.filter='none';g.globalAlpha=1;}
  }
  let last=0;
  function loop(now){requestAnimationFrame(loop);if(failed||now-last<(V.fps<60?31:0))return;last=now;
    const list=document.querySelectorAll('canvas[data-character]');if(!list.length)return;
    try{if(!gl)init();if(gl.isContextLost()){gl=null;meshes={};skinMesh=null;skinKey='';return;}list.forEach(c=>draw(c,now));}
    catch(err){failed=true;console.error('CharacterView',err);list.forEach(c=>{const g=c.getContext('2d');c.width=c.clientWidth;c.height=c.clientHeight;g.fillStyle='#8e8e93';g.font='13px sans-serif';g.textAlign='center';g.fillText('3D недоступно: включите ускорение видеокарты',c.width/2,c.height/2);});}}
  V.start=()=>{if(!V.on){V.on=true;requestAnimationFrame(loop);}};
  // A skin the way Minecraft shows it: 64×64 or old 64×32, HD skins are scaled down.
  // Old skins often have a solid hat layer (a black box on the head), and some skins have holes in the body.
  V.cleanSkin=image=>{const k=image.width/64;if(!Number.isInteger(k)||k<1||k>32||(image.height!==image.width&&image.height*2!==image.width))return '';
    const h=image.height/k,c=document.createElement('canvas');c.width=64;c.height=h;const g=c.getContext('2d',{willReadFrequently:true});
    g.imageSmoothingEnabled=false;g.drawImage(image,0,0,64,h);
    const data=g.getImageData(0,0,64,h),px=data.data,each=(x0,y0,x1,y1,act)=>{for(let y=y0;y<Math.min(y1,h);y++)for(let x=x0;x<x1;x++)act((y*64+x)*4+3);};
    if(h===32){let solid=true;each(32,0,64,16,i=>{if(px[i]<128)solid=false;});if(solid)each(32,0,64,16,i=>px[i]=0);}
    // Head, body and legs are always solid in the game. Arms are left alone: their empty column marks a slim skin.
    for(const r of[[8,0,24,8],[0,8,32,16],[0,16,16,32],[16,16,40,32],[16,48,32,64]])each(...r,i=>px[i]=255);
    g.putImageData(data,0,0);return c.toDataURL('image/png');};
  V.readSkin=file=>new Promise((ok,no)=>{const r=new FileReader();r.onerror=()=>no('Не удалось прочитать файл');r.onload=()=>{const im=new Image();im.onerror=()=>no('Это не картинка');im.onload=()=>{const skin=V.cleanSkin(im);skin?ok(skin):no('Это не скин. Нужна картинка 64×64 или 64×32 (можно HD).');};im.src=r.result;};r.readAsDataURL(file);});
  return V;
})();
