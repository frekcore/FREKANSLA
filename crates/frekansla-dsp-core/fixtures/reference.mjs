import { readFileSync, writeFileSync } from 'node:fs';

// Synthetic independent scalar oracle; no FMS source or browser runtime.
function buildVectors(){
 const f=Math.fround, min=2**-126, clean=x=>{x=f(x);return Number.isFinite(x)&&Math.abs(x)>=min?x:0;};
 const g=x=>Math.max(0,clean(x)), gain=(x,v)=>clean(clean(x)*g(v));
 const coef=p=>p<=0?[1,0]:p>=1?[0,1]:[Math.cos(p*Math.PI/2),Math.sin(p*Math.PI/2)];
 const scenarios=[
 ["stereo-center","s",1,1,48000,0,0,[[.25,-.5],[1,-1]]],
 ["stereo-left","s",1.5,1.5,48000,0,-1,[[.5,.25],[.5,-.5]]],
 ["stereo-right","s",1,1,48000,0,1,[[.25,.5],[-.5,.5]]],
 ["stereo-partial","s",.7,.7,44100,.02,-.35,[[.4,.8],[-.3,.25]]],
 ["mono-center","m",1,1,48000,0,0,[[1,0],[-.5,0]]],
 ["mono-edge","m",1,1,48000,0,1,[[.5,0],[0,0]]],
 ["smoothing","s",0,1,48000,.02,0,Array.from({length:16},()=>[1,-1])],
 ["smoothing-down","s",1,0,44100,.05,.6,Array.from({length:16},()=>[.5,-.25])],
 ["nonfinite","s",1,1,48000,0,NaN,[[NaN,Infinity],[-Infinity,.5],[2**-140,-(2**-140)]]],
 ["bad-target","s",1,Infinity,48000,0,-Infinity,[[1,1]]],
 ["over-range","s",2,2,48000,0,0,[[3.4028234663852886e38,2],[1,1]]],
 ["invalid-time","m",0,1,0,.02,-1,[[1,0]]]];
 const fmt=x=>Number.isNaN(x)?"NaN":x===Infinity?"inf":x===-Infinity?"-inf":String(x);
 let rows=["case\tmode\tinitial\ttarget\trate\tseconds\tpan\tleft\tright\tout_l\tout_r\tpeak\trms"];
 for(const [name,mode,initial,target,rate,seconds,p,frames] of scenarios){
   const duration=rate*seconds, a=Number.isFinite(rate)&&Number.isFinite(seconds)&&rate>0&&seconds>0&&Number.isFinite(duration)&&duration>0?Math.exp(-1/duration):0;
   let current=a===0?g(target):g(initial);const pan=Math.min(1,Math.max(-1,clean(p)));
   for(const [rawL,rawR] of frames){
     const l=gain(rawL,clean(current)),r=gain(rawR,clean(current));current=g(target)+(current-g(target))*a;
     let out;if(mode==="m"){const [c,s]=coef((pan+1)*.5);out=[clean(l*c),clean(l*s)];}else{const [c,s]=coef(pan<=0?pan+1:pan);out=pan<=0?[clean(l+r*c),clean(r*s)]:[clean(l*c),clean(r+l*s)];}
     const peak=Math.max(Math.abs(out[0]),Math.abs(out[1])),rms=clean(Math.sqrt((out[0]**2+out[1]**2)/2));
     rows.push([name,mode,...[initial,target,rate,seconds,p,rawL,rawR,...out,peak,rms].map(fmt)].join("\t"));
   }
 }
 return rows.join("\n")+"\n";
}

const path = new URL('./vectors.tsv', import.meta.url);
const generated = buildVectors();
if (process.argv.includes('--write')) writeFileSync(path, generated);
else if (readFileSync(path, 'utf8') !== generated) throw new Error('Golden vectors differ');
console.log('Reference vectors:', generated.trim().split('\n').length - 1);
