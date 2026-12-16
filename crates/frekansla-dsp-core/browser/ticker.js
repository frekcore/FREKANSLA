class Ticker extends AudioWorkletProcessor {
 constructor(){super();this.blocks=0;this.sumUs=0;this.clock=typeof performance!=="undefined"&&typeof performance.now==="function";}
 process(_,outputs){
  const t=this.clock?performance.now():0;
  outputs[0][0].fill(0);
  if(this.clock)this.sumUs+=(performance.now()-t)*1000;
  if(++this.blocks===16){this.port.postMessage({frame:currentFrame,block:outputs[0][0].length,clock:this.clock,callbackUs:this.clock?this.sumUs/16:null});this.blocks=0;this.sumUs=0;}
  return true;
 }
}
registerProcessor("frek-profile-ticker",Ticker);
