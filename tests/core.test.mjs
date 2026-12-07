/**
 * VeloFit v2.0 — Milestone M1 Core Unit Test Suite
 *
 * Covers:
 *   Suite A — js/units.js
 *   Suite B — js/kb.js
 *   Suite C — js/biomechanics.js
 *   Suite D — js/demo-generator.js
 *   Suite E — css/styles.css
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  MM_PER_INCH,
  CM_PER_INCH,
  FEET_PER_METER,
  MINUS_SIGN,
  toNearestSixteenth,
  formatMm,
  formatDeltaMm,
  formatMmRange,
  formatCm,
  formatCrankMm,
  formatDistanceRangeM,
  formatHeightRangeCm,
  cmToInputValue,
  inputValueToCm
} from '../js/units.js';

import {
  LANDMARK_ORDER,
  LANDMARK_META,
  LANDMARK_CUES,
  BIKE_PROFILES,
  PAIN_DATABASE,
  PAIN_BY_ID,
  STATIC_VS_DYNAMIC_NOTE,
  getPhotoProtocol,
  PHOTO_PROTOCOL
} from '../js/kb.js';

import {
  METRIC_KEYS,
  METRIC_WEIGHTS,
  angleBetween,
  computeMetrics,
  autoDetectFacing,
  mirrorLandmarks,
  evaluateStatus,
  computeFitScore,
  generateRecommendations,
  extractPainRisks,
  computeComparison,
  computeBaselineCalculator
} from '../js/biomechanics.js';

import {
  createDemoRider,
  createSampleBeforeAfterPair,
  getDefaultLandmarks
} from '../js/demo-generator.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CSS_PATH = path.resolve(__dirname, '../css/styles.css');

// ============================================================================
// Suite A — js/units.js
// ============================================================================
describe('Suite A — js/units.js', () => {
  it('A0: exports canonical conversion constants and Unicode minus sign', () => {
    assert.equal(MM_PER_INCH, 25.4);
    assert.equal(CM_PER_INCH, 2.54);
    assert.ok(Math.abs(FEET_PER_METER - 3.280839895) < 1e-6);
    assert.equal(MINUS_SIGN, '\u2212');
  });

  it('A1: toNearestSixteenth handles zero, tiny values, fractions, negatives, and non-finite inputs', () => {
    assert.equal(toNearestSixteenth(0), '0"');
    assert.equal(toNearestSixteenth(-0), '0"');
    assert.equal(toNearestSixteenth(0.01), '0"');
    assert.equal(toNearestSixteenth(0.1 / 25.4), '0"');
    assert.equal(toNearestSixteenth(-0.02), '0"');
    assert.equal(toNearestSixteenth(0.03125), '1/16"');
    assert.equal(toNearestSixteenth(0.0625), '1/16"');
    assert.equal(toNearestSixteenth(0.25), '1/4"');
    assert.equal(toNearestSixteenth(8 / 25.4), '5/16"');
    assert.equal(toNearestSixteenth(0.375), '3/8"');
    assert.equal(toNearestSixteenth(0.5), '1/2"');
    assert.equal(toNearestSixteenth(0.99), '1"');
    assert.equal(toNearestSixteenth(1.0), '1"');
    assert.equal(toNearestSixteenth(1.25), '1 1/4"');
    assert.equal(toNearestSixteenth(1.375), '1 3/8"');
    assert.equal(toNearestSixteenth(-0.5), `${MINUS_SIGN}1/2"`);
    assert.equal(toNearestSixteenth(NaN), '—');
    assert.equal(toNearestSixteenth(Infinity), '—');
  });

  it('A2: formatMm handles zero, sub-mm, 1..100 mm, >100 mm, signed, and non-finite', () => {
    assert.equal(formatMm(0, 'metric'), '0 mm');
    assert.equal(formatMm(-0, 'metric'), '0 mm');
    assert.equal(formatMm(0, 'imperial'), '0 in');
    assert.equal(formatMm(-0, 'imperial'), '0 in');
    assert.equal(formatMm(0, 'imperial', { signed: true }), '0 in');
    assert.ok(!formatMm(0, 'imperial').includes('1/16'));

    assert.equal(formatMm(0.1, 'metric'), '0 mm');
    assert.equal(formatMm(0.1, 'imperial'), '0 in');
    assert.equal(formatMm(0.5, 'metric'), '1 mm');
    assert.equal(formatMm(0.5, 'imperial'), '0.02 in');

    assert.equal(formatMm(8, 'metric'), '8 mm');
    assert.equal(formatMm(8, 'imperial'), '0.31 in (~5/16")');

    assert.equal(formatMm(100, 'imperial'), '3.94 in (~3 15/16")');
    assert.equal(formatMm(101, 'imperial'), '4.0 in');
    assert.equal(formatMm(740, 'imperial'), '29.1 in');
    assert.ok(!formatMm(740, 'imperial').includes('/'));

    assert.equal(formatMm(15, 'metric', { signed: true }), '+15 mm');
    assert.equal(formatMm(-10, 'metric', { signed: true }), `${MINUS_SIGN}10 mm`);
    assert.equal(formatMm(-150, 'imperial', { signed: true }), `${MINUS_SIGN}5.9 in`);
    assert.equal(formatMm(NaN, 'metric'), '—');
    assert.equal(formatMm(Infinity, 'imperial'), '—');
  });

  it('A3: formatMmRange formats small & large ranges and normalizes reversed bounds', () => {
    assert.equal(formatMmRange(5, 10, 'metric'), '5–10 mm');
    assert.equal(formatMmRange(5, 10, 'imperial'), '3/16"–3/8" (0.20–0.39 in)');
    assert.equal(formatMmRange(10, 5, 'metric'), '5–10 mm');
    assert.equal(formatMmRange(10, 5, 'imperial'), '3/16"–3/8" (0.20–0.39 in)');
    assert.equal(formatMmRange(700, 740, 'metric'), '700–740 mm');
    assert.equal(formatMmRange(700, 740, 'imperial'), '27.6–29.1 in');
    assert.equal(formatMmRange(740, 780, 'imperial'), '29.1–30.7 in');
    assert.equal(formatMmRange(0, 5, 'imperial'), '0"–3/16" (0.00–0.20 in)');
    assert.equal(formatMmRange(NaN, 10, 'metric'), '—');
  });

  it('A4: formatCm, formatCrankMm, formatDistanceRangeM, formatHeightRangeCm', () => {
    assert.equal(formatCm(82, 'metric'), '82.0 cm');
    assert.equal(formatCm(82, 'imperial'), '32.3 in');
    assert.equal(formatCm(-0, 'imperial'), '0.0 in');
    assert.equal(formatCm(NaN, 'metric'), '—');

    assert.equal(formatCrankMm(172.5, 'metric'), '172.5 mm');
    assert.equal(formatCrankMm(172.5, 'imperial'), '6.79 in (172.5 mm)');
    assert.equal(formatCrankMm(170, 'metric'), '170 mm');
    assert.equal(formatCrankMm(170, 'imperial'), '6.69 in (170 mm)');
    assert.equal(formatCrankMm(NaN, 'imperial'), '—');

    assert.equal(formatDistanceRangeM(2.5, 3.5, 'metric'), '2.5–3.5 m');
    assert.equal(formatDistanceRangeM(2.5, 3.5, 'imperial'), '8–11.5 ft');

    assert.equal(formatHeightRangeCm(90, 105, 'metric'), '90–105 cm');
    assert.equal(formatHeightRangeCm(90, 105, 'imperial'), '35–41 in');
  });

  it('A5: formatDeltaMm formats positive, negative, and zero deltas cleanly', () => {
    assert.equal(formatDeltaMm(15, 'metric'), '+15 mm');
    assert.equal(formatDeltaMm(-10, 'metric'), `${MINUS_SIGN}10 mm`);
    assert.equal(formatDeltaMm(0, 'metric'), '0 mm');
    assert.equal(formatDeltaMm(15, 'imperial'), '+0.59 in (~9/16")');
    assert.equal(formatDeltaMm(-10, 'imperial'), `${MINUS_SIGN}0.39 in (~3/8")`);
    assert.equal(formatDeltaMm(0, 'imperial'), '0 in');
  });

  it('A6: cmToInputValue & inputValueToCm round-trip and guard non-finite values', () => {
    assert.equal(cmToInputValue(82, 'metric'), '82.0');
    assert.equal(inputValueToCm('82.0', 'metric'), 82);

    const impVal = cmToInputValue(82, 'imperial');
    assert.equal(impVal, '32.3');
    const roundTripCm = inputValueToCm(impVal, 'imperial');
    assert.ok(Math.abs(roundTripCm - 82) < 0.15);

    assert.equal(inputValueToCm(`${MINUS_SIGN}10`, 'metric'), -10);
    assert.equal(cmToInputValue(NaN, 'metric'), '');
    assert.ok(Number.isNaN(inputValueToCm('', 'imperial')));
    assert.ok(Number.isNaN(inputValueToCm('abc', 'metric')));
  });

  it('A7: regression — rejects whitespace/non-numeric types, avoids −0.00 in in formatCrankMm, and normalizes -0 in inputValueToCm', () => {
    // Whitespace-only strings must not coerce to 0
    for (const ws of ['   ', '\t\n']) {
      assert.equal(formatMm(ws, 'metric'), '—');
      assert.equal(formatMm(ws, 'imperial'), '—');
      assert.equal(cmToInputValue(ws, 'metric'), '');
      assert.equal(cmToInputValue(ws, 'imperial'), '');
      assert.ok(Number.isNaN(inputValueToCm(ws, 'metric')));
      assert.ok(Number.isNaN(inputValueToCm(ws, 'imperial')));
    }

    // Non-numeric types (booleans, arrays, objects, symbols) must return '—' / '' / NaN without throwing
    for (const bad of [true, false, [], [1], {}, Symbol('x')]) {
      assert.equal(formatMm(bad, 'metric'), '—');
      assert.equal(cmToInputValue(bad, 'metric'), '');
      assert.ok(Number.isNaN(inputValueToCm(bad, 'metric')));
      assert.ok(Number.isNaN(inputValueToCm(bad, 'imperial')));
    }

    // formatCrankMm must never emit negative zero '−0.00 in'
    for (const tinyNeg of [-0.1, -0.06, -0.05]) {
      const formatted = formatCrankMm(tinyNeg, 'imperial');
      assert.ok(!formatted.includes(`${MINUS_SIGN}0.00 in`), `Unexpected negative zero in "${formatted}"`);
      assert.equal(formatted, `0.00 in (${MINUS_SIGN}0.1 mm)`);
    }
    assert.equal(formatCrankMm(-172.5, 'imperial'), `${MINUS_SIGN}6.79 in (${MINUS_SIGN}172.5 mm)`);

    // inputValueToCm must normalize -0, '-0', and '−0' to +0 in both unit systems
    for (const zeroLike of [-0, '-0', `${MINUS_SIGN}0`]) {
      assert.equal(Object.is(inputValueToCm(zeroLike, 'metric'), 0), true);
      assert.equal(Object.is(inputValueToCm(zeroLike, 'imperial'), 0), true);
    }
  });
});

// ============================================================================
// Suite B — js/kb.js
// ============================================================================
describe('Suite B — js/kb.js', () => {
  it('B1: LANDMARK_ORDER & LANDMARK_META cover all 6 anatomical bony landmarks', () => {
    assert.deepEqual(LANDMARK_ORDER, ['wrist', 'elbow', 'shoulder', 'hip', 'knee', 'ankle']);
    assert.equal(LANDMARK_CUES, LANDMARK_META);

    for (const key of LANDMARK_ORDER) {
      const meta = LANDMARK_META[key];
      assert.ok(meta, `Missing LANDMARK_META.${key}`);
      assert.equal(meta.key, key);
      assert.ok(meta.label.length > 0);
      assert.ok(meta.shortLabel.length > 0);
      assert.ok(meta.bonyTarget.length > 0);
      assert.ok(meta.cue.length > 0);
    }
    assert.match(LANDMARK_META.wrist.bonyTarget, /ulnar styloid/i);
    assert.match(LANDMARK_META.elbow.bonyTarget, /epicondyle/i);
    assert.match(LANDMARK_META.shoulder.bonyTarget, /acromion/i);
    assert.match(LANDMARK_META.hip.bonyTarget, /greater trochanter/i);
    assert.match(LANDMARK_META.knee.bonyTarget, /femoral condyle/i);
    assert.match(LANDMARK_META.ankle.bonyTarget, /malleolus/i);
  });

  it('B2: BIKE_PROFILES locks all 5 profiles & 25 cells to authoritative static KB targets', () => {
    assert.deepEqual(
      Object.keys(BIKE_PROFILES).sort(),
      ['indoor_trainer', 'mtb_trail', 'mtb_xc', 'road_endurance', 'road_race']
    );

    const expected = {
      road_endurance: { kneeFlex: [25, 35], torso: [40, 50], shoulder: [75, 90], elbow: [15, 25], hip: [95, 112] },
      road_race:      { kneeFlex: [25, 33], torso: [30, 42], shoulder: [80, 95], elbow: [15, 30], hip: [90, 106] },
      mtb_xc:         { kneeFlex: [27, 35], torso: [42, 55], shoulder: [70, 88], elbow: [15, 30], hip: [96, 114] },
      mtb_trail:      { kneeFlex: [28, 38], torso: [48, 62], shoulder: [68, 85], elbow: [20, 35], hip: [100, 118] },
      indoor_trainer: { kneeFlex: [25, 35], torso: [40, 50], shoulder: [75, 90], elbow: [15, 25], hip: [95, 112] }
    };

    for (const [profileId, ranges] of Object.entries(expected)) {
      const profile = BIKE_PROFILES[profileId];
      assert.equal(profile.id, profileId);
      assert.ok(profile.dynamicTargets, `${profileId} must define distinct dynamicTargets`);
      for (const [metric, [min, max]] of Object.entries(ranges)) {
        const tg = profile.targets[metric];
        assert.equal(tg.min, min, `${profileId}.${metric}.min`);
        assert.equal(tg.max, max, `${profileId}.${metric}.max`);
        assert.ok(tg.scaleMin < tg.min && tg.min < tg.ideal && tg.ideal < tg.max && tg.max < tg.scaleMax);
      }
    }
  });

  it('B3: PAIN_DATABASE contains all 9 canonical zones including knee_inside', () => {
    assert.equal(PAIN_DATABASE.length, 9);
    const ids = PAIN_DATABASE.map((p) => p.id);
    assert.deepEqual(ids, [
      'knee_front',
      'knee_back',
      'knee_outside',
      'knee_inside',
      'low_back',
      'neck_shoulder',
      'hands_wrists',
      'saddle_area',
      'foot_achilles'
    ]);

    const medial = PAIN_BY_ID.knee_inside;
    assert.ok(medial);
    assert.match(medial.title, /medial/i);
    assert.match(medial.adjustments('metric').join(' '), /cleat|arch/i);

    for (const entry of PAIN_DATABASE) {
      assert.equal(PAIN_BY_ID[entry.id], entry);
      assert.ok(Array.isArray(entry.checkBeforeFit) && entry.checkBeforeFit.length > 0, `${entry.id} missing checkBeforeFit`);
      assert.ok(Array.isArray(entry.adjustments('metric')) && entry.adjustments('metric').length > 0);
      assert.ok(typeof entry.roadVsMtb('metric') === 'string' && entry.roadVsMtb('metric').length > 0);
    }
  });

  it('B4: PAIN_DATABASE has zero unit leaks in both Imperial and Metric modes', () => {
    const metricLeakRegex = /\b\d+(\.\d+)?\s*(mm|cm|m)\b/i;
    const imperialLeakRegex = /\b\d+(\.\d+)?\s*(in|ft)\b|"/i;
    const anyLengthUnitRegex = /\b\d+(\.\d+)?\s*(mm|cm|m|ft|in)\b/i;

    for (const p of PAIN_DATABASE) {
      assert.ok(!anyLengthUnitRegex.test(p.symptoms), `Length unit in ${p.id}.symptoms`);
      for (const cause of p.causes) {
        assert.ok(!anyLengthUnitRegex.test(cause), `Length unit in ${p.id}.causes`);
      }

      const impText = [...p.adjustments('imperial'), p.roadVsMtb('imperial')].join(' ');
      assert.ok(!metricLeakRegex.test(impText), `Metric leak in Imperial for ${p.id}: ${impText}`);

      const metText = [...p.adjustments('metric'), p.roadVsMtb('metric')].join(' ');
      assert.ok(!imperialLeakRegex.test(metText), `Imperial leak in Metric for ${p.id}: ${metText}`);
    }
  });

  it('B5: STATIC_VS_DYNAMIC_NOTE and getPhotoProtocol / PHOTO_PROTOCOL', () => {
    assert.match(STATIC_VS_DYNAMIC_NOTE, /5°/);
    assert.match(STATIC_VS_DYNAMIC_NOTE, /25°–35°/);
    assert.match(STATIC_VS_DYNAMIC_NOTE, /32°–40°/);

    assert.equal(PHOTO_PROTOCOL, getPhotoProtocol);

    const met = getPhotoProtocol('metric');
    assert.equal(met.distance, '2.5–3.5 m');
    assert.equal(met.height, '90–105 cm');
    assert.equal(met.rules.length, 3);
    assert.match(met.rules[0].detail, /90–105 cm/);
    assert.match(met.rules[0].detail, /2\.5–3\.5 m/);

    const imp = getPhotoProtocol('imperial');
    assert.equal(imp.distance, '8–11.5 ft');
    assert.equal(imp.height, '35–41 in');
    assert.equal(imp.rules.length, 3);
    assert.ok(!/\b\d+(\.\d+)?\s*(mm|cm|m)\b/i.test(imp.rules.map((r) => r.detail).join(' ')));
  });
});

// ============================================================================
// Suite C — js/biomechanics.js
// ============================================================================
describe('Suite C — js/biomechanics.js', () => {
  it('C1: angleBetween computes exact angles and guards degenerate inputs', () => {
    assert.ok(Math.abs(angleBetween({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 1 }) - 90) < 1e-9);
    assert.ok(Math.abs(angleBetween({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: -1, y: 0 }) - 180) < 1e-9);
    assert.ok(Math.abs(angleBetween({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 2, y: 0 }) - 0) < 1e-9);
    assert.ok(Math.abs(angleBetween({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }) - 45) < 1e-9);
    assert.ok(Math.abs(angleBetween({ x: 1, y: 0 }, { x: 0, y: 0 }, { x: -1, y: 1 }) - 135) < 1e-9);

    // Zero-length & non-finite guards
    assert.equal(angleBetween({ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }), 0);
    assert.equal(angleBetween(null, { x: 0, y: 0 }, { x: 1, y: 0 }), 0);
    assert.equal(angleBetween({ x: NaN, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 0 }), 0);
  });

  it('C2: computeMetrics preserves pixel-space aspect ratio, uniform scale, and mirror invariance', () => {
    // 45° diagonal torso in 1200x800: dx_px = 240 (0.2*1200), dy_px = 240 (0.3*800)
    const lm = {
      hip:      { x: 0.3, y: 0.6 },
      shoulder: { x: 0.5, y: 0.3 },
      elbow:    { x: 0.5, y: 0.6 },
      wrist:    { x: 0.7, y: 0.6 },
      knee:     { x: 0.3, y: 0.8 },
      ankle:    { x: 0.3, y: 0.95 }
    };
    const m1 = computeMetrics(lm, 1200, 800, true);
    assert.equal(m1.torso, 45.0);
    assert.equal(m1.kneeFlex, 0);
    assert.equal(m1.elbow, 90.0);

    // Uniform scale invariance
    const mScaled = computeMetrics(lm, 2400, 1600, true);
    assert.deepEqual(mScaled, m1);

    // Mirror invariance
    const mMirrored = computeMetrics(mirrorLandmarks(lm), 1200, 800, false);
    assert.deepEqual(mMirrored, m1);

    // Portrait aspect ratio equivalence (same pixel coordinates in 600x900)
    const portraitLm = {};
    for (const [k, pt] of Object.entries(lm)) {
      portraitLm[k] = { x: (pt.x * 1200) / 600, y: (pt.y * 800) / 900 };
    }
    const mPortrait = computeMetrics(portraitLm, 600, 900, true);
    assert.deepEqual(mPortrait, m1);

    // Collapsed pins return 0, not 180
    const collapsed = {
      wrist: { x: 0.5, y: 0.5 },
      elbow: { x: 0.5, y: 0.5 },
      shoulder: { x: 0.5, y: 0.5 },
      hip: { x: 0.5, y: 0.5 },
      knee: { x: 0.5, y: 0.5 },
      ankle: { x: 0.5, y: 0.5 }
    };
    const mCollapsed = computeMetrics(collapsed, 960, 640, true);
    assert.equal(mCollapsed.kneeFlex, 0);
    assert.equal(mCollapsed.elbow, 0);
    assert.equal(mCollapsed.torso, 0);
  });

  it('C3: autoDetectFacing & mirrorLandmarks handle facing direction and immutability', () => {
    const demo = createDemoRider('road');
    const origWristX = demo.landmarks.wrist.x;
    assert.equal(autoDetectFacing(demo.landmarks), true);

    const flipped = mirrorLandmarks(demo.landmarks);
    assert.equal(demo.landmarks.wrist.x, origWristX, 'mirrorLandmarks must not mutate input');
    assert.equal(autoDetectFacing(flipped), false);

    // Double mirror is identity
    const doubleFlipped = mirrorLandmarks(flipped);
    for (const key of LANDMARK_ORDER) {
      assert.ok(Math.abs(doubleFlipped[key].x - demo.landmarks[key].x) < 1e-12);
      assert.equal(doubleFlipped[key].y, demo.landmarks[key].y);
    }

    // Vertical torso with left-facing handlebars -> false
    const uprightLeft = {
      hip: { x: 0.5, y: 0.5 },
      shoulder: { x: 0.5, y: 0.3 },
      elbow: { x: 0.4, y: 0.35 },
      wrist: { x: 0.3, y: 0.35 }
    };
    assert.equal(autoDetectFacing(uprightLeft), false);
  });

  it('C4: evaluateStatus enforces exact inclusive boundaries', () => {
    const target = { min: 27, max: 35 };
    assert.equal(evaluateStatus(27, target), 'optimal');
    assert.equal(evaluateStatus(35, target), 'optimal');
    assert.equal(evaluateStatus(22, target), 'borderline');
    assert.equal(evaluateStatus(40, target), 'borderline');
    assert.equal(evaluateStatus(21.9, target), 'adjust');
    assert.equal(evaluateStatus(40.1, target), 'adjust');
  });

  it('C5: computeFitScore uses unified 85/68 thresholds with ±2° deadband and has NO 35 floor', () => {
    assert.deepEqual(METRIC_KEYS, ['kneeFlex', 'torso', 'shoulder', 'elbow', 'hip']);
    assert.equal(METRIC_WEIGHTS.kneeFlex, 2.6);

    const optimal = { kneeFlex: 30, torso: 45, shoulder: 82, elbow: 20, hip: 103 };
    const s100 = computeFitScore(optimal, 'road_endurance');
    assert.equal(s100.score, 100);
    assert.equal(s100.tier, 'dialed');
    assert.equal(s100.colorToken, 'success');

    // Within ±2° deadband (hip 112 vs max 110) stays 100
    assert.equal(computeFitScore({ ...optimal, hip: 112 }, 'road_endurance').score, 100);

    // Boundary 85 vs 84 (hip weight 1.5 -> 12° over max 110 => 10° past 2° deadband = 15 penalty -> score 85)
    const s85 = computeFitScore({ ...optimal, hip: 122 }, 'road_endurance');
    assert.equal(s85.score, 85);
    assert.equal(s85.tier, 'dialed');
    assert.equal(s85.colorToken, 'success');

    const s84 = computeFitScore({ ...optimal, hip: 122.7 }, 'road_endurance');
    assert.equal(s84.score, 84);
    assert.equal(s84.tier, 'good');
    assert.equal(s84.colorToken, 'warning');

    // Boundary 68 vs 67 (torso weight 1.6 -> 20° under min 40 = 32 penalty -> score 68)
    const s68 = computeFitScore({ ...optimal, torso: 20 }, 'road_endurance');
    assert.equal(s68.score, 68);
    assert.equal(s68.tier, 'good');
    assert.equal(s68.colorToken, 'warning');

    const s67 = computeFitScore({ ...optimal, torso: 19.3 }, 'road_endurance');
    assert.equal(s67.score, 67);
    assert.equal(s67.tier, 'needs_work');
    assert.equal(s67.colorToken, 'error');

    // Severe misfit scores < 35 and down to 0
    const severe = computeFitScore({ kneeFlex: 65, torso: 10, shoulder: 130, elbow: 0, hip: 70 }, 'road_endurance');
    assert.equal(severe.score, 0);
    assert.equal(severe.tier, 'needs_work');
    assert.equal(severe.colorToken, 'error');
  });

  it('C6: generateRecommendations produces sequential steps, Hip/Fore-Aft recs, canonical pain IDs, and zero Imperial leaks', () => {
    const validIds = new Set(PAIN_DATABASE.map((p) => p.id));
    const metricLeakRegex = /\b\d+(\.\d+)?\s*(mm|cm)\b/i;

    const states = [
      { kneeFlex: 31, torso: 45, shoulder: 85, elbow: 20, hip: 103 }, // optimal
      { kneeFlex: 44, torso: 30, shoulder: 105, elbow: 5, hip: 82 },  // low saddle, low bars, stretched, locked, tight hip
      { kneeFlex: 18, torso: 70, shoulder: 65, elbow: 42, hip: 125 }  // high saddle, upright, cramped, deep elbow, open hip
    ];

    for (const profileId of Object.keys(BIKE_PROFILES)) {
      for (const st of states) {
        const recs = generateRecommendations(st, profileId, 82, 'imperial');
        assert.equal(recs.length, 6);
        assert.deepEqual(recs.map((r) => r.stepNumber), [1, 2, 3, 4, 5, 6]);

        for (const r of recs) {
          assert.equal(r.preventsIds.length, r.preventsLabels.length);
          for (const id of r.preventsIds) {
            assert.ok(validIds.has(id), `Invalid pain ID ${id}`);
          }
          assert.ok(!metricLeakRegex.test(r.headline), `Metric leak in headline (${profileId}): ${r.headline}`);
          assert.ok(!metricLeakRegex.test(r.detail), `Metric leak in detail (${profileId}): ${r.detail}`);
        }
      }
    }

    // Specific clinical checks
    const tightHipRecs = generateRecommendations(
      { kneeFlex: 44, torso: 45, shoulder: 85, elbow: 20, hip: 82 },
      'road_endurance',
      82,
      'metric'
    );
    assert.equal(tightHipRecs[0].code, 'raise_saddle');
    assert.ok(tightHipRecs[0].preventsIds.includes('knee_front'));
    assert.equal(tightHipRecs[1].code, 'open_hip_angle');
    assert.ok(tightHipRecs[1].adjMm > 0);

    // High saddle check
    const highSaddleRecs = generateRecommendations(
      { kneeFlex: 19, torso: 45, shoulder: 85, elbow: 20, hip: 103 },
      'road_endurance',
      82,
      'metric'
    );
    assert.equal(highSaddleRecs[0].code, 'lower_saddle');
    assert.ok(highSaddleRecs[0].preventsIds.includes('knee_back'));
    assert.ok(highSaddleRecs[0].preventsIds.includes('knee_outside'));

    // Inseam scaling: taller rider gets larger adjMm for same kneeFlex error
    const shortRider = generateRecommendations({ kneeFlex: 41, torso: 45, shoulder: 85, elbow: 20, hip: 103 }, 'road_endurance', 72, 'metric');
    const tallRider = generateRecommendations({ kneeFlex: 41, torso: 45, shoulder: 85, elbow: 20, hip: 103 }, 'road_endurance', 92, 'metric');
    assert.ok(tallRider[0].adjMm > shortRider[0].adjMm);
  });

  it('C7: extractPainRisks deduplicates and returns [] for optimal fit', () => {
    const optRecs = generateRecommendations(
      { kneeFlex: 31, torso: 45, shoulder: 85, elbow: 20, hip: 103 },
      'road_endurance',
      82,
      'metric'
    );
    assert.deepEqual(extractPainRisks(optRecs), []);

    const badRecs = generateRecommendations(
      { kneeFlex: 19, torso: 30, shoulder: 102, elbow: 8, hip: 120 },
      'road_endurance',
      82,
      'metric'
    );
    const risks = extractPainRisks(badRecs);
    assert.equal(risks.length, new Set(risks).size);
    assert.ok(risks.includes('knee_back'));
    assert.ok(risks.includes('hands_wrists'));
  });

  it('C8: computeComparison verifies all 4 trends, measurement deltas, and Pain-Risk Resolution', () => {
    const before = {
      bikeType: 'road_endurance',
      metrics: { kneeFlex: 41, torso: 32, shoulder: 96, elbow: 20, hip: 103 },
      measurementsMm: { saddleHeight: 700, stemLength: 110, barDrop: 40 }
    };
    // After: kneeFlex resolved (31), torso improved (36, still outside 40-50), shoulder unchanged (96),
    // elbow regressed (8, was optimal), hip unchanged (103, stayed optimal)
    const after = {
      bikeType: 'road_endurance',
      metrics: { kneeFlex: 31, torso: 36, shoulder: 96, elbow: 8, hip: 103 },
      measurementsMm: { saddleHeight: 715, stemLength: 100, reach: 515 }
    };

    const cmp = computeComparison(before, after, 'road_endurance');
    assert.equal(cmp.scoreDelta, cmp.afterScore - cmp.beforeScore);
    assert.equal(cmp.metrics.kneeFlex.trend, 'resolved');
    assert.equal(cmp.metrics.torso.trend, 'improved');
    assert.equal(cmp.metrics.shoulder.trend, 'unchanged');
    assert.equal(cmp.metrics.elbow.trend, 'regressed');
    assert.equal(cmp.metrics.hip.trend, 'unchanged');

    assert.equal(cmp.measurementsMm.saddleHeight.delta, 15);
    assert.equal(cmp.measurementsMm.stemLength.delta, -10);
    assert.equal(cmp.measurementsMm.barDrop.after, null);
    assert.equal(cmp.measurementsMm.barDrop.delta, null);
    assert.equal(cmp.measurementsMm.reach.before, null);
    assert.equal(cmp.measurementsMm.reach.delta, null);

    // Over-raising saddle creates newlyFlagged pain risks
    const overRaised = computeComparison(
      { bikeType: 'road_endurance', metrics: { kneeFlex: 41, torso: 45, shoulder: 85, elbow: 20, hip: 103 } },
      { bikeType: 'road_endurance', metrics: { kneeFlex: 19, torso: 45, shoulder: 85, elbow: 20, hip: 103 } },
      'road_endurance'
    );
    assert.ok(overRaised.painRisks.resolved.includes('knee_front'));
    assert.ok(overRaised.painRisks.newlyFlagged.includes('knee_back'));
    assert.ok(overRaised.painRisks.newlyFlagged.includes('knee_outside'));
  });

  it('C9: computeBaselineCalculator computes v5.0 KB-aligned starting dimensions', () => {
    const c = computeBaselineCalculator(82, 42, 'road_endurance', { heightCm: 174, crankLengthMm: 172.5, pedalType: 'clipless' });
    assert.equal(c.lemondSaddleCm, 72.4);
    assert.equal(c.method109Cm, 89.4);
    assert.ok(c.saddleWindowMm[0] < c.saddleWindowMm[1]);
    assert.equal(c.crankMm, 172.5);
    assert.equal(c.roadBarMm, 420);
    assert.ok(c.mtbXcBarRangeMm[0] >= 710 && c.mtbXcBarRangeMm[1] <= 760);
    assert.ok(c.mtbTrailBarRangeMm[0] >= 750 && c.mtbTrailBarRangeMm[1] <= 800);
    assert.deepEqual(c.stemRangeMm, [80, 100]);
    assert.deepEqual(c.barDropRangeMm, [-70, -15]);
    assert.equal(c.approxFrameCm, 55);
    assert.equal(c.approxMtbSize, 'L');

    assert.equal(computeBaselineCalculator(74, 40, 'mtb_trail').crankMm, 165);
    assert.equal(computeBaselineCalculator(78, 40, 'mtb_trail').crankMm, 170);
    assert.equal(computeBaselineCalculator(84, 42, 'mtb_trail').crankMm, 172.5);
    assert.equal(computeBaselineCalculator(89, 44, 'mtb_trail').crankMm, 175);
    assert.deepEqual(computeBaselineCalculator(82, 42, 'mtb_trail').stemRangeMm, [35, 50]);
  });
});

// ============================================================================
// Suite D — js/demo-generator.js
// ============================================================================
describe('Suite D — js/demo-generator.js', () => {
  it('D1: createDemoRider("road") runs in Node with calibrated clinical angles', () => {
    const demo = createDemoRider('road');
    assert.equal(demo.width, 960);
    assert.equal(demo.height, 640);
    assert.equal(demo.bikeType, 'road_endurance');
    assert.equal(demo.facingRight, true);
    assert.ok(demo.dataUrl.startsWith('data:image/'));

    for (const key of LANDMARK_ORDER) {
      assert.ok(demo.landmarks[key].x >= 0.02 && demo.landmarks[key].x <= 0.98);
      assert.ok(demo.landmarks[key].y >= 0.02 && demo.landmarks[key].y <= 0.98);
    }

    const m = computeMetrics(demo.landmarks, demo.width, demo.height, demo.facingRight);
    assert.ok(m.kneeFlex >= 38 && m.kneeFlex <= 44, `road kneeFlex=${m.kneeFlex}`);
    assert.ok(m.torso >= 45 && m.torso <= 55, `road torso=${m.torso}`);
    assert.ok(m.shoulder >= 93 && m.shoulder <= 99, `road shoulder=${m.shoulder}`);
    assert.ok(m.elbow >= 15 && m.elbow <= 25, `road elbow=${m.elbow}`);
    assert.ok(m.hip >= 95 && m.hip <= 110, `road hip=${m.hip}`);

    const score = computeFitScore(m, demo.bikeType);
    assert.ok(score.score >= 55 && score.score <= 85, `road score=${score.score}`);

    const recs = generateRecommendations(m, demo.bikeType, 82, 'metric');
    assert.equal(recs[0].code, 'raise_saddle');
    assert.equal(recs[3].code, 'shorten_stem');

    // Fresh cloned landmarks on each call
    const demo2 = createDemoRider('road');
    demo.landmarks.hip.x = 0.99;
    assert.notEqual(demo2.landmarks.hip.x, 0.99);
  });

  it('D2: createDemoRider("mtb") produces calibrated high-saddle & locked-elbow angles', () => {
    const demo = createDemoRider('mtb');
    assert.equal(demo.bikeType, 'mtb_trail');
    const m = computeMetrics(demo.landmarks, demo.width, demo.height, demo.facingRight);
    assert.ok(m.kneeFlex >= 17 && m.kneeFlex <= 23, `mtb kneeFlex=${m.kneeFlex}`);
    assert.ok(m.torso >= 50 && m.torso <= 62, `mtb torso=${m.torso}`);
    assert.ok(m.shoulder >= 75 && m.shoulder <= 85, `mtb shoulder=${m.shoulder}`);
    assert.ok(m.elbow >= 7 && m.elbow <= 14, `mtb elbow=${m.elbow}`);
    assert.ok(m.hip >= 100 && m.hip <= 115, `mtb hip=${m.hip}`);

    const recs = generateRecommendations(m, demo.bikeType, 82, 'metric');
    assert.equal(recs[0].code, 'lower_saddle');
    assert.equal(recs[4].code, 'soften_elbows');
  });

  it('D3: createDemoRider("road_optimal") and getDefaultLandmarks score 100/100', () => {
    const demo = createDemoRider('road_optimal');
    const m = computeMetrics(demo.landmarks, demo.width, demo.height, demo.facingRight);
    const score = computeFitScore(m, 'road_endurance');
    assert.equal(score.score, 100);
    for (const k of METRIC_KEYS) {
      assert.equal(score.statuses[k], 'optimal');
    }

    const leftDefaults = getDefaultLandmarks(false);
    assert.equal(autoDetectFacing(leftDefaults), false);
    const mLeft = computeMetrics(leftDefaults, 960, 640, false);
    assert.deepEqual(mLeft, m);
  });

  it('D4: createSampleBeforeAfterPair produces a coherent Before/After comparison', () => {
    const { bike, beforeSession, afterSession } = createSampleBeforeAfterPair();
    assert.equal(beforeSession.bikeId, bike.id);
    assert.equal(afterSession.bikeId, bike.id);
    assert.equal(beforeSession.tag, 'before');
    assert.equal(afterSession.tag, 'after');
    assert.ok(beforeSession.compareImageDataUrl.startsWith('data:image/'));
    assert.ok(afterSession.compareImageDataUrl.startsWith('data:image/'));

    const cmp = computeComparison(beforeSession, afterSession, bike.bikeType);
    assert.ok(cmp.scoreDelta >= 15, `Expected scoreDelta >= 15, got ${cmp.scoreDelta}`);
    assert.equal(cmp.afterScore, 100);
    assert.ok(cmp.painRisks.resolved.length >= 1);
    assert.equal(cmp.painRisks.newlyFlagged.length, 0);
    assert.equal(cmp.measurementsMm.saddleHeight.delta, 20);
    assert.equal(cmp.measurementsMm.stemLength.delta, -20);
  });
});

// ============================================================================
// Suite E — css/styles.css
// ============================================================================
describe('Suite E — css/styles.css', () => {
  const css = fs.readFileSync(CSS_PATH, 'utf8');

  it('E1: zero external network dependencies', () => {
    assert.ok(css.length > 1000);
    assert.ok(!/https?:\/\//i.test(css), 'Found external http(s) URL in styles.css');
    assert.ok(!/@import\s+/i.test(css), 'Found @import in styles.css');
    assert.ok(!/gstatic/i.test(css), 'Found gstatic reference in styles.css');
    assert.ok(!/fonts\.google/i.test(css), 'Found Google Fonts reference in styles.css');
  });

  it('E2: includes theme tokens, safe-area insets, touch targets, and a11y rules', () => {
    const requiredTokens = [
      ':root',
      'prefers-color-scheme: dark',
      '--color-bg',
      '--color-accent',
      '--color-success',
      '--color-warning',
      '--color-error',
      'env(safe-area-inset-top',
      'env(safe-area-inset-bottom',
      'touch-action: none',
      ':focus-visible',
      'prefers-reduced-motion'
    ];

    for (const token of requiredTokens) {
      assert.ok(css.includes(token), `Missing required CSS token/rule: ${token}`);
    }
  });

  it('E3: styles AI status dot and has balanced braces', () => {
    assert.ok(css.includes('.vf-ai-banner') || css.includes('.vf-conf-dot'), 'Missing AI status banner styling');
    const openCount = (css.match(/\{/g) || []).length;
    const closeCount = (css.match(/\}/g) || []).length;
    assert.equal(openCount, closeCount, `Unbalanced CSS braces: ${openCount} open vs ${closeCount} close`);
  });
});
