/**
 * VeloFit v2.0 — Pure Biomechanical Analysis, Scoring, Recommendations,
 * Before/After Comparison, and Baseline Calculator Engine
 *
 * Pure ES module with zero DOM dependencies and zero input mutation.
 */

import { BIKE_PROFILES, PAIN_DATABASE } from './kb.js';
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
 * Compute interior angle in degrees [0, 180] at vertex b between rays b->a and b->c.
 * Optional scaleX/scaleY allow direct normalized-to-pixel-space scaling.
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
 * Auto-detect whether the rider is facing right (true) or left (false)
 * from horizontal displacement of forward landmarks relative to hip.x.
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
 * Does not mutate the input.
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
 * Compute all 5 sagittal-plane biomechanical angles in true pixel space
 * so non-square aspect ratios never distort angles.
 */
export function computeMetrics(landmarks, photoWidth = 1, photoHeight = 1, facingRight) {
  const w = Number.isFinite(photoWidth) && photoWidth > 0 ? photoWidth : 1;
  const h = Number.isFinite(photoHeight) && photoHeight > 0 ? photoHeight : 1;
  const isFacingRight = typeof facingRight === 'boolean' ? facingRight : autoDetectFacing(landmarks);

  const scalePoint = (pt) => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return { x: pt.x * w, y: pt.y * h };
  };

  const P = {
    wrist:    scalePoint(landmarks?.wrist),
    elbow:    scalePoint(landmarks?.elbow),
    shoulder: scalePoint(landmarks?.shoulder),
    hip:      scalePoint(landmarks?.hip),
    knee:     scalePoint(landmarks?.knee),
    ankle:    scalePoint(landmarks?.ankle)
  };

  // 1. Static knee flexion at BDC (0° = straight leg)
  let kneeFlex = 0;
  if (segLen(P.hip, P.knee) >= 1e-6 && segLen(P.knee, P.ankle) >= 1e-6) {
    kneeFlex = Math.max(0, 180 - angleBetween(P.hip, P.knee, P.ankle));
  }

  // 2. Torso inclination above horizontal [0°, 90°]
  let torso = 0;
  if (P.shoulder && P.hip) {
    const dxTorso = (P.shoulder.x - P.hip.x) * (isFacingRight ? 1 : -1);
    const dyTorso = P.hip.y - P.shoulder.y;
    if (Math.hypot(dxTorso, dyTorso) >= 1e-6) {
      torso = Math.max(0, Math.min(90, Math.atan2(dyTorso, dxTorso) * (180 / Math.PI)));
    }
  }

  // 3. Shoulder (glenohumeral) angle: hip -> shoulder -> elbow
  const shoulder = angleBetween(P.hip, P.shoulder, P.elbow);

  // 4. Elbow flexion (0° = locked straight arm)
  let elbow = 0;
  if (segLen(P.shoulder, P.elbow) >= 1e-6 && segLen(P.elbow, P.wrist) >= 1e-6) {
    elbow = Math.max(0, 180 - angleBetween(P.shoulder, P.elbow, P.wrist));
  }

  // 5. Hip openness at BDC: shoulder -> hip -> knee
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
 * Evaluate a single metric against its target band.
 * - [min, max] -> 'optimal'
 * - within <= 5° outside -> 'borderline'
 * - > 5° outside -> 'adjust'
 */
export function evaluateStatus(value, target) {
  if (!Number.isFinite(value) || !target) return 'adjust';
  if (value >= target.min && value <= target.max) return 'optimal';
  const dist = value < target.min ? target.min - value : value - target.max;
  return dist <= 5 ? 'borderline' : 'adjust';
}

/**
 * Compute continuous 0-100 Fit Score (no artificial floor) with unified thresholds:
 * - >= 85 -> 'dialed' / 'success'
 * - 68..84 -> 'good' / 'warning'
 * - < 68 -> 'needs_work' / 'error'
 */
export function computeFitScore(metrics, bikeType = 'road_endurance') {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  let penalty = 0;
  const statuses = {};

  for (const k of METRIC_KEYS) {
    const val = Number.isFinite(metrics?.[k]) ? metrics[k] : 0;
    const tg = profile.targets[k];
    statuses[k] = evaluateStatus(val, tg);
    if (val < tg.min) penalty += (tg.min - val) * METRIC_WEIGHTS[k];
    else if (val > tg.max) penalty += (val - tg.max) * METRIC_WEIGHTS[k];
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

function makeRec({ priority, area, code, status, headline, detail, adjMm, metricSummary, preventsIds }) {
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
    preventsLabels: validIds.map((id) => PAIN_BADGE_LABELS[id] || id)
  };
  if (Number.isFinite(adjMm) && adjMm > 0) {
    rec.adjMm = adjMm;
  }
  return rec;
}

/**
 * Generate ground-up prioritized adjustment recommendations with sequential stepNumber 1..N.
 */
export function generateRecommendations(metrics, bikeType = 'road_endurance', inseamCm = 82, units = 'metric') {
  const profile = BIKE_PROFILES[bikeType] || BIKE_PROFILES.road_endurance;
  const t = profile.targets;
  const safeInseam = Number.isFinite(inseamCm) && inseamCm >= 55 && inseamCm <= 115 ? inseamCm : 82;
  const safeUnits = units === 'imperial' ? 'imperial' : 'metric';
  const mmPerDeg = 2.0 * (safeInseam / 82);

  const m = {
    kneeFlex: Number.isFinite(metrics?.kneeFlex) ? metrics.kneeFlex : t.kneeFlex.ideal,
    torso:    Number.isFinite(metrics?.torso)    ? metrics.torso    : t.torso.ideal,
    shoulder: Number.isFinite(metrics?.shoulder) ? metrics.shoulder : t.shoulder.ideal,
    elbow:    Number.isFinite(metrics?.elbow)    ? metrics.elbow    : t.elbow.ideal,
    hip:      Number.isFinite(metrics?.hip)      ? metrics.hip      : t.hip.ideal
  };

  const recs = [];

  // 1. Saddle Height (kneeFlex)
  const kneeStatus = evaluateStatus(m.kneeFlex, t.kneeFlex);
  if (m.kneeFlex > t.kneeFlex.max) {
    const adjMm = Math.min(35, Math.max(4, Math.round((m.kneeFlex - t.kneeFlex.ideal) * mmPerDeg)));
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'raise_saddle',
      status: kneeStatus,
      headline: `Raise saddle by ${formatMm(adjMm, safeUnits)}`,
      detail: `Static knee flexion is ${m.kneeFlex.toFixed(0)}° (target ${t.kneeFlex.min}°–${t.kneeFlex.max}°). A low saddle increases patellar compression; raise in ${formatMmRange(3, 5, safeUnits)} increments and test over 2–3 rides.`,
      adjMm,
      metricSummary: `Knee ${m.kneeFlex.toFixed(0)}° → ${t.kneeFlex.ideal}°`,
      preventsIds: ['knee_front']
    }));
  } else if (m.kneeFlex < t.kneeFlex.min) {
    const adjMm = Math.min(35, Math.max(4, Math.round((t.kneeFlex.ideal - m.kneeFlex) * mmPerDeg)));
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'lower_saddle',
      status: kneeStatus,
      headline: `Lower saddle by ${formatMm(adjMm, safeUnits)}`,
      detail: `Static knee flexion is ${m.kneeFlex.toFixed(0)}° (target ${t.kneeFlex.min}°–${t.kneeFlex.max}°). Over-extending the leg strains hamstrings/IT band and causes pelvic rocking; lower in ${formatMmRange(3, 5, safeUnits)} steps.`,
      adjMm,
      metricSummary: `Knee ${m.kneeFlex.toFixed(0)}° → ${t.kneeFlex.ideal}°`,
      preventsIds: ['knee_back', 'knee_outside', 'saddle_area', 'low_back']
    }));
  } else {
    recs.push(makeRec({
      priority: 1,
      area: 'Saddle Height',
      code: 'saddle_height_optimal',
      status: 'optimal',
      headline: 'Keep current saddle height',
      detail: `Static knee flexion (${m.kneeFlex.toFixed(0)}°) is right inside the ${t.kneeFlex.min}°–${t.kneeFlex.max}° target band for ${profile.name}.`,
      metricSummary: `Knee ${m.kneeFlex.toFixed(0)}° (Optimal)`,
      preventsIds: []
    }));
  }

  // 2. Saddle Fore-Aft & Hip Openness (hip)
  const hipStatus = evaluateStatus(m.hip, t.hip);
  if (m.hip < t.hip.min) {
    const adjMm = Math.min(15, Math.max(4, Math.round((t.hip.ideal - m.hip) * 0.8)));
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'open_hip_angle',
      status: hipStatus,
      headline: `Open hip angle: check saddle fore-aft (${formatMm(adjMm, safeUnits)}) & bar stack`,
      detail: `Hip openness at BDC is tight (${m.hip.toFixed(0)}° vs ${t.hip.min}°–${t.hip.max}°). Slide the saddle slightly forward (${formatMmRange(4, 8, safeUnits)}), raise front stack, or consider shorter cranks (${formatMmRange(2.5, 5, safeUnits)}) to relieve hip-flexor impingement—then re-verify saddle height.`,
      adjMm,
      metricSummary: `Hip ${m.hip.toFixed(0)}° → ${t.hip.ideal}°`,
      preventsIds: ['knee_front', 'low_back']
    }));
  } else if (m.hip > t.hip.max) {
    const adjMm = Math.min(15, Math.max(4, Math.round((m.hip - t.hip.ideal) * 0.8)));
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'close_hip_angle',
      status: hipStatus,
      headline: `Shift saddle rearward by ${formatMm(adjMm, safeUnits)} & balance weight`,
      detail: `Hip openness at BDC is overly open (${m.hip.toFixed(0)}° vs ${t.hip.min}°–${t.hip.max}°). Shifting the saddle rearward ${formatMmRange(5, 10, safeUnits)} moves your center of mass onto your sit bones (unloading hands) and restores posterior-chain leverage.`,
      adjMm,
      metricSummary: `Hip ${m.hip.toFixed(0)}° → ${t.hip.ideal}°`,
      preventsIds: ['hands_wrists', 'knee_back', 'saddle_area']
    }));
  } else {
    recs.push(makeRec({
      priority: 2,
      area: 'Saddle Fore-Aft & Hip Openness',
      code: 'hip_openness_optimal',
      status: 'optimal',
      headline: 'Hip openness & saddle fore-aft look balanced',
      detail: `Hip angle at BDC (${m.hip.toFixed(0)}°) sits cleanly within the ${t.hip.min}°–${t.hip.max}° target range for smooth glute recruitment.`,
      metricSummary: `Hip ${m.hip.toFixed(0)}° (Optimal)`,
      preventsIds: []
    }));
  }

  // 3. Handlebar Height (torso)
  const torsoStatus = evaluateStatus(m.torso, t.torso);
  if (m.torso < t.torso.min) {
    const adjMm = Math.min(35, Math.max(5, Math.round((t.torso.ideal - m.torso) * 3.0)));
    const barOption = profile.category === 'mtb'
      ? `a ${formatMmRange(20, 35, safeUnits)} riser bar`
      : 'a compact bar / higher-rise stem';
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'raise_bars',
      status: torsoStatus,
      headline: `Raise handlebars by ${formatMm(adjMm, safeUnits)}`,
      detail: `Torso angle is aggressive (${m.torso.toFixed(0)}° vs ${t.torso.min}°–${t.torso.max}°). Add headset spacers, flip the stem upward, or switch to ${barOption} to ease lumbar and neck load.`,
      adjMm,
      metricSummary: `Torso ${m.torso.toFixed(0)}° → ${t.torso.ideal}°`,
      preventsIds: ['low_back', 'neck_shoulder', 'saddle_area']
    }));
  } else if (m.torso > t.torso.max) {
    const adjMm = Math.min(30, Math.max(5, Math.round((m.torso - t.torso.ideal) * 2.5)));
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'lower_bars',
      status: torsoStatus,
      headline: `Lower handlebars by ${formatMm(adjMm, safeUnits)} (optional for efficiency)`,
      detail: `Torso posture is very upright (${m.torso.toFixed(0)}° vs ${t.torso.min}°–${t.torso.max}°), concentrating vertical load on your sit bones and lightening front-wheel traction on climbs.`,
      adjMm,
      metricSummary: `Torso ${m.torso.toFixed(0)}° → ${t.torso.ideal}°`,
      preventsIds: ['saddle_area']
    }));
  } else {
    recs.push(makeRec({
      priority: 3,
      area: 'Handlebar Height (Stack / Rise)',
      code: 'bar_height_optimal',
      status: 'optimal',
      headline: 'Handlebar height is well balanced',
      detail: `Torso inclination (${m.torso.toFixed(0)}°) is inside the ${t.torso.min}°–${t.torso.max}° band for ${profile.name}.`,
      metricSummary: `Torso ${m.torso.toFixed(0)}° (Optimal)`,
      preventsIds: []
    }));
  }

  // 4. Cockpit Reach (shoulder)
  const shoulderStatus = evaluateStatus(m.shoulder, t.shoulder);
  if (m.shoulder > t.shoulder.max) {
    const adjMm = Math.min(30, Math.max(10, Math.round(((m.shoulder - t.shoulder.ideal) * 2.2) / 5) * 5));
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'shorten_stem',
      status: shoulderStatus,
      headline: `Shorten stem by ${formatMm(adjMm, safeUnits)}`,
      detail: `Shoulder angle is stretched (${m.shoulder.toFixed(0)}° vs ${t.shoulder.min}°–${t.shoulder.max}°). Over-reaching shifts excess weight onto hands and upper traps; avoid sliding the saddle too far forward just to compensate for stem length.`,
      adjMm,
      metricSummary: `Shoulder ${m.shoulder.toFixed(0)}° → ${t.shoulder.ideal}°`,
      preventsIds: ['hands_wrists', 'neck_shoulder', 'low_back']
    }));
  } else if (m.shoulder < t.shoulder.min) {
    const adjMm = Math.min(25, Math.max(10, Math.round(((t.shoulder.ideal - m.shoulder) * 2.0) / 5) * 5));
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'lengthen_stem',
      status: shoulderStatus,
      headline: `Lengthen stem by ${formatMm(adjMm, safeUnits)}`,
      detail: `Shoulder angle is cramped (${m.shoulder.toFixed(0)}° vs ${t.shoulder.min}°–${t.shoulder.max}°). A slightly longer cockpit opens chest breathing and reduces upper-shoulder bunching on climbs.`,
      adjMm,
      metricSummary: `Shoulder ${m.shoulder.toFixed(0)}° → ${t.shoulder.ideal}°`,
      preventsIds: ['neck_shoulder']
    }));
  } else {
    recs.push(makeRec({
      priority: 4,
      area: 'Cockpit Reach (Stem Length)',
      code: 'reach_optimal',
      status: 'optimal',
      headline: 'Reach & stem length look dialed',
      detail: `Shoulder angle (${m.shoulder.toFixed(0)}°) is inside the ${t.shoulder.min}°–${t.shoulder.max}° range.`,
      metricSummary: `Shoulder ${m.shoulder.toFixed(0)}° (Optimal)`,
      preventsIds: []
    }));
  }

  // 5. Elbow Comfort & Shock Absorption (elbow)
  const elbowStatus = evaluateStatus(m.elbow, t.elbow);
  if (m.elbow < t.elbow.min) {
    const adjMm = 10;
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'soften_elbows',
      status: elbowStatus,
      headline: `Soften elbows to ${t.elbow.min}°–${t.elbow.max}° (shorten reach ${formatMm(adjMm, safeUnits)} if needed)`,
      detail: `Elbows are nearly locked (${m.elbow.toFixed(0)}° vs ${t.elbow.min}°–${t.elbow.max}°). Straight arms transmit road and trail vibration directly into your wrists, shoulders, and neck.`,
      adjMm,
      metricSummary: `Elbow ${m.elbow.toFixed(0)}° → ${t.elbow.ideal}°`,
      preventsIds: ['hands_wrists', 'neck_shoulder']
    }));
  } else if (m.elbow > t.elbow.max) {
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'reduce_elbow_bend',
      status: elbowStatus,
      headline: 'Check saddle tilt (0° to −1°) & handlebar height',
      detail: `Elbow bend is deep (${m.elbow.toFixed(0)}° vs ${t.elbow.min}°–${t.elbow.max}°), which can fatigue triceps and palms unless you are intentionally holding an aero or descending attack stance.`,
      metricSummary: `Elbow ${m.elbow.toFixed(0)}° → ${t.elbow.ideal}°`,
      preventsIds: ['hands_wrists']
    }));
  } else {
    recs.push(makeRec({
      priority: 5,
      area: 'Elbow Comfort & Shock Absorption',
      code: 'elbow_optimal',
      status: 'optimal',
      headline: 'Elbow bend is relaxed & shock-absorbing',
      detail: `Elbow flexion (${m.elbow.toFixed(0)}°) is inside the ${t.elbow.min}°–${t.elbow.max}° comfort window.`,
      metricSummary: `Elbow ${m.elbow.toFixed(0)}° (Optimal)`,
      preventsIds: []
    }));
  }

  // 6. Contact-Point Baseline (always included, status: 'optimal')
  if (profile.category === 'mtb') {
    const barRange = profile.id === 'mtb_xc'
      ? formatMmRange(700, 740, safeUnits)
      : formatMmRange(740, 780, safeUnits);
    recs.push(makeRec({
      priority: 6,
      area: 'Saddle Tilt & Foot / Cleat Setup',
      code: 'contact_points_mtb',
      status: 'optimal',
      headline: 'Set saddle tilt 0° to −2° & bar backsweep 7°–12°',
      detail: `Angle brake levers 30°–45° downward so wrists stay straight, verify bar width (${barRange}), and use a midfoot pedal bias for trail stability and calf relief.`,
      metricSummary: 'Contact-Point Baseline',
      preventsIds: ['saddle_area', 'foot_achilles', 'hands_wrists']
    }));
  } else {
    recs.push(makeRec({
      priority: 6,
      area: 'Saddle Tilt & Foot / Cleat Setup',
      code: 'contact_points_road',
      status: 'optimal',
      headline: `Set saddle level (0° to −1°) & cleats ${formatMmRange(3, 6, safeUnits)} behind ball of foot`,
      detail: 'A level saddle keeps weight on your sit bones rather than your hands; neutral cleat float (4.5°–6°) with slight rearward bias protects Achilles, forefoot, and inner/outer knee tracking.',
      metricSummary: 'Contact-Point Baseline',
      preventsIds: ['saddle_area', 'foot_achilles', 'hands_wrists', 'knee_inside']
    }));
  }

  return recs.map((rec, idx) => ({ ...rec, stepNumber: idx + 1 }));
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

  return {
    scoreDelta,
    beforeScore: beforeScoreObj.score,
    afterScore: afterScoreObj.score,
    metrics,
    measurementsMm,
    painRisks
  };
}

/**
 * KB-aligned baseline fit calculator from inseam (cm), shoulder width (cm), and bikeType.
 */
export function computeBaselineCalculator(inseamCm = 82, shoulderCm = 42, bikeType = 'road_endurance') {
  const safeInseam = Number.isFinite(inseamCm) && inseamCm > 0
    ? Math.max(55, Math.min(115, inseamCm))
    : 82;
  const safeShoulder = Number.isFinite(shoulderCm) && shoulderCm > 0
    ? Math.max(30, Math.min(58, shoulderCm))
    : 42;

  const lemondSaddleCm = round1(safeInseam * 0.883);
  const method109Cm = round1(safeInseam * 1.09);

  let crankMm;
  if (safeInseam < 76) crankMm = 165;
  else if (safeInseam < 82) crankMm = 170;
  else if (safeInseam < 87) crankMm = 172.5;
  else crankMm = 175;

  const roadBarMm = Math.max(360, Math.min(460, Math.round((safeShoulder * 10) / 20) * 20));
  const mtbXcBarRangeMm = [700, 740];
  const mtbTrailBarRangeMm = [740, 780];

  const stemByType = {
    road_endurance: [80, 100],
    road_race:      [100, 120],
    mtb_xc:         [60, 80],
    mtb_trail:      [35, 50],
    indoor_trainer: [70, 100]
  };
  const barDropByType = {
    road_endurance: [20, 50],
    road_race:      [60, 100],
    mtb_xc:         [0, 30],
    mtb_trail:      [-20, 10],
    indoor_trainer: [0, 40]
  };

  const stemRangeMm = [...(stemByType[bikeType] || stemByType.road_endurance)];
  const barDropRangeMm = [...(barDropByType[bikeType] || barDropByType.road_endurance)];
  const approxFrameCm = Math.round(safeInseam * 0.665);

  let approxMtbSize;
  if (safeInseam < 74) approxMtbSize = 'XS';
  else if (safeInseam < 79) approxMtbSize = 'S';
  else if (safeInseam < 84) approxMtbSize = 'M';
  else if (safeInseam < 89) approxMtbSize = 'L';
  else approxMtbSize = 'XL';

  return {
    lemondSaddleCm,
    method109Cm,
    crankMm,
    roadBarMm,
    mtbXcBarRangeMm,
    mtbTrailBarRangeMm,
    stemRangeMm,
    barDropRangeMm,
    approxFrameCm,
    approxMtbSize
  };
}

/**
 * Analyze a sequence of dynamic pedaling frames (12 fps) to find exact BDC & TDC keyframes,
 * dynamic knee extension (30-40 deg), TDC hip closure, ankle angle range, and hip vertical bounce.
 *
 * @param {Array<{ timeSec: number, landmarks: object, facingRight?: boolean }>} frames
 * @param {string} [bikeType='road_endurance']
 * @param {number} [photoWidth=960]
 * @param {number} [photoHeight=640]
 * @param {boolean} [facingRight=true]
 */
export function computeDynamicSummary(
  frames,
  bikeType = 'road_endurance',
  photoWidth = 960,
  photoHeight = 640,
  facingRight = true
) {
  if (!Array.isArray(frames) || frames.length === 0) return null;

  const series = [];
  let bdcIndex = 0;
  let tdcIndex = 0;
  let maxAnkleY = -Infinity;
  let minAnkleY = Infinity;
  let minHipY = Infinity;
  let maxHipY = -Infinity;
  let minAnkleAngle = Infinity;
  let maxAnkleAngle = -Infinity;
  let maxForwardAnkleX = -Infinity;
  let threeOclockIndex = 0;

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    if (!f || !f.landmarks) continue;
    const face = typeof f.facingRight === 'boolean' ? f.facingRight : facingRight;
    const m = computeMetrics(f.landmarks, photoWidth, photoHeight, face);

    const ankleY = f.landmarks.ankle?.y ?? 0.5;
    const ankleX = f.landmarks.ankle?.x ?? 0.5;
    const hipY = f.landmarks.hip?.y ?? 0.5;
    const knee = f.landmarks.knee;
    const ankle = f.landmarks.ankle;
    const foot = f.extraLandmarks?.foot || f.landmarks.foot || null;

    // True Knee->Ankle->FootIndex angle when available; otherwise shin-pitch proxy
    const ankleAngle =
      knee && ankle && foot
        ? angleBetween(knee, ankle, foot, photoWidth, photoHeight)
        : knee && ankle
          ? Math.atan2((ankle.y - knee.y) * photoHeight, (ankle.x - knee.x) * photoWidth * (face ? 1 : -1)) *
            (180 / Math.PI)
          : 90;

    if (ankleY > maxAnkleY) {
      maxAnkleY = ankleY;
      bdcIndex = series.length;
    }
    if (ankleY < minAnkleY) {
      minAnkleY = ankleY;
      tdcIndex = series.length;
    }
    const forwardX = face ? ankleX : 1 - ankleX;
    if (forwardX > maxForwardAnkleX) {
      maxForwardAnkleX = forwardX;
      threeOclockIndex = series.length;
    }
    if (hipY < minHipY) minHipY = hipY;
    if (hipY > maxHipY) maxHipY = hipY;
    if (ankleAngle < minAnkleAngle) minAnkleAngle = ankleAngle;
    if (ankleAngle > maxAnkleAngle) maxAnkleAngle = ankleAngle;

    series.push({
      frameIndex: i,
      timeSec: Math.round((f.timeSec ?? i / 12) * 100) / 100,
      kneeFlex: m.kneeFlex,
      hip: m.hip,
      torso: m.torso,
      shoulder: m.shoulder,
      elbow: m.elbow,
      ankleY: Math.round(ankleY * 1000) / 1000,
      hipY: Math.round(hipY * 1000) / 1000,
      hasFoot: Boolean(foot)
    });
  }

  if (series.length === 0) return null;

  // Multi-stroke peak detection with amplitude gating so mid-stroke wobbles never pollute BDC/TDC or RPM
  const ankleSpan = Math.max(0, maxAnkleY - minAnkleY);
  const bdcFloor = maxAnkleY - ankleSpan * 0.28;
  const tdcCeil = minAnkleY + ankleSpan * 0.28;
  const bdcIndices = [];
  const tdcIndices = [];
  for (let i = 1; i < series.length - 1; i++) {
    const prev = series[i - 1].ankleY;
    const curr = series[i].ankleY;
    const next = series[i + 1].ankleY;
    if (
      curr >= prev &&
      curr >= next &&
      (ankleSpan < 0.02 || curr >= bdcFloor) &&
      (bdcIndices.length === 0 || i - bdcIndices[bdcIndices.length - 1] >= 4)
    ) {
      bdcIndices.push(i);
    }
    if (
      curr <= prev &&
      curr <= next &&
      (ankleSpan < 0.02 || curr <= tdcCeil) &&
      (tdcIndices.length === 0 || i - tdcIndices[tdcIndices.length - 1] >= 4)
    ) {
      tdcIndices.push(i);
    }
  }
  if (bdcIndices.length === 0) bdcIndices.push(bdcIndex);
  if (tdcIndices.length === 0) tdcIndices.push(tdcIndex);

  // Live cadence (RPM) from average interval between consecutive BDC strokes
  let cadenceRpm = null;
  if (bdcIndices.length >= 2) {
    const firstT = series[bdcIndices[0]].timeSec;
    const lastT = series[bdcIndices[bdcIndices.length - 1]].timeSec;
    const dt = lastT - firstT;
    if (dt > 0.35) {
      const rpm = Math.round(((bdcIndices.length - 1) / dt) * 60);
      if (rpm >= 35 && rpm <= 140) cadenceRpm = rpm;
    }
  }

  // 3 o'clock KOPS (Knee-Over-Pedal-Spindle) fore-aft evaluation
  const threeFrame = frames[series[threeOclockIndex]?.frameIndex ?? threeOclockIndex];
  let kopsOffsetPct = null;
  let kopsStatus = 'neutral';
  if (threeFrame?.landmarks?.knee && threeFrame?.landmarks?.ankle) {
    const face = typeof threeFrame.facingRight === 'boolean' ? threeFrame.facingRight : facingRight;
    const pedalRefX = threeFrame.extraLandmarks?.foot?.x ?? threeFrame.landmarks.ankle.x;
    const rawDiff = (threeFrame.landmarks.knee.x - pedalRefX) * (face ? 1 : -1);
    kopsOffsetPct = Math.round(rawDiff * 1000) / 10; // positive = knee ahead of pedal spindle
    if (kopsOffsetPct > 3.5) kopsStatus = 'forward';
    else if (kopsOffsetPct < -4.5) kopsStatus = 'behind';
  }

  const avgMetric = (indices, key) => {
    const sum = indices.reduce((acc, idx) => acc + (series[idx]?.[key] ?? 0), 0);
    return Math.round((sum / indices.length) * 10) / 10;
  };

  const bdcMetrics = {
    kneeFlex: avgMetric(bdcIndices, 'kneeFlex'),
    torso: avgMetric(bdcIndices, 'torso'),
    shoulder: avgMetric(bdcIndices, 'shoulder'),
    elbow: avgMetric(bdcIndices, 'elbow'),
    hip: avgMetric(bdcIndices, 'hip')
  };
  const tdcMetrics = {
    kneeFlex: avgMetric(tdcIndices, 'kneeFlex'),
    hip: avgMetric(tdcIndices, 'hip')
  };
  const strokeCount = bdcIndices.length;
  const bdc = bdcMetrics;
  const tdc = tdcMetrics;

  // Robust trimmed hip bounce (5th–95th percentile of raw un-damped hipY):
  // preserves true 2x-cadence pelvic bounce while rejecting single-frame outlier spikes.
  const sortedHipY = series.map((s) => s.hipY).sort((a, b) => a - b);
  const trimIdx = sortedHipY.length >= 12 ? Math.max(1, Math.floor(sortedHipY.length * 0.05)) : 0;
  const robustMinHipY = sortedHipY[trimIdx];
  const robustMaxHipY = sortedHipY[sortedHipY.length - 1 - trimIdx];
  const hipBouncePct = Math.round(Math.max(0, (robustMaxHipY - robustMinHipY) * 100) * 10) / 10;
  const usedTrueFoot = series.some((s) => s.hasFoot);
  const rawAnkleSpan = Math.max(0, maxAnkleAngle - minAnkleAngle);
  const ankleRangeDeg = Math.round(Math.min(45, usedTrueFoot ? rawAnkleSpan : rawAnkleSpan * 0.45) * 10) / 10;

  // Dynamic clinical alerts
  const alerts = [];
  if (bdc.kneeFlex < 30) {
    alerts.push({
      code: 'DYN_KNEE_TOO_STRAIGHT',
      severity: 'adjust',
      title: `Dynamic BDC knee too straight (${bdc.kneeFlex.toFixed(0)}° < 30° target)`,
      detail: 'Under real pedaling load, knee flexion below 30° overstretches hamstrings and causes pelvic rocking. Lower saddle 5–10 mm.',
      painId: 'knee_back'
    });
  } else if (bdc.kneeFlex > 40) {
    alerts.push({
      code: 'DYN_KNEE_TOO_BENT',
      severity: 'adjust',
      title: `Dynamic BDC knee too flexed (${bdc.kneeFlex.toFixed(0)}° > 40° target)`,
      detail: 'Excessive knee bend under load increases patellofemoral compression. Raise saddle 5–10 mm.',
      painId: 'knee_front'
    });
  }

  if (kopsStatus === 'forward') {
    alerts.push({
      code: 'DYN_KOPS_FORWARD',
      severity: 'borderline',
      title: `3 o'clock KOPS: Knee ahead of pedal spindle (+${kopsOffsetPct.toFixed(1)}%)`,
      detail: 'Forward knee tracking increases front-knee shear & hand weight. Slide saddle rearward 5–8 mm (and re-check saddle height).',
      painId: 'knee_front'
    });
  } else if (kopsStatus === 'behind') {
    alerts.push({
      code: 'DYN_KOPS_BEHIND',
      severity: 'borderline',
      title: `3 o'clock KOPS: Knee behind pedal spindle (${kopsOffsetPct.toFixed(1)}%)`,
      detail: 'Saddle may be set too far back, stretching reach & hamstrings. Slide saddle forward 5 mm if comfortable.',
      painId: 'knee_back'
    });
  }

  if (tdc.hip < 46) {
    alerts.push({
      code: 'DYN_HIP_IMPINGEMENT',
      severity: 'borderline',
      title: `Tight hip closure at TDC (${tdc.hip.toFixed(0)}° < 46°)`,
      detail: 'Closed hip angle at the top of the stroke can cause hip-flexor pinching or lumbar rounding. Raise bars or consider shorter cranks.',
      painId: 'low_back'
    });
  }

  if (hipBouncePct > 3.2) {
    alerts.push({
      code: 'DYN_HIP_BOUNCE',
      severity: 'adjust',
      title: `Pelvic / hip rocking detected (${hipBouncePct.toFixed(1)}% vertical bounce)`,
      detail: 'Your hips are bouncing vertically across the pedal stroke — the classic dynamic sign of a saddle set slightly too high. Lower saddle 3–6 mm.',
      painId: 'saddle_area'
    });
  }

  if (ankleRangeDeg > 25) {
    alerts.push({
      code: 'DYN_EXCESS_ANKLING',
      severity: 'borderline',
      title: `Excessive ankling (${ankleRangeDeg.toFixed(0)}° range)`,
      detail: 'Large ankle rocking over-works the calf and Achilles tendon. Move cleats 3–5 mm rearward and verify saddle height.',
      painId: 'foot_achilles'
    });
  }

  if (cadenceRpm !== null && cadenceRpm < 70) {
    alerts.push({
      code: 'DYN_LOW_CADENCE',
      severity: 'borderline',
      title: `Low cadence grinding (${cadenceRpm} RPM)`,
      detail: 'Pedaling below 70 RPM multiplies patellofemoral force. Shift to an easier gear and aim for 80–95 RPM.',
      painId: 'knee_front'
    });
  }

  return {
    mode: 'dynamic',
    bikeType,
    frameCount: series.length,
    strokeCount,
    cadenceRpm,
    kopsOffsetPct,
    kopsStatus,
    threeOclockIndex,
    bdcIndex,
    tdcIndex,
    bdcMetrics,
    tdcMetrics,
    hipBouncePct,
    ankleRangeDeg,
    usedTrueFoot,
    alerts,
    series
  };
}
