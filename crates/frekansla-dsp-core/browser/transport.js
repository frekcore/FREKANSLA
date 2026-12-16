// Qualification-only passthrough. No DSP, no WASM, never shipped to FMS.
class TransportProbe extends AudioWorkletProcessor {
 constructor(options){super();this.total=options.processorOptions.totalFrames;this.done=false;}
 process(inputs,outputs){
  const input=inputs[0],out=outputs[0];const n=out[0].length;
  if(input.length){out[0].set(input[0]);out[1].set(input[input.length===1?0:1]);}
  else {out[0].fill(0);out[1].fill(0);}
  if(!this.done&&currentFrame+n>=this.total){this.done=true;this.port.postMessage("complete");}
  return true;
 }
}
registerProcessor("frek-dsp-v1",TransportProbe);
