/**
 * VeloFit v2.0 — Self-Timer Camera Modal Controller
 *
 * Features:
 * - Front / rear camera flip (facingMode: 'environment' <-> 'user')
 * - 5s / 10s / 15s countdown timer + Cancel
 * - Synthesized Web Audio countdown beeps + mute toggle
 * - Horizon level & bike silhouette framing overlay + BDC crank reminder
 * - readyState >= 2 frame capture guard & strict MediaStreamTrack cleanup
 */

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

  let stream = null;
  let facingMode = 'environment';
  let timerSec = 5;
  let beepsEnabled = true;
  let countdownId = null;
  let audioCtx = null;
  let mode = 'photo'; // 'photo' | 'video'
  let mediaRecorder = null;
  let recordStopTimeout = null;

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
    } catch (_) {
      // Audio is non-critical
    }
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
      try { mediaRecorder.stop(); } catch (_) {}
    }
    mediaRecorder = null;
    if (countdownEl) {
      countdownEl.classList.add('vf-hidden');
      countdownEl.textContent = '';
    }
    if (startBtn) {
      startBtn.textContent = mode === 'video' ? `Start ${timerSec}s → Record 6s` : `Start ${timerSec}s Timer`;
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
      startBtn.textContent = mode === 'video' ? `Start ${timerSec}s → Record 6s` : `Start ${timerSec}s Timer`;
    }
  }

  function updateBeepButton() {
    if (!beepBtn) return;
    beepBtn.setAttribute('aria-pressed', beepsEnabled ? 'true' : 'false');
    beepBtn.textContent = beepsEnabled ? 'Sound: On' : 'Sound: Muted';
  }

  async function startStream() {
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
      const isPortrait = window.innerHeight > window.innerWidth;
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: isPortrait ? 720 : 1280 },
          height: { ideal: isPortrait ? 1280 : 720 }
        },
        audio: false
      });

      // Reset digital zoom to 1.0x if the phone supports zoom control (prevents 0.5x/2x surprise zoom)
      try {
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities();
          if (caps && caps.zoom && caps.zoom.min <= 1 && caps.zoom.max >= 1) {
            await track.applyConstraints({ advanced: [{ zoom: 1 }] });
          }
        }
      } catch (_) {}

      video.srcObject = stream;
      try {
        await video.play();
      } catch (_) {}
      if (startBtn) startBtn.disabled = false;
      if (flipBtn) {
        flipBtn.textContent = facingMode === 'environment' ? 'Rear Cam ↻' : 'Front Cam ↻';
      }
    } catch (err) {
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

    const fps = 10;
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

  function handleOrientation(e) {
    const line = document.getElementById('camera-level-line');
    const badge = document.getElementById('camera-level-badge');
    if (!line || !badge) return;
    const tilt = typeof e.gamma === 'number' ? Math.round(e.gamma * 10) / 10 : null;
    if (tilt === null) return;
    const isLevel = Math.abs(tilt) <= 2.5;
    line.setAttribute('stroke', isLevel ? '#2fb373' : '#f59e0b');
    badge.textContent = isLevel ? `LEVEL (${tilt.toFixed(0)}°)` : `TILT ${tilt.toFixed(0)}°`;
    badge.setAttribute('fill', isLevel ? '#4ade80' : '#fbbf24');
  }

  function open(initialTimerSec, openMode = 'photo') {
    mode = openMode === 'video' ? 'video' : openMode === 'rear' ? 'rear' : 'photo';
    if (initialTimerSec && [5, 10, 15].includes(initialTimerSec)) {
      timerSec = initialTimerSec;
    }
    const titleEl = document.getElementById('camera-modal-title');
    if (titleEl) {
      titleEl.textContent =
        mode === 'rear'
          ? '5s Rear-View Check (Pelvis & Knee Tracking)'
          : mode === 'video'
            ? 'Self-Timer Video Recorder (6s Clip)'
            : 'Self-Timer Side-Profile Camera';
    }
    const overlayText = document.getElementById('camera-overlay-hint');
    if (overlayText) {
      overlayText.textContent =
        mode === 'rear'
          ? 'Center camera directly behind saddle · Pedal smoothly for 5s'
          : mode === 'video'
            ? 'Align wheels level · Pedal smoothly for 6s after beep'
            : "Align wheels level · Camera-side crank at 6 o'clock (BDC)";
    }
    cancelCountdown();
    updateTimerButtons();
    updateBeepButton();
    modal.classList.remove('vf-hidden');
    modal.setAttribute('aria-hidden', 'false');
    try {
      window.addEventListener('deviceorientation', handleOrientation);
    } catch (_) {}
    startStream();
  }

  function close() {
    try {
      window.removeEventListener('deviceorientation', handleOrientation);
    } catch (_) {}
    cancelCountdown();
    stopTracks();
    modal.classList.add('vf-hidden');
    modal.setAttribute('aria-hidden', 'true');
  }

  // Bind controls
  if (flipBtn) {
    flipBtn.addEventListener('click', () => {
      cancelCountdown();
      facingMode = facingMode === 'environment' ? 'user' : 'environment';
      startStream();
    });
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
