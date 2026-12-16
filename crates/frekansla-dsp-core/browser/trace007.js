class TraceProcessor extends FrekDspProcessor {
 constructor(options){super(options);this.traceBlocks=0;this.trace=[];}
 process(inputs,outputs){
  const input=inputs[0],frame=currentFrame,n=outputs[0][0].length;
  const snapshot=(channels)=>channels.map(a=>{let peak=0,sum=0;for(const x of a){peak=Math.max(peak,Math.abs(x));sum+=x*x;}return {peak,rms:Math.sqrt(sum/a.length),first:Array.from(a.subarray(0,8))};});
  const sample=this.trace.length<24&&(this.traceBlocks<16||this.traceBlocks%128===0);
  const before=sample?snapshot(input):null;
  const last=!this.live&&frame+n>=this.totalFrames;
  if(last)this.port.postMessage({type:"trace",blocks:this.traceBlocks,samples:this.trace});
  const result=super.process(inputs,outputs);
  if(sample)this.trace.push({frame,n,input:before,output:snapshot(outputs[0])});
  this.traceBlocks++;

  return result;
 }
}
registerProcessor("frek-dsp-v1",TraceProcessor);
