// Qualification-only instrumentation, bounded per-quantum samples from the same graph.
class MixedTraceProcessor extends FrekDspProcessor {
 constructor(options){
  super(options);
  this.track=options.processorOptions.traceTrack;
  this.traceCount=0;this.traceSent=false;
  const n=Math.ceil(this.totalFrames/128);
  this.samples=new Float32Array(n*12);this.channels=new Uint8Array(n);
 }
 process(inputs,outputs){
  const n=outputs[0][0].length,frame=currentFrame,block=frame/128,input=inputs[0];
  if(n!==128||!Number.isInteger(block)||block>=this.channels.length){this.port.postMessage("error");return false;}
  if(frame+n>=this.totalFrames&&!this.traceSent){
   this.traceSent=true;
   this.port.postMessage({type:"trace",track:this.track,blocks:this.traceCount,samples:this.samples,channels:this.channels},[this.samples.buffer,this.channels.buffer]);
   return super.process(inputs,outputs);
  }
  this.channels[block]=input.length;
  for(let j=0;j<3;j++){const pos=[0,64,127][j];this.samples[block*12+j]=input[0]?.[pos]??0;this.samples[block*12+3+j]=input[1]?.[pos]??0;}
  const alive=super.process(inputs,outputs);
  for(let j=0;j<3;j++){const pos=[0,64,127][j];this.samples[block*12+6+j]=outputs[0][0][pos];this.samples[block*12+9+j]=outputs[0][1][pos];}
  this.traceCount++;
  return alive;
 }
}
registerProcessor("frek-dsp-v1",MixedTraceProcessor);
