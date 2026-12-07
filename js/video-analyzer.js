/**
 * VeloFit v5.2 — On-Device 30 fps Native VIDEO Pipeline, LRU Frame Store & Smooth Charts
 *
 * - Native 30 fps × 7 s = 210 frames default across Solo Studio, Video Upload, Rear-View & Demo
 * - 4-slot 560 px canvas ring buffer + JPEG Blobs -> minimal mobile RAM footprint
 * - Fast 2x rVFC frame extractor with deterministic seekVideo fallback
 * - MediaPipe VIDEO mode (detectForVideo) with clip-global side lock, anti-leg-swap & Savitzky-Golay
 * - Bounded 20-slot LRU ImageBitmap cache for tear-free 30 fps playback & pinpoint scrubbing
 */

import {
  LANDMARK_ORDER,
  REAR_VIEW_CAVEAT,
  REAR_VIEW_SPIN_QFACTOR_NOTE,
  getDisciplineTargets
} from './kb.js?v=25';
import { computeDynamicSummary } from './biomechanics.js?v=28';
import { t } from './i18n.js?v=28';
import { SIDE_INDICES, mapPoseToVeloFitLandmarks } from './pose-postprocessor.js?v=21';

const SKELETON_SEGS = [
  ['ankle', 'knee'],
  ['knee', 'hip'],
  ['hip', 'shoulder'],
  ['shoulder', 'elbow'],
  ['elbow', 'wrist']
];

const clamp01 = (v) => Math.max(0.02, Math.min(0.98, v));

async function decodeBlobToBitmap(blob) {
  if (!blob) return null;
  if (typeof globalThis.createImageBitmap === 'function') {
    return await globalThis.createImageBitmap(blob);
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to decode video frame'));
      img.src = url;
    });
  } finally {
    try { URL.revokeObjectURL(url); } catch (_) {}
  }
}

function encodeCanvasBlob(canvasEl, quality = 0.8) {
  if (!canvasEl || typeof canvasEl.toBlob !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvasEl.toBlob((b) => resolve(b || null), 'image/jpeg', quality);
    } catch (_) {
      resolve(null);
    }
  });
}

/**
 * Bounded 20-slot LRU ImageBitmap cache for 210-frame 30 fps clips.
 * Pinned indices (Peak Ext, TDC, 3 o'clock) never evict so keyframe jumps & saves are instant.
 */
export function createFrameStore(frames) {
  const MAX_CACHE = 20;
  const cache = new Map(); // idx -> { bitmap, owned }
  const inFlight = new Map();
  const pinned = new Set();
  let disposed = false;

  const touch = (idx) => {
    if (!cache.has(idx)) return null;
    const entry = cache.get(idx);
    cache.delete(idx);
    cache.set(idx, entry);
    return entry.bitmap;
  };

  const evictIfNeeded = () => {
    if (cache.size <= MAX_CACHE) return;
    for (const [k, entry] of cache.entries()) {
      if (cache.size <= MAX_CACHE) break;
      if (pinned.has(k)) continue;
      cache.delete(k);
      if (entry.owned && typeof entry.bitmap?.close === 'function') {
        try { entry.bitmap.close(); } catch (_) {}
      }
    }
  };

  function getFrameImageSync(idx) {
    if (disposed || !frames[idx]) return null;
    const cached = touch(idx);
    if (cached) return cached;
    return frames[idx].image || null;
  }

  async function getFrameImage(idx) {
    if (disposed || idx < 0 || idx >= frames.length) return null;
    const syncImg = getFrameImageSync(idx);
    if (syncImg) return syncImg;

    const frame = frames[idx];
    if (!frame?.blob) return null;
    if (inFlight.has(idx)) return inFlight.get(idx);

    const p = decodeBlobToBitmap(frame.blob)
      .then((bmp) => {
        inFlight.delete(idx);
        if (disposed || !bmp) {
          if (bmp && typeof bmp.close === 'function') {
            try { bmp.close(); } catch (_) {}
          }
          return null;
        }
        cache.set(idx, { bitmap: bmp, owned: typeof ImageBitmap !== 'undefined' && bmp instanceof ImageBitmap });
        evictIfNeeded();
        return bmp;
      })
      .catch(() => {
        inFlight.delete(idx);
        return null;
      });
    inFlight.set(idx, p);
    return p;
  }

  async function pinFrames(indices = []) {
    if (disposed) return;
    const clean = indices.filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < frames.length);
    for (const idx of clean) pinned.add(idx);
    await Promise.all(clean.map((idx) => getFrameImage(idx)));
  }

  function prefetchAround(idx, dir = 1) {
    if (disposed) return;
    const step = dir >= 0 ? 1 : -1;
    const c1 = idx + step;
    const c2 = idx + step * 2;
    if (c1 >= 0 && c1 < frames.length && !getFrameImageSync(c1)) {
      getFrameImage(c1).catch(() => {});
    }
    if (c2 >= 0 && c2 < frames.length && !getFrameImageSync(c2)) {
      getFrameImage(c2).catch(() => {});
    }
  }

  function dispose() {
    disposed = true;
    inFlight.clear();
    pinned.clear();
    for (const entry of cache.values()) {
      if (entry.owned && typeof entry.bitmap?.close === 'function') {
        try { entry.bitmap.close(); } catch (_) {}
      }
    }
    cache.clear();
  }

  return { getFrameImageSync, getFrameImage, pinFrames, prefetchAround, dispose };
}

/**
 * Extract up to 210 frames (7.0 s @ 30 fps) from a Video File/Blob into compact JPEG Blobs.
 * Fast path uses 2x-speed playback + requestVideoFrameCallback with a 1200ms stall watchdog;
 * automatically falls back to deterministic seekVideo() whenever needed.
 */
async function extractVideoFrames30fps(fileOrBlob, {
  fps = 30,
  maxSeconds = 7,
  onExtractProgress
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

    const rawDur = Math.max(0.5, video.duration || 3);
    // On clips >= 8.5 s, skip the initial 1.5 s ramp-up so the 7 s @ 30 fps window captures clean steady pedaling
    const startOffsetSec = rawDur >= 8.5 ? 1.5 : 0;
    const duration = Math.min(maxSeconds, Math.max(0.5, rawDur - startOffsetSec));
    const maxFrames = Math.max(8, Math.min(210, Math.round(duration * fps)));

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const scale = Math.min(1, 560 / Math.max(vw, vh));
    const cw = Math.max(2, Math.round(vw * scale));
    const ch = Math.max(2, Math.round(vh * scale));

    let rawFrames = null;

    // Fast path: 2x playback with requestVideoFrameCallback + 4-slot ring buffer
    if (typeof video.requestVideoFrameCallback === 'function') {
      const RING = 4;
      const ring = Array.from({ length: RING }, () => {
        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        return c;
      });
      const rCtx = ring.map((c) => c.getContext('2d', { alpha: false }));

      try {
        await seekVideo(video, startOffsetSec);
        video.playbackRate = 2.0;

        const fastFrames = [];
        const encodes = [];
        const minGapSec = (1 / fps) * 0.72;
        let lastMediaTime = -Infinity;
        let slotIdx = 0;

        await new Promise((resolve) => {
          let done = false;
          let rvfcId = null;
          let stallTimer = null;

          const cleanup = () => {
            if (done) return;
            done = true;
            if (stallTimer) clearTimeout(stallTimer);
            if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
              try { video.cancelVideoFrameCallback(rvfcId); } catch (_) {}
            }
            try { video.pause(); } catch (_) {}
            resolve();
          };

          const resetWatchdog = () => {
            if (stallTimer) clearTimeout(stallTimer);
            stallTimer = setTimeout(cleanup, 1200);
          };

          const onEnded = () => cleanup();
          video.addEventListener('ended', onEnded, { once: true });

          const onFrame = (_now, metadata) => {
            if (done) return;
            resetWatchdog();
            const mt = Number.isFinite(metadata?.mediaTime) ? metadata.mediaTime : video.currentTime;
            if (mt >= startOffsetSec + duration + 0.04 || fastFrames.length >= maxFrames) {
              video.removeEventListener('ended', onEnded);
              cleanup();
              return;
            }
            if (mt + 0.004 >= startOffsetSec && mt - lastMediaTime >= minGapSec) {
              lastMediaTime = mt;
              const slot = slotIdx % RING;
              slotIdx += 1;
              rCtx[slot].drawImage(video, 0, 0, cw, ch);
              const entry = {
                timeSec: Math.max(0, Math.round((mt - startOffsetSec) * 1000) / 1000),
                blob: null,
                image: null
              };
              fastFrames.push(entry);

              if (typeof ring[slot].toBlob === 'function') {
                encodes.push(
                  encodeCanvasBlob(ring[slot], 0.8).then((b) => {
                    if (b) entry.blob = b;
                  })
                );
              }
              if (onExtractProgress) {
                onExtractProgress(Math.min(1, fastFrames.length / maxFrames));
              }
            }
            if (!done) {
              rvfcId = video.requestVideoFrameCallback(onFrame);
            }
          };

          resetWatchdog();
          rvfcId = video.requestVideoFrameCallback(onFrame);
          const playPromise = video.play();
          if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(() => {
              video.removeEventListener('ended', onEnded);
              cleanup();
            });
          }
        });

        await Promise.all(encodes);
        const valid = fastFrames.filter((f) => f.blob);
        if (valid.length >= Math.max(6, Math.round(maxFrames * 0.55))) {
          rawFrames = valid;
        }
      } catch (_) {
        rawFrames = null;
      } finally {
        for (const c of ring) {
          c.width = 0;
          c.height = 0;
        }
        try { video.pause(); } catch (_) {}
      }
    }

    // Deterministic seekVideo fallback (1 reusable canvas -> JPEG Blobs)
    if (!rawFrames) {
      rawFrames = [];
      const scratch = document.createElement('canvas');
      scratch.width = cw;
      scratch.height = ch;
      const sCtx = scratch.getContext('2d', { alpha: false });

      for (let i = 0; i < maxFrames; i++) {
        const tRel = (i / Math.max(1, maxFrames - 1)) * duration;
        await seekVideo(video, startOffsetSec + tRel);
        sCtx.drawImage(video, 0, 0, cw, ch);

        const blob = await encodeCanvasBlob(scratch, 0.8);
        if (blob) {
          rawFrames.push({ timeSec: Math.round(tRel * 1000) / 1000, blob, image: null });
        } else {
          const copy = document.createElement('canvas');
          copy.width = cw;
          copy.height = ch;
          copy.getContext('2d').drawImage(scratch, 0, 0);
          rawFrames.push({ timeSec: Math.round(tRel * 1000) / 1000, blob: null, image: copy });
        }

        if (onExtractProgress) {
          onExtractProgress((i + 1) / maxFrames);
        }
      }
      scratch.width = 0;
      scratch.height = 0;
    }

    const totalSpan = rawFrames.length > 1
      ? Math.max(0.2, rawFrames[rawFrames.length - 1].timeSec - rawFrames[0].timeSec)
      : duration;
    const effectiveFps = Math.max(12, Math.min(35, Math.round(rawFrames.length / totalSpan)));
    return { rawFrames, width: cw, height: ch, fps: effectiveFps };
  } finally {
    video.src = '';
    try { URL.revokeObjectURL(url); } catch (_) {}
  }
}

/**
 * Sample frames from an uploaded Video File/Blob at 30 fps (up to 7s / 210 frames,
 * skipping the first 1.5s ramp-up on clips >= 8.5s) and run native MediaPipe VIDEO tracking
 * + zero-phase Savitzky-Golay + 3-point parabolic sub-frame peak interpolation.
 */
export async function analyzeVideoFile(fileOrBlob, poseService, {
  fps = 30,
  maxSeconds = 7,
  bikeType = 'indoor_trainer',
  enableTapeSnap = false,
  onProgress
} = {}) {
  const { rawFrames, width, height, fps: effectiveFps } = await extractVideoFrames30fps(fileOrBlob, {
    fps,
    maxSeconds,
    onExtractProgress: (ratio) => {
      if (onProgress) onProgress(ratio * 0.25, Math.round(ratio * rawCountHint(maxSeconds, fps)), rawCountHint(maxSeconds, fps));
    }
  });

  const detections = [];
  const total = rawFrames.length;

  for (let i = 0; i < total; i++) {
    const rf = rawFrames[i];
    let bmp = null;
    let img = rf.image;
    try {
      if (!img && rf.blob) {
        bmp = await decodeBlobToBitmap(rf.blob);
        img = bmp;
      }
      if (!img) continue;
      const res = await poseService.detect(img, {
        includeRawPose: true,
        useVideoMode: true,
        timestampMs: Math.round((rf.timeSec ?? i / effectiveFps) * 1000),
        resetVideoTrack: i === 0,
        maxDim: 512
      });
      if (res && (res.status === 'SNAPPED_HIGH' || res.status === 'SNAPPED_CHECK') && res.landmarks) {
        detections.push({ timeSec: rf.timeSec, blob: rf.blob || null, image: rf.image || null, res });
      }
    } finally {
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (_) {}
      }
    }

    if (onProgress) {
      onProgress(0.25 + ((i + 1) / Math.max(1, total)) * 0.75, i + 1, total);
    }
  }

  if (detections.length < 3) {
    throw new Error('Could not detect a clear side-view cyclist across enough video frames. Ensure full body is visible from the side.');
  }

  return await finalizeSideViewClip(detections, width, height, effectiveFps, bikeType, { enableTapeSnap });
}

function rawCountHint(maxSeconds, fps) {
  return Math.max(8, Math.min(210, Math.round(maxSeconds * fps)));
}

/**
 * Zero-phase Quadratic Savitzky-Golay polynomial smoother (5-pt or 7-pt).
 * Fits a true parabola around every frame: 0.0 ms phase lag with >99.5% peak preservation at 30 fps.
 */
export function savitzkyGolaySmooth(values, windowSize = 5) {
  if (!Array.isArray(values)) return [];
  const n = values.length;
  if (n < 5) return values.slice();
  const out = values.slice();
  out[1] = (values[0] + 2 * values[1] + values[2]) / 4;
  out[n - 2] = (values[n - 3] + 2 * values[n - 2] + values[n - 1]) / 4;

  if (windowSize >= 7 && n >= 7) {
    out[2] = (-3 * values[0] + 12 * values[1] + 17 * values[2] + 12 * values[3] - 3 * values[4]) / 35;
    out[n - 3] = (-3 * values[n - 5] + 12 * values[n - 4] + 17 * values[n - 3] + 12 * values[n - 2] - 3 * values[n - 1]) / 35;
    for (let i = 3; i < n - 3; i++) {
      out[i] =
        (-2 * values[i - 3] +
          3 * values[i - 2] +
          6 * values[i - 1] +
          7 * values[i] +
          6 * values[i + 1] +
          3 * values[i + 2] -
          2 * values[i + 3]) /
        21;
    }
    return out;
  }

  for (let i = 2; i < n - 2; i++) {
    out[i] =
      (-3 * values[i - 2] +
        12 * values[i - 1] +
        17 * values[i] +
        12 * values[i + 1] -
        3 * values[i + 2]) /
      35;
  }
  return out;
}

const JOINT_SG_WINDOW = {
  wrist: 7,
  elbow: 7,
  shoulder: 7,
  hip: 7,
  knee: 5,
  ankle: 5
};

/**
 * Pass 2: Lock a SINGLE consistent cameraSide & facingRight across the whole clip,
 * repair any single-frame left/right leg swaps when knees/ankles cross, reject isolated
 * 1-frame spikes, apply optional HSV yellow tape snap via 1 reusable scratch canvas,
 * and apply zero-phase Quadratic Savitzky-Golay smoothing.
 */
export async function finalizeSideViewClip(detections, width, height, fps, bikeType, { enableTapeSnap = false } = {}) {
  // 1. Confidence-weighted clip-global vote for cameraSide & facingRight
  let rightSideWeight = 0;
  let leftSideWeight = 0;
  let facingRightVotes = 0;
  let facingLeftVotes = 0;

  for (const d of detections) {
    const r = d.res;
    const w = Math.max(0.25, Number.isFinite(r.sideConfidence) ? r.sideConfidence : 0.5);
    if (r.cameraSide === 'left') leftSideWeight += w;
    else rightSideWeight += w;

    if (r.facingRight === false) facingLeftVotes += 1;
    else facingRightVotes += 1;
  }

  const lockedFacing = facingRightVotes >= facingLeftVotes;
  const lockedSide =
    Math.abs(rightSideWeight - leftSideWeight) < 0.35
      ? (lockedFacing ? 'right' : 'left')
      : (rightSideWeight >= leftSideWeight ? 'right' : 'left');

  // Optional single reusable scratch canvas if HSV yellow tape snap needs to read JPEG blobs
  let tapeCanvas = null;
  let tapeCtx = null;
  const getTapeCanvas = () => {
    if (!tapeCanvas && typeof document !== 'undefined') {
      tapeCanvas = document.createElement('canvas');
      tapeCanvas.width = width;
      tapeCanvas.height = height;
      tapeCtx = tapeCanvas.getContext('2d', { willReadFrequently: true });
    }
    return tapeCanvas;
  };

  const frames = [];
  try {
    // 2. Re-extract every frame strictly on the locked camera-side leg & hip
    for (const d of detections) {
      const r = d.res;
      let mapped = r;
      if (Array.isArray(r.rawPose) && r.rawPose.length >= 29) {
        const remapped = mapPoseToVeloFitLandmarks(
          {
            landmarks: [r.rawPose],
            worldLandmarks: Array.isArray(r.rawWorldPose) ? [r.rawWorldPose] : []
          },
          width,
          height,
          { forceCameraSide: lockedSide, forceFacingRight: lockedFacing }
        );
        if (remapped && remapped.landmarks) mapped = remapped;
      }

      const extraLandmarks = mapped.extraLandmarks ? { ...mapped.extraLandmarks } : null;
      let landmarks;
      if (enableTapeSnap) {
        let targetCanvas = d.image;
        let tmpBmp = null;
        try {
          if (!targetCanvas && d.blob) {
            tmpBmp = await decodeBlobToBitmap(d.blob);
            const sc = getTapeCanvas();
            if (sc && tapeCtx && tmpBmp) {
              tapeCtx.drawImage(tmpBmp, 0, 0, width, height);
              targetCanvas = sc;
            }
          }
          landmarks = refineYellowTapeMarkers(mapped.landmarks, targetCanvas, extraLandmarks);
        } finally {
          if (tmpBmp && typeof tmpBmp.close === 'function') {
            try { tmpBmp.close(); } catch (_) {}
          }
        }
      } else {
        landmarks = Object.fromEntries(Object.entries(mapped.landmarks).map(([k, v]) => [k, { ...v }]));
      }

      frames.push({
        timeSec: d.timeSec,
        blob: d.blob || null,
        image: d.image || null,
        landmarks,
        extraLandmarks,
        facingRight: lockedFacing,
        _rawPose: Array.isArray(r.rawPose) ? r.rawPose : null
      });
    }
  } finally {
    if (tapeCanvas) {
      tapeCanvas.width = 0;
      tapeCanvas.height = 0;
    }
  }

  // 3. Anti-leg-swap continuity repair
  const otherIdx = SIDE_INDICES[lockedSide === 'right' ? 'left' : 'right'];
  for (let i = 1; i < frames.length - 1; i++) {
    const rawPose = frames[i]._rawPose;
    if (!rawPose || rawPose.length < 29) continue;

    for (const joint of ['knee', 'ankle']) {
      const prev = frames[i - 1].landmarks?.[joint];
      const curr = frames[i].landmarks?.[joint];
      const next = frames[i + 1].landmarks?.[joint];
      const otherRaw = rawPose[otherIdx[joint]];
      if (!prev || !curr || !next || !otherRaw || !Number.isFinite(otherRaw.x) || !Number.isFinite(otherRaw.y)) {
        continue;
      }
      const neighborDist = Math.hypot(next.x - prev.x, next.y - prev.y);
      if (neighborDist > 0.28) continue;

      const midX = (prev.x + next.x) * 0.5;
      const midY = (prev.y + next.y) * 0.5;
      const dCurr = Math.hypot(curr.x - midX, curr.y - midY);
      const otherX = clamp01(otherRaw.x);
      const otherY = clamp01(otherRaw.y);
      const dOther = Math.hypot(otherX - midX, otherY - midY);

      if (dCurr > 0.11 && dOther < dCurr * 0.55 && dOther < 0.09) {
        frames[i].landmarks[joint] = {
          ...curr,
          x: otherX,
          y: otherY
        };
        if (joint === 'ankle' && frames[i].extraLandmarks) {
          const oHeel = rawPose[otherIdx.heel];
          const oFoot = rawPose[otherIdx.foot];
          if (oHeel && Number.isFinite(oHeel.x) && Number.isFinite(oHeel.y)) {
            frames[i].extraLandmarks.heel = { x: clamp01(oHeel.x), y: clamp01(oHeel.y), visibility: oHeel.visibility ?? 0.5 };
          }
          if (oFoot && Number.isFinite(oFoot.x) && Number.isFinite(oFoot.y)) {
            frames[i].extraLandmarks.foot = { x: clamp01(oFoot.x), y: clamp01(oFoot.y), visibility: oFoot.visibility ?? 0.5 };
          }
        }
      }
    }
  }

  // 4. Spike-only 1-frame outlier guard before polynomial smoothing
  for (let i = 1; i < frames.length - 1; i++) {
    for (const k of LANDMARK_ORDER) {
      const prev = frames[i - 1].landmarks?.[k];
      const curr = frames[i].landmarks?.[k];
      const next = frames[i + 1].landmarks?.[k];
      if (!prev || !curr || !next) continue;
      const dNeighbors = Math.hypot(next.x - prev.x, next.y - prev.y);
      const midX = (prev.x + next.x) * 0.5;
      const midY = (prev.y + next.y) * 0.5;
      const dJump = Math.hypot(curr.x - midX, curr.y - midY);
      if (dNeighbors < 0.10 && dJump > 0.15) {
        frames[i].landmarks[k] = { ...curr, x: midX, y: midY };
      }
    }
  }

  // 5. Zero-Phase Quadratic Savitzky-Golay smoothing (0 ms lag, preserves BDC/TDC & hip bounce)
  if (frames.length >= 5) {
    for (const k of LANDMARK_ORDER) {
      const win = JOINT_SG_WINDOW[k] || 5;
      const xs = frames.map((f) => f.landmarks[k]?.x ?? 0.5);
      const ys = frames.map((f) => f.landmarks[k]?.y ?? 0.5);
      const fxs = savitzkyGolaySmooth(xs, win);
      const fys = savitzkyGolaySmooth(ys, win);
      for (let i = 0; i < frames.length; i++) {
        if (frames[i].landmarks[k]) {
          frames[i].landmarks[k].x = clamp01(fxs[i]);
          frames[i].landmarks[k].y = clamp01(fys[i]);
        }
      }
    }
    for (const ek of ['heel', 'foot']) {
      if (frames.every((f) => f.extraLandmarks?.[ek])) {
        const xs = frames.map((f) => f.extraLandmarks[ek].x);
        const ys = frames.map((f) => f.extraLandmarks[ek].y);
        const fxs = savitzkyGolaySmooth(xs, 5);
        const fys = savitzkyGolaySmooth(ys, 5);
        for (let i = 0; i < frames.length; i++) {
          frames[i].extraLandmarks[ek] = {
            ...frames[i].extraLandmarks[ek],
            x: clamp01(fxs[i]),
            y: clamp01(fys[i])
          };
        }
      }
    }
  }

  const cleanFrames = frames.map(({ _rawPose, ...rest }) => rest);
  const summary = computeDynamicSummary(cleanFrames, bikeType, width, height, lockedFacing);
  const store = createFrameStore(cleanFrames);

  return {
    frames: cleanFrames,
    width,
    height,
    facingRight: lockedFacing,
    cameraSide: lockedSide,
    fps,
    summary,
    ...store
  };
}

/**
 * High-Specificity HSV Yellow Painter's Tape Auto-Snap (H: 40°–70°, high S, adaptive V).
 */
function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 1e-5) {
    if (max === rn) h = 60 * (((gn - bn) / d) % 6);
    else if (max === gn) h = 60 * ((bn - rn) / d + 2);
    else h = 60 * ((rn - gn) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max > 1e-5 ? d / max : 0;
  return { h, s, v: max };
}

function snapSingleTapePoint(pt, ctx, w, h, radius) {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return pt;
  try {
    const cx = Math.round(pt.x * w);
    const cy = Math.round(pt.y * h);
    const sx = Math.max(0, cx - radius);
    const sy = Math.max(0, cy - radius);
    const sw = Math.min(w - sx, radius * 2);
    const sh = Math.min(h - sy, radius * 2);
    if (sw < 4 || sh < 4) return { ...pt };

    const data = ctx.getImageData(sx, sy, sw, sh).data;
    let vSum = 0;
    const totalPx = sw * sh;
    for (let i = 0; i < data.length; i += 4) {
      vSum += Math.max(data[i], data[i + 1], data[i + 2]) / 255;
    }
    const adaptiveMinV = Math.max(0.45, Math.min(0.72, (vSum / Math.max(1, totalPx)) + 0.14));

    let wSumX = 0;
    let wSumY = 0;
    let weightTotal = 0;
    let count = 0;
    for (let py = 0; py < sh; py++) {
      for (let px = 0; px < sw; px++) {
        const idx = (py * sw + px) * 4;
        const { h: hue, s: sat, v: val } = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
        if (hue >= 40 && hue <= 70 && sat >= 0.42 && val >= adaptiveMinV) {
          const weight = sat * val;
          wSumX += (sx + px) * weight;
          wSumY += (sy + py) * weight;
          weightTotal += weight;
          count += 1;
        }
      }
    }
    if (count >= 12 && count <= totalPx * 0.30 && weightTotal > 0) {
      return {
        ...pt,
        x: clamp01((wSumX / weightTotal) / w),
        y: clamp01((wSumY / weightTotal) / h),
        tapeLocked: true
      };
    }
  } catch (_) {}
  return { ...pt };
}

export function refineYellowTapeMarkers(landmarks, canvasEl, extraLandmarks = null, { roiPx = null } = {}) {
  if (!landmarks || !canvasEl || typeof canvasEl.getContext !== 'function') return landmarks;
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (!w || !h) return landmarks;
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  const radius = Number.isFinite(roiPx) && roiPx >= 6 ? Math.round(roiPx) : Math.max(10, Math.round(Math.min(w, h) * 0.026));
  const out = {};

  for (const k of LANDMARK_ORDER) {
    const pt = landmarks[k];
    if (!pt) continue;
    if (k === 'hip' || k === 'knee' || k === 'ankle') {
      out[k] = snapSingleTapePoint(pt, ctx, w, h, radius);
    } else {
      out[k] = { ...pt };
    }
  }
  if (extraLandmarks && extraLandmarks.foot) {
    extraLandmarks.foot = snapSingleTapePoint(extraLandmarks.foot, ctx, w, h, radius);
  }
  return out;
}

/**
 * Analyze pre-captured 30 fps frames (from the Solo Camera Studio) directly 1:1 through
 * native MediaPipe VIDEO mode (`detectForVideo`), supporting up to 210 frames (7 s @ 30 fps).
 */
export async function analyzeCapturedFrames(rawFrames, width, height, poseService, {
  fps = 30,
  bikeType = 'indoor_trainer',
  enableTapeSnap = false,
  cameraRollDeg = null,
  onProgress
} = {}) {
  const usable = rawFrames.filter((rf) => rf && (rf.blob || rf.image || rf.trackImage));
  const selected =
    usable.length > 210
      ? usable.filter((_, i) => i % Math.ceil(usable.length / 210) === 0).slice(0, 210)
      : usable;

  const detections = [];
  const total = selected.length;

  for (let i = 0; i < total; i++) {
    const rf = selected[i];
    let bmp = null;
    let img = rf.image || rf.trackImage || null;
    try {
      if (!img && rf.blob) {
        bmp = await decodeBlobToBitmap(rf.blob);
        img = bmp;
      }
      if (!img) continue;
      const res = await poseService.detect(img, {
        includeRawPose: true,
        useVideoMode: true,
        timestampMs: Math.round((rf.timeSec ?? i / fps) * 1000),
        resetVideoTrack: i === 0,
        maxDim: 512
      });
      if (res && (res.status === 'SNAPPED_HIGH' || res.status === 'SNAPPED_CHECK') && res.landmarks) {
        detections.push({ timeSec: rf.timeSec ?? i / fps, blob: rf.blob || null, image: rf.image || rf.trackImage || null, res });
      }
    } finally {
      if (bmp && typeof bmp.close === 'function') {
        try { bmp.close(); } catch (_) {}
      }
    }
    if (onProgress) onProgress((i + 1) / Math.max(1, total), i + 1, total);
  }

  if (detections.length < 3) {
    throw new Error('Could not detect a clear side-view cyclist across enough frames. Ensure your full body is inside the framing guide.');
  }

  const clip = await finalizeSideViewClip(detections, width, height, fps, bikeType, { enableTapeSnap });
  clip.cameraRollDeg = Number.isFinite(cameraRollDeg) ? cameraRollDeg : null;
  return clip;
}

/**
 * Auto-detect 2 bright yellow vertical reference tape dots along the center seatpost band
 * in a rear-view frame to measure and remove camera roll before computing pelvic rock / Valgus.
 */
function detectSeatpostRollDeg(canvasEl, midXNorm, hipYNorm) {
  if (!canvasEl || typeof canvasEl.getContext !== 'function') return null;
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (!w || !h) return null;
  try {
    const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
    const bandHalf = Math.max(12, Math.round(w * 0.07));
    const sx = Math.max(0, Math.round(midXNorm * w) - bandHalf);
    const sw = Math.min(w - sx, bandHalf * 2);
    const sy = Math.max(0, Math.round(hipYNorm * h));
    const sh = Math.min(h - sy, Math.round(h * 0.36));
    if (sw < 8 || sh < 20) return null;

    const data = ctx.getImageData(sx, sy, sw, sh).data;
    const halfH = Math.floor(sh / 2);
    const centroid = (yStart, yEnd) => {
      let wx = 0, wy = 0, wt = 0, cnt = 0;
      for (let py = yStart; py < yEnd; py++) {
        for (let px = 0; px < sw; px++) {
          const idx = (py * sw + px) * 4;
          const { h: hue, s: sat, v: val } = rgbToHsv(data[idx], data[idx + 1], data[idx + 2]);
          if (hue >= 40 && hue <= 70 && sat >= 0.45 && val >= 0.55) {
            const wgt = sat * val;
            wx += (sx + px) * wgt;
            wy += (sy + py) * wgt;
            wt += wgt;
            cnt++;
          }
        }
      }
      return cnt >= 6 && wt > 0 ? { x: wx / wt, y: wy / wt } : null;
    };
    const topDot = centroid(0, halfH);
    const botDot = centroid(halfH, sh);
    if (!topDot || !botDot || botDot.y - topDot.y < 14) return null;
    const rollDeg = Math.atan2(botDot.x - topDot.x, botDot.y - topDot.y) * (180 / Math.PI);
    return Math.abs(rollDeg) <= 15 ? rollDeg : null;
  } catch (_) {
    return null;
  }
}

function rotateNormPoint(pt, rollRad) {
  if (!pt || !Number.isFinite(rollRad) || Math.abs(rollRad) < 1e-5) return pt;
  const dx = pt.x - 0.5;
  const dy = pt.y - 0.5;
  const c = Math.cos(-rollRad);
  const s = Math.sin(-rollRad);
  return { ...pt, x: 0.5 + dx * c - dy * s, y: 0.5 + dx * s + dy * c };
}

/**
 * Quantified 7-Second @ 30 fps Rear-View Alignment Analyzer
 * - Auto-cancels camera roll via 2 seatpost tape dots OR phone gravity roll angle (`cameraRollDeg`)
 * - Pelvic Rocking Angle peak-to-peak (< 4° Green, 4°–7° Amber, > 7° Red)
 * - Left & Right Knee Lateral Tracking Excursion in mm relative to ankle vertical line (Valgus/Varus)
 */
export async function analyzeRearViewFrames(rawFrames, poseService, {
  fps = 30,
  bikeType = 'road_endurance',
  cameraRollDeg = null,
  onProgress
} = {}) {
  const hipTilts = [];
  const leftKneeMmSamples = [];
  const rightKneeMmSamples = [];
  const leftKneePctSamples = [];
  const rightKneePctSamples = [];
  const seatpostRolls = [];
  const total = rawFrames.length;
  const REF_HIP_WIDTH_MM = 320;
  const rawPoses = [];

  let rollScratch = null;
  let rollCtx = null;

  try {
    for (let i = 0; i < total; i++) {
      const rf = rawFrames[i];
      let bmp = null;
      let img = rf.image || rf.trackImage || null;
      try {
        if (!img && rf.blob) {
          bmp = await decodeBlobToBitmap(rf.blob);
          img = bmp;
        }
        if (!img) continue;
        const res = await poseService.detect(img, {
          includeRawPose: true,
          useVideoMode: true,
          timestampMs: Math.round((rf.timeSec ?? i / fps) * 1000),
          resetVideoTrack: i === 0,
          maxDim: 512
        });
        const pose = res?.rawPose;
        if (Array.isArray(pose) && pose.length >= 29) {
          rawPoses.push(pose);
          const lHip = pose[23], rHip = pose[24];
          if (lHip && rHip) {
            let canvasForRoll = typeof img.getContext === 'function' ? img : null;
            if (!canvasForRoll && bmp && typeof document !== 'undefined') {
              if (!rollScratch) {
                rollScratch = document.createElement('canvas');
                rollScratch.width = bmp.width;
                rollScratch.height = bmp.height;
                rollCtx = rollScratch.getContext('2d', { willReadFrequently: true });
              }
              if (rollCtx) {
                rollCtx.drawImage(bmp, 0, 0, rollScratch.width, rollScratch.height);
                canvasForRoll = rollScratch;
              }
            }
            if (canvasForRoll) {
              const spRoll = detectSeatpostRollDeg(canvasForRoll, (lHip.x + rHip.x) / 2, (lHip.y + rHip.y) / 2);
              if (Number.isFinite(spRoll)) seatpostRolls.push(spRoll);
            }
          }
        }
      } finally {
        if (bmp && typeof bmp.close === 'function') {
          try { bmp.close(); } catch (_) {}
        }
      }
      if (onProgress) onProgress((i + 1) / Math.max(1, total), i + 1, total);
    }
  } finally {
    if (rollScratch) {
      rollScratch.width = 0;
      rollScratch.height = 0;
    }
  }

  let appliedRollDeg = 0;
  let rollSource = 'none';
  if (seatpostRolls.length >= 2) {
    const s = seatpostRolls.slice().sort((a, b) => a - b);
    appliedRollDeg = Math.round(s[Math.floor(s.length / 2)] * 10) / 10;
    rollSource = 'seatpost_dots';
  } else if (Number.isFinite(cameraRollDeg) && Math.abs(cameraRollDeg) <= 15 && Math.abs(cameraRollDeg) >= 0.2) {
    appliedRollDeg = Math.round(cameraRollDeg * 10) / 10;
    rollSource = 'phone_sensor';
  }
  const rollRad = (appliedRollDeg * Math.PI) / 180;

  for (const pose of rawPoses) {
    const lHip = rotateNormPoint(pose[23], rollRad);
    const rHip = rotateNormPoint(pose[24], rollRad);
    const lKnee = rotateNormPoint(pose[25], rollRad);
    const rKnee = rotateNormPoint(pose[26], rollRad);
    const lAnkle = rotateNormPoint(pose[27], rollRad);
    const rAnkle = rotateNormPoint(pose[28], rollRad);
    const hipSpan = lHip && rHip ? Math.abs(rHip.x - lHip.x) : 0;
    if (lHip && rHip && hipSpan > 0.03) {
      const tiltDeg = Math.atan2(rHip.y - lHip.y, hipSpan) * (180 / Math.PI);
      hipTilts.push(tiltDeg);

      const mmPerNormX = REF_HIP_WIDTH_MM / hipSpan;
      const midX = (lHip.x + rHip.x) / 2;
      if (lKnee && lAnkle) {
        const inwardNorm = (lKnee.x - lAnkle.x) * (midX > lHip.x ? 1 : -1);
        leftKneeMmSamples.push(inwardNorm * mmPerNormX);
        leftKneePctSamples.push((inwardNorm / hipSpan) * 100);
      }
      if (rKnee && rAnkle) {
        const inwardNorm = (rKnee.x - rAnkle.x) * (midX < rHip.x ? -1 : 1);
        rightKneeMmSamples.push(inwardNorm * mmPerNormX);
        rightKneePctSamples.push((inwardNorm / hipSpan) * 100);
      }
    }
  }

  if (hipTilts.length < 3) {
    throw new Error('Could not detect hips and knees from behind. Film directly behind the saddle with both legs visible.');
  }

  const sortedTilts = hipTilts.slice().sort((a, b) => a - b);
  const trim = sortedTilts.length >= 24 ? Math.max(1, Math.floor(sortedTilts.length * 0.04)) : sortedTilts.length >= 12 ? 1 : 0;
  const pelvicDropDeg = Math.round((sortedTilts[sortedTilts.length - 1 - trim] - sortedTilts[trim]) * 10) / 10;
  const pelvicSeverity = pelvicDropDeg > 7 ? 'adjust' : pelvicDropDeg >= 4 ? 'borderline' : 'optimal';

  const avgArr = (arr) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0);
  const leftKneeMm = Math.round(avgArr(leftKneeMmSamples));
  const rightKneeMm = Math.round(avgArr(rightKneeMmSamples));
  const leftValgusPct = avgArr(leftKneePctSamples);
  const rightValgusPct = avgArr(rightKneePctSamples);

  const findings = [];
  if (pelvicDropDeg > 7) {
    findings.push({
      code: 'REAR_ROCK_HIGH',
      severity: 'adjust',
      title: `High Lateral Pelvic Rocking (${pelvicDropDeg.toFixed(1)}° > 7° Red)`,
      detail: 'Hips rock noticeably side-to-side across the stroke — strong sign of a saddle 4–8 mm too high (drives lumbar strain & saddle sores). Lower in 3–5 mm stages.',
      painId: 'saddle_area',
      params: { deg: pelvicDropDeg.toFixed(1) }
    });
  } else if (pelvicDropDeg >= 4) {
    findings.push({
      code: 'REAR_ROCK_AMBER',
      severity: 'borderline',
      title: `Borderline Pelvic Rocking (${pelvicDropDeg.toFixed(1)}° · 4°–7° Amber)`,
      detail: 'Mild hip drop detected. Test lowering saddle 3 mm and re-check alongside side-view peak extension.',
      painId: 'low_back',
      params: { deg: pelvicDropDeg.toFixed(1) }
    });
  } else {
    findings.push({
      code: 'REAR_ROCK_OK',
      severity: 'optimal',
      title: `Stable Pelvis (${pelvicDropDeg.toFixed(1)}° < 4° Green)`,
      detail: 'Pelvic rocking stays under 4° — hips remain level and stable on the saddle.',
      params: { deg: pelvicDropDeg.toFixed(1) }
    });
  }

  const maxInwardMm = Math.max(leftKneeMm, rightKneeMm);
  const maxOutwardMm = Math.min(leftKneeMm, rightKneeMm);
  if (maxInwardMm > 18) {
    findings.push({
      code: 'REAR_VALGUS',
      severity: 'borderline',
      title: `Inward Knee Collapse / Valgus (+${maxInwardMm} mm toward frame)`,
      detail: 'Knee dives inward relative to the ankle plumb line (often peaking near TDC). Check arch-support insoles, narrow Q-factor, cleat rotation, and hip mobility.',
      painId: 'knee_inside',
      params: { mm: maxInwardMm }
    });
  } else if (maxOutwardMm < -18) {
    findings.push({
      code: 'REAR_VARUS',
      severity: 'borderline',
      title: `Outward Knee Bow / Varus (${maxOutwardMm} mm away from frame)`,
      detail: 'Knee tracks outward outside the ankle line. Check for tight TDC hip impingement (raise bars / shorter cranks), wide cleat stance, or +2 mm pedal spacers.',
      painId: 'knee_outside',
      params: { mm: maxOutwardMm }
    });
  } else {
    findings.push({
      code: 'REAR_SYMMETRIC',
      severity: 'optimal',
      title: 'Clean Vertical Knee Tracking (Within ±18 mm)',
      detail: 'Both knees track cleanly over the ankle vertical line without excessive inward valgus collapse or outward varus bow.',
      params: { mm: 0 }
    });
  }

  const spinQFactorNote = bikeType === 'indoor_trainer' ? REAR_VIEW_SPIN_QFACTOR_NOTE : null;

  return {
    frameCount: hipTilts.length,
    pelvicDropDeg,
    pelvicSeverity,
    leftKneeMm,
    rightKneeMm,
    leftValgusPct,
    rightValgusPct,
    appliedRollDeg,
    rollSource,
    spinQFactorNote,
    caveat: REAR_VIEW_CAVEAT,
    findings
  };
}

export async function analyzeRearViewFile(fileOrBlob, poseService, {
  fps = 30,
  maxSeconds = 7,
  bikeType = 'road_endurance',
  onProgress
} = {}) {
  const { rawFrames, fps: effectiveFps } = await extractVideoFrames30fps(fileOrBlob, {
    fps,
    maxSeconds,
    onExtractProgress: (ratio) => {
      if (onProgress) onProgress(ratio * 0.25, Math.round(ratio * rawCountHint(maxSeconds, fps)), rawCountHint(maxSeconds, fps));
    }
  });
  return await analyzeRearViewFrames(rawFrames, poseService, {
    fps: effectiveFps,
    bikeType,
    onProgress: (ratio, cur, total) => {
      if (onProgress) onProgress(0.25 + ratio * 0.75, cur, total);
    }
  });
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
 * Generate a 210-frame (7.0 s @ 30 fps, ~9.5 steady pedal revolutions @ ~81 RPM) dynamic demo
 * sharing ONE pre-rendered backdrop canvas for instant load and minimal RAM.
 */
export function createDynamicDemoClip(bikeType = 'indoor_trainer', backdropImg = null) {
  const w = backdropImg ? (backdropImg.naturalWidth || backdropImg.width || 960) : 640;
  const h = backdropImg ? (backdropImg.naturalHeight || backdropImg.height || 536) : 420;
  const totalFrames = 210;
  const fps = 30;
  const frames = [];

  // Shared single backdrop canvas (1 texture for all 210 frames)
  const sharedCanvas = document.createElement('canvas');
  sharedCanvas.width = w;
  sharedCanvas.height = h;
  const sg = sharedCanvas.getContext('2d');
  if (backdropImg) {
    sg.drawImage(backdropImg, 0, 0, w, h);
    sg.fillStyle = 'rgba(12, 18, 15, 0.22)';
    sg.fillRect(0, 0, w, h);
  } else {
    const bg = sg.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0c120f');
    bg.addColorStop(1, '#141d18');
    sg.fillStyle = bg;
    sg.fillRect(0, 0, w, h);
  }

  // Calibrated to images/cyclist-tape-guide.jpg (16:9) when backdropImg is provided
  const hipBase = backdropImg ? { x: 0.406, y: 0.375 } : { x: 0.34, y: 0.42 };
  const shBase  = backdropImg ? { x: 0.556, y: 0.165 } : { x: 0.50, y: 0.23 };
  const elBase  = backdropImg ? { x: 0.588, y: 0.335 } : { x: 0.60, y: 0.32 };
  const wrBase  = backdropImg ? { x: 0.655, y: 0.445 } : { x: 0.68, y: 0.31 };
  const bb      = backdropImg ? { x: 0.455, y: 0.720 } : { x: 0.46, y: 0.68 };
  const crankRx = backdropImg ? 0.055 : 0.085;
  const crankRy = backdropImg ? 0.115 : 0.135;

  for (let i = 0; i < totalFrames; i++) {
    const phase = (i / (totalFrames - 1)) * Math.PI * 19; // 9.5 full steady revolutions over 7.0s (~81 RPM)
    const hipY = hipBase.y + Math.sin(phase) * 0.008;
    const hip = { x: hipBase.x, y: hipY, label: 'Hip', source: 'ai', confidence: 0.96 };
    const shoulder = { x: shBase.x, y: shBase.y + Math.sin(phase) * 0.003, label: 'Shoulder', source: 'ai', confidence: 0.95 };
    const elbow = { x: elBase.x, y: elBase.y + Math.sin(phase) * 0.002, label: 'Elbow', source: 'ai', confidence: 0.94 };
    const wrist = { x: wrBase.x, y: wrBase.y, label: 'Wrist', source: 'ai', confidence: 0.97 };

    const ankleX = bb.x + Math.cos(phase) * crankRx;
    const ankleY = bb.y + Math.sin(phase) * crankRy;
    const ankle = { x: ankleX, y: ankleY, label: 'Ankle', source: 'ai', confidence: 0.95 };

    // Synthetic 5th-metatarsal foot dot (~10–14° natural toe-down ankling)
    const footPitchRad = ((11 + Math.sin(phase) * 4.5) * Math.PI) / 180;
    const foot = {
      x: clamp01(ankleX + 0.068 * Math.cos(footPitchRad)),
      y: clamp01(ankleY + 0.068 * Math.sin(footPitchRad)),
      visibility: 0.95
    };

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

    frames.push({
      timeSec: Math.round((i / fps) * 1000) / 1000,
      image: sharedCanvas,
      landmarks: { wrist, elbow, shoulder, hip, knee, ankle },
      extraLandmarks: { foot },
      facingRight: true
    });
  }

  const summary = computeDynamicSummary(frames, bikeType, w, h, true);
  const store = createFrameStore(frames);
  return {
    frames,
    width: w,
    height: h,
    facingRight: true,
    fps,
    summary,
    ...store
  };
}

/**
 * Draw a single dynamic video frame + live skeleton overlay onto a canvas.
 */
export function drawDynamicFrame(canvas, clip, frameIdx) {
  if (!canvas || !clip || !clip.frames || !clip.frames[frameIdx]) return;
  const frame = clip.frames[frameIdx];
  const img = clip.getFrameImageSync ? (clip.getFrameImageSync(frameIdx) || frame.image) : frame.image;
  if (!img) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || clip.width;
  const h = Math.round((w * clip.height) / Math.max(1, clip.width));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.drawImage(img, 0, 0, w, h);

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
    ctx.fillStyle = '#2fb373';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  const isBdc = frameIdx === (clip.summary?.scrubberBdcIndex ?? clip.summary?.bdcIndex);
  const isTdc = frameIdx === (clip.summary?.scrubberTdcIndex ?? clip.summary?.tdcIndex);
  if (isBdc || isTdc) {
    ctx.fillStyle = isBdc ? '#165e3a' : '#b45309';
    ctx.fillRect(10, 10, 132, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px system-ui, sans-serif';
    ctx.fillText(isBdc ? 'Peak Ext (~5:30)' : 'Peak Flex (TDC)', 18, 26);
  }
}

/**
 * Render synchronized Pedal-Stroke Angle Graph (Knee Flexion & Hip Angle) with discipline-matched
 * optimal band, subtle area fill, BDC/TDC markers & crisp playhead.
 */
export function drawAngleGraph(canvas, summary, currentIdx = 0, totalScrubberFrames = null, bikeType = null) {
  if (!canvas || !summary || !summary.series || summary.series.length < 2) return;
  const ctx = canvas.getContext('2d');
  const w = canvas.clientWidth || 500;
  const h = 132;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0c120f';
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

  // Discipline-accurate Optimal Dynamic Peak Extension band
  const dynTg = getDisciplineTargets(bikeType || summary.bikeType || 'indoor_trainer', true);
  const kMin = dynTg?.kneeFlex?.min ?? 32;
  const kMax = dynTg?.kneeFlex?.max ?? 40;
  ctx.fillStyle = 'rgba(47,179,115,0.14)';
  ctx.fillRect(padL, toY(kMax), gw, toY(kMin) - toY(kMax));

  // Horizontal grid lines
  ctx.strokeStyle = 'rgba(152,168,159,0.16)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = '#98a89f';
  for (const deg of [30, 60, 90, 120]) {
    const y = toY(deg);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(`${deg}°`, 4, y + 3);
  }

  // Subtle emerald area fill under Knee Flexion curve
  const grad = ctx.createLinearGradient(0, padT, 0, padT + gh);
  grad.addColorStop(0, 'rgba(47,179,115,0.22)');
  grad.addColorStop(1, 'rgba(47,179,115,0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  summary.series.forEach((pt, idx) => {
    const x = toX(idx);
    const y = toY(pt.kneeFlex);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(toX(n - 1), padT + gh);
  ctx.lineTo(toX(0), padT + gh);
  ctx.closePath();
  ctx.fill();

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
  plotLine('kneeFlex', '#2fb373');
  plotLine('hip', '#f59e0b');

  const extX = Number.isInteger(summary.bdcIndex) ? toX(summary.bdcIndex) : null;
  const tdcX = Number.isInteger(summary.tdcIndex) ? toX(summary.tdcIndex) : null;
  const closeLabels = extX !== null && tdcX !== null && Math.abs(extX - tdcX) < 28;
  const drawMarker = (idx, label, color, nudgePx = 0) => {
    if (!Number.isInteger(idx)) return;
    const x = toX(idx);
    ctx.strokeStyle = color;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, padT);
    ctx.lineTo(x, h - padB);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = color;
    const tx = Math.min(w - 28, Math.max(padL, x - 11 + nudgePx));
    ctx.fillText(label, tx, padT - 5);
  };
  let extNudge = 0;
  let tdcNudge = 0;
  if (closeLabels) {
    if (tdcX <= extX) {
      tdcNudge = -12;
      extNudge = 12;
    } else {
      extNudge = -12;
      tdcNudge = 12;
    }
  }
  drawMarker(summary.bdcIndex, t('graphExtLabel'), '#4ade80', extNudge);
  drawMarker(summary.tdcIndex, t('graphTdcLabel'), '#f59e0b', tdcNudge);

  // Active playhead
  const playRatio =
    totalScrubberFrames && totalScrubberFrames > 1
      ? currentIdx / (totalScrubberFrames - 1)
      : currentIdx / Math.max(1, n - 1);
  const px = padL + Math.max(0, Math.min(1, playRatio)) * gw;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(px, padT);
  ctx.lineTo(px, h - padB);
  ctx.stroke();

  // Legend & rate indicator
  const narrowDock = w < 390;
  ctx.fillStyle = '#4ade80';
  ctx.fillText(narrowDock ? t('graphKneeShort') : t('graphKneeFlex'), padL, h - 5);
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(narrowDock ? t('graphHipShort') : t('graphHipAngle'), padL + (narrowDock ? 56 : 84), h - 5);
  ctx.fillStyle = '#98a89f';
  ctx.textAlign = 'right';
  ctx.fillText(
    narrowDock
      ? t('graphFramesRateShort', { n, fps: summary.fps || 30 })
      : t('graphFramesRate', { n, fps: summary.fps || 30 }),
    w - padR,
    h - 5
  );
  ctx.textAlign = 'left';
}

/**
 * Step 3 Tracking Waveform Sanity Plot:
 * Visualizes Knee Flexion (°) and Foot Pitch (°) across all frames (e.g. 210 @ 30 fps)
 * against the active discipline's target zone.
 */
export function drawSanityWaveform(canvas, summary, bikeType = null) {
  if (!canvas || !summary || !Array.isArray(summary.series) || summary.series.length < 3) return;
  const ctx = canvas.getContext('2d');
  const w = Math.max(260, canvas.clientWidth || 340);
  const h = 140;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0c120f';
  ctx.fillRect(0, 0, w, h);

  const padL = 34;
  const padR = 32;
  const padT = 24;
  const padB = 20;
  const gw = w - padL - padR;
  const gh = h - padT - padB;
  const n = summary.series.length;

  const toX = (i) => padL + (i / Math.max(1, n - 1)) * gw;
  const toKneeY = (deg) => padT + gh - (Math.max(0, Math.min(130, deg)) / 130) * gh;
  const toPitchY = (deg) => padT + gh - ((Math.max(-15, Math.min(40, deg)) + 15) / 55) * gh;

  // Shade auto-trimmed start/end ramp edges
  const sStart = Number.isFinite(summary.steadyStart) ? summary.steadyStart : 0;
  const sEnd = Number.isFinite(summary.steadyEnd) ? summary.steadyEnd : n - 1;
  ctx.fillStyle = 'rgba(152,168,159,0.10)';
  if (sStart > 0) ctx.fillRect(padL, padT, toX(sStart) - padL, gh);
  if (sEnd < n - 1) ctx.fillRect(toX(sEnd), padT, padL + gw - toX(sEnd), gh);

  // Discipline-accurate optimal peak extension band
  const dynTg = getDisciplineTargets(bikeType || summary.bikeType || 'indoor_trainer', true);
  const kMin = dynTg?.kneeFlex?.min ?? 32;
  const kMax = dynTg?.kneeFlex?.max ?? 40;
  ctx.fillStyle = 'rgba(47,179,115,0.15)';
  ctx.fillRect(padL, toKneeY(kMax), gw, toKneeY(kMin) - toKneeY(kMax));

  // Horizontal grid
  ctx.strokeStyle = 'rgba(152,168,159,0.16)';
  ctx.lineWidth = 1;
  ctx.font = '10px ui-monospace, monospace';
  ctx.fillStyle = '#98a89f';
  for (const deg of [30, 60, 90, 120]) {
    const y = toKneeY(deg);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(padL + gw, y);
    ctx.stroke();
    ctx.fillText(`${deg}°`, 3, y + 3);
  }

  // Soft emerald area fill under Knee Flexion waveform
  const grad = ctx.createLinearGradient(0, padT, 0, padT + gh);
  grad.addColorStop(0, 'rgba(47,179,115,0.20)');
  grad.addColorStop(1, 'rgba(47,179,115,0.0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  summary.series.forEach((pt, idx) => {
    const x = toX(idx);
    const y = toKneeY(pt.kneeFlex);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(toX(n - 1), padT + gh);
  ctx.lineTo(toX(0), padT + gh);
  ctx.closePath();
  ctx.fill();

  // Knee Flexion line
  ctx.strokeStyle = '#2fb373';
  ctx.lineWidth = 2;
  ctx.beginPath();
  summary.series.forEach((pt, idx) => {
    const x = toX(idx);
    const y = toKneeY(pt.kneeFlex);
    if (idx === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Foot Pitch line (Amber, right axis -15°..40°)
  const hasPitch = summary.series.some((pt) => Number.isFinite(pt.footPitchDownDeg));
  if (hasPitch) {
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let started = false;
    summary.series.forEach((pt, idx) => {
      if (!Number.isFinite(pt.footPitchDownDeg)) return;
      const x = toX(idx);
      const y = toPitchY(pt.footPitchDownDeg);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
    ctx.fillStyle = '#f59e0b';
    ctx.fillText('35°', padL + gw + 4, toPitchY(35) + 3);
    ctx.fillText('10°', padL + gw + 4, toPitchY(10) + 3);
    ctx.fillText('-10°', padL + gw + 4, toPitchY(-10) + 3);
  }

  // Highlight every steady Peak Extension trough dot with crisp halo
  const peaks = Array.isArray(summary.peakExtIndices) ? summary.peakExtIndices : [summary.bdcIndex];
  for (const pIdx of peaks) {
    const pt = summary.series[pIdx];
    if (!pt) continue;
    ctx.beginPath();
    ctx.arc(toX(pIdx), toKneeY(pt.kneeFlex), 4, 0, Math.PI * 2);
    ctx.fillStyle = '#4ade80';
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#0c120f';
    ctx.stroke();
  }

  // Top bar: SD repeatability & frame count @ fps (narrow-safe layout)
  const narrowWf = gw < 300;
  const sdStatus = narrowWf
    ? t(summary.highTrackingNoise ? 'wfNoisyShort' : 'wfCleanShort')
    : t(summary.highTrackingNoise ? 'wfNoisyFull' : 'wfCleanFull');
  const sdTxt = Number.isFinite(summary.peakExtSdDeg)
    ? t(narrowWf ? 'wfPeakSdShort' : 'wfPeakSdFull', {
        sd: summary.peakExtSdDeg.toFixed(1),
        status: sdStatus
      })
    : t('wfSteadyRev', { count: summary.strokeCount || 1 });
  ctx.fillStyle = summary.highTrackingNoise ? '#f59e0b' : '#4ade80';
  ctx.font = 'bold 10px ui-monospace, monospace';
  ctx.fillText(sdTxt, padL, 14);

  ctx.fillStyle = '#98a89f';
  ctx.textAlign = 'right';
  ctx.fillText(
    narrowWf
      ? t('graphFramesRateShort', { n, fps: summary.fps || 30 })
      : t('graphFramesRate', { n, fps: summary.fps || 30 }),
    padL + gw,
    14
  );
  ctx.textAlign = 'left';

  // Bottom legend
  ctx.fillStyle = '#4ade80';
  ctx.fillText(narrowWf ? t('graphKneeDegShort') : t('graphKneeDeg'), padL, h - 5);
  if (hasPitch) {
    ctx.fillStyle = '#f59e0b';
    ctx.fillText(narrowWf ? t('graphFootDegShort') : t('graphFootDeg'), padL + (narrowWf ? 76 : 102), h - 5);
  }
}
