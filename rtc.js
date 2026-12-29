import { arrayUnion, onSnapshot, setDoc, updateDoc } from "firebase/firestore";

// Fetch temporary TURN credentials from the deployment, never from a bundled secret.
export async function configureRelay(config) {
  const endpoint = import.meta.env.VITE_TURN_ENDPOINT;
  if (!endpoint) return;
  const [stun] = config.iceServers;
  config.iceServers = [stun];
  try {
    const response = await fetch(endpoint, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error("TURN " + response.status);
    const { iceServers } = await response.json();
    for (const server of iceServers) {
      if (server.username && server.credential && [server.urls].flat().every(url => /^turns?:/.test(url))) {
        new RTCPeerConnection({ iceServers: [server] }).close();
        config.iceServers.push(server);
      }
    }
    if (config.iceServers.length < 2) throw Error("No TURN servers");
  } catch (error) {
    console.warn("TURN unavailable", error);
    return false;
  }
  return true;
}

// Send a single SDP containing gathered candidates instead of opening two
// additional Firestore listeners and writing each candidate separately.
async function localSDP(pc, description) {
  await pc.setLocalDescription(description);
  if (pc.iceGatheringState !== "complete") {
    await new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        pc.removeEventListener("icegatheringstatechange", check);
        resolve();
      };
      const check = () => { if (pc.iceGatheringState === "complete") finish(); };
      const timer = setTimeout(finish, 3500);
      pc.addEventListener("icegatheringstatechange", check);
      check();
    });
  }
  return pc.localDescription.toJSON();
}

// Only the lower peer ID offers. Each restart gets a new token so an old
// answer cannot be applied to a newer negotiation.
export function signalPair(pc, ref, offerer, prepareAnswer, onState) {
  let stopped = false, revision, timer, attempts = 0;
  let chain = Promise.resolve();
  // Slow network interfaces or relays may produce candidates after the
  // initial SDP. Keep those candidates scoped to the current ICE generation.
  const field = offerer ? "offerIce" : "answerIce";
  let applied = 0;
  async function publish(description, id) {
    let published = false;
    let pending = [];
    let batch;
    const flush = () => {
      if (stopped || revision !== id || !pending.length) return;
      updateDoc(ref, { [field]: arrayUnion(...pending) }).catch(error => console.warn("Late ICE", error));
      pending = [];
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!published || stopped) return;
      if (!candidate) return flush();
      const item = { id, candidate: candidate.toJSON() };
      pending.push(item);
      clearTimeout(batch);
      batch = setTimeout(flush, 200);
    };
    const sdp = await localSDP(pc, description);
    if (stopped) return;
    const write = offerer
      ? setDoc(ref, { revision: id, offer: sdp })
      : updateDoc(ref, { answer: sdp, answerFor: id });
    published = true;
    await write;
  }
  const connected = () => pc.connectionState === "connected";
  const schedule = delay => {
    clearTimeout(timer);
    if (stopped) return;
    timer = setTimeout(() => {
      if (connected()) return;
      attempts++;
      if (offerer) enqueue(offer);
      else if (revision) enqueue(() => setDoc(ref, { restart: crypto.randomUUID() }, { merge: true }));
      schedule(Math.min(60000, 18000 + attempts * 5000));
    }, delay);
  };
  function enqueue(action) {
    chain = chain.then(() => !stopped && action()).catch(error => {
      if (stopped) return;
      console.warn("Pair negotiation failed", error);
      schedule(5000);
    });
  }
  async function offer() {
    revision = crypto.randomUUID();
    applied = 0;
    await publish(await pc.createOffer({ iceRestart: true }), revision);
  }
  let lastRequest;
  const unsubscribe = onSnapshot(ref, snapshot => {
    const data = snapshot.data();
    if (!data || stopped) return;
    if (offerer && data.restart && data.restart !== lastRequest) {
      lastRequest = data.restart;
      enqueue(offer);
      return;
    }
    enqueue(async () => {
      if (offerer) {
        if (data.answer && data.answerFor === revision && pc.signalingState === "have-local-offer") {
          await pc.setRemoteDescription(data.answer);
        }
      } else if (data.offer && data.revision !== revision) {
        await pc.setRemoteDescription(data.offer);
        await prepareAnswer();
        applied = 0;
        revision = data.revision;
        await publish(await pc.createAnswer(), revision);
      }
      if (data.revision !== revision || !pc.remoteDescription || pc.signalingState !== "stable") return;
      const list = data[offerer ? "answerIce" : "offerIce"] || [];
      while (applied < list.length) {
        const item = list[applied++];
        if (item.id === revision) await pc.addIceCandidate(item.candidate);
      }
    });
  }, error => {
    console.warn("Pair listener stopped", error);
    onState("failed");
  });
  pc.onconnectionstatechange = () => {
    onState(pc.connectionState);
    if (connected()) {
      clearTimeout(timer);
      attempts = 0;
    } else if (pc.connectionState === "disconnected" || pc.connectionState === "failed") {
      schedule(pc.connectionState === "failed" ? 1000 : 6000);
    } else schedule(35000);
  };
  if (offerer) enqueue(offer);
  schedule(35000);
  return () => {
    stopped = true;
    clearTimeout(timer);
    pc.onicecandidate = pc.onconnectionstatechange = null;
    unsubscribe();
  };
}

export async function adaptVideo(entry, count, sharing) {
  const sender = entry.pc.getSenders().find(s => s.track?.kind === "video");
  if (!sender || entry.pc.signalingState !== "stable") return;
  const params = sender.getParameters();
  if (!params.encodings?.length) return;
  const [width, rate, fps] = sharing ? [1280, 850, 12]
    : count >= 7 ? [320, 210, 12] : count >= 4 ? [480, 410, 18] : [960, 1100, 25];
  const scale = Math.max(1, (sender.track.getSettings().width || width) / width);
  const maxBitrate = rate * (entry.congested ? 550 : 1000);
  const encoding = params.encodings[0];
  if (encoding.maxBitrate === maxBitrate && encoding.scaleResolutionDownBy === scale &&
      encoding.maxFramerate === fps) return;
  Object.assign(encoding, { maxBitrate, maxFramerate: fps, scaleResolutionDownBy: scale });
  try { await sender.setParameters(params); }
  catch (error) { console.debug("Video limits unavailable", error); }
}


// Use recent packet loss rather than a lifetime average that can hide a dropout.
export async function measureLink(entry) {
  if (entry.state !== "connected") return entry.state === "connecting" ? "pending" : "poor";
  const stats = await entry.pc.getStats();
  let lost = 0, received = 0, rtt = 0, upstreamLoss = 0;
  stats.forEach(report => {
    if (report.type === "candidate-pair" && report.nominated && report.state === "succeeded") {
      rtt = Math.max(rtt, report.currentRoundTripTime || 0);
    } else if (report.type === "inbound-rtp") {
      lost += report.packetsLost || 0;
      received += report.packetsReceived || 0;
    } else if (report.type === "remote-inbound-rtp") {
      upstreamLoss = Math.max(upstreamLoss, report.fractionLost || 0);
    }
  });
  const previous = entry.sample;
  entry.sample = { lost, received };
  if (!previous) return "pending";
  const missing = Math.max(0, lost - previous.lost);
  const total = received - previous.received + missing;
  const loss = total > 0 ? missing / total : 0;
  entry.congested = upstreamLoss > 0.04 || rtt > 0.4;
  const idle = entry.data?.micEnabled === false && entry.data.camEnabled === false && !entry.data.sharingScreen;
  if ((!idle && total <= 0) || rtt > 0.5 || Math.max(loss, upstreamLoss) > 0.08) return "poor";
  if (rtt > 0.2 || Math.max(loss, upstreamLoss) > 0.025) return "fair";
  return "good";
}
