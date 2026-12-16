import assert from "node:assert/strict";
import fs from "node:fs";
import crypto from "node:crypto";
const file = process.argv[2];
const bytes = fs.readFileSync(file);
const module = await WebAssembly.compile(bytes);
assert.deepEqual(WebAssembly.Module.imports(module), []);
const e = new WebAssembly.Instance(module).exports;
assert.equal(e.dsp_abi_version(), 1);
e.dsp_configure(.5, 0, 48000, 0);
const mono = new Float32Array(e.memory.buffer, e.dsp_mono_ptr(), e.dsp_capacity());
const stereo = new Float32Array(e.memory.buffer, e.dsp_stereo_ptr(), e.dsp_capacity()*2);
mono.set([1,-1,NaN,Infinity]);
assert.equal(e.dsp_process(1,4),1);
assert.ok(Math.abs(stereo[0] - Math.SQRT1_2*.5)<1e-6);
assert.ok(Math.abs(stereo[1] - stereo[0])<1e-6);
assert.equal(stereo[4],0); assert.equal(stereo[7],0);
assert.ok(Math.abs(e.dsp_peak()-Math.SQRT1_2*.5)<1e-6);
assert.ok(Math.abs(e.dsp_rms()-.25)<1e-6);
e.dsp_configure(1,-1,48000,0);
stereo.set([.25,.5]);
assert.equal(e.dsp_process(2,1),1);
assert.equal(stereo[0],.75); assert.equal(stereo[1],0);
assert.equal(e.dsp_process(2,e.dsp_capacity()+1),0);
assert.equal(e.dsp_process(3,1),0);
assert.equal(e.memory.buffer,mono.buffer);
console.log("WASM ABI PASS; " + bytes.length + " bytes; sha256=" + crypto.createHash("sha256").update(bytes).digest("hex"));

// Exercise the actual optional ABI, not a silently selected legacy path.
assert.equal(typeof e.dsp_process_planar_static, "function");
const right = new Float32Array(e.memory.buffer, e.dsp_planar_right_ptr(), e.dsp_capacity());
for (const channels of [1,2]) {
  const x = [0,.5,-.25,NaN,Infinity,-Infinity,1e-40];
  const y = [.5,.25,-.5,.1,NaN,Infinity,-1e-40];
  e.dsp_configure(.75,.37,44100,0);
  if(channels===1)mono.set(x);
  else for(let j=0;j<x.length;j++){stereo[2*j]=x[j];stereo[2*j+1]=y[j];}
  assert.equal(e.dsp_process(channels,x.length),1);
  const old=Array.from(stereo.subarray(0,x.length*2));
  e.dsp_configure(.75,.37,44100,0);
  mono.set(x);right.set(y);
  assert.equal(e.dsp_process_planar_static(channels,x.length),1);
  for(let j=0;j<x.length;j++){assert.equal(mono[j],old[2*j]);assert.equal(right[j],old[2*j+1]);}
  assert.equal(e.dsp_peak(),0);assert.equal(e.dsp_rms(),0);
}
assert.equal(e.dsp_process_planar_static(3,1),0);
assert.equal(e.dsp_process_planar_static(2,e.dsp_capacity()+1),0);
console.log("PLANAR ABI PASS: mono/stereo identical to metered kernels, invalid inputs rejected");

const {assertDspModuleExports,renderRustOffline}=await import("./offline.mjs");
assert.doesNotThrow(()=>assertDspModuleExports(module,true));
assert.doesNotThrow(()=>assertDspModuleExports(module,false));
const empty=await WebAssembly.compile(new Uint8Array([0,97,115,109,1,0,0,0]));
let registered=0,rendered=0;
await assert.rejects(renderRustOffline({context:{audioWorklet:{addModule:async()=>{registered++;}},startRendering:async()=>{rendered++;}},tracks:[{asset_id:"a"}],buffers:{a:{numberOfChannels:1}},module:empty,workletUrl:"/worklet.js",planar:true,NodeClass:class {}}),/DSP ABI exports missing/);
assert.equal(registered,0);assert.equal(rendered,0);
console.log("ABI PREFLIGHT PASS: real binary accepted, missing exports rejected before worklet or rendering");

const {canAttemptOfflineWorklet}=await import("./offline.mjs");
for(const browser of [
 {userAgent:"Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15"},
 {userAgent:"Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/158.0 Safari/604.1"},
 {userAgent:"Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/158.0 Safari/537.36",platform:"MacIntel",maxTouchPoints:5},
 {userAgent:"Firefox/158.0"}, {userAgent:""}, {},
])assert.equal(canAttemptOfflineWorklet(browser),false);
assert.equal(canAttemptOfflineWorklet({userAgent:"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/158.0 Safari/537.36"}),true);
assert.equal(canAttemptOfflineWorklet({userAgent:"Chrome/158.0.0.0"}),true);
console.log("OFFLINE TRANSPORT POLICY PASS: WebKit/iOS and unknown blocked, Chromium candidate only");
