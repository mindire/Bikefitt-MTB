/**
 * VeloFit v5.2 — Full-Screen Self-Timer Camera Studio Controller
 *
 * - Full-screen zero-crop viewfinder (100dvw x 100dvh, object-fit: contain)
 * - Uncropped native 4:3 full-sensor request (falls back cleanly when sensor prefers 16:9)
 * - Smart primary 1x Main Lens auto-selection + direct 1-tap physical Lens Pills
 * - Live hardware Zoom slider & 1x reset when exposed by active camera track
 * - ResizeObserver exact painted-video overlay alignment (works across portrait/landscape rotations)
 * - Hardware-synced requestVideoFrameCallback 30 fps x 7s (210 frames) recorder using a 4-slot
 *   canvas ring buffer + compact JPEG Blob encoding (low mobile RAM, zero frame-drop stutter)
 * - Non-obscuring top-center floating recording pill HUD + gimbal-lock-free horizon leveler
 */

import { t } from './i18n.js?v=32';

const LENS_PREF_KEY = 'velofit_cam_lens_v2';
const DURATION_PREF_KEY = 'velofit_cam_dur_v1';
const ALLOWED_RECORD_SECS = [5, 7, 10, 15];

function loadSavedDurationPref() {
  try {
    const val = Number(localStorage.getItem(DURATION_PREF_KEY));
    if (ALLOWED_RECORD_SECS.includes(val)) return val;
  } catch (_) {}
  return 7;
}

function saveDurationPref(sec) {
  try {
    if (ALLOWED_RECORD_SECS.includes(sec)) {
      localStorage.setItem(DURATION_PREF_KEY, String(sec));
    }
  } catch (_) {}
}

function loadSavedLensPrefs() {
  try {
    return JSON.parse(localStorage.getItem(LENS_PREF_KEY) || '{}') || {};
  } catch (_) {
    return {};
  }
}

function saveLensPref(facing, deviceId) {
  try {
    const cur = loadSavedLensPrefs();
    if (deviceId) cur[facing] = deviceId;
    else delete cur[facing];
    localStorage.setItem(LENS_PREF_KEY, JSON.stringify(cur));
  } catch (_) {}
}

/**
 * Score a camera device label to prefer the true primary 1x main lens
 * over auxiliary 0.5x ultra-wide, macro, telephoto, or depth sensors.
 */
export function scoreCameraLabel(label, wantFacing = 'environment') {
  const raw = String(label || '').trim();
  const l = raw.toLowerCase();
  let score = 0;

  const cam2Match = l.match(/\bcamera2?\s+(\d+)\b/);
  if (cam2Match) {
    const idx = Number(cam2Match[1]);
    if (wantFacing === 'environment' && idx === 0) score += 200;
    else if (wantFacing === 'user' && idx === 1) score += 200;
    else score -= idx * 8;
  }

  if (/ultra|0[.,]5|fisheye|macro|depth|tof|mono|infrared|\bir\b/.test(l)) score -= 320;
  if (/tele|periscope|zoom/.test(l)) score -= 180;
  if (/dual|triple|quad|logical|multi/.test(l)) score -= 60;

  if (/^back camera$/i.test(raw) || /^front camera$/i.test(raw)) score += 160;
  if (/\bmain\b|\bprimary\b|\bstandard\b|\b1x\b/.test(l)) score += 120;
  if (/\bwide\b/.test(l) && !/ultra/.test(l)) score += 40;

  return score;
}

function deviceMatchesFacing(dev, wantFacing) {
  try {
    if (typeof dev.getCapabilities === 'function') {
      const caps = dev.getCapabilities();
      if (Array.isArray(caps?.facingMode) && caps.facingMode.length > 0) {
        return caps.facingMode.includes(wantFacing);
      }
    }
  } catch (_) {}
  const l = String(dev.label || '').toLowerCase();
  if (!l) return true;
  if (wantFacing === 'environment') {
    if (/\bfront\b|\buser\b|selfie|facetime/.test(l)) return false;
    return /\bback\b|\brear\b|environment|world/.test(l) || !/\bfront\b/.test(l);
  }
  if (/\bback\b|\brear\b|environment|world/.test(l)) return false;
  return /\bfront\b|\buser\b|selfie|facetime/.test(l);
}

function formatLensPillName(dev, index) {
  const l = String(dev?.label || '').toLowerCase();
  if (/ultra|0[.,]5/.test(l)) return '0.5× Ultra';
  if (/tele|periscope/.test(l)) return 'Tele';
  if (/macro/.test(l)) return 'Macro';
  const cam2 = l.match(/\bcamera2?\s+(\d+)\b/);
  if (cam2) {
    const id = Number(cam2[1]);
    return id === 0 ? 'Cam 0 (1×)' : `Cam ${id}`;
  }
  return index === 0 ? 'Main 1×' : `Lens ${index + 1}`;
}

export function createCameraController(elements, callbacks = {}) {
  const {
    modal,
    video,
    countdownEl,
    errorEl,
    flipBtn,
    beepBtn,
    startBtn,
    closeBtn,
    timerBtns
  } = elements;

  const getEl = (id) => document.getElementById(id);

  let stream = null;
  let facingMode = 'environment';
  let timerSec = 5;
  let recordSec = loadSavedDurationPref();
  let beepsEnabled = true;
  let countdownId = null;
  let audioCtx = null;
  let mode = 'photo'; // 'photo' | 'video' | 'rear'

  // Hardware-synced recording state
  let isRecording = false;
  let recCancelFn = null;
  let recFinishFn = null;

  let facingDevices = [];
  let activeDeviceIndex = 0;
  let activeDeviceId = null;
  let activeZoomCaps = null;
  let smoothedTilt = null;
  let streamGen = 0;
  let resizeObserver = null;

  function playBeep(freq = 880, durationMs = 110) {
    if (!beepsEnabled) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start();
      setTimeout(() => {
        try {
          osc.stop();
        } catch (_) {}
      }, durationMs);
    } catch (_) {}
  }

  function stopTracks() {
    if (stream) {
      try {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch (_) {}
        });
      } catch (_) {}
      stream = null;
    }
    if (video) {
      video.srcObject = null;
    }
  }

  function getStartButtonLabel() {
    if (mode === 'video') return t('camShutterVideo', { sec: timerSec, dur: recordSec });
    if (mode === 'rear') return t('camShutterRear', { sec: timerSec, dur: recordSec });
    return t('camShutterPhoto', { sec: timerSec });
  }

  function setRecBarProgress(ratio) {
    const bar = getEl('camera-rec-bar');
    const fill = getEl('camera-rec-fill');
    if (!bar || !fill) return;
    if (ratio === null) {
      bar.classList.add('vf-hidden');
      fill.style.width = '0%';
      return;
    }
    bar.classList.remove('vf-hidden');
    fill.style.width = `${Math.max(0, Math.min(100, ratio * 100)).toFixed(1)}%`;
  }

  function setRecHud(hudState, text = '') {
    const pill = getEl('camera-rec-pill');
    if (!pill) return;
    if (!hudState) {
      pill.classList.add('vf-hidden');
      pill.classList.remove('is-warmup', 'is-recording');
      pill.innerHTML = '';
      return;
    }
    pill.classList.remove('vf-hidden');
    pill.classList.toggle('is-warmup', hudState === 'warmup');
    pill.classList.toggle('is-recording', hudState === 'recording');
    if (hudState === 'recording') {
      pill.innerHTML = `<span class="vf-rec-dot" aria-hidden="true"></span><span>${text}</span>`;
    } else {
      pill.textContent = text;
    }
  }

  function cancelCountdown({ keepFinishing = false } = {}) {
    if (countdownId !== null) {
      clearInterval(countdownId);
      countdownId = null;
    }
    if (isRecording && !keepFinishing) {
      isRecording = false;
      if (recCancelFn) {
        try {
          recCancelFn();
        } catch (_) {}
      }
      recCancelFn = null;
      recFinishFn = null;
    }
    setRecBarProgress(null);
    setRecHud(null);
    if (countdownEl) {
      countdownEl.classList.add('vf-hidden');
      countdownEl.textContent = '';
    }
    if (startBtn) {
      startBtn.textContent = getStartButtonLabel();
      startBtn.dataset.counting = 'false';
      startBtn.dataset.recording = 'false';
    }
  }

  function updateTimerButtons() {
    for (const [secStr, btn] of Object.entries(timerBtns)) {
      if (!btn) continue;
      const active = Number(secStr) === timerSec;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('active', active);
    }
    if (startBtn && startBtn.dataset.counting !== 'true') {
      startBtn.textContent = getStartButtonLabel();
    }
  }

  function updateDurationButtons() {
    const durRow = getEl('camera-dur-row');
    if (durRow) durRow.classList.toggle('vf-hidden', mode === 'photo');
    for (const sec of ALLOWED_RECORD_SECS) {
      const btn = getEl(`rec-dur-${sec}s`);
      if (!btn) continue;
      const active = sec === recordSec;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.classList.toggle('active', active);
    }
    applyTitleAndIdleLevel();
    updateOverlayHint();
    if (startBtn && startBtn.dataset.counting !== 'true') {
      startBtn.textContent = getStartButtonLabel();
    }
  }

  function updateBeepButton() {
    if (!beepBtn) return;
    beepBtn.setAttribute('aria-pressed', beepsEnabled ? 'true' : 'false');
    beepBtn.textContent = beepsEnabled ? t('camSoundOn') : t('camSoundMuted');
  }

  function updateOverlayHint() {
    const hintEl = getEl('camera-overlay-hint');
    if (!hintEl) return;
    const isPortraitFeed = video && video.videoHeight > video.videoWidth;
    const frames = recordSec * 30;
    if (mode === 'rear') {
      hintEl.textContent = t('camHintRear', { dur: recordSec, frames });
    } else if (mode === 'video') {
      hintEl.textContent = isPortraitFeed
        ? t('camHintVideoPortrait', { dur: recordSec, frames })
        : t('camHintVideoLand', { dur: recordSec, frames });
    } else {
      hintEl.textContent = isPortraitFeed ? t('camHintPhotoPortrait') : t('camHintPhotoLand');
    }
  }

  /**
   * Compute the exact painted video rectangle inside the full-screen `object-fit: contain`
   * viewport and pin #camera-frame directly over those exact pixels (zero offset, zero crop).
   */
  function syncOverlayRect() {
    const stageEl = getEl('camera-stage');
    const frameEl = getEl('camera-frame');
    if (!stageEl || !frameEl || !video) return;

    const stageW = stageEl.clientWidth;
    const stageH = stageEl.clientHeight;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!stageW || !stageH || !vw || !vh) return;

    const videoAspect = vw / vh;
    const stageAspect = stageW / stageH;

    let paintW, paintH, left, top;
    if (videoAspect > stageAspect) {
      paintW = stageW;
      paintH = stageW / videoAspect;
      left = 0;
      top = (stageH - paintH) / 2;
    } else {
      paintH = stageH;
      paintW = stageH * videoAspect;
      left = (stageW - paintW) / 2;
      top = 0;
    }

    frameEl.style.left = `${Math.round(left)}px`;
    frameEl.style.top = `${Math.round(top)}px`;
    frameEl.style.width = `${Math.round(paintW)}px`;
    frameEl.style.height = `${Math.round(paintH)}px`;

    updateOverlayHint();
    updateLensUi();
  }

  function renderLensPills() {
    const strip = getEl('camera-lens-strip');
    const pillsEl = getEl('camera-lens-pills');
    if (!strip || !pillsEl) return;

    if (facingDevices.length <= 1) {
      strip.classList.add('vf-hidden');
      pillsEl.innerHTML = '';
      return;
    }

    strip.classList.remove('vf-hidden');
    pillsEl.innerHTML = '';
    facingDevices.forEach((dev, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vf-cam-chip${idx === activeDeviceIndex ? ' active' : ''}`;
      btn.setAttribute('aria-pressed', idx === activeDeviceIndex ? 'true' : 'false');
      btn.textContent = formatLensPillName(dev, idx);
      btn.addEventListener('click', () => {
        if (idx === activeDeviceIndex) return;
        cancelCountdown();
        saveLensPref(facingMode, dev.deviceId);
        startStream(dev.deviceId);
      });
      pillsEl.appendChild(btn);
    });
  }

  function updateLensUi() {
    renderLensPills();
    const lensBadge = getEl('camera-lens-badge');
    if (!lensBadge) return;
    const curDev = facingDevices[activeDeviceIndex] || null;
    const track = stream?.getVideoTracks?.()[0];
    const settings = track?.getSettings?.() || {};
    const name = curDev ? formatLensPillName(curDev, activeDeviceIndex) : '1× Main';
    const zoomTxt = typeof settings.zoom === 'number' ? ` · ${settings.zoom.toFixed(1)}×` : '';
    const resTxt = video?.videoWidth && video?.videoHeight ? ` · ${video.videoWidth}×${video.videoHeight}` : '';
    lensBadge.textContent = `${name}${zoomTxt}${resTxt}`;
  }

  function setupZoomControls(track) {
    const zoomRow = getEl('camera-zoom-row');
    const zoomRange = getEl('camera-zoom-range');
    const zoomValue = getEl('camera-zoom-value');
    const zoom1xBtn = getEl('camera-zoom-1x');
    activeZoomCaps = null;

    if (!zoomRow || !zoomRange || !track || typeof track.getCapabilities !== 'function') {
      if (zoomRow) zoomRow.classList.add('vf-hidden');
      return;
    }

    try {
      const caps = track.getCapabilities();
      if (caps && caps.zoom && typeof caps.zoom.min === 'number' && caps.zoom.max > caps.zoom.min) {
        activeZoomCaps = caps.zoom;
        const settings = track.getSettings?.() || {};
        const minZ = caps.zoom.min;
        const maxZ = Math.min(caps.zoom.max, 4);
        const stepZ = caps.zoom.step || 0.1;
        let curZ = typeof settings.zoom === 'number' ? settings.zoom : minZ;

        // If a logical multi-camera opened below 1.0x (0.5x ultra-wide), bump immediately to 1.0x
        if (minZ < 1 && caps.zoom.max >= 1 && curZ < 0.99) {
          curZ = 1;
          track.applyConstraints({ advanced: [{ zoom: 1 }] }).then(() => updateLensUi()).catch(() => {});
        }

        zoomRange.min = String(minZ);
        zoomRange.max = String(maxZ);
        zoomRange.step = String(stepZ);
        zoomRange.value = String(Math.min(maxZ, Math.max(minZ, curZ)));
        if (zoomValue) zoomValue.textContent = `${Number(zoomRange.value).toFixed(1)}×`;
        if (zoom1xBtn) {
          zoom1xBtn.classList.toggle('vf-hidden', !(minZ <= 1 && maxZ >= 1));
        }
        zoomRow.classList.remove('vf-hidden');
        return;
      }
    } catch (_) {}

    zoomRow.classList.add('vf-hidden');
  }

  async function applyZoomValue(val) {
    const track = stream?.getVideoTracks?.()[0];
    if (!track || !activeZoomCaps) return;
    const clamped = Math.max(activeZoomCaps.min, Math.min(activeZoomCaps.max, Number(val)));
    try {
      await track.applyConstraints({ advanced: [{ zoom: clamped }] });
      const zoomRange = getEl('camera-zoom-range');
      const zoomValue = getEl('camera-zoom-value');
      if (zoomRange) zoomRange.value = String(clamped);
      if (zoomValue) zoomValue.textContent = `${clamped.toFixed(1)}×`;
      updateLensUi();
    } catch (_) {}
  }

  async function openRawStream(targetDeviceId = null) {
    // Request uncropped native 4:3 full-sensor FOV (avoids 16:9 EIS digital zoom crop on phones)
    const base = targetDeviceId
      ? { deviceId: { exact: targetDeviceId } }
      : { facingMode: { ideal: facingMode } };

    const attempts = [
      { ...base, aspectRatio: { ideal: 4 / 3 }, width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 60 } },
      { ...base, aspectRatio: { ideal: 4 / 3 }, width: { ideal: 1280 }, height: { ideal: 960 }, frameRate: { ideal: 30 } },
      { ...base, width: { ideal: 1280 } },
      targetDeviceId ? { facingMode: { ideal: facingMode }, width: { ideal: 1280 } } : { facingMode: { ideal: facingMode } }
    ];

    let lastErr = null;
    for (const videoConstraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      } catch (err) {
        lastErr = err;
        if (err?.name === 'NotAllowedError' || err?.name === 'NotFoundError') throw err;
      }
    }
    throw lastErr || new Error('Unable to open camera.');
  }

  async function enumerateFacingLenses() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') {
      return [];
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
      if (videoInputs.length === 0) return [];
      const matched = videoInputs.filter((d) => deviceMatchesFacing(d, facingMode));
      const pool = matched.length > 0 ? matched : videoInputs;
      return pool
        .slice()
        .sort((a, b) => scoreCameraLabel(b.label, facingMode) - scoreCameraLabel(a.label, facingMode));
    } catch (_) {
      return [];
    }
  }

  async function startStream(explicitDeviceId = null) {
    const myGen = ++streamGen;
    stopTracks();
    if (errorEl) {
      errorEl.classList.add('vf-hidden');
      errorEl.textContent = '';
    }
    if (startBtn) startBtn.disabled = true;

    try {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        throw new Error(t('camPermErr'));
      }

      const savedPrefs = loadSavedLensPrefs();
      const requestedId = explicitDeviceId || savedPrefs[facingMode] || null;

      let candidateStream = await openRawStream(requestedId);
      if (myGen !== streamGen) {
        candidateStream.getTracks().forEach((t) => t.stop());
        return;
      }

      facingDevices = await enumerateFacingLenses();
      if (myGen !== streamGen) {
        candidateStream.getTracks().forEach((t) => t.stop());
        return;
      }

      let activeTrack = candidateStream.getVideoTracks()[0];
      let currentId = activeTrack?.getSettings?.()?.deviceId || null;

      // Auto-switch from auxiliary/ultra-wide camera to top-ranked Main 1x lens (e.g. camera2 0)
      if (!requestedId && facingDevices.length > 1) {
        const best = facingDevices[0];
        if (best && best.deviceId && best.deviceId !== currentId) {
          try {
            candidateStream.getTracks().forEach((t) => t.stop());
            const mainStream = await openRawStream(best.deviceId);
            if (myGen !== streamGen) {
              mainStream.getTracks().forEach((t) => t.stop());
              return;
            }
            candidateStream = mainStream;
            activeTrack = candidateStream.getVideoTracks()[0];
            currentId = activeTrack?.getSettings?.()?.deviceId || best.deviceId;
          } catch (_) {
            candidateStream = await openRawStream(null);
            activeTrack = candidateStream.getVideoTracks()[0];
            currentId = activeTrack?.getSettings?.()?.deviceId || null;
          }
        }
      }

      stream = candidateStream;
      activeDeviceId = currentId;
      activeDeviceIndex = Math.max(
        0,
        facingDevices.findIndex((d) => d.deviceId === activeDeviceId)
      );

      setupZoomControls(activeTrack);

      video.srcObject = stream;
      try {
        await video.play();
      } catch (_) {}

      requestAnimationFrame(() => syncOverlayRect());

      if (startBtn) startBtn.disabled = false;
      if (flipBtn) {
        flipBtn.textContent = facingMode === 'environment' ? t('camFlipRear') : t('camFlipFront');
      }
    } catch (err) {
      if (myGen !== streamGen) return;
      if (errorEl) {
        errorEl.textContent =
          err && err.message
            ? `${err.message} — ${t('camPermErr')}`
            : t('camPermErr');
        errorEl.classList.remove('vf-hidden');
      }
      if (startBtn) startBtn.disabled = true;
    }
  }

  function captureFrame() {
    if (!video || !stream) return;
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    if (video.readyState < 2 && (!video.videoWidth || !video.videoHeight)) {
      setTimeout(() => {
        if (!stream) return;
        finalizeCapture(video.videoWidth || 640, video.videoHeight || 480);
      }, 150);
      return;
    }
    finalizeCapture(vw, vh);
  }

  function finalizeCapture(w, h) {
    const snap = document.createElement('canvas');
    snap.width = w;
    snap.height = h;
    snap.getContext('2d').drawImage(video, 0, 0, w, h);
    playBeep(1320, 180);
    close();
    if (callbacks.onCapture) {
      callbacks.onCapture({ image: snap, width: w, height: h });
    }
  }

  function encodeCanvasToJpegBlob(canvasEl, quality = 0.8) {
    if (!canvasEl || typeof canvasEl.toBlob !== 'function') {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      try {
        canvasEl.toBlob((blob) => resolve(blob || null), 'image/jpeg', quality);
      } catch (_) {
        resolve(null);
      }
    });
  }

  /**
   * Hardware-synced 30 fps × 7s (210-frame) recorder using requestVideoFrameCallback
   * (with requestAnimationFrame fallback) and true performance.now() timestamps.
   * - Keeps ideal 60 fps camera shutter to minimize indoor motion blur
   * - Side-view video: 1.5s zero-allocation cadence warm-up -> 7.0s @ 30 fps = 210 frames
   * - Rear-view video: 1.0s warm-up -> 7.0s @ 30 fps = 210 frames
   * - Uses a 4-slot 560 px canvas ring buffer + compact JPEG Blobs (eliminates mobile RAM bloat)
   * - Captures median device gravity roll angle (`cameraRollDeg`) for trainer/spin/rear-view leveling
   */
  function startVideoRecording(recordSec = 7.0) {
    if (!stream || !video) {
      if (errorEl) {
        errorEl.textContent = t('camNotReadyErr');
        errorEl.classList.remove('vf-hidden');
      }
      return;
    }

    const isRear = mode === 'rear';
    const warmupMs = isRear ? 1000 : 1500;
    const recordMs = recordSec * 1000;
    const totalMs = warmupMs + recordMs;
    const targetFps = 30;
    const minFrameGapMs = 1000 / targetFps;
    const maxFrames = Math.min(450, Math.round(recordSec * targetFps));
    const capturedFrames = [];
    const pendingEncodes = [];
    const rollSamples = [];

    // 8-slot reusable canvas ring buffer (~7 MB total instead of 450 uncompressed textures)
    const RING_SLOTS = 8;
    const ringCanvases = Array.from({ length: RING_SLOTS }, () => document.createElement('canvas'));
    const ringCtxs = ringCanvases.map((c) => c.getContext('2d', { alpha: false }));
    let captureIdx = 0;

    let finalW = 0;
    let finalH = 0;
    const startPerfMs = performance.now();
    let recStartPerfMs = null;
    let lastGrabPerfMs = -Infinity;
    let handleId = null;
    let beepedRecStart = false;
    let finishing = false;
    let cancelled = false;
    const useRVFC = typeof video.requestVideoFrameCallback === 'function';

    isRecording = true;
    playBeep(880, 120);
    setRecBarProgress(0);

    // Hide centered dark veil so rider sees framing clearly during capture; show top-center HUD pill
    if (countdownEl) {
      countdownEl.classList.add('vf-hidden');
      countdownEl.textContent = '';
    }
    setRecHud('warmup', t('camWarmupStatus', { sec: (warmupMs / 1000).toFixed(1) }));
    if (startBtn) {
      startBtn.textContent = t('camStopAnalyzeBtn');
      startBtn.dataset.counting = 'true';
      startBtn.dataset.recording = 'true';
    }

    const releaseRing = () => {
      for (const c of ringCanvases) {
        try {
          c.width = 0;
          c.height = 0;
        } catch (_) {}
      }
    };

    const stopLoop = () => {
      cancelled = true;
      if (handleId !== null) {
        if (useRVFC && typeof video.cancelVideoFrameCallback === 'function') {
          try {
            video.cancelVideoFrameCallback(handleId);
          } catch (_) {}
        } else {
          cancelAnimationFrame(handleId);
        }
        handleId = null;
      }
      releaseRing();
    };

    const finishRecording = async () => {
      if (!isRecording || finishing) return;
      finishing = true;
      isRecording = false;
      if (handleId !== null) {
        if (useRVFC && typeof video.cancelVideoFrameCallback === 'function') {
          try {
            video.cancelVideoFrameCallback(handleId);
          } catch (_) {}
        } else {
          cancelAnimationFrame(handleId);
        }
        handleId = null;
      }
      recCancelFn = null;
      recFinishFn = null;
      setRecBarProgress(null);
      setRecHud(null);

      try {
        await Promise.all(pendingEncodes);
      } catch (_) {}
      releaseRing();

      if (cancelled) return;

      const validFrames = capturedFrames.filter((f) => f && (f.blob || f.image));
      const recBasis = recStartPerfMs ?? startPerfMs;
      const actualDurSec = Math.max(0.2, (performance.now() - recBasis) / 1000);
      const effectiveFps = Math.max(12, Math.min(35, Math.round(validFrames.length / actualDurSec)));
      let cameraRollDeg = null;
      if (rollSamples.length > 0) {
        const sorted = rollSamples.slice().sort((a, b) => a - b);
        cameraRollDeg = Math.round(sorted[Math.floor(sorted.length / 2)] * 10) / 10;
      }
      playBeep(1320, 200);
      close();

      if (isRear && callbacks.onRearFramesCapture && validFrames.length >= 3) {
        callbacks.onRearFramesCapture({
          frames: validFrames,
          width: finalW || 560,
          height: finalH || 420,
          fps: effectiveFps,
          cameraRollDeg
        });
      } else if (callbacks.onVideoFramesCapture && validFrames.length >= 3) {
        callbacks.onVideoFramesCapture({
          frames: validFrames,
          width: finalW || 560,
          height: finalH || 420,
          fps: effectiveFps,
          cameraRollDeg
        });
      }
    };

    recCancelFn = stopLoop;
    recFinishFn = finishRecording;

    const scheduleNext = () => {
      if (!isRecording || finishing || cancelled) return;
      if (useRVFC) {
        handleId = video.requestVideoFrameCallback(onFrame);
      } else {
        handleId = requestAnimationFrame(onFrame);
      }
    };

    const onFrame = () => {
      handleId = null;
      if (!isRecording || finishing || cancelled || !stream || !video) {
        finishRecording();
        return;
      }

      const now = performance.now();
      const elapsedMs = now - startPerfMs;

      if (typeof smoothedTilt === 'number' && Number.isFinite(smoothedTilt)) {
        rollSamples.push(smoothedTilt);
      }

      // Phase 1: Zero-allocation cadence warm-up so rider reaches steady RPM before grabbing frames
      if (elapsedMs < warmupMs) {
        const remWarm = Math.max(0, (warmupMs - elapsedMs) / 1000).toFixed(1);
        setRecHud('warmup', t('camWarmupStatus', { sec: remWarm }));
        setRecBarProgress(0);
        scheduleNext();
        return;
      }

      if (!beepedRecStart) {
        beepedRecStart = true;
        recStartPerfMs = now;
        playBeep(1100, 130);
      }

      const recElapsedMs = now - (recStartPerfMs || now);
      setRecBarProgress(recElapsedMs / recordMs);

      const secsLeft = Math.max(0, Math.ceil((recordMs - recElapsedMs) / 1000));
      setRecHud('recording', t('camRecStatus', { sec: secsLeft, cur: capturedFrames.length, total: maxFrames }));

      // Hardware-synced 30 fps (0.72 * 33.33ms = 24ms locks cleanly to 30Hz and every 2nd 60Hz frame)
      if (now - lastGrabPerfMs >= minFrameGapMs * 0.72) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        if (vw > 0 && vh > 0) {
          const scale = Math.min(1, 560 / Math.max(vw, vh));
          const cw = Math.max(2, Math.round(vw * scale));
          const ch = Math.max(2, Math.round(vh * scale));
          finalW = cw;
          finalH = ch;

          const slot = captureIdx % RING_SLOTS;
          captureIdx += 1;
          const slotCanvas = ringCanvases[slot];
          const slotCtx = ringCtxs[slot];
          if (slotCanvas.width !== cw || slotCanvas.height !== ch) {
            slotCanvas.width = cw;
            slotCanvas.height = ch;
          }
          slotCtx.drawImage(video, 0, 0, vw, vh, 0, 0, cw, ch);

          const entry = {
            timeSec: Math.round(recElapsedMs) / 1000,
            blob: null,
            image: null
          };
          capturedFrames.push(entry);

          if (typeof slotCanvas.toBlob === 'function') {
            const p = encodeCanvasToJpegBlob(slotCanvas, 0.8).then((blob) => {
              if (blob) {
                entry.blob = blob;
              } else if (!cancelled) {
                const copy = document.createElement('canvas');
                copy.width = cw;
                copy.height = ch;
                copy.getContext('2d').drawImage(slotCanvas, 0, 0);
                entry.image = copy;
              }
            });
            pendingEncodes.push(p);
          } else {
            const copy = document.createElement('canvas');
            copy.width = cw;
            copy.height = ch;
            copy.getContext('2d').drawImage(slotCanvas, 0, 0);
            entry.image = copy;
          }

          lastGrabPerfMs = now;
        }
      }

      if (elapsedMs >= totalMs || capturedFrames.length >= maxFrames) {
        finishRecording();
        return;
      }
      scheduleNext();
    };

    scheduleNext();
  }

  function startOrCancelCountdown() {
    if (!stream) return;
    if (isRecording && recFinishFn) {
      recFinishFn();
      return;
    }
    if (countdownId !== null) {
      cancelCountdown();
      return;
    }
    let remaining = timerSec;
    if (countdownEl) {
      countdownEl.textContent = String(remaining);
      countdownEl.classList.remove('vf-hidden');
    }
    if (startBtn) {
      startBtn.textContent = t('camCancelTimerBtn');
      startBtn.dataset.counting = 'true';
    }
    playBeep(660, 90);

    countdownId = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(countdownId);
        countdownId = null;
        if (mode === 'video' || mode === 'rear') {
          startVideoRecording(recordSec);
        } else {
          cancelCountdown();
          captureFrame();
        }
      } else {
        if (countdownEl) countdownEl.textContent = String(remaining);
        playBeep(remaining <= 2 ? 990 : 660, 90);
      }
    }, 1000);
  }

  /**
   * Gravity-based horizon roll angle (devicemotion) — zero gimbal lock in portrait
   * AND landscape, normalized across Android (+g) and iOS (-g) sign conventions.
   */
  function handleMotion(e) {
    const g = e?.accelerationIncludingGravity;
    if (!g || typeof g.x !== 'number' || typeof g.y !== 'number') return;

    const angle = ((screen?.orientation?.angle ?? window.orientation ?? 0) % 360 + 360) % 360;
    let sx = g.x;
    let sy = g.y;
    if (angle === 90) {
      sx = -g.y;
      sy = g.x;
    } else if (angle === 270) {
      sx = g.y;
      sy = -g.x;
    } else if (angle === 180) {
      sx = -g.x;
      sy = -g.y;
    }

    if (Math.hypot(sx, sy) < 2.5) return;

    const sign = sy < 0 ? -1 : 1;
    const rawTilt = Math.atan2(sx * sign, sy * sign) * (180 / Math.PI);
    smoothedTilt = smoothedTilt === null ? rawTilt : smoothedTilt * 0.75 + rawTilt * 0.25;

    const line = getEl('camera-level-line');
    const badge = getEl('camera-level-badge');
    const isLevel = Math.abs(smoothedTilt) <= 2.5;
    const clampedRot = Math.max(-25, Math.min(25, smoothedTilt));

    if (line) {
      line.style.transform = `rotate(${(-clampedRot).toFixed(1)}deg)`;
      line.style.backgroundColor = isLevel ? '#2fb373' : '#f59e0b';
    }
    if (badge) {
      const deg = Math.round(smoothedTilt);
      badge.textContent = isLevel
        ? t('camLevelOk', { deg })
        : t('camTiltVal', { deg: `${deg > 0 ? '+' : ''}${deg}` });
      badge.classList.toggle('vf-cam-pill--warn', !isLevel);
    }
  }

  function handleResize() {
    syncOverlayRect();
    setTimeout(syncOverlayRect, 160);
  }

  function applyTitleAndIdleLevel() {
    const titleEl = getEl('camera-modal-title');
    if (titleEl) {
      titleEl.textContent =
        mode === 'rear'
          ? t('camTitleRear', { dur: recordSec })
          : mode === 'video'
            ? t('camTitleSide', { dur: recordSec })
            : t('camTitlePhoto');
    }
    if (flipBtn) {
      flipBtn.textContent = facingMode === 'environment' ? t('camFlipRear') : t('camFlipFront');
    }
    const levelBadge = getEl('camera-level-badge');
    if (levelBadge && smoothedTilt === null) {
      levelBadge.textContent = t('camLevelHold');
    }
  }

  function open(initialTimerSec, openMode = 'photo') {
    mode = openMode === 'video' ? 'video' : openMode === 'rear' ? 'rear' : 'photo';
    smoothedTilt = null;

    if (initialTimerSec && [5, 10, 15].includes(initialTimerSec)) {
      timerSec = initialTimerSec;
    }
    applyTitleAndIdleLevel();

    const guideSide = getEl('camera-guide-side');
    const guideRear = getEl('camera-guide-rear');
    if (guideSide) guideSide.classList.toggle('vf-hidden', mode === 'rear');
    if (guideRear) guideRear.classList.toggle('vf-hidden', mode !== 'rear');

    const levelLine = getEl('camera-level-line');
    if (levelLine) {
      levelLine.style.transform = 'rotate(0deg)';
      levelLine.style.backgroundColor = '#2fb373';
    }
    const levelBadge = getEl('camera-level-badge');
    if (levelBadge) {
      levelBadge.textContent = t('camLevelHold');
      levelBadge.classList.remove('vf-cam-pill--warn');
    }

    updateOverlayHint();
    cancelCountdown();
    updateTimerButtons();
    updateDurationButtons();
    updateBeepButton();
    modal.classList.remove('vf-hidden');
    modal.setAttribute('aria-hidden', 'false');

    const stageEl = getEl('camera-stage');
    if (stageEl && typeof ResizeObserver === 'function') {
      if (resizeObserver) resizeObserver.disconnect();
      resizeObserver = new ResizeObserver(() => syncOverlayRect());
      resizeObserver.observe(stageEl);
    }

    try {
      window.addEventListener('devicemotion', handleMotion);
      window.addEventListener('resize', handleResize);
      window.addEventListener('orientationchange', handleResize);
    } catch (_) {}

    startStream();
  }

  function close() {
    streamGen++;
    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch (_) {}
      resizeObserver = null;
    }
    try {
      window.removeEventListener('devicemotion', handleMotion);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    } catch (_) {}
    cancelCountdown();
    stopTracks();
    modal.classList.add('vf-hidden');
    modal.setAttribute('aria-hidden', 'true');
  }

  if (video) {
    video.addEventListener('loadedmetadata', syncOverlayRect);
    video.addEventListener('playing', syncOverlayRect);
    video.addEventListener('resize', syncOverlayRect);
  }

  if (flipBtn) {
    flipBtn.addEventListener('click', () => {
      cancelCountdown();
      facingMode = facingMode === 'environment' ? 'user' : 'environment';
      startStream();
    });
  }

  const nativeBtn = getEl('camera-native-btn');
  if (nativeBtn) {
    nativeBtn.addEventListener('click', () => {
      const targetMode = mode;
      close();
      if (callbacks.onRequestNativeCamera) {
        callbacks.onRequestNativeCamera(targetMode);
      }
    });
  }

  const zoomRange = getEl('camera-zoom-range');
  if (zoomRange) {
    zoomRange.addEventListener('input', () => applyZoomValue(zoomRange.value));
  }
  const zoom1xBtn = getEl('camera-zoom-1x');
  if (zoom1xBtn) {
    zoom1xBtn.addEventListener('click', () => applyZoomValue(1));
  }

  if (beepBtn) {
    beepBtn.addEventListener('click', () => {
      beepsEnabled = !beepsEnabled;
      updateBeepButton();
    });
  }
  if (startBtn) {
    startBtn.addEventListener('click', startOrCancelCountdown);
  }
  if (closeBtn) {
    closeBtn.addEventListener('click', close);
  }
  for (const [secStr, btn] of Object.entries(timerBtns)) {
    if (!btn) continue;
    btn.addEventListener('click', () => {
      cancelCountdown();
      timerSec = Number(secStr);
      updateTimerButtons();
      if (callbacks.onTimerChange) callbacks.onTimerChange(timerSec);
    });
  }
  for (const sec of ALLOWED_RECORD_SECS) {
    const durBtn = getEl(`rec-dur-${sec}s`);
    if (!durBtn) continue;
    durBtn.addEventListener('click', () => {
      cancelCountdown();
      recordSec = sec;
      saveDurationPref(sec);
      updateDurationButtons();
    });
  }

  return {
    open,
    close,
    refreshLocale() {
      applyTitleAndIdleLevel();
      updateOverlayHint();
      updateBeepButton();
      if (startBtn) {
        if (countdownId !== null) startBtn.textContent = t('camCancelTimerBtn');
        else if (isRecording) startBtn.textContent = t('camStopAnalyzeBtn');
        else startBtn.textContent = getStartButtonLabel();
      }
    },
    isOpen: () => !modal.classList.contains('vf-hidden')
  };
}
