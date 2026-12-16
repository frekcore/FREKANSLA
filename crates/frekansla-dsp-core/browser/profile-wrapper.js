// Test-only wrapper; the production processor and algorithms are unchanged.
class ProfiledProcessor extends FrekDspProcessor {
 constructor(options){
  super(options);
  this.profileClock=typeof performance!=="undefined"&&typeof performance.now==="function";
  this.profileSamples=new Float64Array(32);this.profileCount=0;
 }
 process(inputs,outputs){
  const t=this.profileClock?performance.now():0;
  const alive=super.process(inputs,outputs);
  if(this.profileClock)this.profileSamples[this.profileCount]=(performance.now()-t)*1000;
  this.profileCount++;
  if(this.profileCount===32){
   this.port.postMessage({type:"profile",clock:this.profileClock,blocks:this.profileCount,us:this.profileClock?Array.from(this.profileSamples):[]});
   this.profileCount=0;
  }
  return alive;
 }
}
registerProcessor("frek-dsp-v1",ProfiledProcessor);
