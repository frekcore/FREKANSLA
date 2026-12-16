import {renderRustOffline,canAttemptOfflineWorklet} from "./offline.mjs";
const rate=44100;
let module;
const pcm=x=>Math.trunc(Math.max(-1,Math.min(1,x))*(x<0?32768:32767));
function compare(a,b){
 let max=0,pcmMax=0,rms=0,first=null,worst={channel:0,frame:0},badFrames=0;
 for(let c=0;c<2;c++){
  const x=a.getChannelData(c),y=b.getChannelData(c);
  if(x.length!==y.length)throw Error("length mismatch");
  for(let i=0;i<x.length;i++){
   const d=Math.abs(x[i]-y[i]),pd=Math.abs(pcm(x[i])-pcm(y[i]));
   if(!Number.isFinite(d))throw Error("non-finite sample");
   rms+=d*d;pcmMax=Math.max(pcmMax,pd);
   if(d>max){max=d;worst={channel:c,frame:i};}
   if(d>2e-6||pd>1){badFrames++;if(first===null)first={channel:c,frame:i};}
  }
 }
 const windowAt=({channel,frame})=>{const lo=Math.max(0,frame-16),hi=Math.min(a.length,frame+17);return {channel,start:lo,native:Array.from(a.getChannelData(channel).subarray(lo,hi)),candidate:Array.from(b.getChannelData(channel).subarray(lo,hi))};};
 return {pass:max<=2e-6&&pcmMax<=1,max,pcmMax,rms:Math.sqrt(rms/(2*a.length)),badFrames,first,worst,windows:first?[windowAt(first),windowAt(worst)]:[]};
}
function fixture({seed,kind}){
 const historical=kind==="historical",seconds=historical?30:.19,count=historical?8:4;
 const ctx=new OfflineAudioContext(2,Math.ceil(seconds*rate),rate),buffers={},tracks=[];
 let state=seed>>>0;
 function random(){state^=state<<13;state^=state>>>17;state^=state<<5;return (state>>>0)/4294967296;}
 for(let i=0;i<count;i++){
  const ch=1+i%2,offset=historical?i*.005:((kind==="aligned"?128:127)+i*(kind==="aligned"?128:113))/rate;
  const sourceIn=historical?.002:(kind==="aligned"?128:31+i)/rate;
  const b=ctx.createBuffer(ch,Math.ceil((seconds+sourceIn)*rate),rate);
  for(let c=0;c<ch;c++){
   const a=b.getChannelData(c);
   for(let k=0;k<a.length;k++)a[k]=historical?.03*Math.sin(2*Math.PI*(110+i*13+c*7)*k/rate):kind==="impulse"?(k%257===0?.125*(c+1):0):.08*(2*random()-1);
  }
  buffers[String(i)]=b;tracks.push({asset_id:String(i),gain:.5+i%3*.25,pan:(i%5-2)/2,offset,sourceIn,sourceDuration:seconds-offset});
 }
 return {seed,kind,seconds,buffers,tracks};
}
const ctxFor=f=>new OfflineAudioContext(2,Math.ceil(f.seconds*rate),rate);
async function native(f,tracks=f.tracks,stage="pan"){
 const ctx=ctxFor(f);
 for(const t of tracks){
  const s=ctx.createBufferSource();s.buffer=f.buffers[t.asset_id];
  if(stage==="source")s.connect(ctx.destination);
  else {const g=ctx.createGain();g.gain.value=t.gain;s.connect(g);
   if(stage==="gain")g.connect(ctx.destination);
   else{const p=ctx.createStereoPanner();p.pan.value=t.pan;g.connect(p).connect(ctx.destination);}}
  s.start(t.offset,t.sourceIn,t.sourceDuration);
 }
 return ctx.startRendering();
}
function stats(b){return Array.from({length:2},(_,c)=>{const a=b.getChannelData(c);let peak=0,sum=0,first=-1;for(let i=0;i<a.length;i++){const x=a[i];if(x!==0&&first<0)first=i;peak=Math.max(peak,Math.abs(x));sum+=x*x;}return {peak,rms:Math.sqrt(sum/a.length),first};});}
async function worklet(f,tracks,planar,trace=false){
 const traces=[];
 let index=0;
 const NodeClass=class extends AudioWorkletNode{
  constructor(ctx,name,opt){super(ctx,name,{...opt,processorOptions:{...opt.processorOptions,traceTrack:index++}});if(trace)this.port.addEventListener("message",e=>{if(e.data?.type==="trace")traces.push(e.data);});}
 };
 // Instrumented processor sends traces on a second message port via subclass
 // interception; existing completion messages are filtered before adapter sees them.
 const C=trace?class extends NodeClass{
  constructor(ctx,name,opt){super(ctx,name,opt);
   // Adapter onmessage rejects unknown messages, so filter trace events from it.
   let handler=null;Object.defineProperty(this.port,"onmessage",{configurable:true,get:()=>handler,set:fn=>{if(handler)this.port.removeEventListener("message",handler);handler=fn?e=>{if(e.data?.type!=="trace")fn(e);}:null;if(handler){this.port.addEventListener("message",handler);this.port.start();}}});
  }
 }:NodeClass;
 const result=await renderRustOffline({context:ctxFor(f),tracks,buffers:f.buffers,module,workletUrl:trace==="mix"?"/mixtrace.js":trace?"/trace.js":"/worklet.js",timeoutMs:10000,planar,NodeClass:C});
 return {result,traces};
}
// Per-track differential replay is diagnostic only; not assumed to reproduce the original failure.
async function stages(f,planar){
 const rows=[];
 for(const t of f.tracks){
  const source=await native(f,[t],"source"),gain=await native(f,[t],"gain"),pan=await native(f,[t],"pan");
  const w=await worklet(f,[t],planar,true);
  rows.push({track:t,source:stats(source),gain:stats(gain),pan:stats(pan),worklet:stats(w.result),comparison:compare(pan,w.result),traces:w.traces});
 }
 return rows;
}

// Low-volume traces captured in the actual multi-track worklet render.
// Native per-track replays are reference probes, not the same rendering event.
async function inspectMixed(f,a,b,traces,comparison,planar){
 if(traces.length!==f.tracks.length)throw Error("missing mixed trace");
 const positions=[0,64,127],blocks=Math.floor(a.length/128)-1,rows=[];
 const nativeSum=[new Float64Array(blocks*3),new Float64Array(blocks*3)];
 const actualSum=[new Float64Array(blocks*3),new Float64Array(blocks*3)];
 const discrepancy=()=>({max:0,first:null,count:0});
 function note(o,x,y,frame,channel){const d=Math.abs(x-y);if(!Number.isFinite(d))throw Error("nonfinite trace");o.max=Math.max(o.max,d);if(d>2e-6){o.count++;if(o.first===null)o.first={frame,channel,actual:x,expected:y};}}
 for(let i=0;i<f.tracks.length;i++){
  const t=f.tracks[i],trace=traces.find(x=>x.track===i);
  if(!trace||trace.samples.length<blocks*12||trace.channels.length<blocks)throw Error("incomplete trace "+i);
  const raw=await native(f,[t],"source"),pan=await native(f,[t],"pan");
  const e=new WebAssembly.Instance(module).exports,cap=e.dsp_capacity();
  const mono=new Float32Array(e.memory.buffer,e.dsp_mono_ptr(),cap),right=new Float32Array(e.memory.buffer,e.dsp_planar_right_ptr(),cap),inter=new Float32Array(e.memory.buffer,e.dsp_stereo_ptr(),cap*2);
  e.dsp_configure(t.gain,t.pan,rate,0);
  const diffs={inputVsNativeReplay:discrepancy(),workletVsDirectWasm:discrepancy(),outputVsNativeReplay:discrepancy()};
  const near=[];
  for(let k=0;k<blocks;k++){
   const ch=trace.channels[k];
   if(ch>2)throw Error("unexpected channel count");
   for(let j=0;j<3;j++){
    const frame=k*128+positions[j],base=k*12+j;
    const l=trace.samples[base],r=trace.samples[base+3];
    mono[j]=l;right[j]=r;inter[2*j]=l;inter[2*j+1]=r;
    note(diffs.inputVsNativeReplay,l,raw.getChannelData(0)[frame],frame,0);
    if(ch===2)note(diffs.inputVsNativeReplay,r,raw.getChannelData(1)[frame],frame,1);
   }
   if(ch&&((planar?e.dsp_process_planar_static(ch,3):e.dsp_process(ch,3))!==1))throw Error("direct ABI rejected");
   for(let j=0;j<3;j++)for(let c=0;c<2;c++){
    const frame=k*128+positions[j],index=k*3+j,out=trace.samples[k*12+6+c*3+j],expected=ch?(planar?(c?right[j]:mono[j]):inter[j*2+c]):0,nativeSample=pan.getChannelData(c)[frame];
    note(diffs.workletVsDirectWasm,out,expected,frame,c);note(diffs.outputVsNativeReplay,out,nativeSample,frame,c);
    nativeSum[c][index]+=nativeSample;actualSum[c][index]+=out;
    if(comparison.first&&Math.abs(frame-comparison.first.frame)<=256)near.push({frame,channel:c,input:[trace.samples[k*12+j],trace.samples[k*12+3+j]],output:out,direct:expected,native:nativeSample});
   }
  }
  rows.push({track:t,blocks:trace.blocks,diffs,near});
 }
 const nativeVsIsolatedSum=discrepancy(),candidateVsActualOutputSum=discrepancy();
 for(let k=0;k<blocks;k++)for(let j=0;j<3;j++)for(let c=0;c<2;c++){
  const frame=k*128+positions[j],index=k*3+j;
  note(nativeVsIsolatedSum,a.getChannelData(c)[frame],nativeSum[c][index],frame,c);
  note(candidateVsActualOutputSum,b.getChannelData(c)[frame],actualSum[c][index],frame,c);
 }
 return {rows,blocks,positions,nativeVsIsolatedSum,candidateVsActualOutputSum,scope:"actual worklet input/output sampled at 0,64,127; native references are independent per-track replays; last quantum excluded"};
}

window.rust007={
 async policy(){const allowed=canAttemptOfflineWorklet(navigator),f=fixture({seed:17,kind:"impulse"});const result=allowed?(await worklet(f,f.tracks,true)).result:await native(f);const reference=await native(f);return {allowed,engine:allowed?"rust-wasm":"web-audio",comparison:compare(reference,result)};},
 async init(){const bytes=await(await fetch("/core.wasm")).arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");if(hash!=="ff946fddcd0fbe86cb6c842acd176b8439bbe3f6d0ba97fce23d792f1f78caf2")throw Error("unexpected WASM");module=await WebAssembly.compile(bytes);return {hash,ua:navigator.userAgent};},
 async run(options){
  const f=fixture(options),start=performance.now();let a,b,w;
  if(options.order==="native-first"){a=await native(f);w=await worklet(f,f.tracks,options.planar,options.instrument?"mix":false);b=w.result;}
  else{w=await worklet(f,f.tracks,options.planar,options.instrument?"mix":false);b=w.result;a=await native(f);}
  const comparison=compare(a,b),row={...options,tracks:f.tracks,rate,frames:a.length,comparison,ms:performance.now()-start};
  if(options.instrument){
   try{row.mixedTrace=await inspectMixed(f,a,b,w.traces,comparison,options.planar);}catch(e){row.traceError=String(e);}
  }
  if(!options.instrument&&(!comparison.pass||options.kind!=="historical")){
   try{row.stages=await stages(f,options.planar);}catch(e){row.stageError=String(e);}
  }
  return row;
 }
};
