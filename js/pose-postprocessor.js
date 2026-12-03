/**
 * VeloFit On-Device Pose Post-Processor (Pure, Zero-DOM, Zero-WASM ES Module)
 *
 * Converts raw MediaPipe PoseLandmarker 33-landmark output into VeloFit's
 * 6 anatomical bike-fit pins with camera-side selection, multi-cue facing
 * direction detection, confidence tiers, and photo-quality sanity hints.
 */

export const SIDE_INDICES = Object.freeze({
  left: Object.freeze({
    shoulder: 11,
    elbow: 13,
    wrist: 15,
    hip: 23,
    knee: 25,
    ankle: 27,
    ear: 7,
    heel: 29,
    foot: 31,
  }),
  right: Object.freeze({
    shoulder: 12,
    elbow: 14,
    wrist: 16,
    hip: 24,
    knee: 26,
    ankle: 28,
    ear: 8,
    heel: 30,
    foot: 32,
  }),
});

export const CORE_KEYS = Object.freeze([
  'wrist',
  'elbow',
  'shoulder',
  'hip',
  'knee',
  'ankle',
]);

export const CONFIDENCE_THRESHOLDS = Object.freeze({
  HIGH: 0.70,
  MODERATE: 0.40,
});

// Lower-body joints are weighted higher because they have the clearest near/far separation in side-view cycling.
const SIDE_WEIGHTS = Object.freeze({
  shoulder: 1.0,
  elbow: 1.2,
  wrist: 1.0,
  hip: 1.0,
  knee: 1.5,
  ankle: 1.5,
});

// Facing-right anatomical template fallback (clamped to [0.02, 0.98]) used only when a joint is non-finite
// and cannot be interpolated between two finite neighbors.
const DEFAULT_TEMPLATE_RIGHT = Object.freeze({
  wrist: { x: 0.72, y: 0.42 },
  elbow: { x: 0.62, y: 0.40 },
  shoulder: { x: 0.56, y: 0.28 },
  hip: { x: 0.37, y: 0.45 },
  knee: { x: 0.47, y: 0.65 },
  ankle: { x: 0.42, y: 0.85 },
});

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Choose camera-facing anatomical side ('left' | 'right').
 * Combines 60% z-depth (worldLandmarks.z if available, else landmarks.z) and 40% visibility.
 * NEVER uses `presence`, which remains ~0.99 on both near and occluded far sides.
 *
 * @param {Array<{x:number, y:number, z?:number, visibility?:number}>} landmarks
 * @param {Array<{x?:number, y?:number, z?:number, visibility?:number}>} [worldLandmarks]
 * @returns {{ cameraSide: 'left'|'right', sideConfidence: number, meanVisDiff: number, meanZDiff: number }}
 */
export function selectCameraSide(landmarks, worldLandmarks) {
  if (!Array.isArray(landmarks) || landmarks.length < 29) {
    return {
      cameraSide: 'right',
      sideConfidence: 0,
      meanVisDiff: 0,
      meanZDiff: 0,
    };
  }

  const hasWorld = Array.isArray(worldLandmarks) && worldLandmarks.length >= 29;
  let visDiff = 0; // positive => right more visible; negative => left more visible
  let zDiff = 0;   // positive => right closer (smaller z); negative => left closer
  let weightSum = 0;

  for (const key of CORE_KEYS) {
    const w = SIDE_WEIGHTS[key];
    const leftIdx = SIDE_INDICES.left[key];
    const rightIdx = SIDE_INDICES.right[key];

    const L = landmarks[leftIdx];
    const R = landmarks[rightIdx];
    const wL = (hasWorld && worldLandmarks[leftIdx]) ? worldLandmarks[leftIdx] : L;
    const wR = (hasWorld && worldLandmarks[rightIdx]) ? worldLandmarks[rightIdx] : R;

    const lVis = clamp(finiteOr(L?.visibility, 0), 0, 1);
    const rVis = clamp(finiteOr(R?.visibility, 0), 0, 1);
    visDiff += w * (rVis - lVis);

    const lZ = finiteOr(wL?.z, 0);
    const rZ = finiteOr(wR?.z, 0);
    // Clamp per-joint z delta to [-0.5, 0.5] so a single noisy outlier cannot dominate
    const dz = clamp(lZ - rZ, -0.5, 0.5);
    zDiff += w * dz;
    weightSum += w;
  }

  const meanVisDiff = visDiff / weightSum; // [-1, 1]
  const meanZDiff = zDiff / weightSum;     // [-0.5, 0.5]
  // Scale zDiff by 2.0 to match visibility scale; 60% z-depth + 40% visibility
  const score = 0.6 * (meanZDiff * 2.0) + 0.4 * meanVisDiff;

  return {
    cameraSide: score >= 0 ? 'right' : 'left',
    sideConfidence: clamp(Math.abs(score) * 2.5, 0, 1),
    meanVisDiff,
    meanZDiff,
  };
}

/**
 * Determine screen facing direction (`facingRight: boolean`) using weighted multi-cue
 * horizontal vectors so upright bikes and mirrored selfies are handled accurately.
 *
 * @param {Array<{x:number, y:number, visibility?:number}>} landmarks
 * @param {'left'|'right'} cameraSide
 * @returns {{ facingRight: boolean, vote: number, isMirroredOrAmbiguous: boolean }}
 */
export function detectFacingRight(landmarks, cameraSide) {
  const side = cameraSide === 'left' ? 'left' : 'right';
  if (!Array.isArray(landmarks) || landmarks.length < 29) {
    return {
      facingRight: side === 'right',
      vote: 0,
      isMirroredOrAmbiguous: false,
    };
  }

  const idx = SIDE_INDICES[side];
  const nose = landmarks[0];
  const ear = landmarks[idx.ear];
  const sh = landmarks[idx.shoulder];
  const wr = landmarks[idx.wrist];
  const hip = landmarks[idx.hip];
  const heel = landmarks[idx.heel];
  const foot = landmarks[idx.foot];

  let vote = 0;

  // Cue 1 (strongest on both upright & aero bikes): Foot vector (toe ahead of heel)
  if (
    foot && heel &&
    Number.isFinite(foot.x) && Number.isFinite(heel.x) &&
    finiteOr(foot.visibility, 0) >= 0.4 && finiteOr(heel.visibility, 0) >= 0.4
  ) {
    const dxFoot = foot.x - heel.x;
    if (Math.abs(dxFoot) > 0.015) {
      vote += Math.sign(dxFoot) * 3.0;
    }
  }

  // Cue 2: Head profile vector (nose ahead of camera-side ear)
  if (
    nose && ear &&
    Number.isFinite(nose.x) && Number.isFinite(ear.x) &&
    finiteOr(nose.visibility, 0) >= 0.5 && finiteOr(ear.visibility, 0) >= 0.5
  ) {
    const dxHead = nose.x - ear.x;
    if (Math.abs(dxHead) > 0.010) {
      vote += Math.sign(dxHead) * 2.5;
    }
  }

  // Cue 3: Cockpit reach vector (wrist ahead of hip)
  if (
    wr && hip &&
    Number.isFinite(wr.x) && Number.isFinite(hip.x) &&
    finiteOr(wr.visibility, 0) >= 0.4 && finiteOr(hip.visibility, 0) >= 0.4
  ) {
    const dxReach = wr.x - hip.x;
    if (Math.abs(dxReach) > 0.030) {
      vote += Math.sign(dxReach) * 2.0;
    }
  }

  // Cue 4: Torso lean vector (shoulder ahead of hip)
  if (
    sh && hip &&
    Number.isFinite(sh.x) && Number.isFinite(hip.x) &&
    finiteOr(sh.visibility, 0) >= 0.4 && finiteOr(hip.visibility, 0) >= 0.4
  ) {
    const dxTorso = sh.x - hip.x;
    if (Math.abs(dxTorso) > 0.025) {
      vote += Math.sign(dxTorso) * 1.5;
    }
  }

  // Fallback to sagittal anatomical correspondence if cues tie or are occluded
  const facingRight = Math.abs(vote) > 0.5 ? vote > 0 : side === 'right';
  const expectedSide = facingRight ? 'right' : 'left';
  const isMirroredOrAmbiguous = side !== expectedSide;

  return { facingRight, vote, isMirroredOrAmbiguous };
}

/**
 * Map a visibility score into VeloFit's 3 confidence tiers.
 *
 * @param {number} visibility
 * @returns {'high'|'moderate'|'low'}
 */
export function computeConfidenceTier(visibility) {
  if (!Number.isFinite(visibility)) return 'low';
  if (visibility >= CONFIDENCE_THRESHOLDS.HIGH) return 'high';
  if (visibility >= CONFIDENCE_THRESHOLDS.MODERATE) return 'moderate';
  return 'low';
}

/**
 * Evaluate non-blocking photo-quality sanity checks (unit-neutral copy).
 *
 * @param {Array<{x:number, y:number, visibility?:number}>} landmarks
 * @param {'left'|'right'} cameraSide
 * @param {boolean} facingRight
 * @param {number} imageWidth
 * @param {number} imageHeight
 * @returns {{ hints: Array<{ code: string, message: string }> }}
 */
export function evaluatePhotoSanity(landmarks, cameraSide, facingRight, imageWidth, imageHeight) {
  const hints = [];
  if (!Array.isArray(landmarks) || landmarks.length < 29) {
    return { hints };
  }

  const side = cameraSide === 'left' ? 'left' : 'right';
  const otherSide = side === 'left' ? 'right' : 'left';
  const idx = SIDE_INDICES[side];
  const otherIdx = SIDE_INDICES[otherSide];

  // 1. Crank-at-6-o'clock (BDC) check
  const camAnkle = landmarks[idx.ankle];
  const oppAnkle = landmarks[otherIdx.ankle];
  if (
    camAnkle && oppAnkle &&
    Number.isFinite(camAnkle.y) && Number.isFinite(oppAnkle.y) &&
    finiteOr(camAnkle.visibility, 0) >= 0.35 && finiteOr(oppAnkle.visibility, 0) >= 0.35
  ) {
    if (oppAnkle.y - camAnkle.y > 0.06) {
      hints.push({
        code: 'CRANK_NOT_BDC',
        message: "Tip: Camera-side foot looks raised — for accurate knee flexion, stop with the camera-side pedal at 6 o'clock.",
      });
    }
  }

  // 2. Ankle tilt / pitch check
  const heel = landmarks[idx.heel];
  const foot = landmarks[idx.foot];
  const validDims = Number.isFinite(imageWidth) && imageWidth > 0 && Number.isFinite(imageHeight) && imageHeight > 0;
  if (
    validDims && heel && foot &&
    Number.isFinite(heel.x) && Number.isFinite(heel.y) &&
    Number.isFinite(foot.x) && Number.isFinite(foot.y) &&
    finiteOr(heel.visibility, 0) >= 0.50 && finiteOr(foot.visibility, 0) >= 0.50
  ) {
    const dx = (foot.x - heel.x) * imageWidth * (facingRight ? 1 : -1);
    const dy = (foot.y - heel.y) * imageHeight;
    if (dx > 1) {
      const toeDownDeg = Math.atan2(dy, dx) * (180 / Math.PI);
      if (toeDownDeg > 25 || toeDownDeg < -5) {
        hints.push({
          code: 'ANKLE_TILT',
          message: 'Ankle looks strongly tilted — keep foot neutral (~0°–15° toe-down) for repeatable knee readings.',
        });
      }
    }
  }

  // 3. Partial framing & distance checks across the 6 core camera-side joints
  let hasClippedOrMissing = false;
  let minY = Infinity;
  let maxY = -Infinity;
  let finiteYCount = 0;

  for (const key of CORE_KEYS) {
    const lm = landmarks[idx[key]];
    if (!lm || !Number.isFinite(lm.x) || !Number.isFinite(lm.y)) {
      hasClippedOrMissing = true;
      continue;
    }
    if (lm.x < -0.02 || lm.x > 1.02 || lm.y < -0.02 || lm.y > 1.02) {
      hasClippedOrMissing = true;
    }
    if (lm.y < minY) minY = lm.y;
    if (lm.y > maxY) maxY = lm.y;
    finiteYCount += 1;
  }

  if (hasClippedOrMissing) {
    hints.push({
      code: 'PARTIAL_FRAMING',
      message: 'Partial framing — check clipped pins near the photo edge.',
    });
  }

  if (finiteYCount >= 2 && (maxY - minY) < 0.25) {
    hints.push({
      code: 'TOO_FAR',
      message: 'Rider appears far from camera — move closer so the rider fills more of the frame.',
    });
  }

  return { hints };
}

/**
 * Interpolate a missing (non-finite) joint from nearest finite anatomical chain neighbors,
 * or fall back to a facing-aware template coordinate clamped to [0.02, 0.98].
 */
function fallbackCoordinateForKey(keyIndex, rawCoords, facingRight) {
  let prevIdx = -1;
  for (let i = keyIndex - 1; i >= 0; i -= 1) {
    if (rawCoords[i]) {
      prevIdx = i;
      break;
    }
  }
  let nextIdx = -1;
  for (let i = keyIndex + 1; i < CORE_KEYS.length; i += 1) {
    if (rawCoords[i]) {
      nextIdx = i;
      break;
    }
  }

  if (prevIdx !== -1 && nextIdx !== -1) {
    const t = (keyIndex - prevIdx) / (nextIdx - prevIdx);
    const a = rawCoords[prevIdx];
    const b = rawCoords[nextIdx];
    return {
      x: clamp(a.x + (b.x - a.x) * t, 0.02, 0.98),
      y: clamp(a.y + (b.y - a.y) * t, 0.02, 0.98),
    };
  }

  const key = CORE_KEYS[keyIndex];
  const tpl = DEFAULT_TEMPLATE_RIGHT[key];
  const x = facingRight ? tpl.x : 1 - tpl.x;
  return {
    x: clamp(x, 0.02, 0.98),
    y: clamp(tpl.y, 0.02, 0.98),
  };
}

/**
 * Map a MediaPipe PoseLandmarkerResult into VeloFit's 6-pin structure and status.
 *
 * @param {{ landmarks?: Array<Array<object>>, worldLandmarks?: Array<Array<object>> } | null | undefined} result
 * @param {number} [imageWidth=1]
 * @param {number} [imageHeight=1]
 */
export function mapPoseToVeloFitLandmarks(result, imageWidth = 1, imageHeight = 1, options = {}) {
  if (
    !result ||
    !Array.isArray(result.landmarks) ||
    result.landmarks.length === 0 ||
    !Array.isArray(result.landmarks[0]) ||
    result.landmarks[0].length < 29
  ) {
    return {
      status: 'NO_POSE',
      validCount: 0,
      hints: [],
      lowConfidenceKeys: [...CORE_KEYS],
    };
  }

  const pose = result.landmarks[0];
  const worldPose = Array.isArray(result.worldLandmarks) ? result.worldLandmarks[0] : undefined;

  const sideSelection = selectCameraSide(pose, worldPose);
  const cameraSide =
    options?.forceCameraSide === 'left' || options?.forceCameraSide === 'right'
      ? options.forceCameraSide
      : sideSelection.cameraSide;
  const sideConfidence = sideSelection.sideConfidence;
  const facingDetection = detectFacingRight(pose, cameraSide);
  const facingRight =
    typeof options?.forceFacingRight === 'boolean'
      ? options.forceFacingRight
      : facingDetection.facingRight;
  const isMirroredOrAmbiguous = facingDetection.isMirroredOrAmbiguous;
  const idx = SIDE_INDICES[cameraSide];

  let validCount = 0;
  const rawCoords = new Array(CORE_KEYS.length).fill(null);
  const preLowKeys = [];

  for (let i = 0; i < CORE_KEYS.length; i += 1) {
    const key = CORE_KEYS[i];
    const lm = pose[idx[key]];
    const hasFiniteXY = Boolean(lm && Number.isFinite(lm.x) && Number.isFinite(lm.y));
    const vis = hasFiniteXY ? clamp(finiteOr(lm.visibility, 0), 0, 1) : 0;

    if (hasFiniteXY) {
      rawCoords[i] = { x: lm.x, y: lm.y, visibility: vis };
    }

    const inExtendedBounds =
      hasFiniteXY &&
      lm.x >= -0.05 && lm.x <= 1.05 &&
      lm.y >= -0.05 && lm.y <= 1.05;

    if (inExtendedBounds && vis >= CONFIDENCE_THRESHOLDS.MODERATE) {
      validCount += 1;
    }

    if (computeConfidenceTier(vis) !== 'high') {
      preLowKeys.push(key);
    }
  }

  if (validCount < 4) {
    return {
      status: 'NO_POSE',
      cameraSide,
      facingRight,
      validCount,
      hints: [],
      lowConfidenceKeys: preLowKeys,
    };
  }

  const landmarks = {};
  let visSum = 0;

  for (let i = 0; i < CORE_KEYS.length; i += 1) {
    const key = CORE_KEYS[i];
    const raw = rawCoords[i];
    let x;
    let y;
    let visibility;

    if (raw) {
      x = clamp(raw.x, 0.02, 0.98);
      y = clamp(raw.y, 0.02, 0.98);
      visibility = raw.visibility;
    } else {
      const fb = fallbackCoordinateForKey(i, rawCoords, facingRight);
      x = fb.x;
      y = fb.y;
      visibility = 0;
    }

    const confidenceTier = computeConfidenceTier(visibility);
    visSum += visibility;

    landmarks[key] = {
      x,
      y,
      visibility,
      confidence: visibility,
      confidenceTier,
      userAdjusted: false,
      source: 'ai',
    };
  }

  const lowConfidenceKeys = CORE_KEYS.filter(
    (key) => landmarks[key].confidenceTier !== 'high'
  );
  const status = lowConfidenceKeys.length === 0 ? 'SNAPPED_HIGH' : 'SNAPPED_CHECK';
  const avgConfidence = visSum / CORE_KEYS.length;

  const { hints } = evaluatePhotoSanity(pose, cameraSide, facingRight, imageWidth, imageHeight);

  const sideMap = SIDE_INDICES[cameraSide];
  const rawHeel = pose[sideMap.heel];
  const rawFoot = pose[sideMap.foot];
  const extraLandmarks = {
    heel:
      rawHeel && Number.isFinite(rawHeel.x) && Number.isFinite(rawHeel.y)
        ? { x: clamp(rawHeel.x, 0.02, 0.98), y: clamp(rawHeel.y, 0.02, 0.98), visibility: clamp(finiteOr(rawHeel.visibility, 0), 0, 1) }
        : null,
    foot:
      rawFoot && Number.isFinite(rawFoot.x) && Number.isFinite(rawFoot.y)
        ? { x: clamp(rawFoot.x, 0.02, 0.98), y: clamp(rawFoot.y, 0.02, 0.98), visibility: clamp(finiteOr(rawFoot.visibility, 0), 0, 1) }
        : null,
  };

  return {
    status,
    cameraSide,
    sideConfidence,
    facingRight,
    isMirroredOrAmbiguous,
    landmarks,
    extraLandmarks,
    avgConfidence,
    validCount,
    hints,
    lowConfidenceKeys,
  };
}
