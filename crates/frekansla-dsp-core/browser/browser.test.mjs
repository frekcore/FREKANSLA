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
 return {errors, rejected, userAgent:navigator.userAgent};
})().then(value=>({ok:true,value}),err=>({ok:false,error:String(err),stack:err.stack}));
</script>`;
const server=http.createServer((req,res)=>{
 const files={"/": ["text/html",page],"/core.wasm":["application/wasm",wasm],"/offline.mjs":["text/javascript",fs.readFileSync(path.join(here,"offline.mjs"))],"/worklet.js":["text/javascript",fs.readFileSync(path.join(here,"worklet.js"))]};
 const item=files[req.url];if(!item){res.writeHead(404).end();return;}
 res.writeHead(200,{"Content-Type":item[0]}).end(item[1]);
});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"frek-chrome-"));
const chrome=spawn(process.env.CHROME_BIN || "google-chrome",["--headless","--no-sandbox","--disable-dev-shm-usage","--remote-debugging-port=0","--user-data-dir="+dir,"about:blank"],{stdio:"ignore"});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let socket;
try {
 const portFile=path.join(dir,"DevToolsActivePort");
 for(let i=0;i<200&&!fs.existsSync(portFile);i++) await sleep(50);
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
