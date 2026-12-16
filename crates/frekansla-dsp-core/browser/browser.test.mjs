import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawn} from "node:child_process";
import assert from "node:assert/strict";
const wasm = fs.readFileSync(process.argv[2]);
const here = path.dirname(new URL(import.meta.url).pathname);
const page = `<!doctype html><meta charset="utf-8"><script type="module">
import {renderRustOffline} from '/offline.mjs';
import {connectLiveTrack} from '/live.mjs';
window.result = (async () => {
 const rate=44100, length=4097;
 const module=await WebAssembly.compile(await (await fetch('/core.wasm')).arrayBuffer());
 const context=()=>new OfflineAudioContext(2,length,rate);
 const src=context();
 const buffers={};
 for (const [id,ch] of [['mono',1],['stereo',2]]) {
  const b=src.createBuffer(ch,2500,rate);
  for(let c=0;c<ch;c++) for(let i=0;i<b.length;i++) b.getChannelData(c)[i]=.2*Math.sin(i*.07+c);
  buffers[id]=b;
 }
 const cases=[[-1,1],[0,.5],[1,1.5],[.37,.8]];
 const errors=[];
 for (const [pan,gain] of cases) {
  const tracks=[{asset_id:'mono',offset:129/rate,sourceIn:33/rate,sourceDuration:2000/rate,gain,pan},{asset_id:'stereo',offset:511/rate,sourceIn:0,sourceDuration:2100/rate,gain,pan:-pan}];
  const native=context();
  for(const t of tracks) {
   const s=native.createBufferSource(),g=native.createGain(),p=native.createStereoPanner();
   s.buffer=buffers[t.asset_id];g.gain.value=t.gain;p.pan.value=t.pan;
   s.connect(g).connect(p).connect(native.destination);s.start(t.offset,t.sourceIn,t.sourceDuration);
  }
  const a=await native.startRendering();
  const b=await renderRustOffline({context:context(),tracks,buffers,module,workletUrl:'/worklet.js'});
  let max=0,energy=0;
  for(let c=0;c<2;c++) for(let i=0;i<length;i++){max=Math.max(max,Math.abs(a.getChannelData(c)[i]-b.getChannelData(c)[i]));energy+=Math.abs(b.getChannelData(c)[i]);}
  if(max>2e-6 || energy===0) throw Error('parity '+max+' energy '+energy);
  errors.push(max);
 }
 let rejected=false;
 try {await renderRustOffline({context:context(),tracks:[{asset_id:'mono',offset:0,sourceIn:0,sourceDuration:.01,gain:1,pan:0}],buffers,module:await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0])),workletUrl:'/worklet.js',timeoutMs:1000});} catch {rejected=true;}
 if(!rejected) throw Error('bad ABI accepted');
 const audio=new AudioContext({sampleRate:rate});
 await audio.resume();
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const sink=audio.createGain();sink.gain.value=0;sink.connect(audio.destination);
 await audio.audioWorklet.addModule('/worklet.js');
 const input=audio.createBuffer(1,rate,rate);input.getChannelData(0).fill(.5);
 const source=audio.createBufferSource();source.buffer=input;source.loop=true;
 let liveNode;
 class Capture extends AudioWorkletNode { constructor(...args){super(...args);liveNode=this;} }
 const track=await connectLiveTrack({context:audio,source,buffer:input,track:{gain:.5,pan:0},destination:sink,module,NodeClass:Capture});
 if(track.engine!=='rust-wasm') throw Error('live not ready');
 source.start();
 let meter;
 for(let i=0;i<30;i++){await pause(60);meter=track.getLevels();if(meter && Math.abs(meter.rms-.25*Math.SQRT1_2)<1e-6)break;}
 if(!meter || Math.abs(meter.peak-.25*Math.SQRT1_2)>1e-6 || Math.abs(meter.rms-.25*Math.SQRT1_2)>1e-6) throw Error('live meters '+JSON.stringify(meter));
 const samples=new Float32Array(track.analyser.fftSize);
 track.analyser.getFloatTimeDomainData(samples);
 const peak=()=>Math.max(...samples.map(Math.abs));
 const livePeak=peak();
 if(Math.abs(livePeak-.25*Math.SQRT1_2)>1e-5)throw Error('live audio '+livePeak);
 liveNode.dispatchEvent(new Event('processorerror'));
 await pause(100);
 track.analyser.getFloatTimeDomainData(samples);
 const fallbackPeak=peak();
 if(track.engine!=='web-audio'||Math.abs(fallbackPeak-livePeak)>1e-5||track.getLevels()!==null)throw Error('live fallback '+JSON.stringify({fallbackPeak,livePeak,engine:track.engine,levels:track.getLevels()}));
 track.dispose();source.stop();source.disconnect();
 const bad=audio.createBufferSource();bad.buffer=input;
 const badTrack=await connectLiveTrack({context:audio,source:bad,buffer:input,track:{gain:.5,pan:0},destination:sink,module:await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]))});
 if(badTrack.engine!=='web-audio')throw Error('bad live ABI accepted');
 badTrack.dispose();bad.disconnect();
 await audio.close();
 return {errors, rejected, live:{meter,livePeak,fallbackPeak,invalidAbiFallback:true,simulatedProcessorError:true}, userAgent:navigator.userAgent};
})().then(value=>({ok:true,value}),err=>({ok:false,error:String(err),stack:err.stack}));
</script>`;
const server=http.createServer((req,res)=>{
 const files={"/": ["text/html",page],"/core.wasm":["application/wasm",wasm],"/offline.mjs":["text/javascript",fs.readFileSync(path.join(here,"offline.mjs"))],"/live.mjs":["text/javascript",fs.readFileSync(path.join(here,"live.mjs"))],"/worklet.js":["text/javascript",fs.readFileSync(path.join(here,"worklet.js"))]};
 const item=files[req.url];if(!item){res.writeHead(404).end();return;}
 res.writeHead(200,{"Content-Type":item[0]}).end(item[1]);
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"frek-chrome-"));
const chrome=spawn(process.env.CHROME_BIN || "google-chrome",["--headless","--autoplay-policy=no-user-gesture-required","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=0","--user-data-dir="+dir,"about:blank"],{stdio:["ignore","ignore","pipe"]});
let chromeErrors="";chrome.stderr.on("data",data=>{chromeErrors=(chromeErrors+data.toString()).slice(-8000);});
let launchError;chrome.on("error",error=>{launchError=String(error);});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let socket;
try {
 const portFile=path.join(dir,"DevToolsActivePort");
 for(let i=0;i<600&&!fs.existsSync(portFile);i++){
  if(launchError||chrome.exitCode!==null)break;
  await sleep(50);
 }
 if(!fs.existsSync(portFile))throw Error("Chromium startup: "+(launchError||chrome.exitCode||"timeout")+"\n"+chromeErrors);
 const port=fs.readFileSync(portFile,"utf8").split("\n")[0];
 const targets=await (await fetch("http://127.0.0.1:"+port+"/json/list")).json();
 socket=new WebSocket(targets.find(x=>x.type==="page").webSocketDebuggerUrl);
 await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j;});
 let id=0;const pending=new Map();
 socket.onmessage=({data})=>{const m=JSON.parse(data);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
 const send=(method,params={})=>new Promise(r=>{const key=++id;pending.set(key,r);socket.send(JSON.stringify({id:key,method,params}));});
 await send("Page.navigate",{url:"http://127.0.0.1:"+server.address().port});
 let result;
 for(let i=0;i<200;i++){
  const r=await send("Runtime.evaluate",{expression:"window.result ? window.result : null",awaitPromise:true,returnByValue:true});
  result=r.result?.result?.value;if(result)break;await sleep(50);
 }
 console.log("BROWSER_DSP_RESULT "+JSON.stringify(result));
 assert.equal(result?.ok,true,JSON.stringify(result));
} finally {socket?.close();chrome.kill();server.close();fs.rmSync(dir,{recursive:true,force:true});}
