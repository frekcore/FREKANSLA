// Experimental offline path: reuse ABI 1, no new DSP algorithms.
// Web Audio retains source timing, trimming, resampling policy and summation.
// Only equal-rate inputs are admitted; all other cases must use existing renderer.
export async function renderRustBatch({context, tracks, buffers, module, maxScratchBytes=128*1024*1024, yieldEvery=128}) {
  if (!tracks.length) throw Error("No tracks");
  let scratch=0;
  for (const t of tracks) {
    const b=buffers[t.asset_id];
    if (!b || ![1,2].includes(b.numberOfChannels) || b.sampleRate!==context.sampleRate) throw Error("Batch source unsupported");
    scratch+=b.length*8;
    if (scratch>maxScratchBytes) throw Error("Batch scratch limit");
    if (!Number.isFinite(t.gain)||t.gain<0||!Number.isFinite(t.pan)||Math.abs(t.pan)>1) throw Error("Batch controls unsupported");
  }
  const e=new WebAssembly.Instance(module).exports;
  if(e.dsp_abi_version()!==1)throw Error("DSP ABI mismatch");
  const cap=e.dsp_capacity();
  if(!Number.isSafeInteger(cap)||cap<1||cap>65536)throw Error("DSP capacity invalid");
  const mono=new Float32Array(e.memory.buffer,e.dsp_mono_ptr(),cap);
  const stereo=new Float32Array(e.memory.buffer,e.dsp_stereo_ptr(),cap*2);
  const sources=[];
  let blocks=0;
  try {
    for(const t of tracks) {
      const b=buffers[t.asset_id], ch=b.numberOfChannels;
      const out=context.createBuffer(2,b.length,b.sampleRate);
      const left=b.getChannelData(0),right=ch===2?b.getChannelData(1):null;
      const ol=out.getChannelData(0),or=out.getChannelData(1);
      e.dsp_configure(t.gain,t.pan,b.sampleRate,0);
      for(let pos=0;pos<b.length;pos+=cap) {
        const n=Math.min(cap,b.length-pos);
        if(ch===1)mono.set(left.subarray(pos,pos+n));
        else for(let j=0;j<n;j++){stereo[2*j]=left[pos+j];stereo[2*j+1]=right[pos+j];}
        if(e.dsp_process(ch,n)!==1)throw Error("DSP block rejected");
        for(let j=0;j<n;j++){ol[pos+j]=stereo[2*j];or[pos+j]=stereo[2*j+1];}
        if(++blocks%yieldEvery===0)await new Promise(r=>setTimeout(r,0));
      }
      const source=context.createBufferSource();
      source.buffer=out;
      source.connect(context.destination);
      sources.push({source,track:t});
    }
    for(const {source,track:t} of sources)source.start(t.offset,t.sourceIn,t.sourceDuration);
    return await context.startRendering();
  } finally {
    for(const {source} of sources){try{source.disconnect();}catch(_){}}
  }
}
