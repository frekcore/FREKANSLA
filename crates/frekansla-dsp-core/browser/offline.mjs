// Caller must discard the entire rendered result on any failed node.
// Native fallback is owned by the host; no alternate DSP implementation here.
export async function renderRustOffline({context, tracks, buffers, module, workletUrl, timeoutMs = 2000, planar = false, NodeClass = globalThis.AudioWorkletNode}) {
  if (!context.audioWorklet || typeof NodeClass !== "function" || !tracks.length) throw Error("DSP worklet unavailable");
  if (tracks.some(t => ![1, 2].includes(buffers[t.asset_id]?.numberOfChannels))) throw Error("Unsupported DSP source channels");
  let timer;
  const nodes = [];
  try {
    await context.audioWorklet.addModule(workletUrl);
    const completions = tracks.map(track => {
      const source = context.createBufferSource();
      source.buffer = buffers[track.asset_id];
      const processor = new NodeClass(context, "frek-dsp-v1", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
        channelCount: 2, channelCountMode: "clamped-max", channelInterpretation: "speakers",
        processorOptions: {module, gain: track.gain, pan: track.pan, totalFrames: context.length, planar},
      });
      nodes.push({source, processor});
      const completion = new Promise((resolve, reject) => {
        processor.port.onmessage = ({data}) => data === "complete" ? resolve() : reject(Error("DSP processor failed"));
        processor.onprocessorerror = () => reject(Error("DSP processor error"));
      });
      // Attach rejection handlers before rendering begins.
      completion.catch(() => {});
      source.connect(processor);
      processor.connect(context.destination);
      source.start(track.offset, track.sourceIn, track.sourceDuration);
      return completion;
    });
    const allComplete = Promise.all(completions);
    allComplete.catch(() => {});
    const rendered = await context.startRendering();
    await Promise.race([allComplete, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("DSP completion unconfirmed")), timeoutMs);
    })]);
    return rendered;
  } finally {
    clearTimeout(timer);
    for (const {source, processor} of nodes) {
      processor.port.onmessage = null;
      processor.onprocessorerror = null;
      processor.port.close();
      source.disconnect();
      processor.disconnect();
    }
  }
}
