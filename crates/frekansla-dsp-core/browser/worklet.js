/* FREKANSLA DSP ABI 1. No signal-processing algorithm is duplicated here. */
class FrekDspProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { module, gain, pan, totalFrames, planar } = options.processorOptions;
    this.totalFrames = totalFrames;
    this.failed = false;
    this.done = false;
    this.live = totalFrames === undefined;
    this.meterFrames = 0;
    this.meterPeak = 0;
    this.meterEnergy = 0;
    try {
      const e = new WebAssembly.Instance(module).exports;
      if (e.dsp_abi_version() !== 1) throw Error("DSP ABI mismatch");
      e.dsp_configure(gain, pan, sampleRate, 0);
      this.e = e;
      this.mono = new Float32Array(e.memory.buffer, e.dsp_mono_ptr(), e.dsp_capacity());
      this.stereo = new Float32Array(e.memory.buffer, e.dsp_stereo_ptr(), e.dsp_capacity() * 2);
      this.planar = !this.live && planar === true;
      if (this.planar && typeof e.dsp_process_planar_static !== "function") throw Error("Planar ABI unavailable");
      if (this.planar) {
        this.right = new Float32Array(e.memory.buffer, e.dsp_planar_right_ptr(), e.dsp_capacity());
        this.left128 = this.mono.subarray(0,128);
        this.right128 = this.right.subarray(0,128);
      }
      if (this.live) this.port.postMessage({type: "ready"});
    } catch (_) {
      this.failed = true;
      this.port.postMessage("error");
    }
  }
  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (this.failed) return false;
    try {
      const n = output[0].length;
      if (output.length !== 2 || n > this.mono.length || input.length > 2) throw Error("DSP channel or block mismatch");
      if (input.length === 0) {
        output[0].fill(0);
        output[1].fill(0);
      } else if (this.planar) {
        this.mono.set(input[0]);
        if(input.length===2)this.right.set(input[1]);
        if(this.e.dsp_process_planar_static(input.length,n)!==1)throw Error("DSP rejected planar block");
        output[0].set(n===128?this.left128:this.mono.subarray(0,n));
        output[1].set(n===128?this.right128:this.right.subarray(0,n));
      } else {
        if (input.length === 1) this.mono.set(input[0]);
        else for (let i = 0; i < n; i++) {
          this.stereo[2 * i] = input[0][i];
          this.stereo[2 * i + 1] = input[1][i];
        }
        if (this.e.dsp_process(input.length, n) !== 1) throw Error("DSP rejected block");
        for (let i = 0; i < n; i++) {
          output[0][i] = this.stereo[2 * i];
          output[1][i] = this.stereo[2 * i + 1];
        }
      }
      if (this.live) {
        const peak = input.length ? this.e.dsp_peak() : 0;
        const rms = input.length ? this.e.dsp_rms() : 0;
        this.meterPeak = Math.max(this.meterPeak, peak);
        this.meterEnergy += rms * rms * n;
        this.meterFrames += n;
        if (this.meterFrames >= sampleRate * 0.06) {
          this.port.postMessage({type: "levels", peak: this.meterPeak, rms: Math.sqrt(this.meterEnergy / this.meterFrames)});
          this.meterFrames = 0;
          this.meterPeak = 0;
          this.meterEnergy = 0;
        }
      }
      if (!this.live && !this.done && currentFrame + n >= this.totalFrames) {
        this.done = true;
        this.port.postMessage("complete");
      }
      return true;
    } catch (_) {
      this.failed = true;
      this.port.postMessage("error");
      return false;
    }
  }
}
registerProcessor("frek-dsp-v1", FrekDspProcessor);
