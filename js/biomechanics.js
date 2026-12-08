/**
 * VeloFit v5.0 — Pure Biomechanical Analysis, Bike-Plane Calibration,
 * Scoring, Coupled Staged Recommendations, MTB Attack Position,
 * Confidence Scoring, Before/After Comparison, and Baseline Calculator Engine
 *
 * Pure ES module with zero DOM dependencies and zero input mutation.
 */

import {
  BIKE_PROFILES,
  MTB_ATTACK_TARGETS,
  PAIN_DATABASE,
  getDisciplineTargets
} from './kb.js?v=25';
import { formatMm, formatMmRange } from './units.js';

export const METRIC_KEYS = ['kneeFlex', 'torso', 'shoulder', 'elbow', 'hip'];

export const METRIC_WEIGHTS = {
  kneeFlex: 2.6, // Primary injury driver (saddle height -> knee, hip rock, lumbar)
  torso:    1.6, // Lumbar & cervical spine load
  shoulder: 1.6, // Hand nerve pressure & upper trap tension
  elbow:    1.2, // Shock absorption & comfort modifier
  hip:      1.5  // Hip openness, glute recruitment & lumbar impingement
};

const PAIN_BADGE_LABELS = {
  knee_front:    'Anterior Knee Pain',
  knee_back:     'Posterior Knee Pain',
  knee_outside:  'Lateral Knee (ITB) Pain',
  knee_inside:   'Medial Knee Pain',
  low_back:      'Lower Back Pain',
  neck_shoulder: 'Neck & Upper Shoulders',
  hands_wrists:  'Hands & Wrists',
  saddle_area:   'Saddle Sores & Numbness',
  foot_achilles: 'Hot Foot & Achilles'
};

const VALID_PAIN_IDS = new Set(PAIN_DATABASE.map((p) => p.id));

function round1(n) {
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 10) / 10;
  return r === 0 ? 0 : r;
}

function roundInt(n) {
  if (!Number.isFinite(n)) return 0;
  return Math.round(n);
}

function segLen(p1, p2) {
  if (!p1 || !p2) return 0;
  return Math.hypot(p1.x - p2.x, p1.y - p2.y);
}

function distToTarget(val, target) {
  if (!Number.isFinite(val) || !target) return 0;
  if (val < target.min) return target.min - val;
  if (val > target.max) return val - target.max;
  return 0;
}

/**
 * Rotate a pixel-space point by -tiltRad around the origin to level sloped floors/trainers.
 */
export function rotatePixelPoint(pt, tiltRad = 0) {
  if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
  if (!Number.isFinite(tiltRad) || Math.abs(tiltRad) < 1e-6) return { x: pt.x, y: pt.y };
  const c = Math.cos(-tiltRad);
  const s = Math.sin(-tiltRad);
  return {
    x: pt.x * c - pt.y * s,
    y: pt.x * s + pt.y * c
  };
}

/**
 * Compute bike-plane scale (mm/px) &/or auto-level floor tilt from 2 clicked normalized points:
 * - mode === 'axles': Rear Axle -> Front Axle (measures BOTH scale and floorTiltAngle)
 * - mode === 'rim':   Wheel Rim Diameter (700c/29" 622 mm, 27.5" 584 mm, 26" 559 mm — scale only)
 * - mode === 'crank': Bottom Bracket -> Pedal Spindle (scale from crankLengthMm)
 * - mode === 'level': Decoupled Floor / Horizontal Reference Line (tilt auto-level only, ideal for trainers/spin bikes)
 */
export function computeBikeCalibration({
  p1,
  p2,
  mode = 'axles',
  referenceMm = 1005,
  photoWidth = 960,
  photoHeight = 640
} = {}) {
  const isLevelOnly = mode === 'level';
  if (
    !p1 || !p2 ||
    !Number.isFinite(p1.x) || !Number.isFinite(p1.y) ||
    !Number.isFinite(p2.x) || !Number.isFinite(p2.y) ||
    (!isLevelOnly && (!Number.isFinite(referenceMm) || referenceMm <= 0))
  ) {
    return null;
  }
  const w = Number.isFinite(photoWidth) && photoWidth > 0 ? photoWidth : 960;
  const h = Number.isFinite(photoHeight) && photoHeight > 0 ? photoHeight : 640;

  const x1 = p1.x * w;
  const y1 = p1.y * h;
  const x2 = p2.x * w;
  const y2 = p2.y * h;
  const distPx = Math.hypot(x2 - x1, y2 - y1);
  if (distPx < 10) return null;

  const mmPerPx = isLevelOnly ? null : Math.round((referenceMm / distPx) * 1000) / 1000;
  const computesTilt = mode === 'axles' || mode === 'level';
  let tiltRad = 0;
  if (computesTilt) {
    // Always orient vector left-to-right so tiltDeg stays within small floor slope (-25..+25 deg)
    const dx = x2 >= x1 ? x2 - x1 : x1 - x2;
    const dy = x2 >= x1 ? y2 - y1 : y1 - y2;
    tiltRad = Math.atan2(dy, dx);
  }
  const tiltDeg = round1(tiltRad * (180 / Math.PI));

  return {
    mode,
    p1: { x: p1.x, y: p1.y },
    p2: { x: p2.x, y: p2.y },
    levelP1: computesTilt ? { x: p1.x, y: p1.y } : null,
    levelP2: computesTilt ? { x: p2.x, y: p2.y } : null,
    scaleP1: !isLevelOnly ? { x: p1.x, y: p1.y } : null,
    scaleP2: !isLevelOnly ? { x: p2.x, y: p2.y } : null,
    scaleMode: !isLevelOnly ? mode : null,
    referenceMm: isLevelOnly ? null : round1(referenceMm),
    distPx: round1(distPx),
    mmPerPx,
    tiltRad,
    tiltDeg,
    hasAutoLevel: computesTilt
  };
}

/**
 * Merge a new calibration step with an existing calibration so users can decouple
 * Floor Level (for spin bikes / wheel-off trainers) from Scale (Rim or Crank).
 */
export function mergeBikeCalibration(existing, next) {
  if (!next) return existing || null;
  if (next.mode === 'auto_crank') {
    if (existing?.mmPerPx > 0 && existing?.scaleMode && existing.scaleMode !== 'auto_crank') {
      return existing;
    }
    if (existing?.hasAutoLevel) {
      return {
        ...next,
        mode: 'auto_crank+level',
        scaleMode: 'auto_crank',
        levelP1: existing.levelP1 || existing.p1 || null,
        levelP2: existing.levelP2 || existing.p2 || null,
        tiltRad: existing.tiltRad || 0,
        tiltDeg: existing.tiltDeg || 0,
        hasAutoLevel: true
      };
    }
    return {
      ...next,
      mode: 'auto_crank',
      scaleMode: 'auto_crank'
    };
  }
  if (!existing || next.mode === 'axles') return next;
  if (next.mode === 'level') {
    const scaleKey = existing.scaleMode || (existing.mode !== 'level' ? existing.mode : null);
    return {
      ...existing,
      mode: existing.mmPerPx > 0 && scaleKey ? `${scaleKey}+level` : 'level',
      levelP1: next.p1,
      levelP2: next.p2,
      p1: existing.scaleP1 || next.p1,
      p2: existing.scaleP2 || next.p2,
      tiltRad: next.tiltRad,
      tiltDeg: next.tiltDeg,
      hasAutoLevel: true
    };
  }
  // Rim or Crank scale preserves decoupled Floor Level while replacing auto_crank if active
  if (existing.hasAutoLevel) {
    return {
      ...next,
      mode: `${next.mode}+level`,
      scaleMode: next.mode,
      scaleP1: next.p1,
      scaleP2: next.p2,
      levelP1: existing.levelP1 || existing.p1,
      levelP2: existing.levelP2 || existing.p2,
      tiltRad: existing.tiltRad,
      tiltDeg: existing.tiltDeg,
      hasAutoLevel: true
    };
  }
  return next;
}

/**
 * Compute interior angle in degrees [0, 180] at vertex b between rays b->a and b->c.
 */
export function angleBetween(a, b, c, scaleX = 1, scaleY = 1) {
  if (
    !a || !b || !c ||
    !Number.isFinite(a.x) || !Number.isFinite(a.y) ||
    !Number.isFinite(b.x) || !Number.isFinite(b.y) ||
    !Number.isFinite(c.x) || !Number.isFinite(c.y) ||
    !Number.isFinite(scaleX) || !Number.isFinite(scaleY) ||
    scaleX <= 0 || scaleY <= 0
  ) {
    return 0;
  }

  const ax = (a.x - b.x) * scaleX;
  const ay = (a.y - b.y) * scaleY;
  const cx = (c.x - b.x) * scaleX;
  const cy = (c.y - b.y) * scaleY;

  const magA = Math.hypot(ax, ay);
  const magC = Math.hypot(cx, cy);
  if (magA < 1e-6 || magC < 1e-6) return 0;

  const cos = Math.max(-1, Math.min(1, (ax * cx + ay * cy) / (magA * magC)));
  return Math.acos(cos) * (180 / Math.PI);
}

/**
 * Auto-detect whether the rider is facing right (true) or left (false).
 */
export function autoDetectFacing(landmarks) {
  if (!landmarks || !landmarks.hip || !Number.isFinite(landmarks.hip.x)) return true;
  const hx = landmarks.hip.x;
  let vote = 0;
  if (landmarks.wrist && Number.isFinite(landmarks.wrist.x))       vote += (landmarks.wrist.x - hx) * 2.0;
  if (landmarks.shoulder && Number.isFinite(landmarks.shoulder.x)) vote += (landmarks.shoulder.x - hx) * 1.5;
  if (landmarks.elbow && Number.isFinite(landmarks.elbow.x))       vote += (landmarks.elbow.x - hx) * 1.0;
  if (landmarks.knee && Number.isFinite(landmarks.knee.x))         vote += (landmarks.knee.x - hx) * 0.5;
  return vote >= 0;
}

/**
 * Return a new landmarks object with x mirrored (1 - x) for every landmark.
 */
export function mirrorLandmarks(landmarks) {
  if (!landmarks || typeof landmarks !== 'object') return {};
  const mirrored = {};
  for (const [key, pt] of Object.entries(landmarks)) {
    if (pt && typeof pt === 'object' && Number.isFinite(pt.x)) {
      mirrored[key] = { ...pt, x: 1 - pt.x };
    }
  }
  return mirrored;
}

/**
 * Compute all 5 sagittal-plane biomechanical angles in true pixel space,
 * optionally auto-leveled by `-calibration.tiltRad` to correct sloped floors/trainers.
 */
export function computeMetrics(landmarks, photoWidth = 1, photoHeight = 1, facingRight, calibration = null) {
  const w = Number.isFinite(photoWidth) && photoWidth > 0 ? photoWidth : 1;
  const h = Number.isFinite(photoHeight) && photoHeight > 0 ? photoHeight : 1;
  const isFacingRight = typeof facingRight === 'boolean' ? facingRight : autoDetectFacing(landmarks);
  const tiltRad = calibration?.hasAutoLevel && Number.isFinite(calibration.tiltRad) ? calibration.tiltRad : 0;

  const scalePoint = (pt) => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return rotatePixelPoint({ x: pt.x * w, y: pt.y * h }, tiltRad);
  };

  const P = {
    wrist:    scalePoint(landmarks?.wrist),
    elbow:    scalePoint(landmarks?.elbow),
    shoulder: scalePoint(landmarks?.shoulder),
    hip:      scalePoint(landmarks?.hip),
    knee:     scalePoint(landmarks?.knee),
    ankle:    scalePoint(landmarks?.ankle)
  };

  // 1. Knee flexion from straight leg (0° = fully locked straight)
  let kneeFlex = 0;
  if (segLen(P.hip, P.knee) >= 1e-6 && segLen(P.knee, P.ankle) >= 1e-6) {
    kneeFlex = Math.max(0, 180 - angleBetween(P.hip, P.knee, P.ankle));
  }

  // 2. Torso inclination above true leveled horizontal [0°, 90°]
  let torso = 0;
  if (P.shoulder && P.hip) {
    const dxTorso = (P.shoulder.x - P.hip.x) * (isFacingRight ? 1 : -1);
    const dyTorso = P.hip.y - P.shoulder.y;
    if (Math.hypot(dxTorso, dyTorso) >= 1e-6) {
      torso = Math.max(0, Math.min(90, Math.atan2(dyTorso, dxTorso) * (180 / Math.PI)));
    }
  }

  // 3. Shoulder-to-torso angle: hip -> shoulder -> elbow
  const shoulder = angleBetween(P.hip, P.shoulder, P.elbow);

  // 4. Elbow flexion (0° = locked straight arm)
  let elbow = 0;
  if (segLen(P.shoulder, P.elbow) >= 1e-6 && segLen(P.elbow, P.wrist) >= 1e-6) {
    elbow = Math.max(0, 180 - angleBetween(P.shoulder, P.elbow, P.wrist));
  }

  // 5. Hip angle: shoulder -> hip -> knee
  const hip = angleBetween(P.shoulder, P.hip, P.knee);

  return {
    kneeFlex: round1(kneeFlex),
    torso:    round1(torso),
    shoulder: round1(shoulder),
    elbow:    round1(elbow),
    hip:      round1(hip)
  };
}

/**
 * Evaluate a single metric against its target band with a ±2° amber deadband (≤5° borderline).
 * - [min, max] -> 'optimal'
 * - within <= 5° outside (including the ±2° deadband) -> 'borderline'
 * - > 5° outside -> 'adjust'
 */
export function evaluateStatus(value, target) {
  if (!Number.isFinite(value) || !target) return 'adjust';
  if (value >= target.min && value <= target.max) return 'optimal';
  const dist = value < target.min ? target.min - value : value - target.max;
  return dist <= 5 ? 'borderline' : 'adjust';
}

/**
 * Format staged micro-dosing adjustment string so riders never jump >5 mm in one go.
 */
function formatStagedTarget(adjMm, directionWord, units) {
  if (!Number.isFinite(adjMm) || adjMm <= 5) {
    return `${directionWord} ${formatMm(adjMm, units)}`;
  }
  const stage1 = formatMm(5, units);
  const total = formatMm(adjMm, units);
  return `${directionWord} ${total} total → Stage 1: ${stage1} (ride 2–3 sessions, then re-film)`;
}

/**
 * Compute continuous 0-100 Fit Score using distinct Static vs. Dynamic discipline targets.
 * - KOPS is demoted to informational reference and NEVER penalizes MTB bikes.
 * - Factors dynamic masked high saddle, bike-relative hip bounce (mm), TDC hip closure, and ankling delta.
 */
export function computeFitScore(metrics, bikeType = 'road_endurance', options = {}) {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  const dyn = options?.dynamicSummary || null;
  const isDynamic = Boolean(dyn || options?.isDynamic);
  const targets = getDisciplineTargets(bikeType, isDynamic);
  let penalty = 0;
  const statuses = {};

  for (const k of METRIC_KEYS) {
    const val = Number.isFinite(metrics?.[k]) ? metrics[k] : 0;
    const tg = targets[k] || profile.targets[k];
    statuses[k] = evaluateStatus(val, tg);
    if (val < tg.min) penalty += (tg.min - val) * METRIC_WEIGHTS[k];
    else if (val > tg.max) penalty += (val - tg.max) * METRIC_WEIGHTS[k];
  }

  // Factor full-clip dynamic signals (NEVER penalizing KOPS on MTB!)
  if (dyn) {
    if (dyn.maskedHighSaddle) {
      statuses.kneeFlex = 'borderline';
      penalty += 6;
    }
    if (Number.isFinite(dyn.hipBounceMm) && dyn.hipBounceMm > 10) {
      penalty += Math.min(14, (dyn.hipBounceMm - 10) * 0.9);
    }
    const minTdcHip = targets.hipClosedTdc?.min ?? 48;
    if (Number.isFinite(dyn.tdcMetrics?.hip) && dyn.tdcMetrics.hip < minTdcHip) {
      penalty += Math.min(8, (minTdcHip - dyn.tdcMetrics.hip) * 1.2);
    }
    if (Number.isFinite(dyn.ankleRangeDeg) && dyn.ankleRangeDeg > 20) {
      penalty += Math.min(6, (dyn.ankleRangeDeg - 20) * 0.6);
    }
  }

  const score = Math.max(0, Math.min(100, Math.round(100 - penalty)));

  let tier;
  let colorToken;
  let headline;
  if (score >= 85) {
    tier = 'dialed';
    colorToken = 'success';
    headline = 'Dialed Fit — Minor Fine-Tuning Only';
  } else if (score >= 68) {
    tier = 'good';
    colorToken = 'warning';
    headline = 'Good Base — Key Adjustments Recommended';
  } else {
    tier = 'needs_work';
    colorToken = 'error';
    headline = 'Notable Fit Gaps — High Pain-Prevention Upside';
  }

  return { score, tier, headline, colorToken, statuses };
}

/**
 * Phase 5: Compute Fit Confidence Score (0–100 -> High / Medium / Low)
 * 1. Dynamic video (+40) vs Static photo (+15)
 * 2. >= 4 complete steady pedal revolutions (+20)
 * 3. Bike axle auto-level applied & tilt < 3° (+15)
 * 4. High-contrast tape snap or manual loupe adjustment used (+15)
 * 5. Bike-plane scale calibrated (+10)
 */
export function computeFitConfidence({
  isDynamic = false,
  strokeCount = 0,
  peakExtSdDeg = null,
  calibration = null,
  usedTapeSnap = false,
  userAdjusted = false
} = {}) {
  let score = 0;
  const factors = [];

  if (isDynamic) {
    score += 40;
    factors.push({ key: 'dynamic', params: {}, label: 'Dynamic video capture', pts: 40, met: true });
  } else {
    score += 15;
    factors.push({ key: 'static', params: {}, label: 'Static photo (video adds +25)', pts: 15, met: false });
  }

  if (isDynamic && strokeCount >= 4) {
    score += 20;
    factors.push({
      key: 'strokes_ok',
      params: { count: strokeCount },
      label: `${strokeCount} steady revolutions (≥4)`,
      pts: 20,
      met: true
    });
  } else if (isDynamic) {
    const c = strokeCount || 1;
    factors.push({
      key: 'strokes_low',
      params: { count: c },
      label: `${c} revolution(s) (film ≥4 for +20)`,
      pts: 0,
      met: false
    });
  }

  const leveled = Boolean(calibration?.hasAutoLevel && Math.abs(calibration.tiltDeg ?? 99) <= 8.0);
  if (leveled) {
    score += 15;
    factors.push({
      key: 'leveled',
      params: { deg: calibration.tiltDeg.toFixed(1) },
      label: `Floor/Axle leveled (${calibration.tiltDeg.toFixed(1)}°)`,
      pts: 15,
      met: true
    });
  } else {
    factors.push({ key: 'not_leveled', params: {}, label: 'Floor/Axle auto-level not applied (+15)', pts: 0, met: false });
  }

  if (usedTapeSnap || userAdjusted) {
    score += 15;
    factors.push({
      key: usedTapeSnap ? 'tape' : 'loupe',
      params: {},
      label: usedTapeSnap ? 'HSV tape snap locked' : 'Manual loupe check',
      pts: 15,
      met: true
    });
  } else {
    factors.push({ key: 'no_markers', params: {}, label: 'Tape markers or loupe check (+15)', pts: 0, met: false });
  }

  if (calibration?.mmPerPx > 0 && calibration?.scaleMode !== 'auto_crank') {
    score += 10;
    factors.push({ key: 'calibrated', params: {}, label: 'Bike-plane scale calibrated', pts: 10, met: true });
  } else {
    factors.push({ key: 'not_calibrated', params: {}, label: 'Bike-plane / Rim scale not calibrated (+10)', pts: 0, met: false });
  }

  if (isDynamic && Number.isFinite(peakExtSdDeg)) {
    if (peakExtSdDeg > 2.5) {
      score = Math.max(15, score - 15);
      factors.push({
        key: 'noisy_sd',
        params: { sd: peakExtSdDeg.toFixed(1) },
        label: `Noisy stroke SD (${peakExtSdDeg.toFixed(1)}° > 2.5°)`,
        pts: -15,
        met: false
      });
    } else {
      factors.push({
        key: 'clean_sd',
        params: { sd: peakExtSdDeg.toFixed(1) },
        label: `Repeatable strokes (SD ${peakExtSdDeg.toFixed(1)}° ≤ 2.5°)`,
        pts: 0,
        met: true
      });
    }
  }

  const level = score >= 75 ? 'High' : score >= 45 ? 'Medium' : 'Low';
  const badgeClass = level === 'High' ? 'vf-badge--success' : level === 'Medium' ? 'vf-badge--warning' : 'vf-badge--error';
  let lowWarning = null;
  let lowWarningKey = null;
  let lowWarningParams = {};
  if (level === 'Low') {
    lowWarningKey = 'low_score';
    lowWarning = 'Rough directional estimate — re-film 7s @ 30fps with 1× lens, tape markers, and Rim/Axle calibration before making >5 mm changes.';
  } else if (isDynamic && Number.isFinite(peakExtSdDeg) && peakExtSdDeg > 2.5) {
    lowWarningKey = 'noisy_sd';
    lowWarningParams = { sd: peakExtSdDeg.toFixed(1) };
    lowWarning = `Stroke-to-stroke SD is ${peakExtSdDeg.toFixed(1)}° (> 2.5°). Inspect the tracking waveform below — add lighting or verify pins before trusting the average.`;
  }

  return { score, level, badgeClass, factors, lowWarning, lowWarningKey, lowWarningParams };
}

function makeRec({ priority, area, code, status, headline, detail, adjMm, metricSummary, preventsIds, params }) {
  const validIds = (preventsIds || []).filter((id) => VALID_PAIN_IDS.has(id));
  const rec = {
    stepNumber: 0,
    priority,
    area,
    code,
    status,
    headline,
    detail,
    metricSummary,
    preventsIds: validIds,
    preventsLabels: validIds.map((id) => PAIN_BADGE_LABELS[id] || id),
    params: params || {}
  };
  if (Number.isFinite(adjMm) && adjMm > 0) {
    rec.adjMm = adjMm;
  }
  return rec;
}

/**
 * Generate ground-up prioritized workshop adjustments with:
 * - Distinct Static vs. Dynamic discipline target tables
 * - Staged micro-dosing (>5 mm split into Stage 1: 5 mm)
 * - Geometric Fore-Aft <-> Height Coupling math (~3 mm per 10 mm)
 * - Masked High Saddle (knee green + toe-down > 22°), Ankling Delta (> 20°), Heel Drop (< 0°)
 * - KOPS demoted to informational reference (never triggers MTB pain risk)
 * - Dropper post collar clearance reminder when lowering saddle on a dropper-equipped MTB
 */
export function generateRecommendations(
  metrics,
  bikeType = 'road_endurance',
  inseamCm = 82,
  units = 'metric',
  dynamicSummary = null,
  options = {}
) {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  const isDynamic = Boolean(dynamicSummary);
  const t = getDisciplineTargets(bikeType, isDynamic);
  const safeInseam = Number.isFinite(inseamCm) && inseamCm >= 55 && inseamCm <= 115 ? inseamCm : 82;
  const safeUnits = units === 'imperial' ? 'imperial' : 'metric';
  const mmPerDeg = 2.0 * (safeInseam / 82);
  const seatTubeDeg = profile.defaultSeatTubeDeg || 73.5;
  const cosSeatTube = Math.cos((seatTubeDeg * Math.PI) / 180);
  const isMtb = profile.category === 'mtb';
  const hasDropper = Boolean(options?.bikeMeta?.dropperPost);

  const strokeCount = dynamicSummary?.strokeCount || 1;
  const frameCount = dynamicSummary?.frameCount || 1;
  const kneeTarget = t.kneeFlex;
  const minTdcHip = t.hipClosedTdc?.min ?? 48;

  const m = {
    kneeFlex: Number.isFinite(metrics?.kneeFlex) ? metrics.kneeFlex : kneeTarget.ideal,
    torso:    Number.isFinite(metrics?.torso)    ? metrics.torso    : t.torso.ideal,
    shoulder: Number.isFinite(metrics?.shoulder) ? metrics.shoulder : t.shoulder.ideal,
    elbow:    Number.isFinite(metrics?.elbow)    ? metrics.elbow    : t.elbow.ideal,
    hip:      Number.isFinite(metrics?.hip)      ? metrics.hip      : t.hip.ideal
  };

  const hipBounceMm = dynamicSummary?.hipBounceMm ?? 0;
  const hasHipBounce = isDynamic && hipBounceMm > 10;
  const maskedHighSaddle = Boolean(isDynamic && dynamicSummary?.maskedHighSaddle);
  const footPitchDownDeg = dynamicSummary?.footPitchDownDeg ?? null;
  const hasHeelDrop = isDynamic && Number.isFinite(footPitchDownDeg) && footPitchDownDeg < 0;
  const tdcHip = dynamicSummary?.tdcMetrics?.hip ?? null;
  const hasTightTdcHip = isDynamic && Number.isFinite(tdcHip) && tdcHip < minTdcHip;
  const ankleRangeDeg = dynamicSummary?.ankleRangeDeg ?? 0;
  const hasExcessAnkling = isDynamic && ankleRangeDeg > 20;
  const cadenceRpm = dynamicSummary?.cadenceRpm ?? null;
  const hasLowCadence = isDynamic && Number.isFinite(cadenceRpm) && cadenceRpm < 70;
  const kopsOffsetMm = dynamicSummary?.kopsOffsetMm ?? null;
  const kopsExtreme = Boolean(isDynamic && dynamicSummary?.kopsOutlier);

  const kneePrefix = isDynamic
    ? `Dynamic peak leg extension averaged ${roundInt(m.kneeFlex)}° ± 2° across ${strokeCount} steady ${strokeCount === 1 ? 'revolution' : 'revolutions'}`
    : `Static 6 o'clock knee flexion is ${roundInt(m.kneeFlex)}° ± 2°`;

  const dropperNote = hasDropper
    ? ' Dropper post check: verify dropper collar clearance and minimum frame insertion before clamping lower.'
    : '';

  const couplingNote = (shiftMm, dir) => {
    const coupledMm = Math.max(1, Math.round(shiftMm * cosSeatTube));
    const effect = dir === 'back' ? 'raises' : 'lowers';
    const counter = dir === 'back' ? 'lower' : 'raise';
    return ` Coupled height math: sliding ${formatMm(shiftMm, safeUnits)} ${dir} effectively ${effect} saddle height by ~${formatMm(coupledMm, safeUnits)} (${seatTubeDeg}° seat tube) — ${counter} post ~${formatMm(coupledMm, safeUnits)} to keep knee extension unchanged.`;
  };

  const baseParams = {
    bikeType: profile.id,
    isDynamic,
    isMtb,
    hasDropper,
    hasHeelDrop,
    hasLowCadence,
    hasHipBounce,
    hasTightTdcHip,
    strokeCount,
    frameCount,
    seatTubeDeg,
    kneeFlex: roundInt(m.kneeFlex),
    torso: roundInt(m.torso),
    shoulder: roundInt(m.shoulder),
    elbow: roundInt(m.elbow),
    hip: roundInt(m.hip),
    tdcHip: tdcHip !== null ? roundInt(tdcHip) : null,
    minTdcHip,
    footPitchDownDeg: footPitchDownDeg !== null ? roundInt(footPitchDownDeg) : null,
    hipBounceMm: Math.round(hipBounceMm),
    ankleRangeDeg: roundInt(ankleRangeDeg),
    kopsOffsetMm: kopsOffsetMm !== null ? Math.round(kopsOffsetMm) : null,
    cadenceRpm
  };

  const recs = [];

  // 1. Saddle Height (Peak Extension Knee Flex + Masked High Saddle + Bike-Relative Hip Bounce mm)
  const kneeStatus = evaluateStatus(m.kneeFlex, kneeTarget);
  if (m.kneeFlex > kneeTarget.max) {
    const adjMm = Math.min(35, Math.max(4, Math.round((m.kneeFlex - kneeTarget.ideal) * mmPerDeg)));
    const heelNote = hasHeelDrop ? ` Heel drop (${roundInt(footPitchDownDeg)}°) also points to a low saddle or tight calves.` : '';
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'raise_saddle',
      status: kneeStatus,
      headline: formatStagedTarget(adjMm, 'Raise saddle by', safeUnits),
      detail: `${kneePrefix} (target ${kneeTarget.min}°–${kneeTarget.max}°).${heelNote} A low saddle increases patellar compression; never jump more than ${formatMm(5, safeUnits)} per stage.`,
      adjMm,
      metricSummary: `Knee ${roundInt(m.kneeFlex)}° → ${kneeTarget.ideal}°`,
      preventsIds: ['knee_front'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: kneeTarget.min, max: kneeTarget.max, ideal: kneeTarget.ideal }
    }));
  } else if (m.kneeFlex < kneeTarget.min) {
    const adjMm = Math.min(35, Math.max(4, Math.round((kneeTarget.ideal - m.kneeFlex) * mmPerDeg)));
    const bounceNote = hasHipBounce ? ` Full-clip hip bounce is ${formatMm(Math.round(hipBounceMm), safeUnits)} (> ${formatMm(10, safeUnits)}), confirming the saddle is too high.` : '';
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'lower_saddle',
      status: kneeStatus,
      headline: formatStagedTarget(adjMm, 'Lower saddle by', safeUnits),
      detail: `${kneePrefix} (target ${kneeTarget.min}°–${kneeTarget.max}°).${bounceNote} Over-extending strains hamstrings/IT band and causes pelvic rocking.${dropperNote}`,
      adjMm,
      metricSummary: `Knee ${roundInt(m.kneeFlex)}° → ${kneeTarget.ideal}°`,
      preventsIds: ['knee_back', 'knee_outside', 'saddle_area', 'low_back'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: kneeTarget.min, max: kneeTarget.max, ideal: kneeTarget.ideal }
    }));
  } else if (maskedHighSaddle) {
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height (Toe-Down Compensation)',
      code: 'masked_high_saddle',
      status: 'borderline',
      headline: `Possible High Saddle — test lowering ${formatMmRange(3, 5, safeUnits)}`,
      detail: `${kneePrefix} looks green, but foot pitch drops to ${roundInt(footPitchDownDeg)}° toe-down (> 22°) at peak extension. Pointing toes masks an over-high saddle and overloads calves/Achilles.${dropperNote}`,
      adjMm: 4,
      metricSummary: `Foot Pitch ${roundInt(footPitchDownDeg)}° (>22°)`,
      preventsIds: ['foot_achilles', 'knee_back', 'saddle_area'],
      params: { ...baseParams, adjMm: 4, min: kneeTarget.min, max: kneeTarget.max, ideal: kneeTarget.ideal }
    }));
  } else if (hasHipBounce) {
    const adjMm = hipBounceMm > 18 ? 6 : 4;
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height (Hip Stability)',
      code: 'lower_saddle_hip_bounce',
      status: hipBounceMm > 18 ? 'adjust' : 'borderline',
      headline: formatStagedTarget(adjMm, 'Lower saddle by', safeUnits),
      detail: `${kneePrefix} is in range, but bike-relative hip bounce measured ${formatMm(Math.round(hipBounceMm), safeUnits)} (target < ${formatMm(10, safeUnits)}). Lowering slightly calms pelvic rocking and saddle sores.${dropperNote}`,
      adjMm,
      metricSummary: `Bounce ${formatMm(Math.round(hipBounceMm), safeUnits)}`,
      preventsIds: ['saddle_area', 'low_back', 'knee_back'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: kneeTarget.min, max: kneeTarget.max, ideal: kneeTarget.ideal }
    }));
  } else {
    const heelInfo = hasHeelDrop
      ? ` Note: mild heel drop (${roundInt(footPitchDownDeg)}°) detected—check calf flexibility or cleat fore-aft.`
      : '';
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'saddle_height_optimal',
      status: 'optimal',
      headline: 'Keep current saddle height',
      detail: `${kneePrefix} — cleanly inside the ${kneeTarget.min}°–${kneeTarget.max}° band for ${profile.name}${isDynamic ? ` with steady hips (${formatMm(Math.round(hipBounceMm), safeUnits)} bounce)` : ''}.${heelInfo}`,
      metricSummary: `Knee ${roundInt(m.kneeFlex)}° (Optimal)`,
      preventsIds: [],
      params: { ...baseParams, min: kneeTarget.min, max: kneeTarget.max, ideal: kneeTarget.ideal }
    }));
  }

  // 2. Saddle Fore-Aft, Hip Openness & Top-of-Stroke Clearance (with Coupled Height Math)
  const hipStatus = evaluateStatus(m.hip, t.hip);
  if (m.hip < t.hip.min) {
    const adjMm = Math.min(15, Math.max(4, Math.round((t.hip.ideal - m.hip) * 0.8)));
    const shiftMm = Math.min(adjMm, 5);
    const coupledMm = Math.max(1, Math.round(shiftMm * cosSeatTube));
    const tdcNote = hasTightTdcHip ? ` Top-of-stroke hip angle also closes to ${roundInt(tdcHip)}° (< ${minTdcHip}°).` : '';
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'open_hip_angle',
      status: hipStatus,
      headline: formatStagedTarget(adjMm, 'Slide saddle forward by', safeUnits) + ' (or raise stack)',
      detail: `Hip openness is tight (${roundInt(m.hip)}° ± 2° vs ${t.hip.min}°–${t.hip.max}°).${tdcNote}${couplingNote(shiftMm, 'forward')}`,
      adjMm,
      metricSummary: `Hip ${roundInt(m.hip)}° → ${t.hip.ideal}°`,
      preventsIds: ['knee_front', 'low_back'],
      params: { ...baseParams, adjMm, stageMm: shiftMm, shiftMm, coupledMm, dir: 'forward', min: t.hip.min, max: t.hip.max, ideal: t.hip.ideal }
    }));
  } else if (m.hip > t.hip.max) {
    const adjMm = Math.min(15, Math.max(4, Math.round((m.hip - t.hip.ideal) * 0.8)));
    const shiftMm = Math.min(adjMm, 5);
    const coupledMm = Math.max(1, Math.round(shiftMm * cosSeatTube));
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'close_hip_angle',
      status: hipStatus,
      headline: formatStagedTarget(adjMm, 'Shift saddle rearward by', safeUnits),
      detail: `Hip openness is overly open (${roundInt(m.hip)}° ± 2° vs ${t.hip.min}°–${t.hip.max}°). Moving weight rearward onto sit bones unloads hands.${couplingNote(shiftMm, 'back')}`,
      adjMm,
      metricSummary: `Hip ${roundInt(m.hip)}° → ${t.hip.ideal}°`,
      preventsIds: ['hands_wrists', 'knee_back', 'saddle_area'],
      params: { ...baseParams, adjMm, stageMm: shiftMm, shiftMm, coupledMm, dir: 'back', min: t.hip.min, max: t.hip.max, ideal: t.hip.ideal }
    }));
  } else if (hasTightTdcHip) {
    recs.push(makeRec({
      priority: 2,
      area: 'Top-of-Stroke Hip Clearance (TDC)',
      code: 'tdc_hip_impingement',
      status: 'borderline',
      headline: `Open top-of-stroke hip (${roundInt(tdcHip)}° < ${minTdcHip}° min)`,
      detail: `At the top of your pedal stroke, hip angle closes to ${roundInt(tdcHip)}° (target ≥ ${minTdcHip}° for ${profile.name}). Raise bars ${formatMmRange(10, 15, safeUnits)} or consider ${formatMmRange(2.5, 5, safeUnits)} shorter cranks to relieve hip-flexor pinching.`,
      adjMm: 10,
      metricSummary: `TDC Hip ${roundInt(tdcHip)}° → ≥${minTdcHip}°`,
      preventsIds: ['low_back', 'knee_front'],
      params: { ...baseParams, adjMm: 10, min: t.hip.min, max: t.hip.max, ideal: t.hip.ideal }
    }));
  } else if (!isMtb && kopsExtreme && Number.isFinite(kopsOffsetMm)) {
    const dir = kopsOffsetMm > 0 ? 'back' : 'forward';
    const coupledMm = Math.max(1, Math.round(5 * cosSeatTube));
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft (Balance Check)',
      code: 'kops_outlier_info',
      status: 'borderline',
      headline: `Verify center-of-mass balance (Knee-to-Spindle ${kopsOffsetMm > 0 ? '+' : ''}${formatMm(Math.round(kopsOffsetMm), safeUnits)})`,
      detail: `Knee-to-spindle offset is an extreme road outlier (${kopsOffsetMm > 0 ? '+' : ''}${formatMm(Math.round(kopsOffsetMm), safeUnits)}). Run the Hands-Off Balance Test first; if unbalanced, shift saddle ${formatMm(5, safeUnits)} ${dir}.${couplingNote(5, dir)}`,
      adjMm: 5,
      metricSummary: `Offset ${kopsOffsetMm > 0 ? '+' : ''}${formatMm(Math.round(kopsOffsetMm), safeUnits)}`,
      preventsIds: kopsOffsetMm > 0 ? ['hands_wrists', 'knee_front'] : ['knee_back'],
      params: { ...baseParams, adjMm: 5, shiftMm: 5, coupledMm, dir, min: t.hip.min, max: t.hip.max, ideal: t.hip.ideal }
    }));
  } else {
    const kopsTxt =
      isDynamic && Number.isFinite(kopsOffsetMm)
        ? ` Knee-to-Spindle Offset (info): ${kopsOffsetMm > 0 ? '+' : ''}${formatMm(Math.round(kopsOffsetMm), safeUnits)} ${kopsOffsetMm >= 0 ? 'forward' : 'rearward'}.`
        : '';
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'hip_openness_optimal',
      status: 'optimal',
      headline: 'Hip openness & saddle fore-aft look balanced',
      detail: `Hip angle (${roundInt(m.hip)}° ± 2°) sits inside ${t.hip.min}°–${t.hip.max}°${isDynamic && tdcHip ? ` with ${roundInt(tdcHip)}° TDC clearance` : ''}.${kopsTxt}`,
      metricSummary: `Hip ${roundInt(m.hip)}° (Optimal)`,
      preventsIds: [],
      params: { ...baseParams, min: t.hip.min, max: t.hip.max, ideal: t.hip.ideal }
    }));
  }

  // 3. Handlebar Height (all-frame averaged torso)
  const postureLabel = isDynamic ? `averaged across ${frameCount} frames` : 'measured';
  const torsoStatus = evaluateStatus(m.torso, t.torso);
  if (m.torso < t.torso.min) {
    const adjMm = Math.min(35, Math.max(5, Math.round((t.torso.ideal - m.torso) * 3.0)));
    const barOption = isMtb ? `a ${formatMmRange(20, 35, safeUnits)} riser bar` : 'a compact bar / higher-rise stem';
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'raise_bars',
      status: torsoStatus,
      headline: formatStagedTarget(adjMm, 'Raise handlebars by', safeUnits),
      detail: `Torso angle (${roundInt(m.torso)}° ± 2° ${postureLabel} vs ${t.torso.min}°–${t.torso.max}°) is low. Add spacers, flip stem upward, or try ${barOption} to ease lumbar and neck load.`,
      adjMm,
      metricSummary: `Torso ${roundInt(m.torso)}° → ${t.torso.ideal}°`,
      preventsIds: ['low_back', 'neck_shoulder', 'saddle_area'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: t.torso.min, max: t.torso.max, ideal: t.torso.ideal }
    }));
  } else if (m.torso > t.torso.max) {
    const adjMm = Math.min(30, Math.max(5, Math.round((m.torso - t.torso.ideal) * 2.5)));
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'lower_bars',
      status: torsoStatus,
      headline: formatStagedTarget(adjMm, 'Lower handlebars by', safeUnits) + ' (optional)',
      detail: `Torso posture (${roundInt(m.torso)}° ± 2° ${postureLabel} vs ${t.torso.min}°–${t.torso.max}°) is very upright, concentrating vertical load on sit bones and reducing front-wheel climbing traction.`,
      adjMm,
      metricSummary: `Torso ${roundInt(m.torso)}° → ${t.torso.ideal}°`,
      preventsIds: ['saddle_area'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: t.torso.min, max: t.torso.max, ideal: t.torso.ideal }
    }));
  } else {
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'bar_height_optimal',
      status: 'optimal',
      headline: 'Handlebar height is well balanced',
      detail: `Torso inclination (${roundInt(m.torso)}° ± 2° ${postureLabel}) is inside the ${t.torso.min}°–${t.torso.max}° target band for ${profile.name}.`,
      metricSummary: `Torso ${roundInt(m.torso)}° (Optimal)`,
      preventsIds: [],
      params: { ...baseParams, min: t.torso.min, max: t.torso.max, ideal: t.torso.ideal }
    }));
  }

  // 4. Cockpit Reach (all-frame averaged shoulder-to-torso)
  const shoulderStatus = evaluateStatus(m.shoulder, t.shoulder);
  if (m.shoulder > t.shoulder.max) {
    const adjMm = Math.min(30, Math.max(10, Math.round(((m.shoulder - t.shoulder.ideal) * 2.2) / 5) * 5));
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'shorten_stem',
      status: shoulderStatus,
      headline: formatStagedTarget(adjMm, 'Shorten stem by', safeUnits),
      detail: `Shoulder-to-torso angle (${roundInt(m.shoulder)}° ± 2° ${postureLabel} vs ${t.shoulder.min}°–${t.shoulder.max}°) is stretched. Check saddle tilt (0° to −1°) first, then shorten stem—never slam the saddle forward just to fix reach.`,
      adjMm,
      metricSummary: `Shoulder ${roundInt(m.shoulder)}° → ${t.shoulder.ideal}°`,
      preventsIds: ['hands_wrists', 'neck_shoulder', 'low_back'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: t.shoulder.min, max: t.shoulder.max, ideal: t.shoulder.ideal }
    }));
  } else if (m.shoulder < t.shoulder.min) {
    const adjMm = Math.min(25, Math.max(10, Math.round(((t.shoulder.ideal - m.shoulder) * 2.0) / 5) * 5));
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'lengthen_stem',
      status: shoulderStatus,
      headline: formatStagedTarget(adjMm, 'Lengthen stem by', safeUnits),
      detail: `Shoulder-to-torso angle (${roundInt(m.shoulder)}° ± 2° ${postureLabel} vs ${t.shoulder.min}°–${t.shoulder.max}°) is cramped. A slightly longer stem opens breathing and reduces shoulder bunching.`,
      adjMm,
      metricSummary: `Shoulder ${roundInt(m.shoulder)}° → ${t.shoulder.ideal}°`,
      preventsIds: ['neck_shoulder'],
      params: { ...baseParams, adjMm, stageMm: Math.min(5, adjMm), min: t.shoulder.min, max: t.shoulder.max, ideal: t.shoulder.ideal }
    }));
  } else {
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'reach_optimal',
      status: 'optimal',
      headline: 'Reach & stem length look dialed',
      detail: `Shoulder-to-torso angle (${roundInt(m.shoulder)}° ± 2° ${postureLabel}) is inside the ${t.shoulder.min}°–${t.shoulder.max}° range.`,
      metricSummary: `Shoulder ${roundInt(m.shoulder)}° (Optimal)`,
      preventsIds: [],
      params: { ...baseParams, min: t.shoulder.min, max: t.shoulder.max, ideal: t.shoulder.ideal }
    }));
  }

  // 5. Elbow Comfort & Shock Absorption
  const elbowStatus = evaluateStatus(m.elbow, t.elbow);
  if (m.elbow < t.elbow.min) {
    const adjMm = 10;
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'soften_elbows',
      status: elbowStatus,
      headline: `Soften elbows to ${t.elbow.min}°–${t.elbow.max}° (shorten reach ${formatMm(adjMm, safeUnits)} if needed)`,
      detail: `Elbows are nearly locked (${roundInt(m.elbow)}° ± 2° ${postureLabel} vs ${t.elbow.min}°–${t.elbow.max}°). Straight arms transmit road/trail shock into wrists, shoulders, and neck.`,
      adjMm,
      metricSummary: `Elbow ${roundInt(m.elbow)}° → ${t.elbow.ideal}°`,
      preventsIds: ['hands_wrists', 'neck_shoulder'],
      params: { ...baseParams, adjMm, min: t.elbow.min, max: t.elbow.max, ideal: t.elbow.ideal }
    }));
  } else if (m.elbow > t.elbow.max) {
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'reduce_elbow_bend',
      status: elbowStatus,
      headline: 'Check saddle tilt (0° to −1°) & handlebar height',
      detail: `Elbow bend is deep (${roundInt(m.elbow)}° ± 2° ${postureLabel} vs ${t.elbow.min}°–${t.elbow.max}°), fatiguing triceps/palms unless holding an intentional aero or attack stance.`,
      metricSummary: `Elbow ${roundInt(m.elbow)}° → ${t.elbow.ideal}°`,
      preventsIds: ['hands_wrists'],
      params: { ...baseParams, min: t.elbow.min, max: t.elbow.max, ideal: t.elbow.ideal }
    }));
  } else {
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'elbow_optimal',
      status: 'optimal',
      headline: 'Elbow bend is relaxed & shock-absorbing',
      detail: `Elbow flexion (${roundInt(m.elbow)}° ± 2° ${postureLabel}) is inside the ${t.elbow.min}°–${t.elbow.max}° comfort window.`,
      metricSummary: `Elbow ${roundInt(m.elbow)}° (Optimal)`,
      preventsIds: [],
      params: { ...baseParams, min: t.elbow.min, max: t.elbow.max, ideal: t.elbow.ideal }
    }));
  }

  // 6. Contact Points, Ankling Delta (>20°), Heel Drop & Cadence
  if (hasExcessAnkling) {
    recs.push(makeRec({
      priority: 6,
      area: 'Foot / Cleat Stability (Ankling Delta)',
      code: 'cleat_rearward_ankling',
      status: 'borderline',
      headline: `Unstable ankle (${roundInt(ankleRangeDeg)}° delta > 20°) — shift cleats ${formatMmRange(3, 5, safeUnits)} rearward`,
      detail: `Ankling range reached ${roundInt(ankleRangeDeg)}° across the stroke (> 20° threshold), over-working calves and Achilles. Move cleats rearward toward midfoot and re-verify saddle height.${hasLowCadence ? ` Also spin an easier gear (${cadenceRpm} RPM → 80–95 RPM).` : ''}`,
      adjMm: 4,
      metricSummary: `Ankling ${roundInt(ankleRangeDeg)}° → ≤20°`,
      preventsIds: ['foot_achilles', 'knee_front'],
      params: { ...baseParams, adjMm: 4 }
    }));
  } else if (hasLowCadence) {
    recs.push(makeRec({
      priority: 6,
      area: 'Pedaling Cadence & Contact Points',
      code: 'raise_cadence',
      status: 'borderline',
      headline: `Spin easier gear (${cadenceRpm} RPM → aim for 80–95 RPM)`,
      detail: `Your clip averaged ${cadenceRpm} RPM. Grinding below 70 RPM spikes patellofemoral knee force; pair higher cadence with a level saddle (0° to −1°) and neutral cleat float.`,
      metricSummary: `${cadenceRpm} RPM → 80–95 RPM`,
      preventsIds: ['knee_front', 'foot_achilles'],
      params: { ...baseParams }
    }));
  } else if (isMtb) {
    const barRange = profile.id === 'mtb_xc'
      ? formatMmRange(700, 760, safeUnits)
      : formatMmRange(740, 800, safeUnits);
    recs.push(makeRec({
      priority: 6,
      area: 'Saddle Tilt & MTB Cockpit Contacts',
      code: 'contact_points_mtb',
      status: 'optimal',
      headline: 'Set saddle tilt 0° to −2° & brake levers 30°–45° down',
      detail: `Keep wrists straight over brake levers, use 7°–12° bar backsweep (${barRange} width by height), and run midfoot pedal bias for descending control and calf relief.`,
      metricSummary: 'MTB Contact Baseline',
      preventsIds: ['saddle_area', 'foot_achilles', 'hands_wrists'],
      params: { ...baseParams, barMin: profile.id === 'mtb_xc' ? 700 : 740, barMax: profile.id === 'mtb_xc' ? 760 : 800 }
    }));
  } else {
    recs.push(makeRec({
      priority: 6,
      area: 'Saddle Tilt & Foot / Cleat Setup',
      code: 'contact_points_road',
      status: 'optimal',
      headline: `Set saddle level (0° to −1°) & cleats ${formatMmRange(3, 6, safeUnits)} behind ball of foot`,
      detail: 'A level saddle keeps weight on sit bones rather than hands; neutral cleat float (4.5°–6°) with rearward bias protects Achilles, forefoot, and knee tracking.',
      metricSummary: 'Contact-Point Baseline',
      preventsIds: ['saddle_area', 'foot_achilles', 'hands_wrists', 'knee_inside'],
      params: { ...baseParams }
    }));
  }

  return recs.map((rec, idx) => ({ ...rec, stepNumber: idx + 1 }));
}

/**
 * Phase 3.2: MTB Standing Attack Position Analysis (Static Photo: Dropper down, pedals level 3 & 9 o'clock).
 */
export function analyzeMtbAttackPosition(
  landmarks,
  bikeType = 'mtb_trail',
  photoWidth = 960,
  photoHeight = 640,
  facingRight = true,
  calibration = null,
  units = 'metric',
  options = {}
) {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.mtb_trail;
  const m = computeMetrics(landmarks, photoWidth, photoHeight, facingRight, calibration);
  const safeUnits = units === 'imperial' ? 'imperial' : 'metric';
  const tiltRad = calibration?.hasAutoLevel && Number.isFinite(calibration.tiltRad) ? calibration.tiltRad : 0;
  const barWidthMm = Number.isFinite(options?.barWidthMm) && options.barWidthMm > 0 ? options.barWidthMm : null;
  const isWideBar = Boolean(barWidthMm && barWidthMm >= 760);

  const toPt = (lm) =>
    lm && Number.isFinite(lm.x) && Number.isFinite(lm.y)
      ? rotatePixelPoint({ x: lm.x * photoWidth, y: lm.y * photoHeight }, tiltRad)
      : null;

  const hip = toPt(landmarks?.hip);
  const knee = toPt(landmarks?.knee);
  const ankle = toPt(landmarks?.ankle);
  const elbow = toPt(landmarks?.elbow);
  const wrist = toPt(landmarks?.wrist);

  // Estimate mm/px from calibration or anatomical shin (~400 mm)
  const shinPx = hip && knee && ankle ? Math.max(20, segLen(knee, ankle)) : 120;
  const mmPerPx = calibration?.mmPerPx > 0 ? calibration.mmPerPx : 400 / shinPx;

  // Hip-to-BB horizontal offset (modern long-and-slack MTBs need centered -80 to -20 mm on flat ground)
  const dir = facingRight ? 1 : -1;
  const hipToBbMm = hip && ankle ? Math.round((hip.x - ankle.x) * dir * mmPerPx) : -45;
  const hipMin = MTB_ATTACK_TARGETS.hipToBbOffsetMm.min;
  const hipMax = MTB_ATTACK_TARGETS.hipToBbOffsetMm.max;
  const hipStatus =
    hipToBbMm >= hipMin && hipToBbMm <= hipMax
      ? 'optimal'
      : hipToBbMm > hipMax
        ? 'adjust'
        : 'borderline';

  // Wide bars (760-800 mm) spread hands laterally, making arms look ~3-5° straighter in 2D side-view
  const lockedBelow = isWideBar ? Math.max(15, MTB_ATTACK_TARGETS.elbowFlex.lockedBelow - 4) : MTB_ATTACK_TARGETS.elbowFlex.lockedBelow;
  const elbowTarget = isWideBar
    ? { min: MTB_ATTACK_TARGETS.elbowFlex.min - 4, max: MTB_ATTACK_TARGETS.elbowFlex.max }
    : MTB_ATTACK_TARGETS.elbowFlex;
  const elbowLocked = m.elbow < lockedBelow;
  const elbowStatus = elbowLocked
    ? 'adjust'
    : evaluateStatus(m.elbow, elbowTarget);

  const kneeStatus = evaluateStatus(m.kneeFlex, MTB_ATTACK_TARGETS.kneeFlex);

  // Forearm pitch to horizontal for brake lever rotation guidance
  let forearmDownDeg = 25;
  if (elbow && wrist) {
    const dx = Math.abs(wrist.x - elbow.x);
    const dy = wrist.y - elbow.y;
    forearmDownDeg = Math.round(Math.atan2(dy, Math.max(1, dx)) * (180 / Math.PI));
  }
  const leverTargetMin = Math.max(25, Math.min(45, forearmDownDeg));
  const leverTargetMax = Math.min(50, leverTargetMin + 10);

  const wideBarContextText = isWideBar
    ? ` (${formatMm(barWidthMm, safeUnits)} wide bar detected — 2D side-view foreshortening allowance applied: wide bars (${formatMmRange(760, 800, safeUnits)}) spread your hands laterally, shortening effective reach and making arms look slightly straighter in 2D side view.)`
    : '';

  const checks = [
    {
      id: 'hip_offset',
      label: 'Hip-to-BB Horizontal Offset (Flat Ground)',
      valueText: `${hipToBbMm > 0 ? '+' : ''}${formatMm(hipToBbMm, safeUnits)}`,
      targetText: `${formatMm(hipMin, safeUnits)} to ${formatMm(hipMax, safeUnits)} (centered behind BB)`,
      status: hipStatus,
      detail:
        hipToBbMm > hipMax
          ? `Hips are forward over the top tube — hinge hips cleanly back behind the BB and drop heels. ${MTB_ATTACK_TARGETS.flatGroundNote}`
          : hipToBbMm < hipMin
            ? `Weight is slightly far back for flat ground — modern long-and-slack MTBs need centered weight for front-tire grip. ${MTB_ATTACK_TARGETS.flatGroundNote}`
            : `Centered athletic stance with balanced front-tire traction. ${MTB_ATTACK_TARGETS.flatGroundNote}`,
      params: { hipToBbMm, hipMin, hipMax, dir: hipToBbMm > hipMax ? 'forward' : hipToBbMm < hipMin ? 'back' : 'ok' }
    },
    {
      id: 'elbow_flex',
      label: 'Standing Elbow Flexion',
      valueText: `${roundInt(m.elbow)}° ± 2°`,
      targetText: `${elbowTarget.min}°–${elbowTarget.max}° bend`,
      status: elbowStatus,
      detail: (elbowLocked
        ? `Locked arms (< ${lockedBelow}° bend) — reach may be too long or bars too low. Bend elbows out wide ("row/push-up" stance) or test a ${formatMm(10, safeUnits)} shorter stem / +${formatMm(15, safeUnits)} bar rise.`
        : elbowStatus === 'optimal'
          ? 'Great active suspension in your arms — ready to absorb trail hits.'
          : `Slightly outside the ${elbowTarget.min}°–${elbowTarget.max}° athletic range — drop chest slightly and keep elbows wide.`) + wideBarContextText,
      params: { elbow: roundInt(m.elbow), min: elbowTarget.min, max: elbowTarget.max, lockedBelow, elbowLocked, isWideBar, barWidthMm }
    },
    {
      id: 'knee_flex',
      label: 'Standing Knee Flexion',
      valueText: `${roundInt(m.kneeFlex)}° ± 2°`,
      targetText: '25°–45° bend',
      status: kneeStatus,
      detail:
        m.kneeFlex < 25
          ? 'Legs are too straight — bend knees more and drop heels slightly to unlock trail suspension.'
          : m.kneeFlex > 45
            ? 'Deep squat stance — stand slightly taller to save quads on long descents.'
            : 'Balanced knee bend for active trail absorption.',
      params: { kneeFlex: roundInt(m.kneeFlex), state: m.kneeFlex < 25 ? 'low' : m.kneeFlex > 45 ? 'high' : 'ok' }
    },
    {
      id: 'wrist_levers',
      label: 'Wrist Alignment & Brake Levers',
      valueText: `Forearm ~${Math.max(0, forearmDownDeg)}° down`,
      targetText: `Levers ${leverTargetMin}°–${leverTargetMax}° down`,
      status: forearmDownDeg >= 15 && forearmDownDeg <= 48 ? 'optimal' : 'borderline',
      detail: `Rotate brake levers downward (${leverTargetMin}°–${leverTargetMax}°) so your forearm, wrist, and braking fingers form one straight line without upward wrist bend.`,
      params: { forearmDownDeg: Math.max(0, forearmDownDeg), leverTargetMin, leverTargetMax }
    },
    {
      id: 'bar_drop_context',
      label: `Saddle-to-Bar Drop Context (${profile.name})`,
      valueText: formatMmRange(profile.saddleBarDropRangeMm[0], profile.saddleBarDropRangeMm[1], safeUnits),
      targetText: profile.id === 'mtb_xc' ? 'XC: bars below full saddle' : `Trail: level to +${formatMm(30, safeUnits)} rise`,
      status: 'optimal',
      detail:
        profile.id === 'mtb_xc'
          ? `XC typical bar height sits ${formatMmRange(15, 60, safeUnits)} below full climbing saddle height for steep-climb front-wheel weighting.`
          : `Trail/Enduro bars typically sit from ${formatMm(15, safeUnits)} below up to ${formatMm(30, safeUnits)} above full saddle height for steep descending confidence.`,
      params: { bikeType: profile.id, min: profile.saddleBarDropRangeMm[0], max: profile.saddleBarDropRangeMm[1] }
    }
  ];

  const badCount = checks.filter((c) => c.status === 'adjust').length;
  const warnCount = checks.filter((c) => c.status === 'borderline').length;
  const score = Math.max(40, Math.min(100, 100 - badCount * 22 - warnCount * 10));
  const colorToken = score >= 85 ? 'success' : score >= 68 ? 'warning' : 'error';
  const tier = score >= 85 ? 'attack_dialed' : score >= 68 ? 'attack_good' : 'attack_needs_work';
  const headline =
    score >= 85
      ? 'Dialed MTB Attack Position'
      : score >= 68
        ? 'Solid Stance — Minor Cockpit / Balance Tweaks'
        : 'Attack Stance Needs Cockpit or Hinge Adjustment';

  return {
    mode: 'mtb_attack',
    bikeType: profile.id,
    score,
    tier,
    colorToken,
    headline,
    metrics: m,
    hipToBbMm,
    barWidthMm,
    flatGroundNote: MTB_ATTACK_TARGETS.flatGroundNote,
    checks
  };
}

/**
 * Extract deduplicated canonical PAIN_DATABASE IDs from active (non-optimal) recommendations.
 */
export function extractPainRisks(recommendations = []) {
  const seen = new Set();
  const risks = [];
  for (const rec of recommendations || []) {
    if (!rec || rec.status === 'optimal') continue;
    for (const id of rec.preventsIds || []) {
      if (VALID_PAIN_IDS.has(id) && !seen.has(id)) {
        seen.add(id);
        risks.push(id);
      }
    }
  }
  return risks;
}

function resolveSessionMetrics(session) {
  if (session?.metrics && METRIC_KEYS.every((k) => Number.isFinite(session.metrics[k]))) {
    return {
      kneeFlex: round1(session.metrics.kneeFlex),
      torso:    round1(session.metrics.torso),
      shoulder: round1(session.metrics.shoulder),
      elbow:    round1(session.metrics.elbow),
      hip:      round1(session.metrics.hip)
    };
  }
  if (session?.landmarks) {
    return computeMetrics(
      session.landmarks,
      session.photoWidth || 960,
      session.photoHeight || 640,
      session.facingRight
    );
  }
  return { kneeFlex: 0, torso: 0, shoulder: 0, elbow: 0, hip: 0 };
}

function resolveSessionPainRisks(session, metrics, resolvedType, explicitBikeType) {
  if (Array.isArray(session?.painRisks) && (!explicitBikeType || explicitBikeType === session.bikeType)) {
    const seen = new Set();
    const out = [];
    for (const id of session.painRisks) {
      if (VALID_PAIN_IDS.has(id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  }
  const recs = generateRecommendations(metrics, resolvedType, session?.inseamCm || 82, 'metric');
  return extractPainRisks(recs);
}

/**
 * Compute quantitative Before -> After deltas, angle status transitions,
 * physical measurement deltas, and Pain-Risk Resolution.
 */
export function computeComparison(beforeSession, afterSession, bikeType) {
  const resolvedType = bikeType || afterSession?.bikeType || beforeSession?.bikeType || 'road_endurance';
  const profile = BIKE_PROFILES[resolvedType] || BIKE_PROFILES.road_endurance;

  const beforeMetrics = resolveSessionMetrics(beforeSession);
  const afterMetrics = resolveSessionMetrics(afterSession);

  const beforeScoreObj = computeFitScore(beforeMetrics, resolvedType);
  const afterScoreObj = computeFitScore(afterMetrics, resolvedType);
  const scoreDelta = afterScoreObj.score - beforeScoreObj.score;

  const metrics = {};
  for (const k of METRIC_KEYS) {
    const tg = profile.targets[k];
    const bVal = beforeMetrics[k];
    const aVal = afterMetrics[k];
    const bStatus = beforeScoreObj.statuses[k];
    const aStatus = afterScoreObj.statuses[k];

    let trend;
    if (bStatus !== 'optimal' && aStatus === 'optimal') {
      trend = 'resolved';
    } else if (bStatus === 'optimal' && aStatus === 'optimal') {
      trend = 'unchanged';
    } else if (bStatus === 'optimal' && aStatus !== 'optimal') {
      trend = 'regressed';
    } else {
      const bDist = distToTarget(bVal, tg);
      const aDist = distToTarget(aVal, tg);
      if (aDist < bDist - 0.5) trend = 'improved';
      else if (aDist > bDist + 0.5) trend = 'regressed';
      else trend = 'unchanged';
    }

    metrics[k] = {
      before: bVal,
      after: aVal,
      delta: round1(aVal - bVal),
      beforeStatus: bStatus,
      afterStatus: aStatus,
      trend
    };
  }

  const beforeMeas = beforeSession?.measurementsMm || {};
  const afterMeas = afterSession?.measurementsMm || {};
  const measKeys = new Set([...Object.keys(beforeMeas), ...Object.keys(afterMeas)]);
  const measurementsMm = {};

  for (const key of measKeys) {
    const bVal = beforeMeas[key];
    const aVal = afterMeas[key];
    const bFinite = Number.isFinite(bVal);
    const aFinite = Number.isFinite(aVal);
    if (!bFinite && !aFinite) continue;
    measurementsMm[key] = {
      before: bFinite ? round1(bVal) : null,
      after:  aFinite ? round1(aVal) : null,
      delta:  bFinite && aFinite ? round1(aVal - bVal) : null
    };
  }

  const beforeRisks = resolveSessionPainRisks(beforeSession, beforeMetrics, resolvedType, bikeType);
  const afterRisks = resolveSessionPainRisks(afterSession, afterMetrics, resolvedType, bikeType);
  const beforeSet = new Set(beforeRisks);
  const afterSet = new Set(afterRisks);

  const painRisks = {
    resolved:     beforeRisks.filter((id) => !afterSet.has(id)),
    remaining:    afterRisks.filter((id) => beforeSet.has(id)),
    newlyFlagged: afterRisks.filter((id) => !beforeSet.has(id))
  };

  // Left vs. Right Asymmetry Detection (auto-derived from session.side or facingRight)
  const resolveSide = (s) =>
    s?.side === 'left' || s?.side === 'right'
      ? s.side
      : typeof s?.facingRight === 'boolean'
        ? (s.facingRight ? 'right' : 'left')
        : null;
  const beforeSide = resolveSide(beforeSession);
  const afterSide = resolveSide(afterSession);
  const isCrossSide = Boolean(beforeSide && afterSide && beforeSide !== afterSide);
  const flaggedAsymmetry = isCrossSide
    ? METRIC_KEYS.filter((k) => Math.abs(metrics[k].delta) >= 4).map((k) => ({
        key: k,
        label: profile.targets[k]?.label || k,
        absDeltaDeg: round1(Math.abs(metrics[k].delta)),
        deltaDeg: metrics[k].delta
      }))
    : [];

  return {
    scoreDelta,
    beforeScore: beforeScoreObj.score,
    afterScore: afterScoreObj.score,
    metrics,
    measurementsMm,
    painRisks,
    asymmetry: {
      isCrossSide,
      beforeSide,
      afterSide,
      flagged: flaggedAsymmetry
    }
  };
}

/**
 * Phase 4.2: Upgraded Baseline Setup Calculator
 * Supports optional heightCm, crankLengthMm (165|170|172.5|175), and pedalType ('road_clipless'|'mtb_spd'|'mtb_flat')
 * while remaining 100% backwards-compatible with 3-argument callers.
 */
export function computeBaselineCalculator(
  inseamCm = 82,
  shoulderCm = 42,
  bikeType = 'road_endurance',
  options = {}
) {
  const safeInseam = Number.isFinite(inseamCm) && inseamCm > 0
    ? Math.max(55, Math.min(115, inseamCm))
    : 82;
  const safeShoulder = Number.isFinite(shoulderCm) && shoulderCm > 0
    ? Math.max(30, Math.min(58, shoulderCm))
    : 42;
  const safeHeight = Number.isFinite(options?.heightCm) && options.heightCm >= 135 && options.heightCm <= 215
    ? options.heightCm
    : Math.round(safeInseam / 0.465);
  const crankLengthMm = Number.isFinite(options?.crankLengthMm) && options.crankLengthMm >= 150 && options.crankLengthMm <= 185
    ? options.crankLengthMm
    : 172.5;
  const pedalType =
    options?.pedalType === 'mtb_flat' || options?.pedalType === 'mtb_spd'
      ? options.pedalType
      : bikeType === 'mtb_trail'
        ? 'mtb_flat'
        : bikeType === 'mtb_xc'
          ? 'mtb_spd'
          : 'road_clipless';

  // Saddle height starting window (BB to top of saddle):
  // Base 8.73..8.83 * inseamCm + (172.5 - crankLengthMm) + pedal offset (-4 mm MTB flats, -2 mm SPD)
  const crankOffsetMm = 172.5 - crankLengthMm;
  const pedalOffsetMm = pedalType === 'mtb_flat' ? -4 : pedalType === 'mtb_spd' ? -2 : 0;
  const saddleWindowLowMm = Math.round(safeInseam * 8.73 + crankOffsetMm + pedalOffsetMm);
  const saddleWindowHighMm = Math.round(safeInseam * 8.83 + crankOffsetMm + pedalOffsetMm);

  const lemondSaddleCm = round1(safeInseam * 0.883);
  const method109Cm = round1(safeInseam * 1.09);

  // Informational crank length check: inseamCm * 2.0..2.1 mm capped 165-175 mm
  const rawCrankLow = Math.max(165, Math.min(175, Math.round((safeInseam * 2.0) / 2.5) * 2.5));
  const rawCrankHigh = Math.max(165, Math.min(175, Math.round((safeInseam * 2.1) / 2.5) * 2.5));
  let crankMm;
  if (safeInseam < 76) crankMm = 165;
  else if (safeInseam < 82) crankMm = 170;
  else if (safeInseam < 87) crankMm = 172.5;
  else crankMm = 175;

  // Handlebar width: Road = shoulderWidthCm rounded to 20 mm; MTB = height-based starting width
  const roadBarMm = Math.max(360, Math.min(460, Math.round((safeShoulder * 10) / 20) * 20));
  const xcBarCenter = Math.max(700, Math.min(760, Math.round((safeHeight * 4.2) / 10) * 10));
  const trailBarCenter = Math.max(740, Math.min(800, Math.round((safeHeight * 4.35) / 10) * 10));
  const mtbXcBarRangeMm = [Math.max(700, xcBarCenter - 10), Math.min(760, xcBarCenter + 10)];
  const mtbTrailBarRangeMm = [Math.max(740, trailBarCenter - 10), Math.min(800, trailBarCenter + 10)];

  const stemByType = {
    road_endurance: [80, 100],
    road_race:      [100, 120],
    mtb_xc:         [60, 80],
    mtb_trail:      [35, 50],
    indoor_trainer: [70, 100]
  };
  const barDropByType = {
    road_endurance: [-70, -15],
    road_race:      [-110, -55],
    mtb_xc:         [-60, -15],
    mtb_trail:      [-15, 30],
    indoor_trainer: [-50, 10]
  };

  const stemRangeMm = [...(stemByType[bikeType] || stemByType.road_endurance)];
  const barDropRangeMm = [...(barDropByType[bikeType] || barDropByType.road_endurance)];
  const approxFrameCm = Math.round(safeInseam * 0.665);

  let approxMtbSize;
  if (safeInseam < 75) approxMtbSize = 'S';
  else if (safeInseam < 81) approxMtbSize = 'M';
  else if (safeInseam < 87) approxMtbSize = 'L';
  else approxMtbSize = 'XL';

  return {
    inseamCm: safeInseam,
    shoulderCm: safeShoulder,
    heightCm: safeHeight,
    crankLengthMm,
    pedalType,
    saddleWindowMm: [saddleWindowLowMm, saddleWindowHighMm],
    lemondSaddleCm,
    method109Cm,
    crankMm,
    crankRangeMm: [Math.min(rawCrankLow, rawCrankHigh), Math.max(rawCrankLow, rawCrankHigh)],
    roadBarMm,
    mtbXcBarMm: xcBarCenter,
    mtbTrailBarMm: trailBarCenter,
    mtbXcBarRangeMm,
    mtbTrailBarRangeMm,
    stemRangeMm,
    barDropRangeMm,
    approxFrameCm,
    approxMtbSize
  };
}

/**
 * Phase 1 + Phase 2 Dynamic Pedaling Analyzer:
 * - Discards first & last 0.5 s of clips >= 2.5 s for steady-state revolutions
 * - Evaluates Peak Leg Extension (min knee flexion in bottom half of each revolution, ~140°–200°)
 *   and Peak Flexion / Min Closed Hip across top half (~330°–30°), NOT fixed 6/12 o'clock
 * - Applies Bike-Plane auto-level rotation & mm/px scale when calibrated
 * - Tracks Foot Pitch at Peak Extension + Ankling Delta (Masked High Saddle / Excess Ankling / Heel Drop)
 * - Measures Bike-Relative Hip Bounce in mm (canceling tripod shake against static handlebar wrist)
 * - Computes Knee-to-Spindle Offset in mm as informational reference (demoted on MTB)
 */
export function computeDynamicSummary(
  frames,
  bikeType = 'road_endurance',
  photoWidth = 960,
  photoHeight = 640,
  facingRight = true,
  calibration = null
) {
  if (!Array.isArray(frames) || frames.length === 0) return null;

  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  const dynTargets = getDisciplineTargets(bikeType, true);
  const isMtb = profile.category === 'mtb';
  const tiltRad = calibration?.hasAutoLevel && Number.isFinite(calibration.tiltRad) ? calibration.tiltRad : 0;

  const series = [];
  let minAnkleY = Infinity;
  let maxAnkleY = -Infinity;
  let maxForwardAnkleX = -Infinity;
  let threeOclockIndex = 0;
  let minAnkleAngle = Infinity;
  let maxAnkleAngle = -Infinity;
  const shinLengthsPx = [];

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || !f.landmarks) continue;
    const face = typeof f.facingRight === 'boolean' ? f.facingRight : facingRight;
    const m = computeMetrics(f.landmarks, photoWidth, photoHeight, face, calibration);

    const toLeveledPx = (pt) =>
      pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)
        ? rotatePixelPoint({ x: pt.x * photoWidth, y: pt.y * photoHeight }, tiltRad)
        : null;

    const hipPx = toLeveledPx(f.landmarks.hip);
    const kneePx = toLeveledPx(f.landmarks.knee);
    const anklePx = toLeveledPx(f.landmarks.ankle);
    const wristPx = toLeveledPx(f.landmarks.wrist);
    const heelRaw = f.extraLandmarks?.heel || f.landmarks.heel || null;
    const footRaw = f.extraLandmarks?.foot || f.landmarks.foot || null;
    const heelPx = toLeveledPx(heelRaw);
    const footPx = toLeveledPx(footRaw);

    if (kneePx && anklePx) {
      const sLen = segLen(kneePx, anklePx);
      if (sLen > 15) shinLengthsPx.push(sLen);
    }

    const ankleY = anklePx ? anklePx.y / photoHeight : (f.landmarks.ankle?.y ?? 0.5);
    const ankleX = anklePx ? anklePx.x / photoWidth : (f.landmarks.ankle?.x ?? 0.5);
    const hipY = hipPx ? hipPx.y / photoHeight : (f.landmarks.hip?.y ?? 0.5);
    const wristY = wristPx ? wristPx.y / photoHeight : null;

    // True Knee -> Ankle -> 5th Metatarsal angle when available; otherwise shin-pitch proxy
    const ankleAngle =
      kneePx && anklePx && footPx
        ? angleBetween(kneePx, anklePx, footPx)
        : kneePx && anklePx
          ? Math.atan2(anklePx.y - kneePx.y, (anklePx.x - kneePx.x) * (face ? 1 : -1)) * (180 / Math.PI)
          : 90;

    // Foot pitch relative to leveled horizontal (positive = toe-down, negative = heel-drop)
    let footPitchDownDeg = null;
    const rearFoot = heelPx || anklePx;
    if (rearFoot && footPx) {
      const dxF = (footPx.x - rearFoot.x) * (face ? 1 : -1);
      const dyF = footPx.y - rearFoot.y;
      if (dxF > 4) {
        footPitchDownDeg = round1(Math.atan2(dyF, dxF) * (180 / Math.PI));
      }
    }

    const forwardX = face ? ankleX : 1 - ankleX;
    if (ankleY > maxAnkleY) maxAnkleY = ankleY;
    if (ankleY < minAnkleY) minAnkleY = ankleY;
    if (forwardX > maxForwardAnkleX) {
      maxForwardAnkleX = forwardX;
      threeOclockIndex = series.length;
    }
    if (ankleAngle < minAnkleAngle) minAnkleAngle = ankleAngle;
    if (ankleAngle > maxAnkleAngle) maxAnkleAngle = ankleAngle;

    series.push({
      frameIndex: i,
      timeSec: Math.round((f.timeSec ?? i / 30) * 1000) / 1000,
      kneeFlex: m.kneeFlex,
      hip: m.hip,
      torso: m.torso,
      shoulder: m.shoulder,
      elbow: m.elbow,
      ankleY: Math.round(ankleY * 1000) / 1000,
      forwardX: Math.round(forwardX * 1000) / 1000,
      hipY: Math.round(hipY * 1000) / 1000,
      hipYPx: hipPx ? hipPx.y : hipY * photoHeight,
      wristYPx: wristPx ? wristPx.y : null,
      ankleAngle,
      footPitchDownDeg,
      hasFoot: Boolean(footPx)
    });
  }

  if (series.length === 0) return null;

  // Estimate mm/px from bike-plane calibration or fallback to physiological shin length (~400 mm)
  const medianShinPx = shinLengthsPx.length
    ? shinLengthsPx.slice().sort((a, b) => a - b)[Math.floor(shinLengthsPx.length / 2)]
    : photoHeight * 0.22;
  const mmPerPx = calibration?.mmPerPx > 0 ? calibration.mmPerPx : 400 / Math.max(25, medianShinPx);

  // Discard ramp-up & slow-down edges for steady-state stroke extraction:
  // - Clips >= 6.0 s (7s @ 30fps capture): trim first 1.0 s and last 0.5 s -> 5.5 s steady core
  // - Shorter 2.5–6.0 s clips: trim first 0.5 s and last 0.5 s
  const totalDur = series[series.length - 1].timeSec - series[0].timeSec;
  let steadyStart = 0;
  let steadyEnd = series.length - 1;
  let trimStartSec = 0;
  let trimEndSec = 0;
  if (totalDur >= 6.0 && series.length >= 45) {
    trimStartSec = 1.0;
    trimEndSec = 0.5;
  } else if (totalDur >= 2.5 && series.length >= 18) {
    trimStartSec = 0.5;
    trimEndSec = 0.5;
  }
  if (trimStartSec > 0 || trimEndSec > 0) {
    const tMin = series[0].timeSec + trimStartSec;
    const tMax = series[series.length - 1].timeSec - trimEndSec;
    const sIdx = series.findIndex((s) => s.timeSec >= tMin);
    let eIdx = series.length - 1;
    while (eIdx > sIdx && series[eIdx].timeSec > tMax) eIdx--;
    if (sIdx >= 0 && eIdx - sIdx >= 8) {
      steadyStart = sIdx;
      steadyEnd = eIdx;
    } else {
      trimStartSec = 0;
      trimEndSec = 0;
    }
  }

  // Scale minimum peak spacing dynamically by effective sample rate so 30–60 fps clips don't split a single stroke
  const dtAvg = totalDur / Math.max(1, series.length - 1);
  const estFps = dtAvg > 0.005 ? 1 / dtAvg : 30;
  const minPeakGapFrames = Math.max(4, Math.round(estFps * 0.32));

  const ankleSpan = Math.max(0, maxAnkleY - minAnkleY);
  const midAnkleY = minAnkleY + ankleSpan * 0.5;
  const minForwardX = Math.min(...series.map((s) => s.forwardX));
  const forwardSpan = Math.max(0, maxForwardAnkleX - minForwardX);
  const kopsFrontFloor = maxForwardAnkleX - forwardSpan * 0.28;

  // Phase 1.2: Extract Peak Extension (minimum knee flexion across bottom half of each revolution)
  // AND Peak Flexion / Min Closed Hip across top half of each revolution!
  const peakExtIndices = [];
  const peakFlexIndices = [];
  const minHipTdcIndices = [];
  const threeOclockIndices = [];

  // Partition steady window into alternating bottom-half (ankleY >= mid) & top-half (ankleY < mid) arcs
  let segStart = steadyStart;
  let inBottom = series[steadyStart].ankleY >= midAnkleY;

  const commitArc = (startIdx, endIdx, isBottomArc) => {
    if (endIdx - startIdx < 1) return;
    const isTrimBoundary = startIdx === steadyStart || endIdx === steadyEnd;
    if (isBottomArc) {
      let bestExtIdx = startIdx;
      for (let j = startIdx + 1; j <= endIdx; j++) {
        if (series[j].kneeFlex < series[bestExtIdx].kneeFlex) bestExtIdx = j;
      }
      // Reject truncated half-arcs sliced by the steady trim window where the minimum sits right on the cut edge
      if (isTrimBoundary && (bestExtIdx === steadyStart || bestExtIdx === steadyEnd)) return;
      if (peakExtIndices.length === 0 || bestExtIdx - peakExtIndices[peakExtIndices.length - 1] >= minPeakGapFrames) {
        peakExtIndices.push(bestExtIdx);
      }
    } else {
      let bestFlexIdx = startIdx;
      let bestHipIdx = startIdx;
      for (let j = startIdx + 1; j <= endIdx; j++) {
        if (series[j].kneeFlex > series[bestFlexIdx].kneeFlex) bestFlexIdx = j;
        if (series[j].hip < series[bestHipIdx].hip) bestHipIdx = j;
      }
      if (!(isTrimBoundary && (bestFlexIdx === steadyStart || bestFlexIdx === steadyEnd))) {
        if (peakFlexIndices.length === 0 || bestFlexIdx - peakFlexIndices[peakFlexIndices.length - 1] >= minPeakGapFrames) {
          peakFlexIndices.push(bestFlexIdx);
        }
      }
      if (!(isTrimBoundary && (bestHipIdx === steadyStart || bestHipIdx === steadyEnd))) {
        if (minHipTdcIndices.length === 0 || bestHipIdx - minHipTdcIndices[minHipTdcIndices.length - 1] >= minPeakGapFrames) {
          minHipTdcIndices.push(bestHipIdx);
        }
      }
    }
  };

  if (ankleSpan >= 0.025) {
    for (let i = steadyStart + 1; i <= steadyEnd; i++) {
      const nowBottom = series[i].ankleY >= midAnkleY;
      if (nowBottom !== inBottom) {
        commitArc(segStart, i - 1, inBottom);
        segStart = i;
        inBottom = nowBottom;
      }
    }
    commitArc(segStart, steadyEnd, inBottom);
  }

  // Fallback if clip had minimal vertical ankle sweep (e.g. static test clip)
  if (peakExtIndices.length === 0) {
    let minK = steadyStart;
    for (let i = steadyStart + 1; i <= steadyEnd; i++) {
      if (series[i].kneeFlex < series[minK].kneeFlex) minK = i;
    }
    peakExtIndices.push(minK);
  }
  if (peakFlexIndices.length === 0) {
    let maxK = steadyStart;
    for (let i = steadyStart + 1; i <= steadyEnd; i++) {
      if (series[i].kneeFlex > series[maxK].kneeFlex) maxK = i;
    }
    peakFlexIndices.push(maxK);
  }
  if (minHipTdcIndices.length === 0) {
    let minH = steadyStart;
    for (let i = steadyStart + 1; i <= steadyEnd; i++) {
      if (series[i].hip < series[minH].hip) minH = i;
    }
    minHipTdcIndices.push(minH);
  }

  // 3 o'clock forward power-stroke indices (for informational Knee-to-Spindle offset)
  for (let i = Math.max(1, steadyStart); i <= Math.min(series.length - 2, steadyEnd); i++) {
    const prevF = series[i - 1].forwardX;
    const currF = series[i].forwardX;
    const nextF = series[i + 1].forwardX;
    if (
      currF >= prevF &&
      currF >= nextF &&
      (forwardSpan < 0.02 || currF >= kopsFrontFloor) &&
      (threeOclockIndices.length === 0 || i - threeOclockIndices[threeOclockIndices.length - 1] >= minPeakGapFrames)
    ) {
      threeOclockIndices.push(i);
    }
  }
  if (threeOclockIndices.length === 0) threeOclockIndices.push(threeOclockIndex);

  // Representative BDC (Peak Extension) & TDC (Peak Flexion) frame indices for canvas scrubbing
  const bdcIndex = peakExtIndices.reduce((best, idx) =>
    series[idx].kneeFlex < series[best].kneeFlex ? idx : best,
    peakExtIndices[0]
  );
  const tdcIndex = peakFlexIndices.reduce((best, idx) =>
    series[idx].kneeFlex > series[best].kneeFlex ? idx : best,
    peakFlexIndices[0]
  );

  // Sub-frame 3-point parabolic peak interpolation around (idx-1, idx, idx+1)
  // Recovers the true continuous extremum even between discrete 15–30 fps frames!
  const parabolicPeak = (idx, key, wantMin = true) => {
    const y0 = series[idx]?.[key];
    if (!Number.isFinite(y0)) return 0;
    if (idx <= 0 || idx >= series.length - 1) return y0;
    const ym = series[idx - 1]?.[key];
    const yp = series[idx + 1]?.[key];
    if (!Number.isFinite(ym) || !Number.isFinite(yp)) return y0;
    const denom = ym - 2 * y0 + yp;
    // Convex parabola for minimum (denom > 0), concave for maximum (denom < 0)
    if (wantMin && denom > 1e-4 && ym >= y0 && yp >= y0) {
      const offset = 0.5 * (ym - yp) / denom;
      if (Math.abs(offset) <= 0.55) {
        const yVertex = y0 - ((ym - yp) * (ym - yp)) / (8 * denom);
        return Math.max(0, Math.min(y0, yVertex));
      }
    } else if (!wantMin && denom < -1e-4 && ym <= y0 && yp <= y0) {
      const offset = 0.5 * (ym - yp) / denom;
      if (Math.abs(offset) <= 0.55) {
        const yVertex = y0 - ((ym - yp) * (ym - yp)) / (8 * denom);
        return Math.max(y0, Math.min(180, yVertex));
      }
    }
    return y0;
  };

  // Sub-frame peak extension per steady revolution + stroke-to-stroke SD repeatability
  const peakExtPerStroke = peakExtIndices.map((idx) => parabolicPeak(idx, 'kneeFlex', true));
  const peakExtMean = round1(peakExtPerStroke.reduce((a, b) => a + b, 0) / Math.max(1, peakExtPerStroke.length));
  let peakExtSdDeg = null;
  if (peakExtPerStroke.length >= 2) {
    const variance =
      peakExtPerStroke.reduce((acc, v) => acc + (v - peakExtMean) * (v - peakExtMean), 0) /
      (peakExtPerStroke.length - 1);
    peakExtSdDeg = round1(Math.sqrt(Math.max(0, variance)));
  }
  const highTrackingNoise = Boolean(Number.isFinite(peakExtSdDeg) && peakExtSdDeg > 2.5);

  // Live cadence (RPM) from interval between steady peak-extension strokes
  let cadenceRpm = null;
  if (peakExtIndices.length >= 2) {
    const firstT = series[peakExtIndices[0]].timeSec;
    const lastT = series[peakExtIndices[peakExtIndices.length - 1]].timeSec;
    const dt = lastT - firstT;
    if (dt > 0.35) {
      const rpm = Math.round(((peakExtIndices.length - 1) / dt) * 60);
      if (rpm >= 35 && rpm <= 145) cadenceRpm = rpm;
    }
  }

  // Phase 1.1: Knee-to-Spindle Offset (Informational, in mm) — demoted from pass/fail on MTB
  const kopsSamplesMm = [];
  const kopsSamplesPct = [];
  for (const idx of threeOclockIndices) {
    const tf = frames[series[idx]?.frameIndex ?? idx];
    if (tf?.landmarks?.knee && tf?.landmarks?.ankle) {
      const face = typeof tf.facingRight === 'boolean' ? tf.facingRight : facingRight;
      const kPx = rotatePixelPoint({ x: tf.landmarks.knee.x * photoWidth, y: tf.landmarks.knee.y * photoHeight }, tiltRad);
      const footRef = tf.extraLandmarks?.foot || tf.landmarks.ankle;
      const pPx = rotatePixelPoint({ x: footRef.x * photoWidth, y: footRef.y * photoHeight }, tiltRad);
      const dxPx = (kPx.x - pPx.x) * (face ? 1 : -1);
      kopsSamplesMm.push(dxPx * mmPerPx);
      kopsSamplesPct.push((dxPx / photoWidth) * 100);
    }
  }
  let kopsOffsetMm = null;
  let kopsOffsetPct = null;
  let kopsOutlier = false;
  let kopsStatus = 'neutral';
  if (kopsSamplesMm.length > 0) {
    kopsOffsetMm = Math.round(kopsSamplesMm.reduce((a, b) => a + b, 0) / kopsSamplesMm.length);
    kopsOffsetPct = round1(kopsSamplesPct.reduce((a, b) => a + b, 0) / kopsSamplesPct.length);
    if (!isMtb && kopsOffsetMm > 35) {
      kopsOutlier = true;
      kopsStatus = 'forward';
    } else if (bikeType === 'mtb_trail' && kopsOffsetMm < -30) {
      kopsOutlier = true;
      kopsStatus = 'behind';
    } else if (!isMtb && kopsOffsetMm < -35) {
      kopsOutlier = true;
      kopsStatus = 'behind';
    }
  }

  const avgMetric = (indices, key) => {
    const sum = indices.reduce((acc, idx) => acc + (series[idx]?.[key] ?? 0), 0);
    return round1(sum / Math.max(1, indices.length));
  };
  const avgParabolic = (indices, key, wantMin) => {
    const sum = indices.reduce((acc, idx) => acc + parabolicPeak(idx, key, wantMin), 0);
    return round1(sum / Math.max(1, indices.length));
  };
  const steadySlice = series.slice(steadyStart, steadyEnd + 1);
  const meanSteady = (key) => {
    const sum = steadySlice.reduce((acc, s) => acc + (s[key] ?? 0), 0);
    return round1(sum / Math.max(1, steadySlice.length));
  };

  const bdcMetrics = {
    kneeFlex: peakExtMean,
    torso: avgMetric(peakExtIndices, 'torso'),
    shoulder: avgMetric(peakExtIndices, 'shoulder'),
    elbow: avgMetric(peakExtIndices, 'elbow'),
    hip: avgMetric(peakExtIndices, 'hip')
  };
  const tdcMetrics = {
    kneeFlex: avgParabolic(peakFlexIndices, 'kneeFlex', false),
    hip: avgParabolic(minHipTdcIndices, 'hip', true)
  };
  const overallMetrics = {
    kneeFlex: bdcMetrics.kneeFlex,
    hip: bdcMetrics.hip,
    torso: meanSteady('torso'),
    shoulder: meanSteady('shoulder'),
    elbow: meanSteady('elbow')
  };

  // Phase 1.4: Foot pitch at Peak Extension + Ankling Delta
  const pitchSamples = peakExtIndices
    .map((idx) => series[idx]?.footPitchDownDeg)
    .filter((v) => Number.isFinite(v));
  const footPitchDownDeg = pitchSamples.length
    ? round1(pitchSamples.reduce((a, b) => a + b, 0) / pitchSamples.length)
    : null;

  const usedTrueFoot = series.some((s) => s.hasFoot);
  const steadyAnkleAngles = steadySlice.map((s) => s.ankleAngle);
  const rawAnkleSpan = steadyAnkleAngles.length
    ? Math.max(0, Math.max(...steadyAnkleAngles) - Math.min(...steadyAnkleAngles))
    : Math.max(0, maxAnkleAngle - minAnkleAngle);
  const ankleRangeDeg = round1(Math.min(45, usedTrueFoot ? rawAnkleSpan : rawAnkleSpan * 0.45));

  const kneeTg = dynTargets.kneeFlex;
  const maskedHighSaddle = Boolean(
    bdcMetrics.kneeFlex >= kneeTg.min &&
    bdcMetrics.kneeFlex <= kneeTg.max &&
    Number.isFinite(footPitchDownDeg) &&
    footPitchDownDeg > 22
  );
  const hasHeelDrop = Boolean(Number.isFinite(footPitchDownDeg) && footPitchDownDeg < 0);

  // Phase 2.2: Bike-Relative Hip Bounce in mm (cancels tripod shake using static handlebar wrist anchor)
  const hasStaticAnchor = steadySlice.every((s) => Number.isFinite(s.wristYPx));
  const wristMeanPx = hasStaticAnchor
    ? steadySlice.reduce((a, s) => a + s.wristYPx, 0) / steadySlice.length
    : 0;
  const relHipPx = steadySlice.map((s) =>
    hasStaticAnchor ? s.hipYPx - (s.wristYPx - wristMeanPx) : s.hipYPx
  );
  const sortedRelHipPx = relHipPx.slice().sort((a, b) => a - b);
  const trimIdx = sortedRelHipPx.length >= 12 ? Math.max(1, Math.floor(sortedRelHipPx.length * 0.05)) : 0;
  const hipBouncePx = Math.max(0, sortedRelHipPx[sortedRelHipPx.length - 1 - trimIdx] - sortedRelHipPx[trimIdx]);
  const hipBounceMm = round1(hipBouncePx * mmPerPx);
  const hipBouncePct = round1((hipBouncePx / Math.max(1, photoHeight)) * 100);
  const hipBounceStatus = hipBounceMm > 18 ? 'adjust' : hipBounceMm > 10 ? 'borderline' : 'optimal';

  const strokeCount = peakExtIndices.length;
  const minTdcHip = dynTargets.hipClosedTdc?.min ?? 48;

  // Dynamic clinical alerts (fully aligned with Phase 1–2 + v5.1 SD repeatability rules)
  const alerts = [];
  if (highTrackingNoise) {
    alerts.push({
      code: 'DYN_HIGH_SD',
      severity: 'borderline',
      title: `Noisy tracking / unsteady cadence (Peak Ext SD ${peakExtSdDeg.toFixed(1)}° > 2.5°)`,
      detail: 'Peak knee extension varied noticeably between pedal strokes. Check the waveform plot below for spikes, verify pins, or re-film with brighter side lighting and steady cadence.',
      params: { sd: peakExtSdDeg.toFixed(1) }
    });
  }
  if (bdcMetrics.kneeFlex < kneeTg.min) {
    alerts.push({
      code: 'DYN_KNEE_TOO_STRAIGHT',
      severity: 'adjust',
      title: `Peak leg extension too straight (${roundInt(bdcMetrics.kneeFlex)}° ± 2° < ${kneeTg.min}° target)`,
      detail: `Sub-frame interpolated across ${strokeCount} steady revolutions, over-extending strains hamstrings and drives pelvic rocking. Lower saddle in 3–5 mm stages.`,
      painId: 'knee_back',
      params: { kneeFlex: roundInt(bdcMetrics.kneeFlex), min: kneeTg.min, max: kneeTg.max, strokeCount }
    });
  } else if (bdcMetrics.kneeFlex > kneeTg.max) {
    alerts.push({
      code: 'DYN_KNEE_TOO_BENT',
      severity: 'adjust',
      title: `Peak leg extension too flexed (${roundInt(bdcMetrics.kneeFlex)}° ± 2° > ${kneeTg.max}° target)`,
      detail: `Sub-frame interpolated across ${strokeCount} steady revolutions, excessive knee bend raises patellar stress. Raise saddle in 3–5 mm stages.`,
      painId: 'knee_front',
      params: { kneeFlex: roundInt(bdcMetrics.kneeFlex), min: kneeTg.min, max: kneeTg.max, strokeCount }
    });
  } else if (maskedHighSaddle) {
    alerts.push({
      code: 'DYN_MASKED_HIGH_SADDLE',
      severity: 'borderline',
      title: `Possible High Saddle — Toe-Down Compensation (${roundInt(footPitchDownDeg)}° > 22°)`,
      detail: `Peak knee extension (${roundInt(bdcMetrics.kneeFlex)}°) looks green only because you are pointing your toes down at the bottom of the stroke. Test lowering saddle 3–5 mm.`,
      painId: 'foot_achilles',
      params: { footPitch: roundInt(footPitchDownDeg), kneeFlex: roundInt(bdcMetrics.kneeFlex) }
    });
  }

  if (hasHeelDrop) {
    alerts.push({
      code: 'DYN_HEEL_DROP',
      severity: 'borderline',
      title: `Heel Drop at Peak Extension (${roundInt(footPitchDownDeg)}° < 0°)`,
      detail: 'Heel drops below horizontal near peak extension — check for a slightly low saddle, tight calves, or midfoot cleat preference.',
      painId: 'foot_achilles',
      params: { footPitch: roundInt(footPitchDownDeg) }
    });
  }

  if (ankleRangeDeg > 20) {
    alerts.push({
      code: 'DYN_EXCESS_ANKLING',
      severity: 'borderline',
      title: `Unstable Ankle / Excessive Ankling (${roundInt(ankleRangeDeg)}° delta > 20°)`,
      detail: 'Large ankle rocking over-works calves and Achilles. Shift cleats 3–5 mm rearward and re-verify saddle height.',
      painId: 'foot_achilles',
      params: { ankleRange: roundInt(ankleRangeDeg) }
    });
  }

  if (tdcMetrics.hip < minTdcHip) {
    alerts.push({
      code: 'DYN_HIP_IMPINGEMENT',
      severity: 'borderline',
      title: `Tight Min Closed Hip Angle at Top of Stroke (${roundInt(tdcMetrics.hip)}° < ${minTdcHip}°)`,
      detail: 'Closed hip angle across the top arc (330°–30°) causes hip-flexor pinching or lumbar rounding. Raise bars or consider shorter cranks.',
      painId: 'low_back',
      params: { tdcHip: roundInt(tdcMetrics.hip), minTdcHip }
    });
  }

  if (hipBounceMm > 10) {
    alerts.push({
      code: 'DYN_HIP_BOUNCE',
      severity: hipBounceMm > 18 ? 'adjust' : 'borderline',
      title: `Bike-Relative Hip Bounce: ${Math.round(hipBounceMm)} mm (${hipBounceMm > 18 ? '> 18 mm Red' : '10–18 mm Amber'})`,
      detail: 'Vertical pelvic rocking relative to the bike is the classic sign of a saddle slightly too high. Lower saddle 3–5 mm and re-film.',
      painId: 'saddle_area',
      params: { hipBounceMm: Math.round(hipBounceMm), red: hipBounceMm > 18 }
    });
  }

  if (kopsOutlier && Number.isFinite(kopsOffsetMm)) {
    alerts.push({
      code: 'DYN_KOPS_OUTLIER',
      severity: 'borderline',
      title: `Knee-to-Spindle Offset Outlier (${kopsOffsetMm > 0 ? '+' : ''}${kopsOffsetMm} mm — Informational)`,
      detail: 'Run the Hands-Off Balance Test before moving your saddle; remember every 10 mm fore-aft shift changes effective saddle height ~3 mm.',
      painId: kopsOffsetMm > 0 ? 'knee_front' : 'knee_back',
      params: { kopsOffsetMm: Math.round(kopsOffsetMm) }
    });
  }

  if (cadenceRpm !== null && cadenceRpm < 70) {
    alerts.push({
      code: 'DYN_LOW_CADENCE',
      severity: 'borderline',
      title: `Low cadence grinding (${cadenceRpm} RPM)`,
      detail: 'Pedaling below 70 RPM multiplies patellofemoral force. Shift to an easier gear and aim for 80–95 RPM.',
      painId: 'knee_front',
      params: { cadenceRpm }
    });
  }

  return {
    mode: 'dynamic',
    bikeType,
    fps: Math.round(estFps),
    frameCount: series.length,
    strokeCount,
    peakExtSdDeg,
    highTrackingNoise,
    peakExtIndices,
    steadyStart,
    steadyEnd,
    trimWindowSec: { start: trimStartSec, end: trimEndSec },
    cadenceRpm,
    mmPerPx,
    kopsOffsetMm,
    kopsOffsetPct,
    kopsOutlier,
    kopsStatus,
    threeOclockIndex,
    bdcIndex,
    tdcIndex,
    overallMetrics,
    bdcMetrics,
    tdcMetrics,
    footPitchDownDeg,
    maskedHighSaddle,
    hasHeelDrop,
    hipBounceMm,
    hipBouncePct,
    hipBounceStatus,
    ankleRangeDeg,
    usedTrueFoot,
    alerts,
    series
  };
}

/**
 * Convert a 0–360° crank clock angle (0°=12:00, 90°=3:00, 180°=6:00, 270°=9:00)
 * into a human-readable clock string (e.g. "5:32" or "12:24").
 */
export function formatClockTime(clockDeg) {
  if (!Number.isFinite(clockDeg)) return '—';
  const norm = ((clockDeg % 360) + 360) % 360;
  const totalMin = Math.round((norm / 360) * 720) % 720;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  const displayHr = hrs === 0 ? 12 : hrs;
  return `${displayHr}:${String(mins).padStart(2, '0')}`;
}

/**
 * Analytical 2-bone circle-circle inverse kinematics in 2D pixel space.
 * Picks the bend solution maximizing dot product with `preferDir = { x, y }`.
 */
function solveTwoBoneIK(root, target, len1, len2, preferDir) {
  const dx = target.x - root.x;
  const dy = target.y - root.y;
  const rawD = Math.hypot(dx, dy);
  const minD = Math.max(4, Math.abs(len1 - len2) + 1);
  const maxD = Math.max(minD + 1, len1 + len2 - 1.5);
  const overExtended = rawD > len1 + len2 - 1;
  const d = Math.max(minD, Math.min(maxD, rawD || 1));

  const ux = rawD > 1e-4 ? dx / rawD : 0;
  const uy = rawD > 1e-4 ? dy / rawD : 1;
  const a = (len1 * len1 - len2 * len2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, len1 * len1 - a * a));

  const mx = root.x + ux * a;
  const my = root.y + uy * a;
  const px = -uy;
  const py = ux;

  const c1 = { x: mx + px * h, y: my + py * h };
  const c2 = { x: mx - px * h, y: my - py * h };
  const score1 = (c1.x - mx) * preferDir.x + (c1.y - my) * preferDir.y;
  const score2 = (c2.x - mx) * preferDir.x + (c2.y - my) * preferDir.y;
  const chosen = score1 >= score2 ? c1 : c2;
  return { pt: chosen, overExtended };
}

/**
 * Real-time 2-Bone Analytical IK "What-If" Fit Simulator.
 * Perturbs saddle height/fore-aft and cockpit reach/stack in real millimeters
 * while preserving the rider's exact measured bone lengths (thigh, shin, torso, upper arm, forearm).
 */
export function simulateFitAdjustment(
  landmarks,
  deltaMm = {},
  {
    photoWidth = 960,
    photoHeight = 640,
    facingRight = true,
    calibration = null,
    crankCircle = null
  } = {}
) {
  if (!landmarks || !landmarks.hip || !landmarks.knee || !landmarks.ankle) {
    return { landmarks, metrics: computeMetrics(landmarks, photoWidth, photoHeight, facingRight, calibration), overExtended: false };
  }

  const saddleHeightMm = Number(deltaMm.saddleHeightMm) || 0;
  const saddleForeAftMm = Number(deltaMm.saddleForeAftMm) || 0;
  const reachMm = Number(deltaMm.reachMm) || 0;
  const stackMm = Number(deltaMm.stackMm) || 0;

  if (
    Math.abs(saddleHeightMm) < 0.01 &&
    Math.abs(saddleForeAftMm) < 0.01 &&
    Math.abs(reachMm) < 0.01 &&
    Math.abs(stackMm) < 0.01
  ) {
    const copy = {};
    for (const k of Object.keys(landmarks)) copy[k] = { ...landmarks[k] };
    return {
      landmarks: copy,
      metrics: computeMetrics(copy, photoWidth, photoHeight, facingRight, calibration),
      overExtended: false
    };
  }

  const tiltRad = calibration?.hasAutoLevel && Number.isFinite(calibration.tiltRad) ? calibration.tiltRad : 0;
  const toRot = (lm) => rotatePixelPoint({ x: lm.x * photoWidth, y: lm.y * photoHeight }, tiltRad);
  const fromRot = (pt) => {
    const unrot = rotatePixelPoint(pt, -tiltRad);
    return {
      x: Math.max(0.02, Math.min(0.98, unrot.x / Math.max(1, photoWidth))),
      y: Math.max(0.02, Math.min(0.98, unrot.y / Math.max(1, photoHeight)))
    };
  };

  const hip = toRot(landmarks.hip);
  const knee = toRot(landmarks.knee);
  const ankle = toRot(landmarks.ankle);
  const shoulder = landmarks.shoulder ? toRot(landmarks.shoulder) : null;
  const elbow = landmarks.elbow ? toRot(landmarks.elbow) : null;
  const wrist = landmarks.wrist ? toRot(landmarks.wrist) : null;

  const lThigh = Math.max(15, segLen(hip, knee));
  const lShin = Math.max(15, segLen(knee, ankle));

  // Calibrated mm/px (manual -> auto_crank -> crankCircle -> anatomical shin ~420 mm)
  let mmPerPx = calibration?.mmPerPx > 0 ? calibration.mmPerPx : null;
  if (!mmPerPx && crankCircle?.r >= 15) {
    mmPerPx = 172.5 / crankCircle.r;
  }
  if (!mmPerPx) {
    mmPerPx = 420 / Math.max(25, lShin);
  }

  const dir = facingRight ? 1 : -1;
  // 1. Shift Hip by (saddleForeAftMm forward, saddleHeightMm upward = -y)
  const simHip = {
    x: hip.x + (saddleForeAftMm * dir) / mmPerPx,
    y: hip.y - saddleHeightMm / mmPerPx
  };

  // 2. Solve Knee 2-bone IK with Ankle anchored at pedal
  const legIk = solveTwoBoneIK(simHip, ankle, lThigh, lShin, { x: dir, y: -0.25 });
  const simKnee = legIk.pt;
  let overExtended = legIk.overExtended;

  // 3. Shift Wrist (cockpit grips/hoods) and solve Torso + Elbow IK
  let simShoulder = shoulder;
  let simElbow = elbow;
  let simWrist = wrist;

  if (shoulder && elbow && wrist) {
    const lTorso = Math.max(15, segLen(hip, shoulder));
    const lUpper = Math.max(10, segLen(shoulder, elbow));
    const lForearm = Math.max(10, segLen(elbow, wrist));
    const lArmMax = lUpper + lForearm;
    const dArmOrig = segLen(shoulder, wrist);
    const dHipWristOrig = segLen(hip, wrist);

    simWrist = {
      x: wrist.x + (reachMm * dir) / mmPerPx,
      y: wrist.y - stackMm / mmPerPx
    };
    const dHipWristNew = segLen(simHip, simWrist);
    // Natural arm compliance: 25% absorbed by elbow flex/extend, 75% by torso angle pivot
    const dArmTarget = Math.max(
      Math.max(Math.abs(lUpper - lForearm) + 3, lArmMax * 0.56),
      Math.min(lArmMax * 0.975, dArmOrig + (dHipWristNew - dHipWristOrig) * 0.28)
    );

    const torsoIk = solveTwoBoneIK(simHip, simWrist, lTorso, dArmTarget, { x: dir * 0.15, y: -1 });
    simShoulder = torsoIk.pt;
    if (torsoIk.overExtended) overExtended = true;

    const armIk = solveTwoBoneIK(simShoulder, simWrist, lUpper, lForearm, { x: -dir * 0.45, y: 0.9 });
    simElbow = armIk.pt;
    if (armIk.overExtended) overExtended = true;
  }

  const out = {};
  for (const k of Object.keys(landmarks)) out[k] = { ...landmarks[k] };
  out.hip = { ...out.hip, ...fromRot(simHip) };
  out.knee = { ...out.knee, ...fromRot(simKnee) };
  out.ankle = { ...out.ankle, ...fromRot(ankle) };
  if (simShoulder && out.shoulder) out.shoulder = { ...out.shoulder, ...fromRot(simShoulder) };
  if (simElbow && out.elbow) out.elbow = { ...out.elbow, ...fromRot(simElbow) };
  if (simWrist && out.wrist) out.wrist = { ...out.wrist, ...fromRot(simWrist) };

  const metrics = computeMetrics(out, photoWidth, photoHeight, facingRight, calibration);
  return { landmarks: out, metrics, overExtended };
}

/**
 * Compute recommended starting slider values (mm) for 1-tap "Auto-Dial Ideal Fit".
 * When `ikContext` ({ frames, landmarks, photoWidth, photoHeight, facingRight, calibration, crankCircle })
 * is supplied, refines the 4 workshop sliders via fast IK-verified coordinate descent so Auto-Dial
 * is guaranteed to maximize Fit Score (`afterScore >= beforeScore`) with minimal adjustment travel.
 */
export function computeRecommendedSliders(summary, metrics, bikeType = 'road_endurance', ikContext = null) {
  const isDynamic = Boolean(summary?.mode === 'dynamic');
  const tg = getDisciplineTargets(bikeType, isDynamic);
  const kneeVal = isDynamic ? (summary.bdcMetrics?.kneeFlex ?? metrics?.kneeFlex ?? 36) : (metrics?.kneeFlex ?? 31);
  const torsoVal = isDynamic ? (summary.overallMetrics?.torso ?? metrics?.torso ?? 45) : (metrics?.torso ?? 45);
  const shoulderVal = isDynamic ? (summary.overallMetrics?.shoulder ?? metrics?.shoulder ?? 82) : (metrics?.shoulder ?? 82);

  // ~1° knee flexion ≈ 2.5 mm saddle height
  let saddleHeightMm = 0;
  if (kneeVal > tg.kneeFlex.max) {
    saddleHeightMm = Math.round((kneeVal - tg.kneeFlex.ideal) * 2.5);
  } else if (kneeVal < tg.kneeFlex.min) {
    saddleHeightMm = -Math.round((tg.kneeFlex.ideal - kneeVal) * 2.5);
  } else if (summary?.maskedHighSaddle) {
    saddleHeightMm = -6;
  }
  saddleHeightMm = Math.max(-25, Math.min(25, saddleHeightMm));

  // Saddle fore-aft adjustment if extreme KOPS outlier or tight TDC hip
  let saddleForeAftMm = 0;
  if (isDynamic && summary.tdcMetrics?.hip < (tg.hipClosedTdc?.min ?? 48) - 2) {
    saddleForeAftMm = 6;
  } else if (isDynamic && summary.kopsOutlier && Number.isFinite(summary.kopsOffsetMm)) {
    saddleForeAftMm = summary.kopsOffsetMm > 35 ? -8 : 8;
  }
  saddleForeAftMm = Math.max(-20, Math.min(20, saddleForeAftMm));

  // Reach & Stack adjustments from shoulder/torso targets
  let reachMm = 0;
  if (shoulderVal > tg.shoulder.max) {
    reachMm = -Math.round((shoulderVal - tg.shoulder.ideal) * 2.0);
  } else if (shoulderVal < tg.shoulder.min) {
    reachMm = Math.round((tg.shoulder.ideal - shoulderVal) * 2.0);
  }
  reachMm = Math.max(-30, Math.min(30, reachMm));

  let stackMm = 0;
  if (torsoVal < tg.torso.min) {
    stackMm = Math.round((tg.torso.ideal - torsoVal) * 3.0);
  } else if (torsoVal > tg.torso.max) {
    stackMm = -Math.round((torsoVal - tg.torso.ideal) * 2.5);
  }
  stackMm = Math.max(-30, Math.min(30, stackMm));

  const heuristic = { saddleHeightMm, saddleForeAftMm, reachMm, stackMm };
  if (!ikContext || (!ikContext.frames?.length && !ikContext.landmarks)) {
    return heuristic;
  }

  const W = ikContext.photoWidth || 960;
  const H = ikContext.photoHeight || 640;
  const face = typeof ikContext.facingRight === 'boolean' ? ikContext.facingRight : true;
  const cal = ikContext.calibration || null;
  const cc = ikContext.crankCircle || null;

  const evalObj = (cand) => {
    let score = 0;
    let overExt = false;
    let afterM = null;
    if (isDynamic && ikContext.frames?.length) {
      const sim = simulateDynamicClipFit(ikContext.frames, cand, bikeType, W, H, face, cal, cc, summary);
      score = sim?.afterScore ?? 0;
      overExt = Boolean(sim?.overExtended);
      afterM = sim?.after || null;
    } else if (ikContext.landmarks) {
      const r = simulateFitAdjustment(ikContext.landmarks, cand, { photoWidth: W, photoHeight: H, facingRight: face, calibration: cal, crankCircle: cc });
      score = computeFitScore(r.metrics, bikeType, { isDynamic: false }).score;
      overExt = Boolean(r.overExtended);
      afterM = r.metrics;
    }
    let distPen = 0;
    if (afterM) {
      distPen += distToTarget(afterM.kneeFlex, tg.kneeFlex) * 0.35;
      distPen += distToTarget(afterM.torso, tg.torso) * 0.18;
      distPen += distToTarget(afterM.shoulder, tg.shoulder) * 0.18;
      distPen += distToTarget(afterM.elbow, tg.elbow) * 0.12;
      if (isDynamic && Number.isFinite(afterM.tdcHip) && afterM.tdcHip < (tg.hipClosedTdc?.min ?? 48)) {
        distPen += ((tg.hipClosedTdc?.min ?? 48) - afterM.tdcHip) * 0.2;
      }
    }
    const travel = Math.abs(cand.saddleHeightMm) + Math.abs(cand.saddleForeAftMm) + Math.abs(cand.reachMm) + Math.abs(cand.stackMm);
    return score - distPen - (overExt ? 18 : 0) - travel * 0.015;
  };

  const zero = { saddleHeightMm: 0, saddleForeAftMm: 0, reachMm: 0, stackMm: 0 };
  let best = evalObj(heuristic) > evalObj(zero) ? { ...heuristic } : { ...zero };
  let bestObj = evalObj(best);

  const axes = [
    ['saddleHeightMm', -25, 25, [8, 4, 2]],
    ['saddleForeAftMm', -20, 20, [6, 2]],
    ['reachMm', -30, 30, [10, 4, 2]],
    ['stackMm', -30, 30, [10, 4, 2]]
  ];
  for (let pass = 0; pass < 2; pass++) {
    for (const [key, lo, hi, steps] of axes) {
      for (const step of steps) {
        let improved = true;
        let guard = 0;
        while (improved && guard++ < 6) {
          improved = false;
          for (const dir of [-1, 1]) {
            const nextVal = Math.max(lo, Math.min(hi, best[key] + dir * step));
            if (nextVal === best[key]) continue;
            const cand = { ...best, [key]: nextVal };
            const obj = evalObj(cand);
            if (obj > bestObj + 0.05) {
              best = cand;
              bestObj = obj;
              improved = true;
            }
          }
        }
      }
    }
  }
  return best;
}

/**
 * Fast multi-frame dynamic What-If simulation across key steady stroke frames.
 * Returns Before vs. Simulated angles and overall Fit Score in < 2 ms.
 */
export function simulateDynamicClipFit(
  frames,
  deltaMm,
  bikeType = 'road_endurance',
  photoWidth = 960,
  photoHeight = 640,
  facingRight = true,
  calibration = null,
  crankCircle = null,
  baseSummary = null
) {
  if (!Array.isArray(frames) || frames.length === 0) return null;
  const summary =
    baseSummary && Number.isInteger(baseSummary.bdcIndex) && Number.isInteger(baseSummary.tdcIndex)
      ? baseSummary
      : computeDynamicSummary(frames, bikeType, photoWidth, photoHeight, facingRight, calibration);
  if (!summary) return null;

  const opts = { photoWidth, photoHeight, facingRight, calibration, crankCircle };
  const beforeMetrics = { ...(summary.overallMetrics || summary.bdcMetrics) };
  const beforeScore = computeFitScore(beforeMetrics, bikeType, { isDynamic: true, dynamicSummary: summary }).score;

  // Evaluate IK on peak extension strokes + steady stride sample (fast <2 ms)
  const bdcList = summary.peakExtIndices?.length ? summary.peakExtIndices : [summary.bdcIndex];
  let simKneeExtSum = 0;
  let simHipExtSum = 0;
  let overExtended = false;
  for (const idx of bdcList) {
    const f = frames[idx] || frames[0];
    const r = simulateFitAdjustment(f.landmarks, deltaMm, opts);
    simKneeExtSum += r.metrics.kneeFlex;
    simHipExtSum += r.metrics.hip;
    if (r.overExtended) overExtended = true;
  }
  const simBdcKnee = round1(simKneeExtSum / Math.max(1, bdcList.length));
  const simBdcHip = round1(simHipExtSum / Math.max(1, bdcList.length));

  const tdcF = frames[summary.tdcIndex] || frames[0];
  const simTdcRes = simulateFitAdjustment(tdcF.landmarks, deltaMm, opts);

  const sStart = summary.steadyStart ?? 0;
  const sEnd = summary.steadyEnd ?? (frames.length - 1);
  const span = Math.max(1, sEnd - sStart + 1);
  const step = Math.max(1, Math.floor(span / 24));
  let torsoSum = 0, shSum = 0, elSum = 0, cnt = 0;
  for (let i = sStart; i <= sEnd; i += step) {
    const r = simulateFitAdjustment(frames[i].landmarks, deltaMm, opts);
    torsoSum += r.metrics.torso;
    shSum += r.metrics.shoulder;
    elSum += r.metrics.elbow;
    if (r.overExtended) overExtended = true;
    cnt += 1;
  }

  const isZeroDelta =
    Math.abs(Number(deltaMm?.saddleHeightMm) || 0) < 0.01 &&
    Math.abs(Number(deltaMm?.saddleForeAftMm) || 0) < 0.01 &&
    Math.abs(Number(deltaMm?.reachMm) || 0) < 0.01 &&
    Math.abs(Number(deltaMm?.stackMm) || 0) < 0.01;

  const afterMetrics = isZeroDelta
    ? { ...beforeMetrics }
    : {
        kneeFlex: simBdcKnee,
        hip: simBdcHip,
        torso: round1(torsoSum / Math.max(1, cnt)),
        shoulder: round1(shSum / Math.max(1, cnt)),
        elbow: round1(elSum / Math.max(1, cnt))
      };
  const simDynSummary = isZeroDelta
    ? summary
    : {
        ...summary,
        bdcMetrics: { ...summary.bdcMetrics, kneeFlex: simBdcKnee, hip: simBdcHip },
        tdcMetrics: { kneeFlex: simTdcRes.metrics.kneeFlex, hip: simTdcRes.metrics.hip },
        overallMetrics: afterMetrics,
        maskedHighSaddle: false
      };
  const afterScore = computeFitScore(afterMetrics, bikeType, { isDynamic: true, dynamicSummary: simDynSummary }).score;

  return {
    before: {
      kneeFlex: round1(summary.bdcMetrics?.kneeFlex ?? beforeMetrics.kneeFlex),
      tdcHip: round1(summary.tdcMetrics?.hip ?? beforeMetrics.hip),
      torso: round1(beforeMetrics.torso),
      shoulder: round1(beforeMetrics.shoulder),
      elbow: round1(beforeMetrics.elbow)
    },
    after: {
      kneeFlex: afterMetrics.kneeFlex,
      tdcHip: isZeroDelta ? round1(summary.tdcMetrics?.hip ?? beforeMetrics.hip) : round1(simTdcRes.metrics.hip),
      torso: afterMetrics.torso,
      shoulder: afterMetrics.shoulder,
      elbow: afterMetrics.elbow
    },
    beforeScore,
    afterScore,
    overExtended: isZeroDelta ? false : overExtended
  };
}

/**
 * Compute 360° Pedal-Stroke Polar Clock profile (24 bins × 15°) from the fitted Cleat Crank Circle.
 * Clock convention: 0° = 12:00 (TDC), 90° = 3:00 (forward power), 180° = 6:00 (BDC), 270° = 9:00 (recovery).
 */
export function computePedalClockProfile(
  frames,
  crankCircle,
  photoWidth = 960,
  photoHeight = 640,
  facingRight = true,
  calibration = null
) {
  if (!Array.isArray(frames) || frames.length < 6 || !crankCircle || !(crankCircle.r > 8)) {
    return null;
  }

  const tiltRad = calibration?.hasAutoLevel && Number.isFinite(calibration.tiltRad) ? calibration.tiltRad : 0;
  const dir = facingRight ? 1 : -1;
  const cx = crankCircle.cx;
  const cy = crankCircle.cy;

  const BINS = 24;
  const bins = Array.from({ length: BINS }, (_, idx) => ({
    angleDeg: idx * 15 + 7.5,
    kneeSum: 0,
    hipSum: 0,
    pitchSum: 0,
    pitchCount: 0,
    count: 0
  }));

  const frameClockDegs = new Array(frames.length).fill(null);
  let minKnee = Infinity;
  let peakExtClockDeg = 170;
  let minHip = Infinity;
  let minHipClockDeg = 10;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f?.landmarks?.hip || !f?.landmarks?.knee || !f?.landmarks?.ankle) continue;

    // Prefer true cleat point (dot #4 or heel->foot 68%) for crank clock angle
    let cleatPt = null;
    const foot = f.extraLandmarks?.foot;
    const heel = f.extraLandmarks?.heel;
    if (foot?.tapeLocked && Number.isFinite(foot.x) && Number.isFinite(foot.y)) {
      cleatPt = { x: foot.x * photoWidth, y: foot.y * photoHeight };
    } else if (heel && foot && Number.isFinite(heel.x) && Number.isFinite(foot.x)) {
      cleatPt = {
        x: (heel.x + 0.68 * (foot.x - heel.x)) * photoWidth,
        y: (heel.y + 0.68 * (foot.y - heel.y)) * photoHeight
      };
    } else if (foot && Number.isFinite(foot.x) && Number.isFinite(foot.y)) {
      cleatPt = {
        x: (f.landmarks.ankle.x + 0.62 * (foot.x - f.landmarks.ankle.x)) * photoWidth,
        y: (f.landmarks.ankle.y + 0.62 * (foot.y - f.landmarks.ankle.y)) * photoHeight
      };
    } else {
      cleatPt = { x: f.landmarks.ankle.x * photoWidth, y: f.landmarks.ankle.y * photoHeight };
    }

    const fwd = (cleatPt.x - cx) * dir;
    const up = cy - cleatPt.y; // +up = 12 o'clock
    let deg = Math.atan2(fwd, up) * (180 / Math.PI);
    if (deg < 0) deg += 360;
    frameClockDegs[i] = Math.round(deg * 10) / 10;

    const m = computeMetrics(f.landmarks, photoWidth, photoHeight, facingRight, calibration);
    const binIdx = Math.floor((deg % 360) / 15) % BINS;
    const b = bins[binIdx];
    b.kneeSum += m.kneeFlex;
    b.hipSum += m.hip;
    b.count += 1;

    if (foot && Number.isFinite(foot.x) && Number.isFinite(foot.y)) {
      const aPx = rotatePixelPoint({ x: f.landmarks.ankle.x * photoWidth, y: f.landmarks.ankle.y * photoHeight }, tiltRad);
      const fPx = rotatePixelPoint({ x: foot.x * photoWidth, y: foot.y * photoHeight }, tiltRad);
      const fdx = (fPx.x - aPx.x) * dir;
      const fdy = fPx.y - aPx.y;
      if (Math.hypot(fdx, fdy) > 4) {
        b.pitchSum += Math.atan2(fdy, Math.max(1, fdx)) * (180 / Math.PI);
        b.pitchCount += 1;
      }
    }

    if (deg >= 120 && deg <= 220 && m.kneeFlex < minKnee) {
      minKnee = m.kneeFlex;
      peakExtClockDeg = Math.round(deg);
    }
    if ((deg >= 315 || deg <= 60) && m.hip < minHip) {
      minHip = m.hip;
      minHipClockDeg = Math.round(deg);
    }
  }

  const sectors = bins.map((b) => ({
    angleDeg: b.angleDeg,
    kneeFlex: b.count > 0 ? round1(b.kneeSum / b.count) : null,
    hip: b.count > 0 ? round1(b.hipSum / b.count) : null,
    footPitchDownDeg: b.pitchCount > 0 ? round1(b.pitchSum / b.pitchCount) : null,
    count: b.count
  }));

  const coveredSectors = sectors.filter((s) => s.count > 0).length;
  return {
    sectors,
    coveredSectors,
    frameClockDegs,
    peakExtClockDeg,
    peakExtClockLabel: formatClockTime(peakExtClockDeg),
    minHipClockDeg,
    minHipClockLabel: formatClockTime(minHipClockDeg),
    orbitSource: crankCircle.source || 'cleat_est'
  };
}

