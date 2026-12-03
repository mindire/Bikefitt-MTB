/**
 * VeloFit v3.0 — On-Device Dynamic Video Analyzer, Slow-Motion Player & Angle Graph
 *
 * - Smart 12 fps frame sampling (up to 6s / 72 frames) via on-device MediaPipe Pose Worker
 * - Built-in 5s self-timer -> 6s MediaRecorder auto-recorder (with native fallback)
 * - Calibrated 36-frame Dynamic Pedaling Demo for instant testing
 * - Scrubbable 0.25x / 0.5x / 1x playback with live skeleton + BDC/TDC auto-jump + angle graph
 */

import { LANDMARK_ORDER } from './kb.js';
import { computeDynamicSummary } from './biomechanics.js';

const SKELETON_SEGS = [
  ['ankle', 'knee'],
  ['knee', 'hip'],
  ['hip', 'shoulder'],
  ['shoulder', 'elbow'],
  ['elbow', 'wrist']
];

/**
 * Sample frames from a Video File/Blob at targetFps (default 12 fps, max 6s) and run poseService.
 */
export async function analyzeVideoFile(fileOrBlob, poseService, {
  fps = 12,
  maxSeconds = 6,
  bikeType = 'indoor_trainer',
  onProgress
} = {}) {
  const url = URL.createObjectURL(fileOrBlob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error('Could not decode video file. Try an MP4 or WebM clip.'));
    });

    const duration = Math.min(maxSeconds, Math.max(0.5, video.duration || 3));
    const totalFrames = Math.max(6, Math.min(72, Math.round(duration * fps)));
    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const scale = Math.min(1, 720 / Math.max(vw, vh));
    const cw = Math.max(2, Math.round(vw * scale));
    const ch = Math.max(2, Math.round(vh * scale));

    const frames = [];
    let detectedFacing = true;

    for (let i = 0; i < totalFrames; i++) {
      const t = (i / Math.max(1, totalFrames - 1)) * duration;
      await seekVideo(video, t);

      const frameCanvas = document.createElement('canvas');
      frameCanvas.width = cw;
      frameCanvas.height = ch;
      frameCanvas.getContext('2d').drawImage(video, 0, 0, cw, ch);

      const res = await poseService.detect(frameCanvas, {});
      if (res && (res.status === 'SNAPPED_HIGH' || res.status === 'SNAPPED_CHECK') && res.landmarks) {
        if (typeof res.facingRight === 'boolean') detectedFacing = res.facingRight;
        frames.push({
          timeSec: t,
          image: frameCanvas,
          landmarks: refineYellowTapeMarkers(res.landmarks, frameCanvas),
          extraLandmarks: res.extraLandmarks || null,
          facingRight: detectedFacing
        });
      }

      if (onProgress) {
        onProgress((i + 1) / totalFrames, i + 1, totalFrames);
      }
    }

    if (frames.length < 3) {
      throw new Error('Could not detect a clear side-view cyclist across enough video frames. Ensure full body is visible from the side.');
    }

    const smoothedFrames = smoothFrameLandmarks(frames);
    const summary = computeDynamicSummary(smoothedFrames, bikeType, cw, ch, detectedFacing);
    return {
      frames: smoothedFrames,
      width: cw,
      height: ch,
      facingRight: detectedFacing,
      fps,
      summary
    };
  } finally {
    video.src = '';
    try { URL.revokeObjectURL(url); } catch (_) {}
  }
}

/**
 * Optional Painter's Tape Auto-Snap:
 * Searches a 20px radius around each AI joint prediction for a bright yellow/neon tape dot
 * and gently snaps the joint to the exact tape centroid if a clear cluster (>= 10 px) is found.
 */
export function refineYellowTapeMarkers(landmarks, canvasEl) {
  if (!landmarks || !canvasEl || typeof canvasEl.getContext !== 'function') return landmarks;
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (!w || !h) return landmarks;
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  const radius = Math.max(12, Math.round(Math.min(w, h) * 0.035));
  const out = {};

  for (const k of LANDMARK_ORDER) {
    const pt = landmarks[k];
    if (!pt) continue;
    out[k] = { ...pt };
    try {
      const cx = Math.round(pt.x * w);
      const cy = Math.round(pt.y * h);
      const sx = Math.max(0, cx - radius);
      const sy = Math.max(0, cy - radius);
      const sw = Math.min(w - sx, radius * 2);
      const sh = Math.min(h - sy, radius * 2);
      if (sw < 4 || sh < 4) continue;

      const data = ctx.getImageData(sx, sy, sw, sh).data;
      let sumX = 0;
      let sumY = 0;
      let count = 0;
      for (let py = 0; py < sh; py++) {
        for (let px = 0; px < sw; px++) {
          const idx = (py * sw + px) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          // Bright yellow / neon chartreuse painter's tape signature
          if (r > 185 && g > 170 && b < 115 && (r - b) > 85 && (g - b) > 75) {
            sumX += sx + px;
            sumY += sy + py;
            count += 1;
          }
        }
      }
      if (count >= 10 && count <= sw * sh * 0.45) {
        out[k].x = Math.max(0.02, Math.min(0.98, (sumX / count) / w));
        out[k].y = Math.max(0.02, Math.min(0.98, (sumY / count) / h));
        out[k].tapeLocked = true;
      }
    } catch (_) {
      // Ignore canvas readback restrictions
    }
  }
  return out;
}

/**
 * 3-point weighted temporal smoothing ([0.25, 0.5, 0.25]) across all 6 landmarks
 * to remove frame-to-frame AI jitter while preserving peak BDC/TDC angles.
 */
function smoothFrameLandmarks(frames) {
  if (!Array.isArray(frames) || frames.length < 3) return frames;
  const smoothed = frames.map((f) => ({
    ...f,
    landmarks: { ...f.landmarks }
  }));
  for (let i = 1; i < frames.length - 1; i++) {
    for (const k of LANDMARK_ORDER) {
      const p = frames[i - 1].landmarks?.[k];
      const c = frames[i].landmarks?.[k];
      const n = frames[i + 1].landmarks?.[k];
      if (p && c && n) {
        smoothed[i].landmarks[k] = {
          ...c,
          x: p.x * 0.25 + c.x * 0.5 + n.x * 0.25,
          y: p.y * 0.25 + c.y * 0.5 + n.y * 0.25
        };
      }
    }
  }
  return smoothed;
}

/**
 * Analyze an array of pre-captured canvas frames (from the in-app self-timer video recorder)
 * directly through poseService without needing video decoding or seeking.
 */
export async function analyzeCapturedFrames(rawFrames, width, height, poseService, {
  fps = 10,
  bikeType = 'indoor_trainer',
  onProgress
} = {}) {
  const frames = [];
  let detectedFacing = true;
  const total = rawFrames.length;

  for (let i = 0; i < total; i++) {
    const rf = rawFrames[i];
    const res = await poseService.detect(rf.image, {});
    if (res && (res.status === 'SNAPPED_HIGH' || res.status === 'SNAPPED_CHECK') && res.landmarks) {
      if (typeof res.facingRight === 'boolean') detectedFacing = res.facingRight;
      frames.push({
        timeSec: rf.timeSec,
        image: rf.image,
        landmarks: refineYellowTapeMarkers(res.landmarks, rf.image),
        extraLandmarks: res.extraLandmarks || null,
        facingRight: detectedFacing
      });
    }
    if (onProgress) onProgress((i + 1) / Math.max(1, total), i + 1, total);
  }

  if (frames.length < 3) {
    throw new Error('Could not detect a clear side-view cyclist across enough frames. Ensure your full body is inside the framing guide.');
  }

  const smoothedFrames = smoothFrameLandmarks(frames);
  const summary = computeDynamicSummary(smoothedFrames, bikeType, width, height, detectedFacing);
  return {
    frames: smoothedFrames,
    width,
    height,
    facingRight: detectedFacing,
    fps,
    summary
  };
}

function seekVideo(video, timeSec) {
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    try {
      video.currentTime = Math.min(timeSec, Math.max(0, (video.duration || timeSec) - 0.02));
    } catch (_) {
      resolve();
    }
  });
}

/**
 * Generate a smooth 36-frame (3s @ 12fps, 2 full pedal revolutions) calibrated dynamic pedaling demo.
 */
export function createDynamicDemoClip(bikeType = 'indoor_trainer', backdropImg = null) {
  const w = backdropImg ? (backdropImg.naturalWidth || backdropImg.width || 960) : 640;
  const h = backdropImg ? (backdropImg.naturalHeight || backdropImg.height || 536) : 420;
  const totalFrames = 36;
  const frames = [];

  // Calibrated to images/cyclist-tape-guide.jpg (16:9) when backdropImg is provided
  const hipBase = backdropImg ? { x: 0.406, y: 0.375 } : { x: 0.34, y: 0.42 };
  const shBase  = backdropImg ? { x: 0.556, y: 0.165 } : { x: 0.50, y: 0.23 };
  const elBase  = backdropImg ? { x: 0.588, y: 0.335 } : { x: 0.60, y: 0.32 };
  const wrBase  = backdropImg ? { x: 0.655, y: 0.445 } : { x: 0.68, y: 0.31 };
  const bb      = backdropImg ? { x: 0.455, y: 0.720 } : { x: 0.46, y: 0.68 };
  const crankRx = backdropImg ? 0.055 : 0.085;
  const crankRy = backdropImg ? 0.115 : 0.135;

  for (let i = 0; i < totalFrames; i++) {
    const phase = (i / totalFrames) * Math.PI * 4; // 2 revolutions
    const hipY = hipBase.y + Math.sin(phase) * 0.011;
    const hip = { x: hipBase.x, y: hipY, label: 'Hip', source: 'ai', confidence: 0.96 };
    const shoulder = { x: shBase.x, y: shBase.y + Math.sin(phase) * 0.004, label: 'Shoulder', source: 'ai', confidence: 0.95 };
    const elbow = { x: elBase.x, y: elBase.y + Math.sin(phase) * 0.003, label: 'Elbow', source: 'ai', confidence: 0.94 };
    const wrist = { x: wrBase.x, y: wrBase.y, label: 'Wrist', source: 'ai', confidence: 0.97 };

    const ankleX = bb.x + Math.cos(phase) * crankRx;
    const ankleY = bb.y + Math.sin(phase) * crankRy;
    const ankle = { x: ankleX, y: ankleY, label: 'Ankle', source: 'ai', confidence: 0.95 };

    const midX = (hip.x + ankle.x) * 0.5;
    const midY = (hip.y + ankle.y) * 0.5;
    const dx = ankle.x - hip.x;
    const dy = ankle.y - hip.y;
    const dist = Math.hypot(dx, dy);
    const bend = Math.max(0.04, 0.17 - dist * 0.28);
    const knee = {
      x: midX + bend * 0.92,
      y: midY - bend * 0.32,
      label: 'Knee',
      source: 'ai',
      confidence: 0.97
    };

    const landmarks = { wrist, elbow, shoulder, hip, knee, ankle };

    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');

    if (backdropImg) {
      g.drawImage(backdropImg, 0, 0, w, h);
      // Subtle dark vignette so the animated live skeleton pops crisply
      g.fillStyle = 'rgba(15, 20, 18, 0.22)';
      g.fillRect(0, 0, w, h);
    } else {
      const bg = g.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#0f172a');
      bg.addColorStop(1, '#1e293b');
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);
    }

    frames.push({
      timeSec: i / 12,
      image: c,
      landmarks,
      facingRight: true
    });
  }

  const summary = computeDynamicSummary(frames, bikeType, w, h, true);
  return {
    frames,
    width: w,
    height: h,
    facingRight: true,
    fps: 12,
    summary
  };
}

/**
 * Draw a single dynamic video frame + live skeleton overlay onto a canvas.
 */
export function drawDynamicFrame(canvas, clip, frameIdx) {
  if (!canvas || !clip || !clip.frames || !clip.frames[frameIdx]) return;
  const frame = clip.frames[frameIdx];
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || clip.width;
  const h = Math.round((w * clip.height) / Math.max(1, clip.width));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.drawImage(frame.image, 0, 0, w, h);

  // Skeleton overlay
  const lms = frame.landmarks;
  if (!lms) return;
  ctx.lineCap = 'round';
  for (const [a, b] of SKELETON_SEGS) {
    if (!lms[a] || !lms[b]) continue;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(lms[a].x * w, lms[a].y * h);
    ctx.lineTo(lms[b].x * w, lms[b].y * h);
    ctx.stroke();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(lms[a].x * w, lms[a].y * h);
    ctx.lineTo(lms[b].x * w, lms[b].y * h);
    ctx.stroke();
  }

  for (const k of LANDMARK_ORDER) {
    if (!lms[k]) continue;
    ctx.beginPath();
    ctx.arc(lms[k].x * w, lms[k].y * h, 5, 0, Math.PI * 2);
    ctx.fillStyle = '#22c55e';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  // BDC / TDC badge if on keyframe
  const isBdc = frameIdx === clip.summary?.bdcIndex;
  const isTdc = frameIdx === clip.summary?.tdcIndex;
  if (isBdc || isTdc) {
    ctx.fillStyle = isBdc ? '#16a34a' : '#d97706';
    ctx.fillRect(10, 10, 128, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText(isBdc ? 'BDC (6 o\'clock)' : 'TDC (12 o\'clock)', 18, 26);
  }
}

/**
 * Render synchronized Pedal-Stroke Angle Graph (Knee Flexion & Hip Angle) with BDC/TDC markers & playhead.
 */
export function drawAngleGraph(canvas, summary, currentIdx = 0) {
  if (!canvas || !summary || !summary.series || summary.series.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 500;
  const h = 130;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, w, h);

  const padL = 34;
  const padR = 12;
  const padT = 18;
  const padB = 20;
  const gw = w - padL - padR;
  const gh = h - padT - padB;
  const n = summary.series.length;

  const toX = (i) => padL + (i / Math.max(1, n - 1)) * gw;
  const toY = (deg) => padT + gh - (Math.max(0, Math.min(130, deg)) / 130) * gh;

  // Optimal Dynamic BDC Knee band (30-40 deg)
  ctx.fillStyle = 'rgba(34,197,94,0.16)';
  ctx.fillRect(padL, toY(40), gw, toY(30) - toY(40));

  // Grid lines
  ctx.strokeStyle = 'rgba(148,163,184,0.2)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = '#94a3b8';
  for (const deg of [30, 60, 90, 120]) {
    const y = toY(deg);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`${deg}°`, 4, y + 3);
  }

  // Plot Knee Flexion (cyan) & Hip Angle (amber)
  const plotLine = (key, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    summary.series.forEach((pt, idx) => {
      const x = toX(idx);
      const y = toY(pt[key]);
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  };
  plotLine('kneeFlex', '#38bdf8');
  plotLine('hip', '#f59e0b');

  // BDC & TDC vertical markers
  const drawMarker = (idx, label, color) => {
    const x = toX(idx);
    ctx.strokeStyle = color;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, h - padB);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    ctx.fillText(label, Math.min(w - 28, Math.max(padL, x - 10)), padT - 5);
  };
  drawMarker(summary.bdcIndex, 'BDC', '#22c55e');
  drawMarker(summary.tdcIndex, 'TDC', '#f59e0b');

  // Current playhead
  const px = toX(currentIdx);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, padT);
  ctx.lineTo(px, h - padB);
  ctx.stroke();

  // Legend
  ctx.fillStyle = '#38bdf8';
  ctx.fillText('— Knee Flex', padL, h - 5);
  ctx.fillStyle = '#f59e0b';
  ctx.fillText('— Hip Angle', padL + 84, h - 5);
}
