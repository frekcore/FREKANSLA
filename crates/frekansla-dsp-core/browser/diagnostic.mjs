import {renderRustOffline} from "./offline.mjs";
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
 const NodeClass=class extends AudioWorkletNode{
  constructor(ctx,name,opt){super(ctx,name,opt);if(trace)this.port.addEventListener("message",e=>{if(e.data?.type==="trace")traces.push(e.data);});}
 };
 // Instrumented processor sends traces on a second message port via subclass
 // interception; existing completion messages are filtered before adapter sees them.
 const C=trace?class extends NodeClass{
  constructor(ctx,name,opt){super(ctx,name,opt);
   // Adapter onmessage rejects unknown messages, so filter trace events from it.
   let handler=null;Object.defineProperty(this.port,"onmessage",{configurable:true,get:()=>handler,set:fn=>{if(handler)this.port.removeEventListener("message",handler);handler=fn?e=>{if(e.data?.type!=="trace")fn(e);}:null;if(handler){this.port.addEventListener("message",handler);this.port.start();}}});
  }
 }:NodeClass;
 const result=await renderRustOffline({context:ctxFor(f),tracks,buffers:f.buffers,module,workletUrl:trace?"/trace.js":"/worklet.js",timeoutMs:10000,planar,NodeClass:C});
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
window.rust007={
 async init(){const bytes=await(await fetch("/core.wasm")).arrayBuffer();const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");if(hash!=="ff946fddcd0fbe86cb6c842acd176b8439bbe3f6d0ba97fce23d792f1f78caf2")throw Error("unexpected WASM");module=await WebAssembly.compile(bytes);return {hash,ua:navigator.userAgent};},
 async run(options){
  const f=fixture(options),start=performance.now();let a,b;
  if(options.order==="native-first"){a=await native(f);b=(await worklet(f,f.tracks,options.planar)).result;}
  else{b=(await worklet(f,f.tracks,options.planar)).result;a=await native(f);}
  const comparison=compare(a,b),row={...options,tracks:f.tracks,rate,frames:a.length,comparison,ms:performance.now()-start};
  if(!comparison.pass||options.kind!=="historical"){
   try{row.stages=await stages(f,options.planar);}catch(e){row.stageError=String(e);}
  }
  return row;
 }
};
