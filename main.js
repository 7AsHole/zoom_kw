import { watchVoice, unwatchVoice } from "./voice.js";
import { configureRelay, signalPair, adaptVideo, measureLink } from "./rtc.js";
// initial the firebase and firestore database
import { initializeAuth, inMemoryPersistence, signInAnonymously } from "firebase/auth";
import { initializeApp } from "firebase/app";
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  FieldPath,
  deleteField,
  runTransaction,
  updateDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp,
} from "firebase/firestore";
import "./zoom_kw.css";

// firebase config from environment variables 
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim().split(/\s+/, 1)[0],
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID,
};

// connect to the firebaseconfig and get the database from firestore
const app = initializeApp(firebaseConfig);
const firestore = getFirestore(app);
// Isolate guest identities across tabs. The SDK renews tokens while the page is open.
const auth = initializeAuth(app, { persistence: inMemoryPersistence });

// Hard cap on participants in a single call (drives the 1x1 -> 3x3 grid).
const MAX_PEERS = 9;
let flipErrorCount = 0;

// A variable for get your ip, port and network path
const servers = {
  iceServers: [
    {
      urls: ["stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302"],
    },
  ],
  bundlePolicy: "max-bundle",
};

// A unique Variable for the user and coonect between each other inside a room
let myPeerId = crypto.randomUUID();

// A variable for connect to html id
const webcamButton = document.getElementById("webcamButton");
const callButton = document.getElementById("callButton");
const callInput = document.getElementById("callInput");
const answerButton = document.getElementById("answerButton");
const hangupButton = document.getElementById("hangupButton");
const micButton = document.getElementById("micButton");
const sharescreenButton = document.getElementById("sharescreenButton");
const copyLink = document.getElementById("copyLink");
const liveDot = document.getElementById("liveDot");
const activeUser = document.getElementById("activeUser");
const callGrid = document.getElementById("callGrid");
const flipcamButton = document.getElementById("flipcamButton");
const toastContainer = document.getElementById("toastContainer");
const helpButton = document.getElementById("helpButton");
const helpModal = document.getElementById("helpModal");

const displayName = document.getElementById("displayName");
const elapsed = document.getElementById("elapsed");
let callClock;
let linkTimer;
const linkLabels = {
  pending: "Menghubungkan…", good: "Koneksi baik",
  fair: "Koneksi kurang stabil", poor: "Koneksi buruk", retry: "Menyambungkan kembali…",
};

function setQuality(tile, quality) {
  const badge = tile?.querySelector(".quality");
  if (!badge) return;
  badge.dataset.level = quality;
  badge.title = linkLabels[quality];
  badge.setAttribute("aria-label", badge.title);
}

async function checkLink(entry) {
  if (entry.measuring) return;
  entry.measuring = true;
  try {
    const quality = await measureLink(entry);
    setQuality(entry.tileEl, ["failed", "disconnected"].includes(entry.state) ? "retry" : quality);
    await adaptVideo(entry, peers.size + 1, !!screenStream);
  } catch {
    setQuality(entry.tileEl, "pending");
  } finally {
    entry.measuring = false;
  }
}

function startCallDisplay() {
  const start = performance.now();
  const tick = () => {
    const seconds = Math.floor((performance.now() - start) / 1000);
    const parts = [Math.floor(seconds / 60) % 60, seconds % 60];
    if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600));
    elapsed.textContent = parts.map(n => String(n).padStart(2, "0")).join(":");
  };
  tick();
  elapsed.hidden = false;
  callClock = setInterval(tick, 1000);
  linkTimer = setInterval(() => peers.forEach(checkLink), 3000);
}

function setIdentity(tile, name) {
  const local = tile.dataset.peerId === myPeerId;
  const clean = typeof name === "string" ? name.trim().slice(0, 28) : "";
  const label = clean ? clean + (local ? " (Anda)" : "") : tile.dataset.fallback;
  tile.setAttribute("aria-label", label);
  const caption = tile.querySelector(".person-name");
  caption.title = caption.textContent = label;
  const words = clean.split(/\s+/);
  tile.querySelector(".avatar").textContent = clean
    ? [words[0], ...(words.length > 1 ? [words.at(-1)] : [])].map(w => Array.from(w)[0]).join("").toUpperCase()
    : tile.dataset.initials;
}

displayName.addEventListener("input", () => {
  if (localTile) setIdentity(localTile, displayName.value);
});

function syncPeerTile(entry, data) {
  const tile = entry.tileEl;
  setIdentity(tile, data.displayName);
  setTileMicState(tile, data.micEnabled !== false);
  setTileScreenShareState(tile, !!data.sharingScreen, !!data.sharingScreenAudio);
  setTileStreamVisible(tile, entry.stream.getVideoTracks().length > 0 &&
    (data.camEnabled !== false || !!data.sharingScreen));
}

// remove all focused on participoant tile and add only one focus on the grid and tile  
function pinTile(tile) {
  if (!tile || participantTotal() < 2) return;

  callGrid
    .querySelectorAll(".participant-tile.focused")
    .forEach((t) => t.classList.remove("focused"));

  tile.classList.add("focused");
  callGrid.classList.add("has-focus");
}

// a loop for checkin if tile a shrescreen then focus the latest sharescreen and if not reset tile focus and grid
function focusLatestScreenShare() {
  const screenTiles = Array.from(callGrid.querySelectorAll(".participant-tile"))
    .filter((t) => t.dataset.sharingScreen === "true" || t.dataset.isScreen === "true");

  if (screenTiles.length > 0) {
    const latestTile = screenTiles[screenTiles.length - 1];
    pinTile(latestTile);
  } else {
    callGrid.classList.remove("has-focus");
    callGrid
      .querySelectorAll(".participant-tile.focused")
      .forEach((t) => t.classList.remove("focused"));
  }
}

//  a function to show error message by create elemnt in html for 4.5s
function showToast(message, type = "error", timeoutMs = 4500) {
  if (!toastContainer) {
    console[type === "error" ? "error" : "log"](message);
    return;
  }
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;

  const icon = document.createElement("i");
  icon.className =
    "toast-icon fa-solid " +
    (type === "error" ? "fa-circle-exclamation" : "fa-circle-info");

  const text = document.createElement("span");
  text.textContent = message;

  toast.append(icon, text);
  toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add("leaving");
    toast.addEventListener("transitionend", () => toast.remove(), { once: true });
    setTimeout(() => toast.remove(), 300);
  }, timeoutMs);
}
// check if device mobile or not
function isMobileUA() {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}
// check if device support audio and video hardware
function isDisplayCaptureSupported() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);
}

// catch any error past .catch() by access tab browser in the background
window.addEventListener("unhandledrejection", (event) => {
  console.error("Unhandled error:", event.reason);
  showToast("Terjadi kesalahan. Silakan coba lagi.");
});

// --- Step-by-step help modal (the grey "?" beside "Call") ---------------
if (helpButton && helpModal) {
  const openHelp = () => {
    helpModal.hidden = false;
  };
  const closeHelp = () => {
    helpModal.hidden = true;
  };

  helpButton.addEventListener("click", openHelp);
  helpModal.querySelectorAll("[data-close]").forEach((el) =>
    el.addEventListener("click", closeHelp)
  );
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !helpModal.hidden) closeHelp();
  });
}

// Prefill the call ID from a shared link like ?call=abc123
const prefillCallId = new URLSearchParams(window.location.search).get("call");
if (prefillCallId) callInput.value = prefillCallId;

let localStream = null;
let screenStream = null;
let micEnabled = false;
let camEnabled = false;
let inCall = false;
let sessionId;
let roomRef = null;
let unsubPeers = null;
let localTile = null;
let nextTileNumber = 2; // "User 1" is always the local tile
let currentFacingMode = 'user';

// remotePeerId -> { pc, stream, tileEl, unsubs: [], pendingCandidates: [] }
const peers = new Map();
const PRESENCE_HEARTBEAT_MS = 10000;
const PRESENCE_TIMEOUT_MS = 45000;

let presenceHeartbeatTimer = null;

callButton.disabled = true;
answerButton.disabled = true;
hangupButton.disabled = true;
copyLink.disabled = true;

/* =========================================================================
   1. Keep audio alive when the tab/app is minimized (Android/iOS)
   ---------------------------------------------------------------------
   Mobile OSes are aggressive about suspending backgrounded browser tabs.
   Two things help a real WebRTC audio track keep flowing instead of the
   whole page (and its sockets/timers) getting frozen:

   1. A Screen Wake Lock while the call is active and the page is visible,
      re-acquired whenever the app comes back to the foreground (wake locks
      are always released while hidden - they can't prevent backgrounding
      itself, but they stop the screen sleeping mid-call and help the page
      resume cleanly).
   2. A silent, always-playing <audio> element. Browsers (especially iOS
      Safari) treat a page with active "media playback" much more leniently
      when backgrounded than an otherwise idle tab - this is the same trick
      background radio/podcast web players use. It does NOT guarantee
      indefinite background operation and it can't keep the *camera* alive
      (iOS revokes camera access the instant a tab backgrounds - that's an
      OS-level privacy rule no website can bypass), but it meaningfully
      extends how long your mic audio and the underlying connection survive.

   The silent track is generated at runtime with Web Audio (no external
   asset needed), so there's nothing to fetch or that can 404. */

let wakeLock = null;
let keepAliveAudioEl = null;
let keepAliveCtx = null;

async function requestWakeLock() {
  if (!("wakeLock" in navigator)) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    wakeLock.addEventListener("release", () => {
      wakeLock = null;
    });
  } catch (err) {
    // Not fatal - just means the screen may sleep during the call.
    console.warn("Wake lock unavailable:", err);
  }
}

function startBackgroundAudioKeepAlive() {
  try {
    if (keepAliveAudioEl) return; // already running
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;

    keepAliveCtx = new AudioContextClass();
    const oscillator = keepAliveCtx.createOscillator();
    const gain = keepAliveCtx.createGain();
    gain.gain.value = 0.00001; // effectively silent, but a real signal
    const destination = keepAliveCtx.createMediaStreamDestination();
    oscillator.connect(gain).connect(destination);
    oscillator.start();

    keepAliveAudioEl = document.createElement("audio");
    keepAliveAudioEl.srcObject = destination.stream;
    keepAliveAudioEl.setAttribute("playsinline", "");
    keepAliveAudioEl.autoplay = true;
    keepAliveAudioEl.style.display = "none";
    document.body.appendChild(keepAliveAudioEl);
    keepAliveAudioEl.play().catch((err) => {
      console.warn("Background keep-alive audio couldn't start:", err);
    });

    if ("mediaSession" in navigator) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: "ZOOM KW — panggilan berlangsung",
        });
        navigator.mediaSession.playbackState = "playing";
        navigator.mediaSession.setActionHandler("play", () => {});
        navigator.mediaSession.setActionHandler("pause", () => {});
      } catch (err) {
        console.warn("mediaSession setup failed:", err);
      }
    }
  } catch (err) {
    console.warn("Could not start background audio keep-alive:", err);
  }
}

function stopBackgroundAudioKeepAlive() {
  if (keepAliveAudioEl) {
    keepAliveAudioEl.pause();
    keepAliveAudioEl.srcObject = null;
    keepAliveAudioEl.remove();
    keepAliveAudioEl = null;
  }
  if (keepAliveCtx) {
    keepAliveCtx.close().catch(() => {});
    keepAliveCtx = null;
  }
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
  if ("mediaSession" in navigator) {
    navigator.mediaSession.playbackState = "none";
  }
}

document.addEventListener("visibilitychange", async () => {
  if (!inCall) return;
  if (document.visibilityState === "visible") {
    await requestWakeLock();
    if (keepAliveCtx && keepAliveCtx.state === "suspended") {
      keepAliveCtx.resume().catch(() => {});
    }
  }
});

let mixedTrack = null;
let screenAudioMixCtx = null;

function mixAudioStreams(micStream, screenAudioTrack) {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  screenAudioMixCtx = new AudioContextClass();

  const destination = screenAudioMixCtx.createMediaStreamDestination();

  // 1. Connect Microphone Track
  if (micStream && micStream.getAudioTracks().length > 0) {
    const micSource = screenAudioMixCtx.createMediaStreamSource(micStream);
    micSource.connect(destination);
  }

  // 2. Connect Screen Share Audio Track
  if (screenAudioTrack) {
    const tempScreenStream = new MediaStream([screenAudioTrack]);
    const screenSource = screenAudioMixCtx.createMediaStreamSource(tempScreenStream);
    screenSource.connect(destination);
  }

  // Return the newly combined audio track
  mixedTrack = destination.stream.getAudioTracks()[0];
  return mixedTrack;
}

// Plugging/unplugging a headset, dongle, or Bluetooth device can make the
// OS switch its default mic mid-call - when that happens the browser often
// just ends the current mic track outright, going silent with no warning
// (mute state stays "unmuted" even though nothing is actually coming
// through). This grabs a fresh mic track when that happens and re-wires it
// everywhere the old one was in use, without dropping the call.
function attachMicRecovery(track) {
  if (!track) return;
  track.addEventListener("ended", async () => {
    const original = localStream;
    if (!original?.getTracks().includes(track)) return; // call already ended - nothing to recover

    console.warn("Mic track ended (likely a device change) - reconnecting.");
    showToast("Menyambungkan mikrofon baru…", "info");

    try {
      const freshStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const freshTrack = freshStream.getAudioTracks()[0];
      if (original !== localStream) return freshTrack?.stop();
      if (!freshTrack) return;

      freshTrack.enabled = micEnabled; // keep whatever mute state the user had set
      if (localStream.getAudioTracks().includes(track)) {
        localStream.removeTrack(track);
      }
      localStream.addTrack(freshTrack);
      watchVoice(localTile, getAudioMixContext(), localStream);
      attachMicRecovery(freshTrack); // re-arm in case the device changes again

      // If a screen share with system audio is active, the outgoing audio
      // is a mixed track built from the mic - rebuild it with the new mic
      // track. Otherwise just swap the plain mic track back in.
      const screenAudioTrack = screenStream?.getAudioTracks()[0] || null;
      const outgoingTrack = screenAudioTrack
        ? mixAudioStreams(localStream, screenAudioTrack)
        : freshTrack;

      Array.from(peers.values()).forEach(({ pc }) => {
        const audioSender = senderFor(pc, "audio");
        if (audioSender) {
          audioSender.replaceTrack(outgoingTrack).catch((err) =>
            console.error("Failed to restore mic for a peer:", err)
          );
        }
      });
    } catch (err) {
      console.error("Failed to reconnect microphone:", err);
      showToast(
        "Mikrofon terputus. Periksa pengaturan audio Anda.",
        "error"
      );
    }
  });
}

/* =========================================================================
   2. Grid helpers
   ========================================================================= */

function participantTotal() {
  return callGrid.children.length;
}

function updateParticipantCount() {
  const total = participantTotal();
  callGrid.dataset.count = String(Math.min(total, MAX_PEERS));

  if (total < 2) {
    callGrid.classList.remove("has-focus");
    callGrid
      .querySelectorAll(".participant-tile.focused")
      .forEach((tile) => tile.classList.remove("focused"));
  }

  if (!inCall) {
    activeUser.textContent = `Belum dimulai · 0/${MAX_PEERS} peserta`;
    liveDot.classList.remove("live");
  } else {
    activeUser.textContent = `Berlangsung · ${total}/${MAX_PEERS} peserta`;
    liveDot.classList.add("live");
  }
}

function setTileMicState(tileEl, enabled) {
  if (!tileEl) return;
  const icon = tileEl.querySelector(".mic-icon");
  icon.classList.toggle("fa-microphone-slash", !enabled);
  icon.classList.toggle("fa-microphone", enabled);
  icon.title = enabled ? "Mikrofon aktif" : "Mikrofon nonaktif";
  icon.classList.toggle("muted", !enabled);
  icon.classList.toggle("active", enabled);
}

// Tracks whether a tile's participant is currently sharing their screen,
// and specifically whether that share includes system/tab audio - the menu
// only offers a "Volume layar" slider when the latter is true (that's
// the only time a remote tile's incoming audio track is actually screen
// audio rather than their mic - see sharescreenButton below).
function setTileScreenShareState(tileEl, sharingScreen, sharingScreenAudio) {
  if (!tileEl) return;
  tileEl.dataset.sharingScreen = sharingScreen ? "true" : "false";
  tileEl.dataset.sharingScreenAudio = sharingScreenAudio ? "true" : "false";
  const icon = tileEl.querySelector(".share-icon");
  if (icon) icon.classList.toggle("sharing", sharingScreen);
  refreshTileMenuIfOpen(tileEl);
}

function setTileStreamVisible(tileEl, visible) {
  if (!tileEl) return;
  tileEl.classList.toggle("has-stream", visible);
}

function updateLocalVideoMirror() {
  const videoEl = localTile?.querySelector("video");
  if (!videoEl) return;
  videoEl.classList.toggle("front-camera", currentFacingMode === "user" && !screenStream);
}

// --- Dynamic "spotlight" grid scaling (requirement #2) -------------------
// Tapping a tile grows it to fill the main area while every other tile
// shrinks into a thumbnail strip. Tapping the same tile again restores the
// even grid. Only one tile can be focused at a time.
function toggleFocusTile(tile) {
  if (participantTotal() < 2) return;

  const alreadyFocused = tile.classList.contains("focused");
  callGrid
    .querySelectorAll(".participant-tile.focused")
    .forEach((t) => t.classList.remove("focused"));

  if (!alreadyFocused) {
    tile.classList.add("focused");
    callGrid.classList.add("has-focus");
  } else {
    callGrid.classList.remove("has-focus");
  }
}

function clearFocusIfNeeded(tile) {
  if (tile && tile.classList.contains("focused")) {
    callGrid.classList.remove("has-focus");
  }
}

// --- Per-tile digital zoom (requirement #3) -------------------------------
// This is a CSS scale of the local <video> preview element only, so it's
// safe to offer on every tile (yours and everyone else's) - it never
// changes what's actually sent over the wire, only how it's displayed for
// you. It applies equally whether that tile's video is the webcam or an
// active screen share (same <video> element either way).
const ZOOM_LEVELS = [1, 1.25, "contain"];

// tile -> index into ZOOM_LEVELS. Shared so the magnifying-glass button and
// the "Size" dropdown in the tile options menu always agree on state.
const tileZoomIndex = new WeakMap();

function applyZoomLevel(tile, video, index) {
  const level = ZOOM_LEVELS[index];

  if (level === "contain") {
    video.style.transform = "";
    video.style.objectFit = "contain";
  } else {
    video.style.objectFit = "cover";
    const mirrorTransform = video.classList.contains("front-camera")
      ? "scaleX(-1)"
      : "";
    video.style.transform =
      level === 1 ? mirrorTransform : `${mirrorTransform} scale(${level})`;
  }

  tileZoomIndex.set(tile, index);
  return level;
}

function zoomButtonLabel(level) {
  return level === 1.25
    ? "Perbesaran 1,25×, ketuk untuk mengubah"
    : level === "contain"
      ? "Video utuh, ketuk untuk mengubah"
      : "Perbesar video";
}

function attachZoomControl(tile, video) {
  const zoomBtn = document.createElement("button");
  zoomBtn.type = "button";
  zoomBtn.className = "zoom-btn";
  zoomBtn.title = "Perbesar video";
  zoomBtn.setAttribute("aria-label", "Perbesar video atau tampilan layar");
  zoomBtn.innerHTML = '<i class="fa-solid fa-magnifying-glass"></i>';

  zoomBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const nextIndex = ((tileZoomIndex.get(tile) ?? 0) + 1) % ZOOM_LEVELS.length;
    const level = applyZoomLevel(tile, video, nextIndex);
    zoomBtn.classList.toggle("zoom-active", level === 1.25);
    zoomBtn.title = zoomButtonLabel(level);
    syncTileMenuSize(tile);
  });

  tile.appendChild(zoomBtn);
  return zoomBtn;
}

/* =========================================================================
   2b. Per-tile options menu: right-click (desktop) or the "..." button
   (mobile) opens a small popup with Size and Volume controls. Both are
   purely local/view-side - they never affect what other participants see
   or hear.
   ========================================================================= */

// tile -> { source, volumeGain, screenGain }. Remote audio is routed through
// this graph instead of letting the <video> element play it directly, which
// is what makes a per-participant volume slider possible.
const tileAudioGains = new WeakMap();
let audioMixContext = null;

function getAudioMixContext() {
  if (!audioMixContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    audioMixContext = new AudioContextClass();
  }
  if (audioMixContext.state === "suspended") {
    audioMixContext.resume().catch(() => {});
  }
  return audioMixContext;
}

// Chains two gain stages per remote tile: a general "Volume" control, and a
// second "Volume layar" stage that only shows up in the UI while
// that participant is sharing their screen (see sharescreenButton below for
// why a single incoming audio track can represent either mic or screen
// audio, but never both at once).
function ensureTileAudioGraph(tile, stream) {
  if (tileAudioGains.has(tile)) return tileAudioGains.get(tile);
  if (!stream.getAudioTracks().length) return null;

  try {
    const ctx = getAudioMixContext();
    const source = ctx.createMediaStreamSource(stream);
    const volumeGain = ctx.createGain();
    const screenGain = ctx.createGain();
    volumeGain.gain.value = 1;
    screenGain.gain.value = 1;
    source.connect(volumeGain).connect(screenGain).connect(ctx.destination);

    watchVoice(tile, ctx, stream);
    const entry = { source, volumeGain, screenGain };
    tileAudioGains.set(tile, entry);
    return entry;
  } catch (err) {
    console.warn("Could not set up per-tile volume control:", err);
    return null;
  }
}

function teardownTileAudioGraph(tile) {
  const gains = tileAudioGains.get(tile);
  if (!gains) return;
  try {
    gains.source.disconnect();
    gains.volumeGain.disconnect();
    gains.screenGain.disconnect();
  } catch (err) {
    /* already disconnected - fine */
  }
  tileAudioGains.delete(tile);
}

function setTileVolume(tile, factor) {
  const gains = tileAudioGains.get(tile);
  if (gains) gains.volumeGain.gain.value = factor;
}

function setTileScreenShareVolume(tile, factor) {
  const gains = tileAudioGains.get(tile);
  if (gains) gains.screenGain.gain.value = factor;
}

function attachMenuButton(tile, video) {
  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "tile-menu-btn";
  menuBtn.title = "Ukuran dan volume";
  menuBtn.setAttribute("aria-label", "Atur ukuran dan volume");
  menuBtn.innerHTML = '<i class="fa-solid fa-ellipsis"></i>';

  menuBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openTileMenu(tile, video, menuBtn, null);
  });

  tile.appendChild(menuBtn);
  return menuBtn;
}

let tileMenuEl = null;
let tileMenuTargetTile = null;

function ensureTileMenu() {
  if (tileMenuEl) return tileMenuEl;

  tileMenuEl = document.createElement("div");
  tileMenuEl.className = "tile-menu";
  tileMenuEl.hidden = true;
  tileMenuEl.innerHTML = `
    <div class="tile-menu-row">
      <label for="tileMenuSize">Ukuran</label>
      <select id="tileMenuSize" class="tile-menu-size">
        <option value="0">1x</option>
        <option value="1">1,25×</option>
        <option value="2">Tampilkan utuh</option>
      </select>
    </div>
    <div class="tile-menu-row tile-menu-volume-row">
      <label for="tileMenuVolume">Volume <span class="tile-menu-value">100%</span></label>
      <input id="tileMenuVolume" class="tile-menu-volume" type="range" min="0" max="200" step="5" value="100" />
    </div>
    <div class="tile-menu-row tile-menu-screenvolume-row" hidden>
      <label for="tileMenuScreenVolume">Volume layar <span class="tile-menu-value">100%</span></label>
      <input id="tileMenuScreenVolume" class="tile-menu-screenvolume" type="range" min="0" max="200" step="5" value="100" />
    </div>
  `;
  document.body.appendChild(tileMenuEl);

  const sizeSelect = tileMenuEl.querySelector(".tile-menu-size");
  const volumeInput = tileMenuEl.querySelector(".tile-menu-volume");
  const volumeValue = tileMenuEl.querySelector(".tile-menu-volume-row .tile-menu-value");
  const screenVolumeInput = tileMenuEl.querySelector(".tile-menu-screenvolume");
  const screenVolumeValue = tileMenuEl.querySelector(".tile-menu-screenvolume-row .tile-menu-value");

  sizeSelect.addEventListener("change", () => {
    if (!tileMenuTargetTile) return;
    const video = tileMenuTargetTile.querySelector("video");
    const zoomBtn = tileMenuTargetTile.querySelector(".zoom-btn");
    const level = applyZoomLevel(tileMenuTargetTile, video, Number(sizeSelect.value));
    if (zoomBtn) {
      zoomBtn.classList.toggle("zoom-active", level === 1.25);
      zoomBtn.title = zoomButtonLabel(level);
    }
  });

  volumeInput.addEventListener("input", () => {
    if (!tileMenuTargetTile) return;
    volumeValue.textContent = `${volumeInput.value}%`;
    setTileVolume(tileMenuTargetTile, Number(volumeInput.value) / 100);
  });

  screenVolumeInput.addEventListener("input", () => {
    if (!tileMenuTargetTile) return;
    screenVolumeValue.textContent = `${screenVolumeInput.value}%`;
    setTileScreenShareVolume(tileMenuTargetTile, Number(screenVolumeInput.value) / 100);
  });

  document.addEventListener("click", (event) => {
    if (tileMenuEl.hidden) return;
    if (tileMenuEl.contains(event.target)) return;
    if (event.target.closest(".tile-menu-btn")) return;
    closeTileMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeTileMenu();
  });

  window.addEventListener("resize", () => {
    if (tileMenuEl && !tileMenuEl.hidden) closeTileMenu();
  });
  window.addEventListener(
    "scroll",
    () => {
      if (tileMenuEl && !tileMenuEl.hidden) closeTileMenu();
    },
    true
  );

  return tileMenuEl;
}

function closeTileMenu() {
  if (tileMenuEl) tileMenuEl.hidden = true;
  tileMenuTargetTile = null;
}

function openTileMenu(tile, video, anchorBtn, clickPoint) {
  const menu = ensureTileMenu();
  tileMenuTargetTile = tile;

  const isLocal = tile.dataset.peerId === myPeerId;
  const sharingScreenAudio = tile.dataset.sharingScreenAudio === "true";
  const gains = tileAudioGains.get(tile);

  const volumeRow = menu.querySelector(".tile-menu-volume-row");
  const screenVolumeRow = menu.querySelector(".tile-menu-screenvolume-row");
  volumeRow.hidden = isLocal;
  screenVolumeRow.hidden = isLocal || !sharingScreenAudio;

  const sizeSelect = menu.querySelector(".tile-menu-size");
  sizeSelect.value = String(tileZoomIndex.get(tile) ?? 0);

  const volumeInput = menu.querySelector(".tile-menu-volume");
  const volumeValue = menu.querySelector(".tile-menu-volume-row .tile-menu-value");
  const volumePercent = gains ? Math.round(gains.volumeGain.gain.value * 100) : 100;
  volumeInput.value = String(volumePercent);
  volumeValue.textContent = `${volumePercent}%`;
  volumeInput.disabled = !gains;

  const screenVolumeInput = menu.querySelector(".tile-menu-screenvolume");
  const screenVolumeValue = menu.querySelector(".tile-menu-screenvolume-row .tile-menu-value");
  const screenVolumePercent = gains ? Math.round(gains.screenGain.gain.value * 100) : 100;
  screenVolumeInput.value = String(screenVolumePercent);
  screenVolumeValue.textContent = `${screenVolumePercent}%`;
  screenVolumeInput.disabled = !gains;

  menu.hidden = false;

  let x;
  let y;
  if (anchorBtn) {
    const rect = anchorBtn.getBoundingClientRect();
    x = rect.left;
    y = rect.bottom + 6;
  } else if (clickPoint) {
    x = clickPoint.x;
    y = clickPoint.y;
  } else {
    const rect = tile.getBoundingClientRect();
    x = rect.left + 12;
    y = rect.top + 12;
  }

  requestAnimationFrame(() => {
    if (menu.hidden) return; // could have been closed already
    const menuRect = menu.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - menuRect.width - 8);
    const maxY = Math.max(8, window.innerHeight - menuRect.height - 8);
    menu.style.left = `${Math.min(Math.max(8, x), maxX)}px`;
    menu.style.top = `${Math.min(Math.max(8, y), maxY)}px`;
  });
}

// Keeps the Size dropdown correct if the magnifying-glass button is used
// while the menu for that same tile happens to be open.
function syncTileMenuSize(tile) {
  if (!tileMenuEl || tileMenuEl.hidden || tileMenuTargetTile !== tile) return;
  tileMenuEl.querySelector(".tile-menu-size").value = String(tileZoomIndex.get(tile) ?? 0);
}

// Called when a remote peer's screenSharing state changes, so an already
// open menu updates live instead of showing a stale "Volume layar"
// row.
function refreshTileMenuIfOpen(tile) {
  if (!tileMenuEl || tileMenuEl.hidden || tileMenuTargetTile !== tile) return;
  openTileMenu(tile, tile.querySelector("video"), null, {
    x: parseFloat(tileMenuEl.style.left) || 0,
    y: parseFloat(tileMenuEl.style.top) || 0,
  });
}

function createTile(peerId, { isLocal }) {
  const label = isLocal ? "Anda" : `Peserta ${nextTileNumber}`;
  if (!isLocal) nextTileNumber += 1;

  const tile = document.createElement("div");
  tile.className = "participant-tile";
  tile.dataset.peerId = peerId;
  tile.tabIndex = 0;
  tile.setAttribute("aria-label", label);
  tile.addEventListener("keydown", (event) => {
    if (event.target !== tile || event.repeat) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggleFocusTile(tile);
    }
  });
  tile.dataset.sharingScreen = "false";
  tile.dataset.sharingScreenAudio = "false";

  tile.addEventListener("click", (event) => {
    if (event.target.closest(".zoom-btn") || event.target.closest(".tile-menu-btn")) return; // handled separately
    toggleFocusTile(tile);
  });

  // Right-click opens the same Size/Volume popup as the "..." button below,
  // for anyone with a mouse.
  tile.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    openTileMenu(tile, tile.querySelector("video"), null, {
      x: event.clientX,
      y: event.clientY,
    });
  });

  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;
  if (isLocal) video.muted = true;

  const avatar = document.createElement("div");
  avatar.className = "avatar" + (isLocal ? " local" : "");


  const tag = document.createElement("div");
  tag.className = "tile-tag";

  const micIcon = document.createElement("i");
  micIcon.className = "mic-icon fa-solid fa-microphone active";

  const shareIcon = document.createElement("i");
  shareIcon.className = "share-icon fa-solid fa-display";
  shareIcon.title = "Berbagi layar";

  const nameSpan = document.createElement("span");


  nameSpan.className = "person-name";
  if (!isLocal) {
    const quality = document.createElement("i");
    quality.className = "quality";
    quality.setAttribute("role", "img");
    tag.append(quality);
  }
  tag.append(micIcon, shareIcon, nameSpan);
  tile.append(video, avatar, tag);
  tile.dataset.fallback = label;
  tile.dataset.initials = isLocal ? "A" : "P" + (nextTileNumber - 1);
  const used = new Set([...callGrid.children].map(t => t.dataset.color));
  const palette = ["158", "213", "32", "268", "347", "185", "62", "310", "103"];
  tile.dataset.color = palette.find(h => !used.has(h)) ?? palette[0];
  avatar.style.setProperty("--hue", tile.dataset.color);
  setIdentity(tile, isLocal ? displayName.value : "");
  setQuality(tile, "pending");

  // Zoom (right) and the "..." options menu (left) are local view controls
  // only - offered on every tile, yours and everyone else's, since neither
  // one changes what's actually sent to anybody.
  attachZoomControl(tile, video);
  attachMenuButton(tile, video);

  callGrid.appendChild(tile);
  updateParticipantCount();

  return tile;
}

function removeTile(tileEl) {
  if (!tileEl) return;
  clearFocusIfNeeded(tileEl);
  if (tileMenuTargetTile === tileEl) closeTileMenu();
  unwatchVoice(tileEl);
  teardownTileAudioGraph(tileEl);
  if (tileEl.parentElement) tileEl.remove();
  updateParticipantCount();
}

function pairRef(remoteId, remoteSession) {
  const [first, second] = [myPeerId, remoteId].sort();
  const sessions = first === myPeerId ? [sessionId, remoteSession] : [remoteSession, sessionId];
  return doc(roomRef, "links", first, "to", second, "sessions", sessions.join("_"));
}

/* =========================================================================
   3. Signaling / WebRTC (with error handling instead of silent failure)
   ========================================================================= */

function updateVideoLimits() {
  for (const entry of peers.values()) adaptVideo(entry, peers.size + 1, !!screenStream);
}

function connectToPeer(remoteId, data) {
  if (peers.has(remoteId)) return;
  if (peers.size >= MAX_PEERS - 1) return;

  const pc = new RTCPeerConnection(servers);
  const peerEntry = {
    pc,
    stream: new MediaStream(),
    tileEl: createTile(remoteId, { isLocal: false }),
    data,
    unsubs: [],
    state: "connecting",
  };
  peers.set(remoteId, peerEntry);
  syncPeerTile(peerEntry, data);

  const offerer = myPeerId < remoteId;
  function outgoing(kind) {
    if (kind === "video") return screenStream?.getVideoTracks()[0] ?? localStream.getVideoTracks()[0];
    return screenStream && screenAudioMixCtx ? mixedTrack : localStream.getAudioTracks()[0];
  }

  // Only the offerer creates transceivers. The answerer must reuse the
  // transceivers created by setRemoteDescription, even with both devices off.
  if (offerer) {
    for (const kind of ["video", "audio"]) {
      pc.addTransceiver(outgoing(kind) ?? kind, { direction: "sendrecv", streams: [localStream] });
    }
  }
  async function prepareAnswer() {
    if (peers.get(remoteId) !== peerEntry) return;
    await Promise.all(pc.getTransceivers().map(async transceiver => {
      transceiver.direction = "sendrecv";
      const track = outgoing(transceiver.receiver.track.kind) ?? null;
      if (track !== transceiver.sender.track) await transceiver.sender.replaceTrack(track);
    }));
  }
  updateVideoLimits();

  pc.ontrack = (event) => {
    if (!peerEntry.stream.getTracks().includes(event.track)) peerEntry.stream.addTrack(event.track);
    const videoEl = peerEntry.tileEl.querySelector("video");
    if (!videoEl.srcObject) {
      videoEl.muted = true;
      videoEl.srcObject = peerEntry.stream;
    }
    syncPeerTile(peerEntry, peerEntry.data);

    if (event.track.kind === "audio") {
      ensureTileAudioGraph(peerEntry.tileEl, peerEntry.stream);
    }
  };

  const signalRef = pairRef(remoteId, data.session);
  peerEntry.unsubs.push(signalPair(pc, signalRef, offerer, prepareAnswer, state => {
    peerEntry.state = state;
    setQuality(peerEntry.tileEl, ["failed", "disconnected"].includes(state) ? "retry" : "pending");
    if (state === "connected") adaptVideo(peerEntry, peers.size + 1, !!screenStream);
  }));
}

function disconnectPeer(remoteId) {
  const peerEntry = peers.get(remoteId);
  if (!peerEntry) return;

  peerEntry.unsubs.forEach((unsub) => unsub());
  peerEntry.pc.close();
  removeTile(peerEntry.tileEl);
  peers.delete(remoteId);
  if (unsubPeers) updateVideoLimits();

  // Best-effort cleanup of the signaling doc for this pair.
  deleteDoc(pairRef(remoteId, peerEntry.data.session)).catch((err) =>
    console.warn("Signal doc cleanup failed (non-critical):", err)
  );
}

/* =========================================================================
   4. Media setup
   ========================================================================= */

// A preview needs only an avatar. Media permissions are requested per device.
function showLobby() {
  localStream = new MediaStream();
  localTile = createTile(myPeerId, { isLocal: true });
  callButton.disabled = answerButton.disabled = false;
  flipcamButton.style.display = "none";
  updateControls();
}

function senderFor(pc, kind) {
  return pc.getTransceivers().find(t => t.receiver.track.kind === kind)?.sender;
}

async function toggleDevice(kind) {
  const video = kind === "video";
  const button = video ? webcamButton : micButton;
  const stream = localStream;
  const name = video ? "kamera" : "mikrofon";
  const enabled = video ? !camEnabled : !micEnabled;
  let track = stream.getTracks().find(t => t.kind === kind);
  button.disabled = true;
  try {
    if (!track || track.readyState === "ended") {
      if (track) stream.removeTrack(track);
      if (!navigator.mediaDevices?.getUserMedia) {
        showToast("Perangkat tidak tersedia. Gunakan HTTPS atau peramban lain.");
        return;
      }
      const capture = await navigator.mediaDevices.getUserMedia({ [kind]: true });
      if (stream !== localStream) {
        capture.getTracks().forEach(t => t.stop());
        return;
      }
      track = capture.getTracks()[0];
      stream.addTrack(track);
      if (video) {
        if (!screenStream) localTile.querySelector("video").srcObject = stream;
        updateLocalVideoMirror();
        updateFlipCameraVisibility();
      } else {
        attachMicRecovery(track);
        watchVoice(localTile, getAudioMixContext(), stream);
      }
      let outgoing = track;
      if (!video && screenAudioMixCtx) {
        screenAudioMixCtx.close().catch(() => {});
        outgoing = mixAudioStreams(stream, screenStream.getAudioTracks()[0]);
      }
      if (!video || !screenStream) {
        for (const { pc } of peers.values()) {
          senderFor(pc, kind)?.replaceTrack(outgoing).catch(error => {
            console.warn("Media update failed", error);
            showToast("Sebagian peserta belum menerima " + name + " Anda.");
          });
        }
      }
    }
    track.enabled = enabled;
    if (video) {
      camEnabled = enabled;
      if (!screenStream) setTileStreamVisible(localTile, enabled);
    } else {
      micEnabled = enabled;
    }
    updateControls();
    publishPresence();
  } catch (error) {
    if (stream !== localStream) return;
    console.warn("Device unavailable", error);
    showToast(error.name === "NotAllowedError"
      ? "Izinkan akses " + name + " di pengaturan peramban. Anda tetap bisa bergabung."
      : "Gagal menyalakan " + name + ". Anda tetap bisa bergabung.");
  } finally {
    if (stream === localStream) button.disabled = false;
  }
}

copyLink.onclick = async () => {
  const currentId = callInput.value.trim();

  if (!currentId) {
    showToast("Mulai atau ikuti panggilan untuk menyalin tautan.", "info");
    return;
  }

  try {
    const link = `${window.location.origin}${window.location.pathname}?call=${currentId}`;
    await navigator.clipboard.writeText(link);

    showToast("Tautan panggilan disalin.", "info", 2000);
    const icon = copyLink.querySelector("i");
    const originalClass = icon.className;
    icon.className = "fa-solid fa-check";
    setTimeout(() => {
      icon.className = originalClass;
    }, 1500);
  } catch (err) {
    console.error("Failed to copy call link to clipboard:", err);
    showToast("Tautan gagal disalin. Periksa izin papan klip.");
  }
};

function updateControls() {
  setTileMicState(localTile, micEnabled);
  micButton.classList.toggle("off", !micEnabled);
  webcamButton.classList.toggle("off", !camEnabled);
  webcamButton.classList.toggle("active", camEnabled);
  webcamButton.querySelector("i").className = camEnabled ? "fa-solid fa-video" : "fa-solid fa-video-slash";
  micButton.querySelector("i").className = micEnabled ? "fa-solid fa-microphone" : "fa-solid fa-microphone-slash";
  webcamButton.title = localStream && camEnabled ? "Matikan kamera" : "Nyalakan kamera";
  micButton.title = micEnabled ? "Bisukan mikrofon" : "Aktifkan mikrofon";
  for (const control of [webcamButton, micButton]) control.setAttribute("aria-label", control.title);
}

webcamButton.onclick = () => toggleDevice("video");
micButton.onclick = () => toggleDevice("audio");

function memberData() {
  return {
    session: sessionId,
    displayName: displayName.value.trim(),
    lastSeenAt: serverTimestamp(),
    micEnabled, camEnabled,
    sharingScreen: !!screenStream,
    sharingScreenAudio: screenStream?.getAudioTracks().some(t => t.readyState === "live") ?? false,
  };
}

function removeMember(room, uid) {
  return updateDoc(room, "changed", uid, new FieldPath("members", uid), deleteField());
}

function publishPresence() {
  if (!inCall) return;
  // Patch existing fields so a delayed heartbeat cannot recreate a removed seat.
  const args = ["changed", myPeerId];
  for (const [key, value] of Object.entries(memberData())) {
    if (key !== "session") args.push(new FieldPath("members", myPeerId, key), value);
  }
  updateDoc(roomRef, ...args).catch(error => console.warn("Presence update failed", error));
}

function stopPresenceHeartbeat() {
  clearInterval(presenceHeartbeatTimer);
  presenceHeartbeatTimer = null;
}

// Firestore validates the timeout against request.time. A fast local clock
// can trigger an early check but cannot force an active guest out.
function oldestExpired(members, now) {
  return Object.keys(members)
    .filter(uid => uid !== myPeerId && now - members[uid].lastSeenAt?.toMillis() > PRESENCE_TIMEOUT_MS)
    .sort((a, b) => members[a].lastSeenAt.toMillis() - members[b].lastSeenAt.toMillis())[0];
}

async function reserveSeat(room) {
  let checkClock = true;
  for (let attempt = 0; attempt <= MAX_PEERS; attempt++) {
    const result = await runTransaction(firestore, async tx => {
      const snapshot = await tx.get(room);
      const members = snapshot.data()?.members;
      if (!members) return { status: "missing" };
      const expired = checkClock && oldestExpired(members, Date.now());
      if (expired) return { expired };
      if (!members[myPeerId] && Object.keys(members).length >= MAX_PEERS) return { status: "full" };
      tx.update(room, "changed", myPeerId, new FieldPath("members", myPeerId), memberData());
      return { status: "joined" };
    });
    if (result.status) return result.status;
    try {
      await removeMember(room, result.expired);
    } catch (error) {
      if (error.code !== "permission-denied") throw error;
      // A fresh heartbeat won the race. Retry without relying on the local clock.
      checkClock = false;
    }
  }
  return "full";
}

function syncRoom(snapshot) {
  const members = snapshot.data({ serverTimestamps: "estimate" })?.members ?? {};
  if (members[myPeerId]?.session !== sessionId) {
    if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites && inCall) {
      hangupButton.click();
      showToast("Sesi berakhir. Silakan bergabung kembali.");
    }
    return;
  }
  for (const [uid, entry] of peers) {
    if (members[uid]?.session !== entry.data.session) disconnectPeer(uid);
  }
  for (const [uid, data] of Object.entries(members)) {
    if (uid === myPeerId) continue;
    const entry = peers.get(uid);
    if (!entry) connectToPeer(uid, data);
    else if (!entry.data.lastSeenAt?.isEqual(data.lastSeenAt)) {
      entry.data = data;
      syncPeerTile(entry, data);
    }
  }
  // Only one live member performs cleanup, using a committed server timestamp.
  if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
  const now = members[myPeerId].lastSeenAt.toMillis();
  const expired = oldestExpired(members, now);
  const leader = Object.keys(members).filter(uid =>
    now - members[uid].lastSeenAt.toMillis() <= PRESENCE_TIMEOUT_MS).sort()[0];
  if (expired && leader === myPeerId) removeMember(roomRef, expired).catch(console.warn);
}

async function joinRoom(create) {
  if (create) {
    await setDoc(roomRef, {
      createdAt: serverTimestamp(), changed: myPeerId, members: { [myPeerId]: memberData() },
    });
    callInput.value = roomRef.id;
  } else {
    const result = await reserveSeat(roomRef);
    if (result !== "joined") {
      showToast(result === "full"
        ? `Ruang penuh (${MAX_PEERS}/${MAX_PEERS} peserta). Coba lagi setelah ada yang keluar.`
        : "Panggilan tidak ditemukan. Periksa ID dan coba lagi.", "info", 6500);
      return;
    }
  }
  setInCallState();
  unsubPeers = onSnapshot(roomRef, { includeMetadataChanges: true }, syncRoom, error => {
    console.warn("Room listener stopped", error);
    hangupButton.click();
    showToast("Koneksi terputus. Silakan bergabung kembali.");
  });
  presenceHeartbeatTimer = setInterval(publishPresence, PRESENCE_HEARTBEAT_MS);
  await requestWakeLock();
  if (inCall) startBackgroundAudioKeepAlive();
}

async function enterCall(create) {
  const id = callInput.value.trim();
  if (!create && !id) {
    showToast("Masukkan ID panggilan untuk bergabung.", "info");
    return;
  }
  if (inCall || callInput.readOnly) return;
  getAudioMixContext();
  callButton.disabled = answerButton.disabled = true;
  displayName.disabled = true;
  callInput.readOnly = true;
  try {
    if (await configureRelay(servers) === false) {
      showToast("Relai TURN tidak tersedia. Mencoba koneksi langsung.", "info");
    }
    roomRef = create ? doc(collection(firestore, "rooms")) : doc(firestore, "rooms", id);
    const user = auth.currentUser ?? (await signInAnonymously(auth)).user;
    myPeerId = user.uid;
    localTile.dataset.peerId = myPeerId;
    sessionId = crypto.randomUUID();
    await joinRoom(create);
  } catch (err) {
    console.error("Room admission failed:", err);
    if (err.code?.startsWith("auth/")) {
      const reason = {
        "auth/operation-not-allowed": "Login anonim belum diaktifkan di Firebase.",
        "auth/network-request-failed": "Periksa koneksi internet dan konfigurasi Firebase.",
        "auth/too-many-requests": "Terlalu banyak percobaan. Coba lagi nanti.",
      }[err.code] ?? "Periksa pengaturan Firebase Authentication.";
      showToast(`Gagal masuk sebagai tamu. ${reason} (${err.code})`, "error", 8000);
    } else showToast(create ? "Panggilan gagal dimulai. Silakan coba lagi." : "Gagal bergabung. Silakan coba lagi.");
  } finally {
    if (!inCall) {
      roomRef = null;
      displayName.disabled = false;
      callInput.readOnly = false;
      callButton.disabled = answerButton.disabled = false;
    }
  }
}

callButton.onclick = () => enterCall(true);
answerButton.onclick = () => enterCall(false);
function setInCallState() {
  inCall = true;
  startCallDisplay();
  hangupButton.disabled = false;
  callButton.disabled = true;
  answerButton.disabled = true;
  copyLink.disabled = false;
  updateParticipantCount();
}

async function updateFlipCameraVisibility() {
  if (!localStream?.getVideoTracks().length || !navigator.mediaDevices?.enumerateDevices) {
    flipcamButton.style.display = "none";
    return;
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((device) => device.kind === "videoinput");
    flipcamButton.style.display = videoInputs.length > 1 ? "inline-flex" : "none";
  } catch (err) {
    console.error("Error enumerating devices:", err);
    flipcamButton.style.display = "none";
  }
}

let isFlipping = false;

flipcamButton.onclick = async () => {
  if (!localStream || isFlipping) return;

  isFlipping = true;
  flipcamButton.disabled = true; // Prevent rapid spamming

  const oldFacingMode = currentFacingMode;
  const newFacingMode = oldFacingMode === 'user' ? 'environment' : 'user';

  // Grab existing video track and its name/label
  const oldVideoTrack = localStream.getVideoTracks()[0];
  const oldCameraLabel = oldVideoTrack ? oldVideoTrack.label : "";

  try {
    // 1. Stop the old track FIRST (Required for iOS / Mobile Android)
    if (oldVideoTrack) {
      oldVideoTrack.stop();
      localStream.removeTrack(oldVideoTrack);
    }

    // 2. Request the new camera stream
    const newVideoStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { exact: newFacingMode } } // Fallback to flexible facingMode if exact fails
    }).catch(() => {
      // Retry without 'exact' in case device doesn't strictly support the mode string
      return navigator.mediaDevices.getUserMedia({
        video: { facingMode: newFacingMode }
      });
    });

    const newVideoTrack = newVideoStream.getVideoTracks()[0];

    // --- NEW LOGIC: Check if the browser cheated ---
    // If the new camera has the exact same name as the old one, it didn't actually flip.
    if (oldCameraLabel && newVideoTrack.label === oldCameraLabel && newVideoTrack.label !== "") {
      throw new Error("Browser ignored facingMode and returned the same camera.");
    }
    // -----------------------------------------------

    // 3. Inherit current mute/enabled state
    newVideoTrack.enabled = camEnabled;

    // 4. Attach new track to local stream
    localStream.addTrack(newVideoTrack);

    // 5. Refresh local video element playback
    if (localTile) {
      const videoEl = localTile.querySelector("video");
      if (videoEl) {
        videoEl.srcObject = localStream;
        videoEl.play().catch(() => {});
      }
    }

    // 6. Update WebRTC peer senders safely
    const replacePromises = [];
    for (const [, { pc }] of peers) {
      const sender = pc.getSenders().find(s => s.track?.kind === "video");
      if (sender) {
        replacePromises.push(sender.replaceTrack(newVideoTrack));
      }
    }
    await Promise.allSettled(replacePromises);

    // Success
    currentFacingMode = newFacingMode;
    updateLocalVideoMirror();
    flipErrorCount = 0;
    showToast("Kamera berhasil diganti.", "info");
    
  } catch (err) {
    console.error("Error flipping camera, attempting rollback:", err);
    
    // --- ERROR TRACKING ---
    flipErrorCount++; 
    
    // Hide the button ONLY if it has failed 2 or more times
    if (flipErrorCount >= 2) {
      flipcamButton.style.display = "none";
      console.warn("Camera flip failed 2 times in a row. Hiding button.");
    }

    // ROLLBACK: Try to restore the original camera if new one failed
    try {
      const rollbackStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: oldFacingMode }
      });
      const rollbackTrack = rollbackStream.getVideoTracks()[0];
      rollbackTrack.enabled = camEnabled;
      
      localStream.addTrack(rollbackTrack);
      peers.forEach(({ pc }) => {
        const sender = pc.getSenders().find(s => s.track?.kind === "video");
        if (sender) sender.replaceTrack(rollbackTrack);
      });
      updateLocalVideoMirror();
    } catch (rollbackErr) {
      console.error("Failed to recover previous camera track:", rollbackErr);
    }

    showToast("Kamera gagal diganti.", "error"); // Changed from alert() for better UI
  } finally {
    isFlipping = false;
    flipcamButton.disabled = false;
  }
};

/* =========================================================================
   5. Screen share
   ---------------------------------------------------------------------*/

if (isMobileUA()) {
  sharescreenButton.disabled = true;
  sharescreenButton.classList.add("unsupported");
  sharescreenButton.ariaLabel = sharescreenButton.title =
    "Gunakan peramban komputer untuk berbagi layar.";
} else if (!isDisplayCaptureSupported()) {
  sharescreenButton.disabled = true;
  sharescreenButton.classList.add("unsupported");
  sharescreenButton.ariaLabel = sharescreenButton.title = "Peramban ini tidak mendukung berbagi layar.";
}

sharescreenButton.onclick = async () => {
  if (sharescreenButton.disabled) return;

  if (!screenStream) {
    if (!isDisplayCaptureSupported()) {
      showToast("Peramban ini tidak mendukung berbagi layar.");
      return;
    }
    try {
      const startingStream = localStream;
      const capture = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: true,
      });
      if (startingStream !== localStream) {
        capture.getTracks().forEach(track => track.stop());
        return;
      }
      screenStream = capture;
    } catch (err) {
      console.error("Screen share failed:", err);
      screenStream = null;
      if (err.name === "NotAllowedError") {
        showToast(
          isMobileUA()
            ? "Gunakan komputer untuk berbagi layar."
            : "Izin berbagi layar ditolak."
        );
      } else {
        showToast("Gagal memulai berbagi layar.");
      }
      return;
    }

    try {
      const screenTrack = screenStream.getVideoTracks()[0];
      // Some browsers (mainly Chrome, and only for a shared tab/whole
      // screen) let the user opt in to sharing system/tab audio - if it's
      // there, swap it in for the outgoing mic track so participants can
      // hear it too. If not, the mic keeps flowing as normal.
      const screenAudioTrack = screenStream.getAudioTracks()[0] || null;

      let outgoingAudioTrack = localStream.getAudioTracks()[0];
      if (screenAudioTrack) {
        outgoingAudioTrack = mixAudioStreams(localStream, screenAudioTrack);
      }

      Array.from(peers.values()).forEach(({ pc }) => {
        // Replace Video Track
        const videoSender = senderFor(pc, "video");
        if (videoSender) {
          videoSender.replaceTrack(screenTrack);
        }

        // Replace Audio Track with Mixed Track (if screen audio was included)
        if (screenAudioTrack) {
          const audioSender = senderFor(pc, "audio");
          if (audioSender && outgoingAudioTrack) {
            audioSender.replaceTrack(outgoingAudioTrack);
          }
        }
      });
      if (localTile) localTile.querySelector("video").srcObject = screenStream;
      setTileStreamVisible(localTile, true);
      updateLocalVideoMirror();
      flipcamButton.disabled = true;
      sharescreenButton.classList.add("active");
      sharescreenButton.ariaLabel = sharescreenButton.title = screenAudioTrack
        ? "Berhenti berbagi layar dan audio"
        : "Berhenti berbagi layar";
      screenTrack.onended = () => stopScreenShare();
      // Only the video track ending means "the user actually stopped
      // sharing". The audio track can end on its own - e.g. switching
      // audio output devices invalidates the system-audio loopback capture
      // - and that shouldn't kill the video share too, just fall back to
      // mic-only audio.
      if (screenAudioTrack) {
        screenAudioTrack.onended = () => revertScreenShareToMicOnly();
      }

      setTileScreenShareState(localTile, true, !!screenAudioTrack);
      publishPresence();
    } catch (err) {
      console.error("Error wiring up screen share:", err);
      showToast("Sebagian peserta belum dapat melihat layar Anda.");
    }
  } else {
    stopScreenShare();
  }
};

// The screen's system-audio track ended on its own (most commonly: the
// user switched audio output devices, which invalidates the loopback
// capture) - keep the video share running, just stop mixing in system
// audio and go back to plain mic audio.
function revertScreenShareToMicOnly() {
  if (!screenStream) return;
 
  console.warn("Screen-share audio ended (likely a device change) - continuing video-only.");
  showToast("Audio layar terputus. Layar tetap dibagikan.", "info");
 
  if (screenAudioMixCtx) {
    screenAudioMixCtx.close().catch(() => {});
    screenAudioMixCtx = null;
  }
 
  const micTrack = localStream?.getAudioTracks()[0];
  Array.from(peers.values()).forEach(({ pc }) => {
    const audioSender = senderFor(pc, "audio");
    if (audioSender) {
      audioSender.replaceTrack(micTrack ?? null).catch((err) =>
        console.error("Failed to fall back to mic-only audio for a peer:", err)
      );
    }
  });
 
  sharescreenButton.ariaLabel = sharescreenButton.title = "Berhenti berbagi layar";
  setTileScreenShareState(localTile, true, false);
  publishPresence();
}
 
function stopScreenShare() {
  if (screenStream) {
    screenStream.getTracks().forEach((track) => track.stop());
    screenStream = null;
    flipcamButton.disabled = false;
  }

  // Clean up AudioContext mixer if active
  if (screenAudioMixCtx) {
    screenAudioMixCtx.close().catch(() => {});
    screenAudioMixCtx = null;
  }

  if (localStream) {
    const camTrack = localStream.getVideoTracks()[0];
    const micTrack = localStream.getAudioTracks()[0];

    Array.from(peers.values()).forEach(({ pc }) => {
      const videoSender = senderFor(pc, "video");
      if (videoSender) {
        videoSender.replaceTrack(camTrack ?? null);
      }
      // Restore original mic track
      const audioSender = senderFor(pc, "audio");
      if (audioSender) {
        audioSender.replaceTrack(micTrack ?? null);
      }
    });

    if (localTile) localTile.querySelector("video").srcObject = localStream;
    setTileStreamVisible(localTile, camEnabled);
    updateLocalVideoMirror();
  }

  sharescreenButton.classList.remove("active");
  sharescreenButton.ariaLabel = sharescreenButton.title = "Bagikan layar";

  if (localTile) setTileScreenShareState(localTile, false, false);
  publishPresence();
}

/* =========================================================================
   6. Keluar dari panggilan / cleanup
   ========================================================================= */

hangupButton.onclick = async () => {
  clearInterval(callClock);
  clearInterval(linkTimer);
  elapsed.hidden = true;
  screenAudioMixCtx?.close().catch(() => {});
  screenAudioMixCtx = mixedTrack = null;
  stopPresenceHeartbeat();

  if (unsubPeers) {
    unsubPeers();
    unsubPeers = null;
  }
  if (inCall && roomRef) {
    removeMember(roomRef, myPeerId).catch((err) =>
      console.warn("Failed to remove self from room (non-critical):", err)
    );
  }

  Array.from(peers.keys()).forEach((peerId) => disconnectPeer(peerId));
  localStream?.getTracks().forEach((track) => track.stop());
  screenStream?.getTracks().forEach((track) => track.stop());
  localStream = null;
  screenStream = null;
  micEnabled = false;
  currentFacingMode = "user";
  flipcamButton.disabled = false;
  camEnabled = false;
  roomRef = null;
  inCall = false;
  myPeerId = crypto.randomUUID();
  nextTileNumber = 2;

  removeTile(localTile);
  localTile = null;
  callGrid.classList.remove("has-focus");

  callInput.value = "";
  displayName.disabled = false;
  callInput.readOnly = false;
  callButton.disabled = true;
  answerButton.disabled = true;
  hangupButton.disabled = true;
  copyLink.disabled = true;
  webcamButton.classList.remove("active", "off");
  micButton.classList.remove("off");
  sharescreenButton.classList.remove("active");
  sharescreenButton.ariaLabel = sharescreenButton.title = "Bagikan layar";
  updateParticipantCount();
  stopBackgroundAudioKeepAlive();
  audioMixContext?.close().catch(() => {});
  audioMixContext = null;
  micButton.disabled = webcamButton.disabled = false;
  showLobby();
};

window.addEventListener("beforeunload", () => {
  stopPresenceHeartbeat();
  if (inCall && roomRef) {
    removeMember(roomRef, myPeerId).catch(() => {});
  }
});

navigator.mediaDevices?.addEventListener("devicechange", () => {
  if (localStream) {
    updateFlipCameraVisibility();
  }
});
showLobby();
