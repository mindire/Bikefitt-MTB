/**
 * VeloFit v4.1 — Self-Timer Camera Modal Controller
 *
 * Features:
 * - Smart Primary 1x Main Lens auto-selection via enumerateDevices() + deviceId
 *   (avoids Android Chrome accidentally opening the 0.5x ultra-wide / macro sensor)
 * - Manual physical Lens Switcher (Lens 1/N) + remembered per-side lens preference
 * - Live hardware Zoom slider & 1x reset when supported by active camera track
 * - Exact aspect-matched video frame box (zero cropping, zero stretched overlays)
 * - Gimbal-lock-free gravity horizon leveler (devicemotion, Android & iOS safe)
 * - Dedicated Side-View & Rear-View alignment guides
 * - 5s / 10s / 15s self-timer with Web Audio beeps + 10 fps direct canvas capture
 */

const LENS_PREF_KEY = 'velofit_cam_lens_v1';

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
 * Score a camera device label to identify the true primary 1x main lens
 * over auxiliary 0.5x ultra-wide, macro, telephoto, or depth sensors.
 */
export function scoreCameraLabel(label, wantFacing = 'environment') {
  const raw = String(label || '').trim();
  const l = raw.toLowerCase();
  let score = 0;

  // Android Camera2 HAL spec: camera2 0 is primary rear 1x; camera2 1 is primary front
  const cam2Match = l.match(/\bcamera2?\s+(\d+)\b/);
  if (cam2Match) {
    const idx = Number(cam2Match[1]);
    if (wantFacing === 'environment' && idx === 0) score += 200;
    else if (wantFacing === 'user' && idx === 1) score += 200;
    else score -= idx * 8;
  }

  // Strongly penalize ultra-wide (0.5x), macro, depth, IR, and telephoto sensors
  if (/ultra|0[.,]5|fisheye|macro|depth|tof|mono|infrared|\bir\b/.test(l)) score -= 320;
  if (/tele|periscope|zoom/.test(l)) score -= 180;
  if (/dual|triple|quad|logical|multi/.test(l)) score -= 60;

  // Reward explicit primary/main labels (e.g. iOS "Back Camera")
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

function shortLensLabel(dev, index, total) {
  const l = String(dev?.label || '').toLowerCase();
  if (/ultra|0[.,]5/.test(l)) return `Ultra-Wide (${index + 1}/${total})`;
  if (/tele|periscope/.test(l)) return `Tele (${index + 1}/${total})`;
  if (/macro/.test(l)) return `Macro (${index + 1}/${total})`;
  if (index === 0) return total > 1 ? `Main 1× (1/${total})` : '1× Main';
  return `Lens ${index + 1}/${total}`;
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
  let beepsEnabled = true;
  let countdownId = null;
  let audioCtx = null;
  let mode = 'photo'; // 'photo' | 'video' | 'rear'
  let mediaRecorder = null;
  let recordStopTimeout = null;

  let facingDevices = [];
  let activeDeviceIndex = 0;
  let activeDeviceId = null;
  let activeZoomCaps = null;
  let smoothedTilt = null;
  let streamGen = 0;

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
    if (mode === 'video') return `Start ${timerSec}s → Record 6s`;
    if (mode === 'rear') return `Start ${timerSec}s → Record 5s`;
    return `Start ${timerSec}s Timer`;
  }

  function cancelCountdown() {
    if (countdownId !== null) {
      clearInterval(countdownId);
      countdownId = null;
    }
    if (recordStopTimeout !== null) {
      clearTimeout(recordStopTimeout);
      recordStopTimeout = null;
    }
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      try {
        mediaRecorder.stop();
      } catch (_) {}
    }
    mediaRecorder = null;
    if (countdownEl) {
      countdownEl.classList.add('vf-hidden');
      countdownEl.textContent = '';
    }
    if (startBtn) {
      startBtn.textContent = getStartButtonLabel();
      startBtn.dataset.counting = 'false';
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

  function updateBeepButton() {
    if (!beepBtn) return;
    beepBtn.setAttribute('aria-pressed', beepsEnabled ? 'true' : 'false');
    beepBtn.textContent = beepsEnabled ? 'Sound: On' : 'Sound: Muted';
  }

  function updateOverlayHint() {
    const hintEl = getEl('camera-overlay-hint');
    if (!hintEl) return;
    const isPortraitFeed = video && video.videoHeight > video.videoWidth;
    if (mode === 'rear') {
      hintEl.textContent = 'Center seatpost on green line · Pedal smoothly for 5s';
    } else if (mode === 'video') {
      hintEl.textContent = isPortraitFeed
        ? 'Tip: Rotate phone sideways (landscape) · Align wheels on dashed line'
        : 'Align wheels on dashed line · Pedal smoothly for 6s after beep';
    } else {
      hintEl.textContent = isPortraitFeed
        ? 'Tip: Rotate phone sideways (landscape) · Crank at 6 o’clock (BDC)'
        : "Align wheels on dashed line · Camera-side crank at 6 o'clock (BDC)";
    }
  }

  /**
   * Size #camera-frame to the exact intrinsic aspect ratio of the live video stream
   * so the video, horizon line, and wheel/plumb guides align 1:1 with zero stretch or crop.
   */
  function syncFrameBox() {
    const stageEl = getEl('camera-stage');
    const frameEl = getEl('camera-frame');
    if (!stageEl || !frameEl || !video) return;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return;

    const stageW = stageEl.clientWidth || 320;
    const isLandscapeViewport = window.innerWidth > window.innerHeight;
    const maxH = Math.max(180, Math.round(window.innerHeight * (isLandscapeViewport ? 0.52 : 0.56)));
    const aspect = vw / vh;

    let fitW = stageW;
    let fitH = fitW / aspect;
    if (fitH > maxH) {
      fitH = maxH;
      fitW = fitH * aspect;
    }
    frameEl.style.width = `${Math.round(fitW)}px`;
    frameEl.style.height = `${Math.round(fitH)}px`;
    updateOverlayHint();
    updateLensUi();
  }

  function updateLensUi() {
    const lensBtn = getEl('camera-lens-btn');
    const lensBadge = getEl('camera-lens-badge');
    const total = facingDevices.length;
    const curDev = facingDevices[activeDeviceIndex] || null;

    if (lensBtn) {
      if (total > 1) {
        lensBtn.classList.remove('vf-hidden');
        lensBtn.textContent = `Lens ${activeDeviceIndex + 1}/${total} ↻`;
      } else {
        lensBtn.classList.add('vf-hidden');
      }
    }

    if (lensBadge) {
      const track = stream?.getVideoTracks?.()[0];
      const settings = track?.getSettings?.() || {};
      const zoomStr = typeof settings.zoom === 'number' ? ` · ${settings.zoom.toFixed(1)}×` : '';
      const resStr = video?.videoWidth && video?.videoHeight ? ` · ${video.videoWidth}×${video.videoHeight}` : '';
      const name = curDev ? shortLensLabel(curDev, activeDeviceIndex, total) : '1× Main';
      lensBadge.textContent = `${name}${zoomStr || resStr}`;
    }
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

        // If logical multi-camera opened below 1.0x (0.5x ultra-wide), bump immediately to 1.0x
        if (minZ < 1 && caps.zoom.max >= 1 && curZ < 0.99) {
          curZ = 1;
          track.applyConstraints({ advanced: [{ zoom: 1 }] }).catch(() => {});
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
    // Do NOT force swapped portrait width/height (720x1280) — let the sensor deliver its
    // native uncropped aspect ratio and orientation without triggering auxiliary sensor fallback.
    const videoConstraints = targetDeviceId
      ? {
          deviceId: { exact: targetDeviceId },
          width: { ideal: 1280 }
        }
      : {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 }
        };

    try {
      return await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch (err) {
      if (targetDeviceId) {
        // Saved deviceId may have been invalidated — fall back cleanly to facingMode
        return navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 } },
          audio: false
        });
      }
      throw err;
    }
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
        throw new Error(
          'Live camera is not available in this browser context. Use "Upload / Record" instead.'
        );
      }

      const savedPrefs = loadSavedLensPrefs();
      const requestedId = explicitDeviceId || savedPrefs[facingMode] || null;

      let candidateStream = await openRawStream(requestedId);
      if (myGen !== streamGen) {
        candidateStream.getTracks().forEach((t) => t.stop());
        return;
      }

      // Now that camera permission is granted, enumerate all physical lenses on this facing side
      facingDevices = await enumerateFacingLenses();
      if (myGen !== streamGen) {
        candidateStream.getTracks().forEach((t) => t.stop());
        return;
      }

      let activeTrack = candidateStream.getVideoTracks()[0];
      let currentId = activeTrack?.getSettings?.()?.deviceId || null;

      // If no user-saved lens was requested and Chrome picked an auxiliary/ultra-wide camera
      // instead of our top-ranked Main 1x lens (e.g. camera2 0), automatically switch to Main 1x!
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
            // If switching to best failed, re-open default stream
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

      syncFrameBox();
      updateLensUi();

      if (startBtn) startBtn.disabled = false;
      if (flipBtn) {
        flipBtn.textContent = facingMode === 'environment' ? 'Rear Cam ↻' : 'Front Cam ↻';
      }
    } catch (err) {
      if (myGen !== streamGen) return;
      if (errorEl) {
        errorEl.textContent =
          err && err.message
            ? `${err.message} You can still use "Upload / Record" from your phone camera.`
            : 'Camera access was denied. Use "Upload / Record" instead.';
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
    const g = snap.getContext('2d');
    g.drawImage(video, 0, 0, w, h);
    playBeep(1320, 180);
    close();
    if (callbacks.onCapture) {
      callbacks.onCapture({ image: snap, width: w, height: h });
    }
  }

  function startVideoRecording(recordSec = 6) {
    if (!stream || !video) {
      if (errorEl) {
        errorEl.textContent = 'Camera stream is not ready. Try closing and reopening the camera.';
        errorEl.classList.remove('vf-hidden');
      }
      return;
    }

    const fps = 12;
    const totalTarget = recordSec * fps;
    const capturedFrames = [];
    let finalW = 0;
    let finalH = 0;

    playBeep(1040, 140);
    let elapsedMs = 0;
    const stepMs = Math.round(1000 / fps);

    if (countdownEl) {
      countdownEl.textContent = `REC ${recordSec}s`;
      countdownEl.classList.remove('vf-hidden');
    }
    if (startBtn) {
      startBtn.textContent = 'Stop Recording';
      startBtn.dataset.counting = 'true';
    }

    const finishRecording = () => {
      if (!mediaRecorder) return;
      mediaRecorder = null;
      if (countdownId !== null) {
        clearInterval(countdownId);
        countdownId = null;
      }
      playBeep(1320, 200);
      close();
      if (mode === 'rear' && callbacks.onRearFramesCapture && capturedFrames.length >= 3) {
        callbacks.onRearFramesCapture({
          frames: capturedFrames,
          width: finalW || 640,
          height: finalH || 480,
          fps
        });
      } else if (callbacks.onVideoFramesCapture && capturedFrames.length >= 3) {
        callbacks.onVideoFramesCapture({
          frames: capturedFrames,
          width: finalW || 640,
          height: finalH || 480,
          fps
        });
      }
    };

    mediaRecorder = { state: 'recording', stop: finishRecording };

    countdownId = setInterval(() => {
      if (!stream || !video) {
        finishRecording();
        return;
      }
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (vw > 0 && vh > 0) {
        const scale = Math.min(1, 720 / Math.max(vw, vh));
        const cw = Math.max(2, Math.round(vw * scale));
        const ch = Math.max(2, Math.round(vh * scale));
        finalW = cw;
        finalH = ch;
        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        c.getContext('2d').drawImage(video, 0, 0, vw, vh, 0, 0, cw, ch);
        capturedFrames.push({ timeSec: elapsedMs / 1000, image: c });
      }

      elapsedMs += stepMs;
      const secsLeft = Math.max(0, Math.ceil((recordSec * 1000 - elapsedMs) / 1000));
      if (countdownEl) {
        countdownEl.textContent = `REC ${secsLeft}s`;
      }
      if (capturedFrames.length >= totalTarget || elapsedMs >= recordSec * 1000) {
        finishRecording();
      }
    }, stepMs);
  }

  function startOrCancelCountdown() {
    if (!stream) return;
    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.stop();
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
      startBtn.textContent = 'Cancel Timer';
      startBtn.dataset.counting = 'true';
    }
    playBeep(660, 90);

    countdownId = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(countdownId);
        countdownId = null;
        if (mode === 'video') {
          startVideoRecording(6);
        } else if (mode === 'rear') {
          startVideoRecording(5);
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

    // Ignore when phone is lying flat horizontally (gravity is almost entirely along Z)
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
      badge.textContent = isLevel ? `LEVEL ${deg}°` : `TILT ${deg > 0 ? '+' : ''}${deg}°`;
      badge.classList.toggle('vf-camera-pill--warn', !isLevel);
    }
  }

  function handleResize() {
    syncFrameBox();
  }

  function open(initialTimerSec, openMode = 'photo') {
    mode = openMode === 'video' ? 'video' : openMode === 'rear' ? 'rear' : 'photo';
    smoothedTilt = null;

    if (initialTimerSec && [5, 10, 15].includes(initialTimerSec)) {
      timerSec = initialTimerSec;
    }
    const titleEl = getEl('camera-modal-title');
    if (titleEl) {
      titleEl.textContent =
        mode === 'rear'
          ? '5s Rear-View Check (Pelvis & Knee Tracking)'
          : mode === 'video'
            ? 'Self-Timer Video Recorder (6s Clip)'
            : 'Self-Timer Side-Profile Camera';
    }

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
      levelBadge.textContent = 'HOLD LEVEL';
      levelBadge.classList.remove('vf-camera-pill--warn');
    }

    updateOverlayHint();
    cancelCountdown();
    updateTimerButtons();
    updateBeepButton();
    modal.classList.remove('vf-hidden');
    modal.setAttribute('aria-hidden', 'false');

    try {
      window.addEventListener('devicemotion', handleMotion);
      window.addEventListener('resize', handleResize);
      window.addEventListener('orientationchange', handleResize);
    } catch (_) {}

    startStream();
  }

  function close() {
    streamGen++;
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

  // Keep frame box locked to exact video dimensions whenever metadata or orientation changes
  if (video) {
    video.addEventListener('loadedmetadata', syncFrameBox);
    video.addEventListener('playing', syncFrameBox);
    video.addEventListener('resize', syncFrameBox);
  }

  // Bind controls
  if (flipBtn) {
    flipBtn.addEventListener('click', () => {
      cancelCountdown();
      facingMode = facingMode === 'environment' ? 'user' : 'environment';
      startStream();
    });
  }

  const lensBtn = getEl('camera-lens-btn');
  if (lensBtn) {
    lensBtn.addEventListener('click', () => {
      if (facingDevices.length < 2) return;
      cancelCountdown();
      const nextIdx = (activeDeviceIndex + 1) % facingDevices.length;
      const nextDev = facingDevices[nextIdx];
      if (nextDev && nextDev.deviceId) {
        saveLensPref(facingMode, nextDev.deviceId);
        startStream(nextDev.deviceId);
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

  return {
    open,
    close,
    isOpen: () => !modal.classList.contains('vf-hidden')
  };
}
