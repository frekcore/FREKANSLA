import {renderRustOffline} from "./offline.mjs";
import {renderRustBatch} from "./batch.mjs";
import {connectLiveTrack} from "./live.mjs";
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
  const b=engine==="transport"?await renderRustOffline({context:ctx,tracks,buffers,module,workletUrl:"/transport.js",timeoutMs:10000}):engine==="batch"?await renderRustBatch({context:ctx,tracks,buffers,module,maxScratchBytes:256*1024*1024,yieldEvery:2048}):(engine==="rust"||engine==="planar")?await renderRustOffline({context:ctx,tracks,buffers,module,workletUrl:"/worklet.js",timeoutMs:10000,planar:engine==="planar"}):await native(ctx,tracks);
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
  const violations=[];
  const onViolation=e=>violations.push({directive:e.effectiveDirective,blockedURI:e.blockedURI,disposition:e.disposition});
  addEventListener("securitypolicyviolation",onViolation);
  let jsDynamicBlocked=false;
  try {new Function("return 2")();} catch (_) {jsDynamicBlocked=true;}
  duration=.1;buffers={a:context().createBuffer(1,4410,rate)};buffers.a.getChannelData(0).fill(.25);
  tracks=[{asset_id:"a",gain:1,pan:0,offset:0,sourceIn:0,sourceDuration:.1}];
  let result;
  try {const m=await load();const b=await renderRustOffline({context:context(),tracks,buffers,module:m,workletUrl:"/worklet.js"});result={engine:"rust-wasm",peak:b.getChannelData(0)[100]};}
  catch(e){const b=await native(context(),tracks);result={engine:"web-audio",reason:String(e),peak:b.getChannelData(0)[100]};}
  finally {await new Promise(r=>setTimeout(r,25));removeEventListener("securitypolicyviolation",onViolation);}
  return {...result,jsDynamicBlocked,violations};
 },
 async invalid(){
  duration=.1;buffers={a:context().createBuffer(1,4410,rate)};buffers.a.getChannelData(0).fill(.25);tracks=[{asset_id:"a",gain:1,pan:0,offset:0,sourceIn:0,sourceDuration:.1}];
  const bad=await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
  try{await renderRustOffline({context:context(),tracks,buffers,module:bad,workletUrl:"/worklet.js",timeoutMs:1000});throw Error("bad ABI unexpectedly passed");}
  catch(e){if(String(e).includes("unexpectedly"))throw e;const b=await native(context(),tracks);return {engine:"web-audio",peak:b.getChannelData(0)[100],reason:String(e)};}
 }
};

// RUST-006: differential probes; none of these are production renderers.
const quantiles=values=>{
 const sorted=[...values].sort((a,b)=>a-b);
 const at=p=>sorted[Math.max(0,Math.ceil(p*sorted.length)-1)];
 return {n:sorted.length,p50:at(.5),p95:at(.95),p99:at(.99),max:sorted.at(-1)};
};
async function micro(){
 const e=new WebAssembly.Instance(module).exports;
 const cap=e.dsp_capacity(), rows=[];
 for(const n of [128,cap]){
  for(const ch of [1,2]){
   const left=new Float32Array(n).fill(.125), right=new Float32Array(n).fill(-.0625);
   const mono=new Float32Array(e.memory.buffer,e.dsp_mono_ptr(),cap);
   const pr=new Float32Array(e.memory.buffer,e.dsp_planar_right_ptr(),cap);
   const stereo=new Float32Array(e.memory.buffer,e.dsp_stereo_ptr(),cap*2);
   const ol=new Float32Array(n),or=new Float32Array(n);
   const ml=mono.subarray(0,n),rr=pr.subarray(0,n);
   e.dsp_configure(.75,.37,rate,0);
   const legacyIn=()=>{if(ch===1)mono.set(left);else for(let i=0;i<n;i++){stereo[2*i]=left[i];stereo[2*i+1]=right[i];}};
   const legacyOut=()=>{for(let i=0;i<n;i++){ol[i]=stereo[2*i];or[i]=stereo[2*i+1];}};
   const planarIn=()=>{mono.set(left);if(ch===2)pr.set(right);};
   const planarOut=()=>{ol.set(ml);or.set(rr);};
   // DSP isolated by subtracting matched copy-in batch, not timing individual tiny operations.
   const modes={
    boundary:()=>e.dsp_capacity(),
    legacyCopy:()=>{legacyIn();legacyOut();},
    planarCopy:()=>{planarIn();planarOut();},
    legacyIn,
    planarIn,
    legacyFull:()=>{legacyIn();e.dsp_process(ch,n);legacyOut();},
    planarFull:()=>{planarIn();e.dsp_process_planar_static(ch,n);planarOut();},
    legacyInDsp:()=>{legacyIn();e.dsp_process(ch,n);},
    planarInDsp:()=>{planarIn();e.dsp_process_planar_static(ch,n);}
   };
   const names=Object.keys(modes), samples=Object.fromEntries(names.map(k=>[k,[]]));
   const iters=2048;
   for(const fn of Object.values(modes))for(let i=0;i<iters;i++)fn();
   for(let j=0;j<100;j++){
    const order=names.slice(j%names.length).concat(names.slice(0,j%names.length));if(j%2)order.reverse();
    for(const k of order){const fn=modes[k];const t=performance.now();for(let i=0;i<iters;i++)fn();samples[k].push((performance.now()-t)*1000/iters);}
   }
   rows.push({frames:n,channels:ch,units:"microseconds per block, 100 batches of 2048; main thread proxy",bytesInput:n*ch*4,bytesOutput:n*8,
     timings:Object.fromEntries(names.map(k=>[k,quantiles(samples[k])])),
     dspEstimateUs:{legacy:quantiles(samples.legacyInDsp.map((x,i)=>x-samples.legacyIn[i])),planar:quantiles(samples.planarInDsp.map((x,i)=>x-samples.planarIn[i]))},checksum:ol[0]+or[0]});
  }
 }
 return rows;
}
async function liveProbe({mode,seconds=3,count=8}){
 const audio=new AudioContext({sampleRate:rate});
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const sink=audio.createGain();sink.gain.value=0;sink.connect(audio.destination);
 const handles=[],nodes=[],sources=[];
 let events=[],fallback,callbacks=[];
 try {
  await audio.resume();
  await audio.audioWorklet.addModule("/profiled-worklet.js");
  await audio.audioWorklet.addModule("/ticker.js");
  // A separate reference probe reports audio-frame clock vs wall-clock delivery.
  const ticker=new AudioWorkletNode(audio,"frek-profile-ticker",{numberOfInputs:0,numberOfOutputs:1,outputChannelCount:[1]});
  ticker.port.onmessage=({data})=>events.push({frame:data.frame,arrival:performance.now(),block:data.block,clock:data.clock,callbackUs:data.callbackUs});
  ticker.connect(sink);
  const buffer=audio.createBuffer(2,rate,rate);
  buffer.getChannelData(0).fill(.2);buffer.getChannelData(1).fill(.1);
  const t0=performance.now();
  for(let i=0;i<count;i++){
   const source=audio.createBufferSource();source.buffer=buffer;source.loop=true;
   sources.push(source);
   const NodeClass=class extends AudioWorkletNode{constructor(...a){super(...a);nodes.push(this);this.port.addEventListener("message",({data})=>{if(data?.type==="profile")callbacks.push(data);});this.port.start();}};
   const h=await connectLiveTrack({context:audio,source,track:{gain:.5,pan:0},buffer,destination:sink,module:mode==="native"?null:module,NodeClass});
   if(h.engine!==(mode==="native"?"web-audio":"rust-wasm"))throw Error("unexpected live engine "+h.engine);
   handles.push(h);
  }
  const prepMs=performance.now()-t0;
  const start=audio.currentTime+.05;for(const s of sources)s.start(start);
  await wait(seconds*1000);
  const samples=new Float32Array(handles[0].analyser.fftSize);
  handles[0].analyser.getFloatTimeDomainData(samples);
  const before=Math.max(...samples.map(Math.abs));
  const delivered=events.slice();events=[];
  if(mode==="standby"){
   const t=performance.now();
   nodes[0].dispatchEvent(new Event("processorerror"));
   const switchMs=performance.now()-t;
   let after=0,observedMs=null;
   for(let i=0;i<100;i++){await wait(5);handles[0].analyser.getFloatTimeDomainData(samples);after=Math.max(...samples.map(Math.abs));if(Math.abs(after-before)<1e-5&&handles[0].engine==="web-audio"){observedMs=performance.now()-t;break;}}
   fallback={syntheticEvent:true,switchHandlerMs:switchMs,observedSignalMs:observedMs,before,after,engine:handles[0].engine};
   if(observedMs===null||before===0)throw Error("fallback not observed");
  }
  const arrival=[], frame=[],late=[];
  for(let i=1;i<delivered.length;i++){const a=delivered[i-1],b=delivered[i];const f=(b.frame-a.frame)*1000/audio.sampleRate;const w=b.arrival-a.arrival;arrival.push(w);frame.push(f);late.push(w-f);}
  ticker.disconnect();ticker.port.close();
  if(!arrival.length)throw Error("no live probe delivery");
  return {mode,count,seconds,prepMs,peak:before,quantumMs:128*1000/audio.sampleRate,arrivalMs:quantiles(arrival),audioFrameMs:quantiles(frame),deliveryJitterMs:quantiles(late),tickerCallbackUs:delivered.filter(x=>x.callbackUs!=null).length?quantiles(delivered.map(x=>x.callbackUs).filter(x=>x!=null)):null,dspCallbackUs:callbacks.flatMap(x=>x.us).length?quantiles(callbacks.flatMap(x=>x.us)):null,profiledBlocks:callbacks.reduce((s,x)=>s+x.blocks,0),profileClockAvailable:callbacks.some(x=>x.clock),actualDeviceLatency:null,fallback};
 } finally {for(const h of handles)h.dispose();for(const s of sources){try{s.stop();s.disconnect();}catch(_){}}await audio.close();}
}
async function fallbackProbe({seconds=30,count=8,mode="guarded"}={}){
 await window.qualification.setup({seconds,count,channels:"mixed",silence:false,stem:false});
 const bad=await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
 const render=mode==="baseline"?(await import("/offline-baseline.mjs")).renderRustOffline:renderRustOffline;
 const t0=performance.now();let rejected=false,started=0;
 const ctx=context(),start=ctx.startRendering.bind(ctx);
 ctx.startRendering=()=>{started++;return start();};
 try{await render({context:ctx,tracks,buffers,module:bad,workletUrl:"/worklet.js",timeoutMs:1000,planar:true});}catch(_){rejected=true;}
 if(!rejected)throw Error("bad ABI accepted");
 const rejectedMs=performance.now()-t0;
 const t1=performance.now();const result=await native(context(),tracks);const nativeMs=performance.now()-t1;
 const t2=performance.now();const names=WebAssembly.Module.exports(bad).map(x=>x.name);const preflightRejected=!names.includes("dsp_abi_version")||!names.includes("dsp_process_planar_static");const preflightMs=performance.now()-t2;
 if(!preflightRejected||result.length!==Math.ceil(seconds*rate))throw Error("fallback invalid");
 if(started!==(mode==="baseline"?1:0))throw Error("unexpected fallback rendering count");
 return {mode,started,rejectedMs,nativeMs,totalMs:rejectedMs+nativeMs,preflightMs,preflightRejected,outputFrames:result.length,peakSample:result.getChannelData(0)[200]};
}
window.qualification.micro=micro;
window.qualification.liveProbe=liveProbe;
window.qualification.fallbackProbe=fallbackProbe;

// Execute negative controls under the document's own CSP, not the automation
// evaluation context. The runner only reads this DOM result.
if (location.pathname==="/strict"||location.pathname==="/wasm") {
 window.qualification.csp().then(result=>{
  document.querySelector("#report").textContent=JSON.stringify(result);
  document.documentElement.dataset.cspDone="yes";
 }).catch(error=>{
  document.querySelector("#report").textContent=JSON.stringify({error:String(error),jsDynamicBlocked:false,engine:"unconfirmed"});
  document.documentElement.dataset.cspDone="yes";
 });
}
