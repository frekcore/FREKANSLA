import {renderRustOffline} from "./offline.mjs";
import {renderRustBatch} from "./batch.mjs";
const rate=44100;
let expectedHash;
let module, buffers, tracks, duration, results={};
const context=()=>new OfflineAudioContext(2,Math.ceil(duration*rate),rate);
async function native(ctx, list) {
 for(const t of list){
  const s=ctx.createBufferSource(),g=ctx.createGain(),p=ctx.createStereoPanner();
  s.buffer=buffers[t.asset_id];g.gain.value=t.gain;p.pan.value=t.pan;
  s.connect(g).connect(p).connect(ctx.destination);s.start(t.offset,t.sourceIn,t.sourceDuration);
 }
 return ctx.startRendering();
}
async function load(){
 const manifest=await (await fetch("/manifest.json")).json();
 expectedHash=manifest.sha256;
 const bytes=await (await fetch("/core.wasm")).arrayBuffer();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");
 if(hash!==expectedHash || bytes.byteLength!==manifest.bytes)throw Error("integrity");
 return WebAssembly.compile(bytes);
}
window.qualification={
 async init(){module=await load(); return {ua:navigator.userAgent,hash:expectedHash,imports:WebAssembly.Module.imports(module)};},
 async setup({seconds,count,channels,silence,stem}){
  duration=seconds;results={};buffers={};tracks=[];
  const ctx=context();
  // Only short, deterministic source buffers; long cases actually render the entire duration.
  for(let i=0;i<count;i++){
   const ch=channels==="mixed"?1+i%2:channels;
   const offset=i*.005, sourceIn=.002;
   const b=ctx.createBuffer(ch,Math.ceil((seconds+sourceIn)*rate),rate);
   for(let c=0;c<ch;c++){
    const a=b.getChannelData(c);
    if(!silence)for(let k=0;k<a.length;k++)a[k]=.03*Math.sin(2*Math.PI*(110+i*13+c*7)*k/rate);
   }
   const id=String(i);buffers[id]=b;
   tracks.push({asset_id:id,gain:.5+(i%3)*.25,pan:count===1?.37:(i%5-2)/2,offset,sourceIn,sourceDuration:seconds-offset});
  }
  if(stem) tracks=tracks.slice(0,1);
  return {frames:Math.ceil(duration*rate),tracks:tracks.length};
 },
 async render(engine){
  const ctx=context(),start=performance.now();
  const b=engine==="batch"?await renderRustBatch({context:ctx,tracks,buffers,module,maxScratchBytes:256*1024*1024,yieldEvery:2048}):(engine==="rust"||engine==="planar")?await renderRustOffline({context:ctx,tracks,buffers,module,workletUrl:"/worklet.js",timeoutMs:10000,planar:engine==="planar"}):await native(ctx,tracks);
  const renderMs=performance.now()-start;
  // PCM16 WAV equivalent synthetic encoding, not the private FMS export code.
  const t=performance.now(),wav=new ArrayBuffer(44+b.length*4),v=new DataView(wav);
  const str=(at,s)=>{for(let i=0;i<s.length;i++)v.setUint8(at+i,s.charCodeAt(i));};
  str(0,"RIFF");v.setUint32(4,wav.byteLength-8,true);str(8,"WAVE");str(12,"fmt ");v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,rate,true);v.setUint32(28,rate*4,true);v.setUint16(32,4,true);v.setUint16(34,16,true);str(36,"data");v.setUint32(40,b.length*4,true);
  const L=b.getChannelData(0),R=b.getChannelData(1);
  for(let i=0;i<b.length;i++){for(let c=0;c<2;c++){let s=Math.max(-1,Math.min(1,c?R[i]:L[i]));v.setInt16(44+4*i+2*c,s<0?s*32768:s*32767,true);}}
  const encodeMs=performance.now()-t;
  results[engine]={b,wav};
  return {renderMs,encodeMs,totalMs:renderMs+encodeMs,wavBytes:wav.byteLength,frames:b.length,channels:b.numberOfChannels};
 },
 compare(engine="rust",clear=true){
  const a=results.native,b=results[engine];let max=0,sum=0,signal=0,peak=0,pcmMax=0;
  const av=new DataView(a.wav),bv=new DataView(b.wav);
  for(let c=0;c<2;c++){
   const x=a.b.getChannelData(c),y=b.b.getChannelData(c);
   for(let i=0;i<x.length;i++){const d=x[i]-y[i];max=Math.max(max,Math.abs(d));sum+=d*d;signal+=x[i]*x[i];peak=Math.max(peak,Math.abs(y[i]));pcmMax=Math.max(pcmMax,Math.abs(av.getInt16(44+4*i+2*c,true)-bv.getInt16(44+4*i+2*c,true)));}
  }
  const rms=Math.sqrt(sum/(a.b.length*2));
  if(!Number.isFinite(max)||max>2e-6||pcmMax>1)throw Error("parity "+JSON.stringify({max,rms,pcmMax}));
  if(clear){results={};buffers={};tracks=[];}else delete results[engine];
  return {max,rms,peak,pcmMax,snrDb:sum>0&&signal>0?10*Math.log10(signal/sum):null};
 },
 async csp(){
  duration=.1;buffers={a:context().createBuffer(1,4410,rate)};buffers.a.getChannelData(0).fill(.25);
  tracks=[{asset_id:"a",gain:1,pan:0,offset:0,sourceIn:0,sourceDuration:.1}];
  try {const m=await load();const b=await renderRustOffline({context:context(),tracks,buffers,module:m,workletUrl:"/worklet.js"});return {engine:"rust-wasm",peak:b.getChannelData(0)[100]};}
  catch(e){const b=await native(context(),tracks);return {engine:"web-audio",reason:String(e),peak:b.getChannelData(0)[100]};}
 },
 async invalid(){
  duration=.1;buffers={a:context().createBuffer(1,4410,rate)};buffers.a.getChannelData(0).fill(.25);tracks=[{asset_id:"a",gain:1,pan:0,offset:0,sourceIn:0,sourceDuration:.1}];
  const bad=await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
  try{await renderRustOffline({context:context(),tracks,buffers,module:bad,workletUrl:"/worklet.js",timeoutMs:1000});throw Error("bad ABI unexpectedly passed");}
  catch(e){if(String(e).includes("unexpectedly"))throw e;const b=await native(context(),tracks);return {engine:"web-audio",peak:b.getChannelData(0)[100],reason:String(e)};}
 }
};
