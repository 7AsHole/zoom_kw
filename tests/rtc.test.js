import test from "node:test";
import assert from "node:assert/strict";
import { adaptVideo, measureLink } from "../rtc.js";

test("video caps respond to room size, congestion and screen sharing", async () => {
  let encoding = {};
  const sender = {
    track: { kind: "video", getSettings: () => ({ width: 1280 }) },
    getParameters: () => ({ encodings: [{ ...encoding }] }),
    setParameters: async params => { encoding = params.encodings[0]; },
  };
  const entry = { pc: { signalingState: "stable", getSenders: () => [sender] } };
  await adaptVideo(entry, 9, false);
  assert.deepEqual(encoding, { maxBitrate: 210000, maxFramerate: 12, scaleResolutionDownBy: 4 });
  entry.congested = true;
  await adaptVideo(entry, 9, false);
  assert.ok(encoding.maxBitrate < 210000);
  entry.congested = false;
  await adaptVideo(entry, 9, true);
  assert.equal(encoding.scaleResolutionDownBy, 1);
  await adaptVideo(entry, 4, false);
  assert.equal(encoding.maxBitrate, 410000);
  await adaptVideo(entry, 2, false);
  assert.equal(encoding.maxBitrate, 1100000);
});

test("connection status measures recent losses and recovers after congestion", async () => {
  const stream = { type: "inbound-rtp", packetsReceived: 10000, packetsLost: 0 };
  const pair = { type: "candidate-pair", nominated: true, state: "succeeded", currentRoundTripTime: 0.05 };
  const entry = { state: "connected", pc: { getStats: async () => [stream, pair] } };
  assert.equal(await measureLink(entry), "pending");
  stream.packetsReceived += 100;
  stream.packetsLost += 4;
  assert.equal(await measureLink(entry), "fair");
  pair.currentRoundTripTime = 0.65;
  stream.packetsReceived += 100;
  assert.equal(await measureLink(entry), "poor");
  assert.equal(entry.congested, true);
  pair.currentRoundTripTime = 0.05;
  stream.packetsReceived += 100;
  assert.equal(await measureLink(entry), "good");
  assert.equal(entry.congested, false);
  assert.equal(await measureLink(entry), "poor");
  entry.data = { micEnabled: false, camEnabled: false, sharingScreen: false };
  assert.equal(await measureLink(entry), "good");
  entry.data.sharingScreen = true;
  assert.equal(await measureLink(entry), "poor");
  entry.state = "failed";
  assert.equal(await measureLink(entry), "poor");
});

