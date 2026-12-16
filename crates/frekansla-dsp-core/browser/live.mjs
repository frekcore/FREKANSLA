// One source, one audible branch. Native is a hot standby, not a second DSP core.
export async function connectLiveTrack({context, source, track, buffer, destination, module, NodeClass = globalThis.AudioWorkletNode, readyTimeoutMs = 1000}) {
  const gain = context.createGain();
  const panner = context.createStereoPanner();
  const analyser = context.createAnalyser();
  analyser.fftSize = 256;
  gain.gain.value = track.gain;
  panner.pan.value = track.pan;
  source.connect(gain); gain.connect(panner); panner.connect(analyser); analyser.connect(destination);
  let processor, rustGate, nativeGate, timer, settled, disposed = false;
  let engine = "web-audio", levels = null;
  const disconnect = node => { try { node?.disconnect(); } catch (_) {} };
  const clearRust = () => {
    clearTimeout(timer);
    if (processor) {
      processor.port.onmessage = null;
      processor.removeEventListener("processorerror", fallback);
      try { processor.port.close(); } catch (_) {}
      try { source.disconnect(processor); } catch (_) {}
      disconnect(processor);
    }
    disconnect(rustGate);
    processor = undefined;
    rustGate = undefined;
  };
  const fallback = () => {
    if (disposed) return;
    if (rustGate) rustGate.gain.value = 0;
    if (nativeGate) nativeGate.gain.value = 1;
    engine = "web-audio";
    levels = null;
    clearRust();
    settled?.();
  };
  const handle = {
    analyser,
    get engine() { return engine; },
    getLevels: () => levels,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearRust();
      settled?.();
      [gain, panner, nativeGate, analyser].forEach(disconnect);
    },
  };
  if (!module || ![1, 2].includes(buffer.numberOfChannels) || typeof NodeClass !== "function") return handle;
  try {
    nativeGate = context.createGain();
    nativeGate.gain.value = 1;
    // Replace the direct native connection before source.start; no duplicate path.
    panner.disconnect(analyser);
    panner.connect(nativeGate); nativeGate.connect(analyser);
    rustGate = context.createGain();
    rustGate.gain.value = 0;
    processor = new NodeClass(context, "frek-dsp-v1", {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
      channelCount: 2, channelCountMode: "clamped-max", channelInterpretation: "speakers",
      processorOptions: {module, gain: track.gain, pan: track.pan},
    });
    const ready = new Promise(resolve => {
      settled = resolve;
      timer = setTimeout(fallback, readyTimeoutMs);
      processor.addEventListener("processorerror", fallback);
      processor.port.onmessage = ({data}) => {
        if (data?.type === "ready") {
          clearTimeout(timer);
          nativeGate.gain.value = 0;
          rustGate.gain.value = 1;
          engine = "rust-wasm";
          resolve();
        } else if (data?.type === "levels" && engine === "rust-wasm") {
          if (!Number.isFinite(data.peak) || !Number.isFinite(data.rms)) fallback();
          else levels = {peak: data.peak, rms: data.rms};
        } else if (data === "error") fallback();
      };
    });
    source.connect(processor); processor.connect(rustGate); rustGate.connect(analyser);
    await ready;
  } catch (_) {
    fallback();
    // If setup failed before nativeGate was connected, restore the original graph.
    if (nativeGate) {
      try { panner.disconnect(); } catch (_) {}
      disconnect(nativeGate);
      panner.connect(analyser);
      nativeGate = undefined;
    }
  }
  return handle;
}
