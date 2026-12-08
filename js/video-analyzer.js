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
import { computeDynamicSummary, computePedalClockProfile } from './biomechanics.js?v=32';
import { t } from './i18n.js?v=32';
import { SIDE_INDICES, mapPoseToVeloFitLandmarks } from './pose-postprocessor.js?v=21';

export const MAX_VIDEO_SECONDS = 15;
export const MAX_VIDEO_FRAMES = 450;

const SKELETON_SEGS = [
  ['ankle', 'knee'],
  ['knee', 'hip'],
  ['hip', 'shoulder'],
  ['shoulder', 'elbow'],
  ['elbow', 'wrist']
];

const clamp01 = (v) => Math.max(0.02, Math.min(0.98, v));

/**
 * Estimate the true Cleat / Pedal-Spindle (5th metatarsal) position in normalized coordinates.
 * - Dot #4 yellow tape locked -> exact 5th metatarsal / pedal spindle (`cleat_tape`)
 * - Heel + Foot Index available -> anatomical ball-of-foot at heel + 68%*(foot - heel) (`cleat_est`)
 * - Foot Index + Ankle available -> ankle + 62%*(foot - ankle) (`cleat_est`)
 * - Fallback -> ankle (`ankle_fallback`)
 */
export function estimateCleatPoint(frame) {
  const foot = frame?.extraLandmarks?.foot;
  const heel = frame?.extraLandmarks?.heel;
  const ankle = frame?.landmarks?.ankle;

  if (foot?.tapeLocked && Number.isFinite(foot.x) && Number.isFinite(foot.y)) {
    return { x: foot.x, y: foot.y, source: 'cleat_tape' };
  }
  if (
    heel &&
    foot &&
    Number.isFinite(heel.x) &&
    Number.isFinite(heel.y) &&
    Number.isFinite(foot.x) &&
    Number.isFinite(foot.y)
  ) {
    return {
      x: clamp01(heel.x + 0.68 * (foot.x - heel.x)),
      y: clamp01(heel.y + 0.68 * (foot.y - heel.y)),
      source: 'cleat_est'
    };
  }
  if (
    foot &&
    ankle &&
    Number.isFinite(foot.x) &&
    Number.isFinite(foot.y) &&
    Number.isFinite(ankle.x) &&
    Number.isFinite(ankle.y)
  ) {
    return {
      x: clamp01(ankle.x + 0.62 * (foot.x - ankle.x)),
      y: clamp01(ankle.y + 0.62 * (foot.y - ankle.y)),
      source: 'cleat_est'
    };
  }
  if (ankle && Number.isFinite(ankle.x) && Number.isFinite(ankle.y)) {
    return { x: ankle.x, y: ankle.y, source: 'ankle_fallback' };
  }
  return null;
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const err = new Error('Video analysis cancelled.');
    err.name = 'AbortError';
    throw err;
  }
}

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
 * Extract up to 450 frames (15.0 s @ 30 fps) from a Video File/Blob into compact JPEG Blobs.
 * - Clips <= 15s extract 100% of their duration (startOffsetSec = 0) — zero hidden trimming.
 * - Clips > 15s trim up to 1.5s ramp-up and extract a full 15s steady window (450 frames).
 * - Pass 1: smooth 1.25x playback + requestVideoFrameCallback + 8-slot ring buffer (avoids 2x drop-frame coalescing).
 * - Pass 2: deterministic seekVideo() gap-fill for ANY skipped timestamp so frame count hits ~100% (no 149–168 truncation).
 */
async function extractVideoFrames30fps(fileOrBlob, {
  fps = 30,
  maxSeconds = MAX_VIDEO_SECONDS,
  signal = null,
  onExtractProgress
} = {}) {
  throwIfAborted(signal);
  const url = URL.createObjectURL(fileOrBlob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await new Promise((resolve, reject) => {
      const onAbort = () => reject(Object.assign(new Error('Video analysis cancelled.'), { name: 'AbortError' }));
      if (signal) {
        if (signal.aborted) { onAbort(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      video.onloadedmetadata = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      video.onerror = () => {
        if (signal) signal.removeEventListener('abort', onAbort);
        reject(new Error('Could not decode video file. Try an MP4 or WebM clip.'));
      };
    });
    throwIfAborted(signal);

    const rawDur = Math.max(0.5, video.duration || 3);
    const safeMaxSec = Math.max(2, Math.min(MAX_VIDEO_SECONDS, Number(maxSeconds) || MAX_VIDEO_SECONDS));
    // Never secretly chop clips <= safeMaxSec (e.g. 5s, 7s, 10s, 15s); only trim ramp-up on longer clips
    const startOffsetSec = rawDur > safeMaxSec ? Math.min(1.5, rawDur - safeMaxSec) : 0;
    const duration = Math.min(safeMaxSec, Math.max(0.5, rawDur - startOffsetSec));
    const maxFrames = Math.max(8, Math.min(MAX_VIDEO_FRAMES, Math.round(duration * fps)));

    const vw = video.videoWidth || 640;
    const vh = video.videoHeight || 480;
    const scale = Math.min(1, 640 / Math.max(vw, vh));
    const cw = Math.max(2, Math.round(vw * scale));
    const ch = Math.max(2, Math.round(vh * scale));

    let rawFrames = null;

    // Pass 1: Smooth 1.25x rVFC forward pass with 8-slot ring buffer (prevents 2x compositor drops)
    if (typeof video.requestVideoFrameCallback === 'function') {
      const RING = 8;
      const ring = Array.from({ length: RING }, () => {
        const c = document.createElement('canvas');
        c.width = cw;
        c.height = ch;
        return c;
      });
      const rCtx = ring.map((c) => c.getContext('2d', { alpha: false }));

      try {
        await seekVideo(video, startOffsetSec);
        throwIfAborted(signal);
        video.playbackRate = 1.25;

        const fastFrames = [];
        const encodes = [];
        const minGapSec = (1 / fps) * 0.60;
        let lastMediaTime = -Infinity;
        let slotIdx = 0;

        await new Promise((resolve) => {
          let done = false;
          let rvfcId = null;
          let stallTimer = null;

          const onAbort = () => cleanup();
          const cleanup = () => {
            if (done) return;
            done = true;
            if (stallTimer) clearTimeout(stallTimer);
            if (signal) signal.removeEventListener('abort', onAbort);
            if (rvfcId !== null && typeof video.cancelVideoFrameCallback === 'function') {
              try { video.cancelVideoFrameCallback(rvfcId); } catch (_) {}
            }
            try { video.pause(); } catch (_) {}
            resolve();
          };
          if (signal) {
            if (signal.aborted) { cleanup(); return; }
            signal.addEventListener('abort', onAbort, { once: true });
          }

          const resetWatchdog = () => {
            if (stallTimer) clearTimeout(stallTimer);
            stallTimer = setTimeout(cleanup, 1600);
          };

          const onEnded = () => cleanup();
          video.addEventListener('ended', onEnded, { once: true });

          const onFrame = (_now, metadata) => {
            if (done) return;
            if (signal?.aborted) {
              video.removeEventListener('ended', onEnded);
              cleanup();
              return;
            }
            resetWatchdog();
            const mt = Number.isFinite(metadata?.mediaTime) ? metadata.mediaTime : video.currentTime;
            if (mt >= startOffsetSec + duration + 0.04 || fastFrames.length >= maxFrames) {
              video.removeEventListener('ended', onEnded);
              cleanup();
              return;
            }
            if (mt + 0.008 >= startOffsetSec && mt - lastMediaTime >= minGapSec) {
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
                onExtractProgress(Math.min(0.95, fastFrames.length / maxFrames), fastFrames.length, maxFrames);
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

        throwIfAborted(signal);
        await Promise.all(encodes);
        throwIfAborted(signal);
        const valid = fastFrames
          .filter((f) => f.blob)
          .sort((a, b) => a.timeSec - b.timeSec);

        if (valid.length >= Math.max(6, Math.round(maxFrames * 0.45))) {
          // Pass 2: Deterministic seekVideo gap-fill for any skipped frame timestamps!
          const tolSec = (1 / fps) * 0.68;
          const missingTargets = [];
          for (let k = 0; k < maxFrames; k++) {
            const tTarget = (k / Math.max(1, maxFrames - 1)) * duration;
            // Binary-like or linear check for nearest captured frame
            let hasNear = false;
            for (let j = 0; j < valid.length; j++) {
              if (Math.abs(valid[j].timeSec - tTarget) <= tolSec) {
                hasNear = true;
                break;
              }
              if (valid[j].timeSec > tTarget + tolSec) break;
            }
            if (!hasNear) missingTargets.push(tTarget);
          }

          if (missingTargets.length > 0 && missingTargets.length <= Math.round(maxFrames * 0.65)) {
            const fillCanvas = ring[0];
            const fillCtx = rCtx[0];
            for (let m = 0; m < missingTargets.length; m++) {
              throwIfAborted(signal);
              const tRel = missingTargets[m];
              await seekVideo(video, startOffsetSec + tRel);
              throwIfAborted(signal);
              fillCtx.drawImage(video, 0, 0, cw, ch);
              const blob = await encodeCanvasBlob(fillCanvas, 0.8);
              if (blob) {
                valid.push({ timeSec: Math.round(tRel * 1000) / 1000, blob, image: null });
              }
              if (onExtractProgress) {
                const curCnt = Math.min(maxFrames, valid.length);
                onExtractProgress(curCnt / maxFrames, curCnt, maxFrames);
              }
            }
            valid.sort((a, b) => a.timeSec - b.timeSec);
          }

          rawFrames = valid.slice(0, maxFrames);
          if (onExtractProgress) {
            onExtractProgress(1, rawFrames.length, rawFrames.length);
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') throw err;
        rawFrames = null;
      } finally {
        for (const c of ring) {
          c.width = 0;
          c.height = 0;
        }
        try { video.pause(); } catch (_) {}
      }
    }

    // Full deterministic seekVideo fallback (1 reusable canvas -> JPEG Blobs)
    if (!rawFrames) {
      rawFrames = [];
      const scratch = document.createElement('canvas');
      scratch.width = cw;
      scratch.height = ch;
      const sCtx = scratch.getContext('2d', { alpha: false });

      try {
        for (let i = 0; i < maxFrames; i++) {
          throwIfAborted(signal);
          const tRel = (i / Math.max(1, maxFrames - 1)) * duration;
          await seekVideo(video, startOffsetSec + tRel);
          throwIfAborted(signal);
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
            onExtractProgress((i + 1) / maxFrames, i + 1, maxFrames);
          }
        }
      } finally {
        scratch.width = 0;
        scratch.height = 0;
      }
    }

    throwIfAborted(signal);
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
 * Sample frames from an uploaded Video File/Blob at 30 fps (free duration up to 15s / 450 frames)
 * and run native MediaPipe VIDEO tracking + Viterbi leg lock + Cleat crank-circle physics + Savitzky-Golay.
 */
export async function analyzeVideoFile(fileOrBlob, poseService, {
  fps = 30,
  maxSeconds = MAX_VIDEO_SECONDS,
  bikeType = 'indoor_trainer',
  enableTapeSnap = false,
  crankLengthMm = 172.5,
  signal = null,
  onProgress
} = {}) {
  throwIfAborted(signal);
  const { rawFrames, width, height, fps: effectiveFps } = await extractVideoFrames30fps(fileOrBlob, {
    fps,
    maxSeconds,
    signal,
    onExtractProgress: (ratio, cur, total) => {
      const hintTotal = Number.isFinite(total) && total > 0 ? total : rawCountHint(maxSeconds, fps);
      const hintCur = Number.isFinite(cur) ? cur : Math.round(ratio * hintTotal);
      if (onProgress) onProgress(ratio * 0.25, hintCur, hintTotal);
    }
  });

  const detections = [];
  const total = rawFrames.length;

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    const rf = rawFrames[i];
    let bmp = null;
    let img = rf.image;
    try {
      if (!img && rf.blob) {
        bmp = await decodeBlobToBitmap(rf.blob);
        throwIfAborted(signal);
        img = bmp;
      }
      if (!img) continue;
      const res = await poseService.detect(img, {
        includeRawPose: true,
        useVideoMode: true,
        timestampMs: Math.round((rf.timeSec ?? i / effectiveFps) * 1000),
        resetVideoTrack: i === 0,
        maxDim: 640
      });
      throwIfAborted(signal);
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

  throwIfAborted(signal);
  if (detections.length < 3) {
    throw new Error('Could not detect a clear side-view cyclist across enough video frames. Ensure full body is visible from the side.');
  }

  return await finalizeSideViewClip(detections, width, height, effectiveFps, bikeType, {
    enableTapeSnap,
    crankLengthMm,
    signal
  });
}

function rawCountHint(maxSeconds, fps) {
  return Math.max(8, Math.min(MAX_VIDEO_FRAMES, Math.round(maxSeconds * fps)));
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
/**
 * 2-pass robust centered algebraic Kasa circle fit on ankle pixel coordinates.
 * Pass 1 fits all finite points; Pass 2 refits after discarding radial outliers.
 */
export function fitCrankCircle(pointsPx) {
  if (!Array.isArray(pointsPx)) return null;
  const valid = pointsPx.filter(
    (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y)
  );
  if (valid.length < 6) return null;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let sumX = 0, sumY = 0;
  for (const p of valid) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    sumX += p.x;
    sumY += p.y;
  }
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  if (spanX < 10 && spanY < 10) return null;

  const mx = sumX / valid.length;
  const my = sumY / valid.length;

  const solveKasa = (pts) => {
    const n = pts.length;
    if (n < 5) return null;
    let Suu = 0, Svv = 0, Suv = 0, Su = 0, Sv = 0, Suz = 0, Svz = 0, Sz = 0;
    for (const p of pts) {
      const u = p.x - mx;
      const v = p.y - my;
      const z = u * u + v * v;
      Suu += u * u;
      Svv += v * v;
      Suv += u * v;
      Su += u;
      Sv += v;
      Suz += u * z;
      Svz += v * z;
      Sz += z;
    }
    const det =
      Suu * (Svv * n - Sv * Sv) -
      Suv * (Suv * n - Sv * Su) +
      Su * (Suv * Sv - Svv * Su);
    if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;

    const Da =
      Suz * (Svv * n - Sv * Sv) -
      Suv * (Svz * n - Sv * Sz) +
      Su * (Svz * Sv - Svv * Sz);
    const Db =
      Suu * (Svz * n - Sv * Sz) -
      Suz * (Suv * n - Sv * Su) +
      Su * (Suv * Sz - Svz * Su);
    const Dc =
      Suu * (Svv * Sz - Svz * Sv) -
      Suv * (Suv * Sz - Svz * Su) +
      Suz * (Suv * Sv - Svv * Su);

    const cx0 = (Da / det) * 0.5;
    const cy0 = (Db / det) * 0.5;
    const c0 = Dc / det;
    const rSq = cx0 * cx0 + cy0 * cy0 + c0;
    if (!Number.isFinite(rSq) || rSq <= 0) return null;
    return { cx: mx + cx0, cy: my + cy0, r: Math.sqrt(rSq) };
  };

  const fit1 = solveKasa(valid);
  if (!fit1 || !Number.isFinite(fit1.r) || fit1.r < 10 || fit1.r > 2000) return null;

  const residuals1 = valid.map((p) => Math.abs(Math.hypot(p.x - fit1.cx, p.y - fit1.cy) - fit1.r));
  const sortedRes = residuals1.slice().sort((a, b) => a - b);
  const medRes = sortedRes[Math.floor(sortedRes.length / 2)] || 0;
  const cutoff = Math.max(fit1.r * 0.22, medRes * 2.5, 8);
  const inliers1 = valid.filter((_, idx) => residuals1[idx] <= cutoff);

  const fit2 = inliers1.length >= 6 ? (solveKasa(inliers1) || fit1) : fit1;
  if (!fit2 || !Number.isFinite(fit2.r) || fit2.r < 10 || fit2.r > 1500) return null;
  if (spanX < fit2.r * 0.35 && spanY < fit2.r * 0.35) return null;

  const inlierThresh = Math.max(fit2.r * 0.20, 6);
  let inlierCount = 0;
  let sumSqErr = 0;
  for (const p of valid) {
    const err = Math.abs(Math.hypot(p.x - fit2.cx, p.y - fit2.cy) - fit2.r);
    if (err <= inlierThresh) {
      inlierCount += 1;
      sumSqErr += err * err;
    }
  }
  const inlierRatio = inlierCount / valid.length;
  const rmsResidualPx = inlierCount > 0 ? Math.sqrt(sumSqErr / inlierCount) : 999;

  return {
    cx: fit2.cx,
    cy: fit2.cy,
    r: fit2.r,
    inlierCount,
    inlierRatio,
    rmsResidualPx
  };
}

/**
 * Multi-frame 2-state Viterbi dynamic-programming leg-lock solver.
 * Handles consecutive 1–15+ frame left/right leg label swaps cleanly for knee and ankle.
 */
export function solveViterbiLegTrack(rawDetections, lockedSide = 'right', width = 640, height = 480) {
  if (!Array.isArray(rawDetections) || rawDetections.length === 0) {
    return { resolved: [], swapsFixed: 0, kneeSwapsFixed: 0, ankleSwapsFixed: 0, jointSwapsFixed: 0 };
  }

  const nearSide = lockedSide === 'left' ? 'left' : 'right';
  const farSide = nearSide === 'right' ? 'left' : 'right';
  const nearIdx = SIDE_INDICES[nearSide];
  const farIdx = SIDE_INDICES[farSide];
  const aspect = Math.max(0.25, width / Math.max(1, height));
  const n = rawDetections.length;

  const getRawPose = (entry) => {
    if (!entry) return null;
    if (Array.isArray(entry)) return entry;
    return entry._rawPose || entry.rawPose || entry.res?.rawPose || null;
  };

  const extractPt = (rawPose, idx) => {
    if (!Array.isArray(rawPose) || !rawPose[idx]) return null;
    const p = rawPose[idx];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    return {
      x: clamp01(p.x),
      y: clamp01(p.y),
      visibility: Number.isFinite(p.visibility) ? p.visibility : 0.65
    };
  };

  // Reference thigh length from high-confidence near-side frames
  const thighSamples = [];
  const hipPts = [];
  for (let i = 0; i < n; i++) {
    const rawPose = getRawPose(rawDetections[i]);
    const hip = rawDetections[i]?.landmarks?.hip || extractPt(rawPose, nearIdx.hip);
    hipPts.push(hip || null);
    const knee = extractPt(rawPose, nearIdx.knee) || rawDetections[i]?.landmarks?.knee || null;
    if (hip && knee && (knee.visibility ?? 0.65) >= 0.35) {
      thighSamples.push(Math.hypot((knee.x - hip.x) * aspect, knee.y - hip.y));
    }
  }
  const medThigh = thighSamples.length
    ? thighSamples.slice().sort((a, b) => a - b)[Math.floor(thighSamples.length / 2)]
    : 0;

  const transCost = (prevPt, currPt) => {
    if (!prevPt || !currPt) return 0.05;
    const step = Math.hypot((currPt.x - prevPt.x) * aspect, currPt.y - prevPt.y);
    return step * 0.8 + (step > 0.065 ? (step - 0.04) * 1.5 + 8 * step * step : 0);
  };

  const solveJointChain = (jointName) => {
    const cands = new Array(n);
    const dp0 = new Float64Array(n);
    const dp1 = new Float64Array(n);
    const prevChoice0 = new Uint8Array(n);
    const prevChoice1 = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const rawPose = getRawPose(rawDetections[i]);
      const p0 = extractPt(rawPose, nearIdx[jointName]) ||
        (rawDetections[i]?.landmarks?.[jointName] ? { ...rawDetections[i].landmarks[jointName] } : null);
      const p1 = extractPt(rawPose, farIdx[jointName]);
      cands[i] = [p0, p1];
    }

    const unaryCost = (i, s) => {
      const pt = cands[i][s];
      if (!pt) return 0.5;
      let cost = s === 1 ? 0.008 : 0;
      if ((pt.visibility ?? 0.65) < 0.2) cost += 0.015;
      if (jointName === 'knee' && medThigh > 0.03 && hipPts[i]) {
        const len = Math.hypot((pt.x - hipPts[i].x) * aspect, pt.y - hipPts[i].y);
        if (Math.abs(len - medThigh) / medThigh > 0.42) cost += 0.09;
      }
      return cost;
    };

    dp0[0] = unaryCost(0, 0);
    dp1[0] = unaryCost(0, 1);
    let lastValid = [cands[0][0], cands[0][1]];

    for (let i = 1; i < n; i++) {
      const curr0 = cands[i][0] || lastValid[0];
      const curr1 = cands[i][1] || lastValid[1];
      const prev0 = cands[i - 1][0] || lastValid[0];
      const prev1 = cands[i - 1][1] || lastValid[1];

      const u0 = unaryCost(i, 0);
      const u1 = unaryCost(i, 1);

      const c00 = dp0[i - 1] + transCost(prev0, curr0);
      const c10 = dp1[i - 1] + transCost(prev1, curr0);
      if (c00 <= c10) {
        dp0[i] = c00 + u0;
        prevChoice0[i] = 0;
      } else {
        dp0[i] = c10 + u0;
        prevChoice0[i] = 1;
      }

      const c01 = dp0[i - 1] + transCost(prev0, curr1);
      const c11 = dp1[i - 1] + transCost(prev1, curr1);
      if (c01 <= c11) {
        dp1[i] = c01 + u1;
        prevChoice1[i] = 0;
      } else {
        dp1[i] = c11 + u1;
        prevChoice1[i] = 1;
      }

      if (cands[i][0]) lastValid[0] = cands[i][0];
      if (cands[i][1]) lastValid[1] = cands[i][1];
    }

    const states = new Uint8Array(n);
    states[n - 1] = dp1[n - 1] < dp0[n - 1] ? 1 : 0;
    for (let i = n - 1; i > 0; i--) {
      states[i - 1] = states[i] === 1 ? prevChoice1[i] : prevChoice0[i];
    }
    return { states, cands };
  };

  const kneeTrack = solveJointChain('knee');
  const ankleTrack = solveJointChain('ankle');

  const resolved = [];
  let kneeSwapsFixed = 0;
  let ankleSwapsFixed = 0;
  let swapsFixed = 0;

  for (let i = 0; i < n; i++) {
    const rawPose = getRawPose(rawDetections[i]);
    const swapKnee = kneeTrack.states[i] === 1 && Boolean(kneeTrack.cands[i][1]);
    const swapAnkle = ankleTrack.states[i] === 1 && Boolean(ankleTrack.cands[i][1]);
    if (swapKnee) kneeSwapsFixed += 1;
    if (swapAnkle) ankleSwapsFixed += 1;
    if (swapKnee || swapAnkle) swapsFixed += 1;

    const chosenKnee = swapKnee ? kneeTrack.cands[i][1] : kneeTrack.cands[i][0];
    const chosenAnkle = swapAnkle ? ankleTrack.cands[i][1] : ankleTrack.cands[i][0];

    let chosenHeel = rawDetections[i]?.extraLandmarks?.heel ? { ...rawDetections[i].extraLandmarks.heel } : null;
    let chosenFoot = rawDetections[i]?.extraLandmarks?.foot ? { ...rawDetections[i].extraLandmarks.foot } : null;
    if (swapAnkle && rawPose) {
      const fHeel = extractPt(rawPose, farIdx.heel);
      const fFoot = extractPt(rawPose, farIdx.foot);
      if (fHeel) chosenHeel = fHeel;
      if (fFoot) chosenFoot = fFoot;
    }

    resolved.push({
      knee: chosenKnee ? { ...chosenKnee } : null,
      ankle: chosenAnkle ? { ...chosenAnkle } : null,
      heel: chosenHeel,
      foot: chosenFoot,
      swappedKnee: swapKnee,
      swappedAnkle: swapAnkle
    });
  }

  return {
    resolved,
    swapsFixed,
    kneeSwapsFixed,
    ankleSwapsFixed,
    jointSwapsFixed: kneeSwapsFixed + ankleSwapsFixed
  };
}

/**
 * Bare-kit soft cycling physics regularization:
 * - Repaired radial ankle outliers beyond the fitted 2-pass Kasa crank circle
 * - Repaired transient knee bone-length spikes while leaving hip bounce and ankling intact
 */
export function applySoftCyclingPhysics(frames, width = 640, height = 480) {
  if (!Array.isArray(frames) || frames.length < 6) {
    return { crankCircle: null, ankleOutliersFixed: 0, kneeOutliersFixed: 0, glitchesFixed: 0 };
  }

  const n = frames.length;
  const anklePtsPx = frames.map((f) => {
    const a = f?.landmarks?.ankle;
    return a && Number.isFinite(a.x) && Number.isFinite(a.y)
      ? { x: a.x * width, y: a.y * height }
      : null;
  });

  let crankCircle = fitCrankCircle(anklePtsPx);
  let ankleOutliersFixed = 0;

  // 1. Soft crank-orbit outlier interpolation for ankle
  if (crankCircle && crankCircle.inlierRatio >= 0.45) {
    const radialThresh = Math.max(crankCircle.r * 0.24, 14);
    const ankleBad = anklePtsPx.map((p) => {
      if (!p) return true;
      return Math.abs(Math.hypot(p.x - crankCircle.cx, p.y - crankCircle.cy) - crankCircle.r) > radialThresh;
    });
    const badCount = ankleBad.filter(Boolean).length;

    const footDists = [];
    for (let i = 0; i < n; i++) {
      if (ankleBad[i]) continue;
      const a = frames[i].landmarks?.ankle;
      const ft = frames[i].extraLandmarks?.foot;
      if (a && ft) footDists.push(Math.hypot((ft.x - a.x) * width, (ft.y - a.y) * height));
    }
    const medFootDist = footDists.length
      ? footDists.slice().sort((a, b) => a - b)[Math.floor(footDists.length / 2)]
      : 0;

    if (badCount > 0 && badCount < n * 0.5) {
      for (let i = 0; i < n; i++) {
        if (!ankleBad[i] || !frames[i]?.landmarks?.ankle) continue;
        let lIdx = -1;
        for (let l = i - 1; l >= 0; l--) {
          if (!ankleBad[l] && frames[l]?.landmarks?.ankle) { lIdx = l; break; }
        }
        let rIdx = -1;
        for (let r = i + 1; r < n; r++) {
          if (!ankleBad[r] && frames[r]?.landmarks?.ankle) { rIdx = r; break; }
        }
        if (lIdx >= 0 && rIdx >= 0 && rIdx - lIdx <= 6) {
          const t = (i - lIdx) / (rIdx - lIdx);
          const aL = frames[lIdx].landmarks.ankle;
          const aR = frames[rIdx].landmarks.ankle;
          const oldA = frames[i].landmarks.ankle;
          const newX = clamp01(aL.x + (aR.x - aL.x) * t);
          const newY = clamp01(aL.y + (aR.y - aL.y) * t);
          frames[i].landmarks.ankle = { ...oldA, x: newX, y: newY };
          ankleOutliersFixed += 1;

          // Keep heel/foot coherent only when separated past median foot span
          if (frames[i].extraLandmarks && medFootDist > 4) {
            const ft = frames[i].extraLandmarks.foot;
            if (ft && Math.hypot((ft.x - newX) * width, (ft.y - newY) * height) > medFootDist * 1.9) {
              const dx = newX - oldA.x;
              const dy = newY - oldA.y;
              frames[i].extraLandmarks.foot = { ...ft, x: clamp01(ft.x + dx), y: clamp01(ft.y + dy) };
              if (frames[i].extraLandmarks.heel) {
                const hl = frames[i].extraLandmarks.heel;
                frames[i].extraLandmarks.heel = { ...hl, x: clamp01(hl.x + dx), y: clamp01(hl.y + dy) };
              }
            }
          }
        }
      }

      if (ankleOutliersFixed > 0) {
        const refreshed = fitCrankCircle(
          frames.map((f) => {
            const a = f?.landmarks?.ankle;
            return a && Number.isFinite(a.x) && Number.isFinite(a.y)
              ? { x: a.x * width, y: a.y * height }
              : null;
          })
        );
        if (refreshed) crankCircle = refreshed;
      }
    }
  }

  // 2. Soft bone-length outlier repair for knee (leaves hip bounce untouched)
  const dThigh = new Float64Array(n);
  const dShin = new Float64Array(n);
  const thighList = [];
  const shinList = [];

  for (let i = 0; i < n; i++) {
    const lms = frames[i]?.landmarks;
    if (lms?.hip && lms?.knee && lms?.ankle) {
      dThigh[i] = Math.hypot((lms.knee.x - lms.hip.x) * width, (lms.knee.y - lms.hip.y) * height);
      dShin[i] = Math.hypot((lms.ankle.x - lms.knee.x) * width, (lms.ankle.y - lms.knee.y) * height);
      thighList.push(dThigh[i]);
      shinList.push(dShin[i]);
    }
  }

  let kneeOutliersFixed = 0;
  if (thighList.length >= 6 && shinList.length >= 6) {
    const medThigh = thighList.slice().sort((a, b) => a - b)[Math.floor(thighList.length / 2)];
    const medShin = shinList.slice().sort((a, b) => a - b)[Math.floor(shinList.length / 2)];
    if (medThigh >= 10 && medShin >= 10) {
      const kneeBad = frames.map((f, idx) => {
        const lms = f?.landmarks;
        if (!lms?.hip || !lms?.knee || !lms?.ankle) return false;
        const tErr = Math.abs(dThigh[idx] - medThigh) / medThigh;
        const sErr = Math.abs(dShin[idx] - medShin) / medShin;
        return tErr > 0.26 || sErr > 0.26;
      });
      const badCount = kneeBad.filter(Boolean).length;
      if (badCount > 0 && badCount < n * 0.5) {
        for (let i = 0; i < n; i++) {
          if (!kneeBad[i]) continue;
          let lIdx = -1;
          for (let l = i - 1; l >= 0; l--) {
            if (!kneeBad[l] && frames[l]?.landmarks?.knee) { lIdx = l; break; }
          }
          let rIdx = -1;
          for (let r = i + 1; r < n; r++) {
            if (!kneeBad[r] && frames[r]?.landmarks?.knee) { rIdx = r; break; }
          }
          if (lIdx >= 0 && rIdx >= 0 && rIdx - lIdx <= 6) {
            const t = (i - lIdx) / (rIdx - lIdx);
            const kL = frames[lIdx].landmarks.knee;
            const kR = frames[rIdx].landmarks.knee;
            const candX = clamp01(kL.x + (kR.x - kL.x) * t);
            const candY = clamp01(kL.y + (kR.y - kL.y) * t);
            const hip = frames[i].landmarks.hip;
            const ankle = frames[i].landmarks.ankle;
            const newTErr = Math.abs(Math.hypot((candX - hip.x) * width, (candY - hip.y) * height) - medThigh) / medThigh;
            const newSErr = Math.abs(Math.hypot((ankle.x - candX) * width, (ankle.y - candY) * height) - medShin) / medShin;
            const curErr = Math.abs(dThigh[i] - medThigh) / medThigh + Math.abs(dShin[i] - medShin) / medShin;
            if (newTErr + newSErr < curErr) {
              frames[i].landmarks.knee = { ...frames[i].landmarks.knee, x: candX, y: candY };
              kneeOutliersFixed += 1;
            }
          }
        }
      }
    }
  }

  // 3. Fit primary Crank Circle on true Cleat / Pedal Spindle (5th metatarsal) rather than ankle
  //    (eliminates ankling radius distortion & centers the circle cleanly on the Bottom Bracket!)
  const cleatSamples = frames.map((f) => estimateCleatPoint(f));
  const nonFallbackCount = cleatSamples.filter((c) => c && c.source !== 'ankle_fallback').length;
  let primaryCircle = null;
  let primarySource = 'ankle_fallback';

  if (nonFallbackCount >= 6) {
    const cleatPtsPx = cleatSamples.map((c) =>
      c && c.source !== 'ankle_fallback' ? { x: c.x * width, y: c.y * height } : null
    );
    const cleatFit = fitCrankCircle(cleatPtsPx);
    if (cleatFit && cleatFit.r >= 12 && cleatFit.inlierRatio >= 0.45) {
      primaryCircle = cleatFit;
      const tapeCount = cleatSamples.filter((c) => c?.source === 'cleat_tape').length;
      primarySource = tapeCount >= nonFallbackCount * 0.5 ? 'cleat_tape' : 'cleat_est';
    }
  }
  if (!primaryCircle && crankCircle) {
    primaryCircle = crankCircle;
    primarySource = 'ankle_fallback';
  }

  let finalCircle = null;
  if (primaryCircle) {
    finalCircle = {
      ...primaryCircle,
      source: primarySource,
      cxNorm: primaryCircle.cx / Math.max(1, width),
      cyNorm: primaryCircle.cy / Math.max(1, height),
      rNormX: primaryCircle.r / Math.max(1, width),
      rNormY: primaryCircle.r / Math.max(1, height),
      width,
      height
    };
  }

  return {
    crankCircle: finalCircle,
    ankleOutliersFixed,
    kneeOutliersFixed,
    glitchesFixed: ankleOutliersFixed + kneeOutliersFixed
  };
}

/**
 * Shared post-processing pipeline for both uploaded video and live camera captures:
 * Clip-global locked cameraSide + multi-frame Viterbi leg-lock + optional upgraded BFS yellow-tape snap +
 * crank-orbit soft cycling physics + zero-phase Savitzky-Golay + auto-crank scale calibration.
 */
export async function finalizeSideViewClip(detections, width, height, fps, bikeType, {
  enableTapeSnap = false,
  crankLengthMm = 172.5,
  signal = null
} = {}) {
  throwIfAborted(signal);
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

  // 2. Map every frame strictly on the locked camera-side leg & hip
  const frames = [];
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
    const landmarks = Object.fromEntries(Object.entries(mapped.landmarks).map(([k, v]) => [k, { ...v }]));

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

  // 3. Multi-frame Viterbi DP leg-lock continuity solver (runs BEFORE tape snap so ROIs stay on true near leg)
  const viterbiResult = solveViterbiLegTrack(frames, lockedSide, width, height);
  for (let i = 0; i < frames.length; i++) {
    const rv = viterbiResult.resolved[i];
    if (!rv) continue;
    if (rv.swappedKnee && rv.knee && frames[i].landmarks.knee) {
      frames[i].landmarks.knee = { ...frames[i].landmarks.knee, x: rv.knee.x, y: rv.knee.y };
    }
    if (rv.swappedAnkle && rv.ankle && frames[i].landmarks.ankle) {
      frames[i].landmarks.ankle = { ...frames[i].landmarks.ankle, x: rv.ankle.x, y: rv.ankle.y };
      if (frames[i].extraLandmarks) {
        if (rv.heel) frames[i].extraLandmarks.heel = { ...rv.heel };
        if (rv.foot) frames[i].extraLandmarks.foot = { ...rv.foot };
      }
    }
  }

  // 4. Optional upgraded indoor yellow painter's tape snap with temporal velocity prediction
  let tapeCanvas = null;
  let tapeCtx = null;
  let tapeStats = null;
  const getTapeCanvas = () => {
    if (!tapeCanvas && typeof document !== 'undefined') {
      tapeCanvas = document.createElement('canvas');
      tapeCanvas.width = width;
      tapeCanvas.height = height;
      tapeCtx = tapeCanvas.getContext('2d', { willReadFrequently: true });
    }
    return tapeCanvas;
  };

  if (enableTapeSnap) {
    let prevSnapped = null;
    let prevPrevSnapped = null;
    try {
      for (let i = 0; i < frames.length; i++) {
        throwIfAborted(signal);
        const f = frames[i];
        let targetCanvas = f.image;
        let tmpBmp = null;
        try {
          if (!targetCanvas && f.blob) {
            tmpBmp = await decodeBlobToBitmap(f.blob);
            throwIfAborted(signal);
            const sc = getTapeCanvas();
            if (sc && tapeCtx && tmpBmp) {
              tapeCtx.drawImage(tmpBmp, 0, 0, width, height);
              targetCanvas = sc;
            }
          }
          if (targetCanvas) {
            const prevVel = {};
            if (prevSnapped && prevPrevSnapped) {
              for (const k of ['hip', 'knee', 'ankle', 'foot']) {
                const a = prevSnapped[k];
                const b = prevPrevSnapped[k];
                if (a?.tapeLocked && b?.tapeLocked) {
                  prevVel[k] = { vx: a.x - b.x, vy: a.y - b.y };
                }
              }
            }
            const refined = refineYellowTapeMarkers(f.landmarks, targetCanvas, f.extraLandmarks, {
              prevLandmarks: prevSnapped,
              prevVel
            });
            f.landmarks = refined;
            const snapRecord = {
              hip: refined.hip,
              knee: refined.knee,
              ankle: refined.ankle,
              foot: f.extraLandmarks?.foot || null
            };
            prevPrevSnapped = prevSnapped;
            prevSnapped = snapRecord;
          } else {
            prevPrevSnapped = prevSnapped;
            prevSnapped = null;
          }
        } finally {
          if (tmpBmp && typeof tmpBmp.close === 'function') {
            try { tmpBmp.close(); } catch (_) {}
          }
        }
      }
    } finally {
      if (tapeCanvas) {
        tapeCanvas.width = 0;
        tapeCanvas.height = 0;
      }
    }

    let hipLocks = 0, kneeLocks = 0, ankleLocks = 0, footLocks = 0, footTotal = 0;
    for (const f of frames) {
      if (f.landmarks?.hip?.tapeLocked) hipLocks += 1;
      if (f.landmarks?.knee?.tapeLocked) kneeLocks += 1;
      if (f.landmarks?.ankle?.tapeLocked) ankleLocks += 1;
      if (f.extraLandmarks?.foot) {
        footTotal += 1;
        if (f.extraLandmarks.foot.tapeLocked) footLocks += 1;
      }
    }
    const nFrames = Math.max(1, frames.length);
    const hipPct = Math.round((hipLocks / nFrames) * 100);
    const kneePct = Math.round((kneeLocks / nFrames) * 100);
    const anklePct = Math.round((ankleLocks / nFrames) * 100);
    const footPct = footTotal > 0 ? Math.round((footLocks / footTotal) * 100) : 0;
    const totalPossible = nFrames * 3 + footTotal;
    const overallPct = Math.round(((hipLocks + kneeLocks + ankleLocks + footLocks) / Math.max(1, totalPossible)) * 100);
    tapeStats = { hipPct, kneePct, anklePct, footPct, overallPct };
  }

  // 5. Bare-kit soft cycling physics regularization (crank circle outlier repair + knee bone guard)
  const physicsResult = applySoftCyclingPhysics(frames, width, height);

  // 6. Spike-only 1-frame outlier guard for upper-body joints before Savitzky-Golay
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

  // 7. Zero-Phase Quadratic Savitzky-Golay smoothing (0 ms lag, preserves BDC/TDC & hip bounce)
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

  // 8. Sanity-checked Auto-Crank mm/px estimate from fitted crank radius
  let autoScaleMmPerPx = null;
  const cc = physicsResult.crankCircle;
  const crankLen = Number.isFinite(crankLengthMm) && crankLengthMm >= 145 && crankLengthMm <= 190
    ? crankLengthMm
    : 172.5;
  if (cc && cc.r >= 15 && cc.inlierRatio >= 0.55) {
    const candMmPerPx = crankLen / cc.r;
    const shinPxList = [];
    for (const f of frames) {
      const k = f.landmarks?.knee;
      const a = f.landmarks?.ankle;
      if (k && a) shinPxList.push(Math.hypot((a.x - k.x) * width, (a.y - k.y) * height));
    }
    const medShinPx = shinPxList.length
      ? shinPxList.slice().sort((a, b) => a - b)[Math.floor(shinPxList.length / 2)]
      : 0;
    const shinEst = medShinPx >= 20 ? 420 / medShinPx : null;
    if (!shinEst || (candMmPerPx >= shinEst * 0.55 && candMmPerPx <= shinEst * 1.75)) {
      autoScaleMmPerPx = Math.round(candMmPerPx * 1000) / 1000;
    }
  }

  const trackingStats = {
    viterbiSwapsFixed: viterbiResult.swapsFixed,
    kneeSwapsFixed: viterbiResult.kneeSwapsFixed,
    ankleSwapsFixed: viterbiResult.ankleSwapsFixed,
    physicsGlitchesFixed: physicsResult.glitchesFixed,
    ankleOutliersFixed: physicsResult.ankleOutliersFixed,
    kneeOutliersFixed: physicsResult.kneeOutliersFixed,
    crankCircle: cc,
    autoScaleMmPerPx,
    autoScaleCrankMm: crankLen,
    tapeStats
  };

  const cleanFrames = frames.map(({ _rawPose, ...rest }) => rest);
  const summary = computeDynamicSummary(cleanFrames, bikeType, width, height, lockedFacing);
  const clockProfile = computePedalClockProfile(cleanFrames, cc, width, height, lockedFacing, null);
  const trails = buildMotionTrails(cleanFrames);
  const store = createFrameStore(cleanFrames);

  return {
    frames: cleanFrames,
    width,
    height,
    facingRight: lockedFacing,
    cameraSide: lockedSide,
    fps,
    summary,
    crankCircle: cc,
    clockProfile,
    trails,
    trackingStats,
    ...store
  };
}

function buildMotionTrails(frames) {
  if (!Array.isArray(frames) || frames.length < 3) return null;
  const hip = [];
  const knee = [];
  const cleat = [];
  for (const f of frames) {
    if (f?.landmarks?.hip) hip.push({ x: f.landmarks.hip.x, y: f.landmarks.hip.y });
    if (f?.landmarks?.knee) knee.push({ x: f.landmarks.knee.x, y: f.landmarks.knee.y });
    const cp = estimateCleatPoint(f);
    if (cp) cleat.push({ x: cp.x, y: cp.y });
  }
  return { hip, knee, cleat };
}

/**
 * High-Specificity Indoor-LED HSV + Chroma-Dominance + Connected-Component BFS Yellow Tape Auto-Snap
 * (H: 34°–78°, S >= 0.34, adaptive V, min(R,G)-B >= 28, compact blob filter, temporal prediction with leash).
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

function snapSingleTapePoint(pt, ctx, w, h, radius, predNorm = null) {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return pt;
  try {
    const anchorX = pt.x * w;
    const anchorY = pt.y * h;
    let searchX = anchorX;
    let searchY = anchorY;
    let predPxX = anchorX;
    let predPxY = anchorY;

    if (predNorm && Number.isFinite(predNorm.x) && Number.isFinite(predNorm.y)) {
      predPxX = predNorm.x * w;
      predPxY = predNorm.y * h;
      const dx = predPxX - anchorX;
      const dy = predPxY - anchorY;
      const d = Math.hypot(dx, dy);
      const maxShift = radius * 0.9;
      if (d > maxShift && d > 1e-5) {
        searchX = anchorX + (dx / d) * maxShift;
        searchY = anchorY + (dy / d) * maxShift;
      } else {
        searchX = predPxX;
        searchY = predPxY;
      }
    }

    const cx = Math.round(searchX);
    const cy = Math.round(searchY);
    const sx = Math.max(0, cx - radius);
    const sy = Math.max(0, cy - radius);
    const sw = Math.min(w - sx, radius * 2);
    const sh = Math.min(h - sy, radius * 2);
    if (sw < 4 || sh < 4) return { ...pt };

    const data = ctx.getImageData(sx, sy, sw, sh).data;
    const totalPx = sw * sh;
    let vSum = 0;
    for (let i = 0; i < data.length; i += 4) {
      vSum += Math.max(data[i], data[i + 1], data[i + 2]) / 255;
    }
    const adaptiveMinV = Math.max(0.38, Math.min(0.66, (vSum / Math.max(1, totalPx)) + 0.09));

    const mask = new Uint8Array(totalPx);
    const weights = new Float32Array(totalPx);
    let anyMatch = 0;
    for (let py = 0; py < sh; py++) {
      const rowOff = py * sw;
      for (let px = 0; px < sw; px++) {
        const pIdx = rowOff + px;
        const idx = pIdx * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        if (Math.min(r, g) - b < 28) continue;
        const { h: hue, s: sat, v: val } = rgbToHsv(r, g, b);
        if (hue >= 34 && hue <= 78 && sat >= 0.34 && val >= adaptiveMinV) {
          mask[pIdx] = 1;
          weights[pIdx] = sat * val;
          anyMatch += 1;
        }
      }
    }
    if (anyMatch < 8) return { ...pt };

    // Connected-component 4-neighbor BFS to isolate compact tape dot & reject strips/patches
    const visited = new Uint8Array(totalPx);
    const queue = new Int32Array(totalPx);
    let bestComp = null;
    let bestScore = -1;

    for (let start = 0; start < totalPx; start++) {
      if (!mask[start] || visited[start]) continue;
      visited[start] = 1;
      let qHead = 0;
      let qTail = 0;
      queue[qTail++] = start;

      let count = 0;
      let wSumX = 0;
      let wSumY = 0;
      let weightTotal = 0;
      let minX = sw, maxX = -1, minY = sh, maxY = -1;

      while (qHead < qTail) {
        const cur = queue[qHead++];
        const px = cur % sw;
        const py = (cur - px) / sw;
        const wt = weights[cur];
        count += 1;
        wSumX += (sx + px) * wt;
        wSumY += (sy + py) * wt;
        weightTotal += wt;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        if (px > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[qTail++] = cur - 1;
        }
        if (px + 1 < sw && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[qTail++] = cur + 1;
        }
        if (py > 0 && mask[cur - sw] && !visited[cur - sw]) {
          visited[cur - sw] = 1;
          queue[qTail++] = cur - sw;
        }
        if (py + 1 < sh && mask[cur + sw] && !visited[cur + sw]) {
          visited[cur + sw] = 1;
          queue[qTail++] = cur + sw;
        }
      }

      if (count < 8 || count > totalPx * 0.25 || weightTotal <= 0) continue;
      const compW = maxX - minX + 1;
      const compH = maxY - minY + 1;
      if (
        (compW > sw * 0.68 && compW > compH * 2.5) ||
        (compH > sh * 0.68 && compH > compW * 2.5)
      ) {
        continue;
      }

      const candCx = wSumX / weightTotal;
      const candCy = wSumY / weightTotal;
      // Leash final centroid strictly within range of MediaPipe anchor
      if (Math.hypot(candCx - anchorX, candCy - anchorY) > radius * 1.45) continue;

      const distToPred = Math.hypot(candCx - predPxX, candCy - predPxY);
      const score = weightTotal / (1 + (distToPred / Math.max(4, radius)) * 1.8);
      if (score > bestScore) {
        bestScore = score;
        bestComp = { x: candCx, y: candCy };
      }
    }

    if (bestComp) {
      return {
        ...pt,
        x: clamp01(bestComp.x / w),
        y: clamp01(bestComp.y / h),
        tapeLocked: true
      };
    }
  } catch (_) {}
  return { ...pt };
}

export function refineYellowTapeMarkers(landmarks, canvasEl, extraLandmarks = null, {
  roiPx = null,
  prevLandmarks = null,
  prevVel = null
} = {}) {
  if (!landmarks || !canvasEl || typeof canvasEl.getContext !== 'function') return landmarks;
  const w = canvasEl.width;
  const h = canvasEl.height;
  if (!w || !h) return landmarks;
  const ctx = canvasEl.getContext('2d', { willReadFrequently: true });
  const minDim = Math.min(w, h);
  const getRadius = (k) => {
    if (Number.isFinite(roiPx) && roiPx >= 6) return Math.round(roiPx);
    if (k === 'hip' || k === 'foot') return Math.max(12, Math.round(minDim * 0.045));
    return Math.max(10, Math.round(minDim * 0.038));
  };
  const getPred = (k) => {
    const prevPt = prevLandmarks?.[k];
    if (!prevPt?.tapeLocked) return null;
    const v = prevVel?.[k];
    if (v && Number.isFinite(v.vx) && Number.isFinite(v.vy)) {
      return { x: prevPt.x + v.vx, y: prevPt.y + v.vy };
    }
    return { x: prevPt.x, y: prevPt.y };
  };

  const out = {};
  for (const k of LANDMARK_ORDER) {
    const pt = landmarks[k];
    if (!pt) continue;
    if (k === 'hip' || k === 'knee' || k === 'ankle') {
      out[k] = snapSingleTapePoint(pt, ctx, w, h, getRadius(k), getPred(k));
    } else {
      out[k] = { ...pt };
    }
  }
  if (extraLandmarks && extraLandmarks.foot) {
    extraLandmarks.foot = snapSingleTapePoint(extraLandmarks.foot, ctx, w, h, getRadius('foot'), getPred('foot'));
  }
  return out;
}

/**
 * Analyze pre-captured 30 fps frames (from the Solo Camera Studio) directly 1:1 through
 * native MediaPipe VIDEO mode (`detectForVideo`), supporting up to 450 frames (15 s @ 30 fps).
 */
export async function analyzeCapturedFrames(rawFrames, width, height, poseService, {
  fps = 30,
  bikeType = 'indoor_trainer',
  enableTapeSnap = false,
  crankLengthMm = 172.5,
  cameraRollDeg = null,
  signal = null,
  onProgress
} = {}) {
  throwIfAborted(signal);
  const usable = rawFrames.filter((rf) => rf && (rf.blob || rf.image || rf.trackImage));
  const selected =
    usable.length > MAX_VIDEO_FRAMES
      ? usable.filter((_, i) => i % Math.ceil(usable.length / MAX_VIDEO_FRAMES) === 0).slice(0, MAX_VIDEO_FRAMES)
      : usable;

  const detections = [];
  const total = selected.length;

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    const rf = selected[i];
    let bmp = null;
    let img = rf.image || rf.trackImage || null;
    try {
      if (!img && rf.blob) {
        bmp = await decodeBlobToBitmap(rf.blob);
        throwIfAborted(signal);
        img = bmp;
      }
      if (!img) continue;
      const res = await poseService.detect(img, {
        includeRawPose: true,
        useVideoMode: true,
        timestampMs: Math.round((rf.timeSec ?? i / fps) * 1000),
        resetVideoTrack: i === 0,
        maxDim: 640
      });
      throwIfAborted(signal);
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

  throwIfAborted(signal);
  if (detections.length < 3) {
    throw new Error('Could not detect a clear side-view cyclist across enough frames. Ensure your full body is inside the framing guide.');
  }

  const clip = await finalizeSideViewClip(detections, width, height, fps, bikeType, {
    enableTapeSnap,
    crankLengthMm,
    signal
  });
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
  signal = null,
  onProgress
} = {}) {
  throwIfAborted(signal);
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
      throwIfAborted(signal);
      const rf = rawFrames[i];
      let bmp = null;
      let img = rf.image || rf.trackImage || null;
      try {
        if (!img && rf.blob) {
          bmp = await decodeBlobToBitmap(rf.blob);
          throwIfAborted(signal);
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
        throwIfAborted(signal);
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
  maxSeconds = MAX_VIDEO_SECONDS,
  bikeType = 'road_endurance',
  signal = null,
  onProgress
} = {}) {
  throwIfAborted(signal);
  const { rawFrames, fps: effectiveFps } = await extractVideoFrames30fps(fileOrBlob, {
    fps,
    maxSeconds,
    signal,
    onExtractProgress: (ratio, cur, total) => {
      const hintTotal = Number.isFinite(total) && total > 0 ? total : rawCountHint(maxSeconds, fps);
      const hintCur = Number.isFinite(cur) ? cur : Math.round(ratio * hintTotal);
      if (onProgress) onProgress(ratio * 0.25, hintCur, hintTotal);
    }
  });
  return await analyzeRearViewFrames(rawFrames, poseService, {
    fps: effectiveFps,
    bikeType,
    signal,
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
 * Cleat/pedal spindle traces a true circular crank orbit around the Bottom Bracket.
 */
export function createDynamicDemoClip(bikeType = 'indoor_trainer', backdropImg = null, crankLengthMm = 172.5) {
  const w = backdropImg ? (backdropImg.naturalWidth || backdropImg.width || 960) : 640;
  const h = backdropImg ? (backdropImg.naturalHeight || backdropImg.height || 536) : 420;
  const totalFrames = 210;
  const fps = 30;
  const frames = [];

  // Shared single backdrop canvas (1 texture for all 210 frames)
  let sharedCanvas = null;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    sharedCanvas = document.createElement('canvas');
    sharedCanvas.width = w;
    sharedCanvas.height = h;
    const sg = sharedCanvas.getContext('2d');
    if (sg) {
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
    }
  }

  // Calibrated to images/cyclist-tape-guide.jpg (16:9) when backdropImg is provided
  // Tuned as a realistic slightly-low-saddle rider (~43° peak ext, Fit Score ~75) so What-If Auto-Dial visibly dials into 90+
  const hipBase = backdropImg ? { x: 0.406, y: 0.375 } : { x: 0.36, y: 0.38 };
  const shBase  = backdropImg ? { x: 0.552, y: 0.145 } : { x: 0.50, y: 0.16 };
  const elBase  = backdropImg ? { x: 0.594, y: 0.312 } : { x: 0.56, y: 0.31 };
  const wrBase  = backdropImg ? { x: 0.664, y: 0.428 } : { x: 0.64, y: 0.42 };
  const bbPx    = backdropImg ? { x: 0.482 * w, y: 0.742 * h } : { x: 0.46 * w, y: 0.74 * h };
  const crankRPx = Math.round(h * (backdropImg ? 0.106 : 0.112));
  const footLenPx = crankRPx * 0.64;
  const lThighPx = Math.round(h * (backdropImg ? 0.238 : 0.232));
  const lShinPx  = Math.round(h * (backdropImg ? 0.234 : 0.228));

  for (let i = 0; i < totalFrames; i++) {
    const phase = (i / (totalFrames - 1)) * Math.PI * 19.3; // ~9.65 steady revolutions over 7.0s (~83 RPM, non-phase-locked to 30fps)
    const hipY = hipBase.y + Math.sin(phase) * 0.0022;
    const hip = { x: hipBase.x, y: hipY, label: 'Hip', source: 'ai', confidence: 0.96 };
    const shoulder = { x: shBase.x, y: shBase.y + Math.sin(phase) * 0.001, label: 'Shoulder', source: 'ai', confidence: 0.95 };
    const elbow = { x: elBase.x, y: elBase.y + Math.sin(phase) * 0.0008, label: 'Elbow', source: 'ai', confidence: 0.94 };
    const wrist = { x: wrBase.x, y: wrBase.y, label: 'Wrist', source: 'ai', confidence: 0.97 };

    // True Cleat / Pedal Spindle traces an exact circle around Bottom Bracket!
    const cleatPxX = bbPx.x + Math.cos(phase) * crankRPx;
    const cleatPxY = bbPx.y + Math.sin(phase) * crankRPx;

    // Realistic shoe pitch (~10° ± 3° natural ankling pivoting around cleat so ankle range stays ~14–16°)
    const footPitchRad = ((10 + Math.sin(phase) * 3.0) * Math.PI) / 180;
    const anklePxX = cleatPxX - Math.cos(footPitchRad) * footLenPx;
    const anklePxY = cleatPxY - Math.sin(footPitchRad) * footLenPx - crankRPx * 0.1;
    const heelPxX = cleatPxX - Math.cos(footPitchRad) * (footLenPx * 1.18);
    const heelPxY = cleatPxY - Math.sin(footPitchRad) * (footLenPx * 1.18);
    const toePxX = cleatPxX + Math.cos(footPitchRad) * (footLenPx * 0.55);
    const toePxY = cleatPxY + Math.sin(footPitchRad) * (footLenPx * 0.55);

    const ankle = {
      x: clamp01(anklePxX / w),
      y: clamp01(anklePxY / h),
      label: 'Ankle',
      source: 'ai',
      confidence: 0.95
    };
    const heel = {
      x: clamp01(heelPxX / w),
      y: clamp01(heelPxY / h),
      visibility: 0.94
    };
    const foot = {
      x: clamp01(toePxX / w),
      y: clamp01(toePxY / h),
      visibility: 0.95
    };

    // Exact 2-bone IK knee forward (+x) for rock-solid demo repeatability (SD < 1°)
    const hx = hip.x * w;
    const hy = hip.y * h;
    const ax = ankle.x * w;
    const ay = ankle.y * h;
    const dx = ax - hx;
    const dy = ay - hy;
    const d = Math.max(20, Math.min(lThighPx + lShinPx - 3, Math.hypot(dx, dy)));
    const aProj = (lThighPx * lThighPx - lShinPx * lShinPx + d * d) / (2 * d);
    const hProj = Math.sqrt(Math.max(1, lThighPx * lThighPx - aProj * aProj));
    const ux = dx / d;
    const uy = dy / d;
    const kneePxX = hx + ux * aProj + uy * hProj;
    const kneePxY = hy + uy * aProj - ux * hProj;

    const knee = {
      x: clamp01(kneePxX / w),
      y: clamp01(kneePxY / h),
      label: 'Knee',
      source: 'ai',
      confidence: 0.97
    };

    frames.push({
      timeSec: Math.round((i / fps) * 1000) / 1000,
      image: sharedCanvas,
      landmarks: { wrist, elbow, shoulder, hip, knee, ankle },
      extraLandmarks: { heel, foot },
      facingRight: true
    });
  }

  const summary = computeDynamicSummary(frames, bikeType, w, h, true);
  const demoCleatPts = frames.map((f) => {
    const cp = estimateCleatPoint(f);
    return cp ? { x: cp.x * w, y: cp.y * h } : null;
  });
  const demoCircleRaw = fitCrankCircle(demoCleatPts);
  const crankCircle = demoCircleRaw
    ? {
        ...demoCircleRaw,
        source: 'cleat_est',
        cxNorm: demoCircleRaw.cx / Math.max(1, w),
        cyNorm: demoCircleRaw.cy / Math.max(1, h),
        rNormX: demoCircleRaw.r / Math.max(1, w),
        rNormY: demoCircleRaw.r / Math.max(1, h),
        width: w,
        height: h
      }
    : null;
  const crankLen = Number.isFinite(crankLengthMm) && crankLengthMm >= 145 && crankLengthMm <= 190
    ? crankLengthMm
    : 172.5;
  const autoScaleMmPerPx = crankCircle && crankCircle.r >= 15 && crankCircle.inlierRatio >= 0.55
    ? Math.round((crankLen / crankCircle.r) * 1000) / 1000
    : null;
  const clockProfile = computePedalClockProfile(frames, crankCircle, w, h, true, null);
  const trails = buildMotionTrails(frames);
  const trackingStats = {
    viterbiSwapsFixed: 0,
    kneeSwapsFixed: 0,
    ankleSwapsFixed: 0,
    physicsGlitchesFixed: 0,
    ankleOutliersFixed: 0,
    kneeOutliersFixed: 0,
    crankCircle,
    autoScaleMmPerPx,
    autoScaleCrankMm: crankLen,
    tapeStats: null
  };
  const store = createFrameStore(frames);
  return {
    frames,
    width: w,
    height: h,
    facingRight: true,
    fps,
    summary,
    crankCircle,
    clockProfile,
    trails,
    trackingStats,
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

/**
 * Draw a 360° Pedal-Stroke Polar Clock diagram showing exact crank angles where
 * Peak Extension (BDC) and Min Closed Hip (TDC) occur, plus Knee Extension & Foot Pitch profile.
 */
export function drawPedalClockChart(canvas, clockProfile, currentClockDeg = null, bikeType = 'indoor_trainer') {
  if (!canvas || !clockProfile || !Array.isArray(clockProfile.sectors)) return;
  const ctx = canvas.getContext('2d');
  const w = Math.max(240, canvas.clientWidth || 320);
  const h = 176;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  canvas.style.height = `${h}px`;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // Dark Forest Carbon backdrop
  ctx.fillStyle = '#0c120f';
  ctx.fillRect(0, 0, w, h);

  const cx = Math.min(w * 0.25, 84);
  const cy = h * 0.52;
  const outerR = Math.min(cx - 20, h * 0.35, 56);
  const innerR = outerR * 0.34;
  const degToRad = (deg) => ((deg - 90) * Math.PI) / 180; // 0° = 12 o'clock top

  // Target knee extension ring band (normalized: 120° flex = innerR, 20° flex = outerR)
  const kneeToR = (deg) => {
    const clamped = Math.max(20, Math.min(125, deg));
    const norm = (125 - clamped) / 105; // straighter leg -> larger radius
    return innerR + norm * (outerR - innerR);
  };

  const dynTg = getDisciplineTargets(bikeType, true);
  const tgRMin = kneeToR(dynTg.kneeFlex.max);
  const tgRMax = kneeToR(dynTg.kneeFlex.min);
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, tgRMax, 0, Math.PI * 2);
  ctx.arc(cx, cy, tgRMin, 0, Math.PI * 2, true);
  ctx.fillStyle = 'rgba(47, 179, 115, 0.14)';
  ctx.fill();
  ctx.restore();

  // Concentric reference rings + 12/3/6/9 crosshairs
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 1;
  for (const frac of [0.34, 0.67, 1.0]) {
    ctx.beginPath();
    ctx.arc(cx, cy, outerR * frac, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(cx, cy - outerR - 4);
  ctx.lineTo(cx, cy + outerR + 4);
  ctx.moveTo(cx - outerR - 4, cy);
  ctx.lineTo(cx + outerR + 4, cy);
  ctx.stroke();

  // Clock labels (12, 3, 6, 9)
  ctx.fillStyle = '#98a89f';
  ctx.font = '600 9px ui-monospace, monospace';
  ctx.textAlign = 'center';
  ctx.fillText('12h', cx, cy - outerR - 6);
  ctx.fillText('6h', cx, cy + outerR + 12);
  ctx.textAlign = 'left';
  ctx.fillText('3h', cx + outerR + 6, cy + 3);
  ctx.textAlign = 'right';
  ctx.fillText('9h', cx - outerR - 6, cy + 3);
  ctx.textAlign = 'left';

  // Plot closed polar polygon of Knee Extension around the 360° crank circle
  const validSectors = clockProfile.sectors.filter((s) => Number.isFinite(s.kneeFlex));
  if (validSectors.length >= 4) {
    ctx.beginPath();
    validSectors.forEach((s, idx) => {
      const r = kneeToR(s.kneeFlex);
      const a = degToRad(s.angleDeg);
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (idx === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(74, 222, 128, 0.16)';
    ctx.fill();
    ctx.strokeStyle = '#4ade80';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // Highlight Peak Extension clock angle (green dot) & Min Closed Hip angle (amber dot)
  const drawClockMarker = (deg, color) => {
    if (!Number.isFinite(deg)) return;
    const a = degToRad(deg);
    const px = cx + Math.cos(a) * outerR;
    const py = cy + Math.sin(a) * outerR;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(px, py);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(px, py, 4, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = '#0c120f';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  };

  drawClockMarker(clockProfile.peakExtClockDeg, '#4ade80');
  drawClockMarker(clockProfile.minHipClockDeg, '#f59e0b');

  // Optional live crank angle hand
  if (Number.isFinite(currentClockDeg)) {
    const a = degToRad(currentClockDeg);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(a) * (outerR - 3), cy + Math.sin(a) * (outerR - 3));
    ctx.stroke();
  }

  // Right-side telemetry panel (clean readable summary with strict maxWidth clamping)
  const rx = Math.max(cx + outerR + 24, w * 0.45);
  const maxW = Math.max(70, w - rx - 10);
  ctx.fillStyle = '#e5ece8';
  ctx.font = 'bold 11px system-ui, -apple-system, sans-serif';
  ctx.fillText(t('polarTitle'), rx, 26, maxW);

  ctx.fillStyle = '#98a89f';
  ctx.font = '600 9.5px ui-monospace, monospace';
  const srcKey =
    clockProfile.orbitSource === 'cleat_tape'
      ? 'polarSrcTape'
      : clockProfile.orbitSource === 'cleat_est'
        ? 'polarSrcCleat'
        : 'polarSrcAnkle';
  ctx.fillText(t(srcKey), rx, 42, maxW);

  // Peak Ext readout
  ctx.fillStyle = '#4ade80';
  ctx.font = 'bold 10.5px ui-monospace, monospace';
  ctx.fillText(`● ${t('polarPeakExt', { deg: Math.round(clockProfile.peakExtClockDeg), clock: clockProfile.peakExtClockLabel })}`, rx, 72, maxW);
  ctx.fillStyle = '#98a89f';
  ctx.font = '500 9.5px system-ui, -apple-system, sans-serif';
  ctx.fillText(t('polarPeakExtHint'), rx + 8, 86, maxW - 8);

  // Min Hip readout
  ctx.fillStyle = '#f59e0b';
  ctx.font = 'bold 10.5px ui-monospace, monospace';
  ctx.fillText(`● ${t('polarMinHip', { deg: Math.round(clockProfile.minHipClockDeg), clock: clockProfile.minHipClockLabel })}`, rx, 114, maxW);
  ctx.fillStyle = '#98a89f';
  ctx.font = '500 9.5px system-ui, -apple-system, sans-serif';
  ctx.fillText(t('polarMinHipHint'), rx + 8, 128, maxW - 8);

  // Coverage footer
  const covPct = Math.round((clockProfile.coveredSectors / 24) * 100);
  ctx.fillStyle = '#6f8578';
  ctx.font = '600 9.5px ui-monospace, monospace';
  ctx.fillText(t('polarCoverage', { pct: covPct }), rx, 156, maxW);
}

