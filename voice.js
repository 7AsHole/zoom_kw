const meters = new Map();
let pulse;
let speaker;
let holdUntil = 0;

export function watchVoice(tile, context, stream) {
  unwatchVoice(tile);
  if (!stream?.getAudioTracks().length) return;
  const source = context.createMediaStreamSource(stream);
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  source.connect(analyser);
  meters.set(tile, { source, analyser, samples: new Float32Array(analyser.fftSize) });
  pulse ??= setInterval(pickSpeaker, 120);
}

export function unwatchVoice(tile) {
  meters.get(tile)?.source.disconnect();
  meters.delete(tile);
  if (tile === speaker) {
    speaker.classList.remove("speaking");
    speaker = null;
    holdUntil = 0;
  }
  if (!meters.size) {
    clearInterval(pulse);
    pulse = null;
  }
}

function pickSpeaker() {
  let loudest;
  let threshold = 0.021;
  for (const [tile, { analyser, samples }] of meters) {
    if (tile.querySelector(".mic-icon.muted")) continue;
    analyser.getFloatTimeDomainData(samples);
    let power = 0;
    for (const sample of samples) power += sample * sample;
    const level = Math.sqrt(power / samples.length) * (tile === speaker ? 1.25 : 1);
    if (level > threshold) {
      loudest = tile;
      threshold = level;
    }
  }
  if (loudest) holdUntil = performance.now() + 480;
  else if (performance.now() < holdUntil && !speaker?.querySelector(".mic-icon.muted")) return;
  if (speaker === loudest) return;
  speaker?.classList.remove("speaking");
  speaker = loudest;
  speaker?.classList.add("speaking");
}
