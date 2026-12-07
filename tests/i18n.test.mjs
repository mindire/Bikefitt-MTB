/**
 * VeloFit v5.3 (v28) — 5-Language i18n & Imperial Leakage Test Suite
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  SUPPORTED_LANGS,
  UI_STRINGS,
  BIKE_LOCALES,
  LANDMARK_LOCALES,
  ANGLE_LOCALES,
  CONFIDENCE_LOCALES,
  SCORE_HEADLINES,
  PAIN_LOCALES
} from '../js/i18n-locales.js';

import {
  SUPPORTED_LANGS as I18N_LANGS,
  detectInitialLang,
  getLang,
  setLang,
  t,
  tBikeProfile,
  tLandmark,
  tAngleLabel,
  tAngleShort,
  tPainBadgeLabel,
  tPain,
  tProtocol,
  tScoreHeadline,
  localizeConfidence,
  localizeDynamicAlert,
  localizeRecommendation,
  localizeMtbAttackReport,
  localizeRearFinding
} from '../js/i18n.js';

import { BIKE_PROFILES, LANDMARK_ORDER, PAIN_DATABASE } from '../js/kb.js';
import {
  METRIC_KEYS,
  computeFitConfidence,
  generateRecommendations,
  analyzeMtbAttackPosition
} from '../js/biomechanics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const INDEX_PATH = path.resolve(__dirname, '../index.html');

const METRIC_LEAK_RE = /\b\d+(?:[.,–-]\d+)?\s*(?:mm|cm)\b/i;

function assertCleanText(val, context) {
  assert.equal(typeof val, 'string', `${context}: expected string, got ${typeof val}`);
  assert.ok(val.trim().length > 0, `${context}: empty string`);
  assert.ok(!/\bundefined\b/i.test(val), `${context}: contains "undefined" -> ${val}`);
  assert.ok(!/\bNaN\b/.test(val), `${context}: contains "NaN" -> ${val}`);
}

function assertNoImperialLeak(val, context) {
  assertCleanText(val, context);
  assert.ok(
    !METRIC_LEAK_RE.test(val),
    `${context}: leaked metric unit in Imperial mode -> "${val}"`
  );
}

describe('Suite I18N-1 — Locale Key Parity & HTML Coverage', () => {
  it('supports exact 5 languages (en, nl, de, fr, es)', () => {
    assert.deepEqual(SUPPORTED_LANGS, ['en', 'nl', 'de', 'fr', 'es']);
    assert.deepEqual(I18N_LANGS, ['en', 'nl', 'de', 'fr', 'es']);
  });

  it('maintains 100% key parity across all 5 languages in locale tables', () => {
    const uiBaseKeys = Object.keys(UI_STRINGS.en).sort();
    assert.ok(uiBaseKeys.length >= 400, `Expected >=400 UI keys, got ${uiBaseKeys.length}`);

    const bikeKeys = Object.keys(BIKE_PROFILES).sort();
    const landmarkKeys = Object.keys(LANDMARK_LOCALES.en).sort();
    for (const k of LANDMARK_ORDER) {
      assert.ok(landmarkKeys.includes(k), `LANDMARK_ORDER key "${k}" missing from LANDMARK_LOCALES.en`);
    }
    const angleMetricKeys = METRIC_KEYS.slice().sort();
    const confKeys = Object.keys(CONFIDENCE_LOCALES.en).sort();
    const headlineKeys = Object.keys(SCORE_HEADLINES.en).sort();

    for (const lang of SUPPORTED_LANGS) {
      assert.deepEqual(Object.keys(UI_STRINGS[lang]).sort(), uiBaseKeys, `UI_STRINGS mismatch for ${lang}`);
      assert.deepEqual(Object.keys(BIKE_LOCALES[lang]).sort(), bikeKeys, `BIKE_LOCALES mismatch for ${lang}`);
      assert.deepEqual(Object.keys(LANDMARK_LOCALES[lang]).sort(), landmarkKeys, `LANDMARK_LOCALES mismatch for ${lang}`);

      assert.deepEqual(Object.keys(ANGLE_LOCALES[lang].static).sort(), angleMetricKeys, `ANGLE_LOCALES.static mismatch for ${lang}`);
      assert.deepEqual(Object.keys(ANGLE_LOCALES[lang].dynamic).sort(), angleMetricKeys, `ANGLE_LOCALES.dynamic mismatch for ${lang}`);
      assert.deepEqual(Object.keys(ANGLE_LOCALES[lang].short).sort(), angleMetricKeys, `ANGLE_LOCALES.short mismatch for ${lang}`);

      assert.deepEqual(Object.keys(CONFIDENCE_LOCALES[lang]).sort(), confKeys, `CONFIDENCE_LOCALES mismatch for ${lang}`);
      assert.deepEqual(Object.keys(SCORE_HEADLINES[lang]).sort(), headlineKeys, `SCORE_HEADLINES mismatch for ${lang}`);
    }

    const painIds = PAIN_DATABASE.map((p) => p.id).sort();
    assert.equal(painIds.length, 9);
    for (const lang of ['nl', 'de', 'fr', 'es']) {
      assert.deepEqual(Object.keys(PAIN_LOCALES[lang]).sort(), painIds, `PAIN_LOCALES mismatch for ${lang}`);
    }
  });

  it('every data-i18n* key in index.html exists in UI_STRINGS across all 5 languages', () => {
    const html = fs.readFileSync(INDEX_PATH, 'utf8');
    const attrRe = /\bdata-i18n(?:-(?:html|placeholder|title|aria))?="([^"]+)"/g;
    const foundKeys = new Set();
    let match;
    while ((match = attrRe.exec(html)) !== null) {
      foundKeys.add(match[1]);
    }
    assert.ok(foundKeys.size >= 150, `Expected >=150 HTML i18n keys, found ${foundKeys.size}`);

    for (const key of foundKeys) {
      for (const lang of SUPPORTED_LANGS) {
        assert.ok(
          Object.prototype.hasOwnProperty.call(UI_STRINGS[lang], key),
          `HTML key "${key}" missing from UI_STRINGS.${lang}`
        );
        assertCleanText(t(key, {}, lang), `${lang}.t(${key})`);
      }
    }
  });
});

describe('Suite I18N-2 — detectInitialLang & Language Switching', () => {
  it('detectInitialLang prioritizes stored > navigatorLang prefix > en fallback', () => {
    assert.equal(detectInitialLang({ stored: 'nl', navigatorLang: 'de-DE' }), 'nl');
    assert.equal(detectInitialLang({ stored: 'ES', navigatorLang: 'fr-FR' }), 'es');
    assert.equal(detectInitialLang({ stored: null, navigatorLang: 'nl-BE' }), 'nl');
    assert.equal(detectInitialLang({ stored: '', navigatorLang: 'de-AT' }), 'de');
    assert.equal(detectInitialLang({ stored: undefined, navigatorLang: 'fr-CA' }), 'fr');
    assert.equal(detectInitialLang({ stored: undefined, navigatorLang: 'es-MX' }), 'es');
    assert.equal(detectInitialLang({ stored: 'invalid', navigatorLang: 'de-DE' }), 'de');
    assert.equal(detectInitialLang({ stored: 'xx', navigatorLang: 'ja-JP' }), 'en');
    assert.equal(detectInitialLang({ stored: null, navigatorLang: '' }), 'en');
  });

  it('setLang switches active language cleanly and falls back on unsupported values', () => {
    setLang('de', { persist: false });
    assert.equal(getLang(), 'de');
    setLang('unknown', { persist: false });
    assert.equal(getLang(), 'en');
  });
});

describe('Suite I18N-3 — Full Localizer Coverage & Zero Imperial Metric Leaks Across All 5 Languages', () => {
  const REC_CASES = [
    ['raise_saddle', { adjMm: 12, stageMm: 5, kneeFlex: 46, min: 32, max: 40, ideal: 36, isDynamic: true, hasDropper: true }],
    ['lower_saddle', { adjMm: 10, stageMm: 5, kneeFlex: 26, min: 32, max: 40, ideal: 36, isDynamic: true, hasDropper: true }],
    ['masked_high_saddle', { adjMm: 4, kneeFlex: 35, footPitchDownDeg: 26, min: 32, max: 40 }],
    ['lower_saddle_hip_bounce', { adjMm: 6, stageMm: 5, hipBounceMm: 20, kneeFlex: 36 }],
    ['saddle_height_optimal', { kneeFlex: 36, min: 32, max: 40, isDynamic: true }],
    ['open_hip_angle', { adjMm: 8, shiftMm: 5, coupledMm: 2, hip: 88, min: 95, max: 112 }],
    ['close_hip_angle', { adjMm: 8, shiftMm: 5, coupledMm: 2, hip: 118, min: 95, max: 112 }],
    ['tdc_hip_impingement', { tdcHip: 44, minTdcHip: 48 }],
    ['kops_outlier_info', { kopsOffsetMm: 40, dir: 'back', coupledMm: 2 }],
    ['hip_openness_optimal', { hip: 102, min: 95, max: 112, kopsOffsetMm: 12 }],
    ['raise_bars', { adjMm: 15, torso: 34, min: 40, max: 50 }],
    ['lower_bars', { adjMm: 10, torso: 58, min: 40, max: 50 }],
    ['bar_height_optimal', { torso: 45, min: 40, max: 50 }],
    ['shorten_stem', { adjMm: 15, shoulder: 96, min: 75, max: 90 }],
    ['lengthen_stem', { adjMm: 10, shoulder: 68, min: 75, max: 90 }],
    ['reach_optimal', { shoulder: 82, min: 75, max: 90 }],
    ['soften_elbows', { elbow: 8, min: 15, max: 25 }],
    ['reduce_elbow_bend', { elbow: 34, min: 15, max: 25 }],
    ['elbow_optimal', { elbow: 20, min: 15, max: 25 }],
    ['cleat_rearward_ankling', { ankleRangeDeg: 25 }],
    ['raise_cadence', { cadenceRpm: 62 }],
    ['contact_points_mtb', { barMin: 740, barMax: 800 }],
    ['contact_points_road', {}]
  ];

  const DYN_ALERT_CASES = [
    { code: 'DYN_HIGH_SD', params: { sd: '3.2' } },
    { code: 'DYN_KNEE_TOO_STRAIGHT', params: { kneeFlex: 26, min: 32, max: 40, strokeCount: 6 } },
    { code: 'DYN_KNEE_TOO_BENT', params: { kneeFlex: 46, min: 32, max: 40, strokeCount: 6 } },
    { code: 'DYN_MASKED_HIGH_SADDLE', params: { footPitch: 25, kneeFlex: 36 } },
    { code: 'DYN_HEEL_DROP', params: { footPitch: -4 } },
    { code: 'DYN_EXCESS_ANKLING', params: { ankleRange: 25 } },
    { code: 'DYN_HIP_IMPINGEMENT', params: { tdcHip: 44, minTdcHip: 48 } },
    { code: 'DYN_HIP_BOUNCE', params: { hipBounceMm: 22, red: true } },
    { code: 'DYN_KOPS_OUTLIER', params: { kopsOffsetMm: 42 } },
    { code: 'DYN_LOW_CADENCE', params: { cadenceRpm: 64 } }
  ];

  const REAR_FINDING_CASES = [
    { code: 'REAR_ROCK_HIGH', params: { deg: '8.4' } },
    { code: 'REAR_ROCK_AMBER', params: { deg: '5.5' } },
    { code: 'REAR_ROCK_OK', params: { deg: '2.1' } },
    { code: 'REAR_VALGUS', params: { mm: 24 } },
    { code: 'REAR_VARUS', params: { mm: -26 } },
    { code: 'REAR_SYMMETRIC', params: { mm: 6 } }
  ];

  for (const lang of SUPPORTED_LANGS) {
    it(`localizes metadata helpers cleanly for ${lang}`, () => {
      setLang(lang, { persist: false });
      for (const id of Object.keys(BIKE_PROFILES)) {
        const bp = tBikeProfile(id, lang);
        assertCleanText(bp.name, `${lang}.tBikeProfile(${id}).name`);
        assertCleanText(bp.summary, `${lang}.tBikeProfile(${id}).summary`);
        assertCleanText(bp.cat, `${lang}.tBikeProfile(${id}).cat`);
      }
      for (const key of LANDMARK_ORDER) {
        const lm = tLandmark(key, lang);
        assertCleanText(lm.label, `${lang}.tLandmark(${key}).label`);
        assertCleanText(lm.shortLabel, `${lang}.tLandmark(${key}).shortLabel`);
        assertCleanText(lm.guideTip, `${lang}.tLandmark(${key}).guideTip`);
      }
      for (const k of METRIC_KEYS) {
        assertCleanText(tAngleLabel(k, false, lang), `${lang}.tAngleLabel(${k}, static)`);
        assertCleanText(tAngleLabel(k, true, lang), `${lang}.tAngleLabel(${k}, dynamic)`);
        assertCleanText(tAngleShort(k, lang), `${lang}.tAngleShort(${k})`);
      }
      for (const p of PAIN_DATABASE) {
        assertCleanText(tPainBadgeLabel(p.id, lang), `${lang}.tPainBadgeLabel(${p.id})`);
      }
      for (const tier of ['dialed', 'good', 'needs_work']) {
        assertCleanText(tScoreHeadline(tier, lang), `${lang}.tScoreHeadline(${tier})`);
      }
    });

    it(`localizes all 9 pain zones without Imperial metric leaks for ${lang}`, () => {
      setLang(lang, { persist: false });
      for (const p of PAIN_DATABASE) {
        const tp = tPain(p.id, 'imperial', lang);
        assert.ok(tp, `Missing tPain for ${p.id}`);
        assertNoImperialLeak(tp.title, `${lang}.pain.${p.id}.title`);
        assertNoImperialLeak(tp.symptoms, `${lang}.pain.${p.id}.symptoms`);
        assertNoImperialLeak(tp.roadVsMtb, `${lang}.pain.${p.id}.roadVsMtb`);
        if (lang !== 'en' || tp.angle) {
          assertNoImperialLeak(tp.angle, `${lang}.pain.${p.id}.angle`);
        }
        assert.ok(tp.checkBeforeFit.length > 0);
        tp.checkBeforeFit.forEach((line, i) => assertNoImperialLeak(line, `${lang}.pain.${p.id}.check[${i}]`));
        assert.ok(tp.causes.length > 0);
        tp.causes.forEach((line, i) => assertNoImperialLeak(line, `${lang}.pain.${p.id}.cause[${i}]`));
        assert.ok(tp.adjustments.length > 0);
        tp.adjustments.forEach((line, i) => assertNoImperialLeak(line, `${lang}.pain.${p.id}.adj[${i}]`));
      }
    });

    it(`localizes protocol & fit confidence without Imperial metric leaks for ${lang}`, () => {
      const proto = tProtocol('imperial', lang);
      assertNoImperialLeak(proto.distance, `${lang}.protocol.distance`);
      assertNoImperialLeak(proto.height, `${lang}.protocol.height`);
      assert.ok(proto.rules.length >= 3);
      for (const rule of proto.rules) {
        assertNoImperialLeak(rule.title, `${lang}.protocol.step${rule.step}.title`);
        assertNoImperialLeak(rule.detail, `${lang}.protocol.step${rule.step}.detail`);
      }

      const confLow = localizeConfidence(computeFitConfidence({ isDynamic: false }), 'imperial', lang);
      assertNoImperialLeak(confLow.level, `${lang}.confLow.level`);
      assertNoImperialLeak(confLow.lowWarning, `${lang}.confLow.lowWarning`);
      confLow.factors.forEach((f) => assertNoImperialLeak(f.label, `${lang}.confLow.factor.${f.key}`));

      const confNoisy = localizeConfidence(
        computeFitConfidence({
          isDynamic: true,
          strokeCount: 5,
          peakExtSdDeg: 3.5,
          calibration: { hasAutoLevel: true, tiltDeg: 1.4, mmPerPx: 1.5 },
          usedTapeSnap: true
        }),
        'imperial',
        lang
      );
      assertNoImperialLeak(confNoisy.lowWarning, `${lang}.confNoisy.lowWarning`);
      confNoisy.factors.forEach((f) => assertNoImperialLeak(f.label, `${lang}.confNoisy.factor.${f.key}`));
    });

    it(`localizes all 23 recommendation codes without Imperial metric leaks for ${lang}`, () => {
      assert.equal(REC_CASES.length, 23);
      for (const [code, params] of REC_CASES) {
        const res = localizeRecommendation(
          {
            code,
            area: '__FALLBACK_A__',
            headline: '__FALLBACK_H__',
            detail: '__FALLBACK_D__',
            metricSummary: '__FALLBACK_M__',
            params,
            preventsIds: ['knee_front']
          },
          'imperial',
          lang
        );
        if (lang !== 'en') {
          assert.notEqual(res.area, '__FALLBACK_A__', `${lang}.rec.${code} area fell back`);
          assert.notEqual(res.headline, '__FALLBACK_H__', `${lang}.rec.${code} headline fell back`);
          assert.notEqual(res.detail, '__FALLBACK_D__', `${lang}.rec.${code} detail fell back`);
          assert.notEqual(res.metricSummary, '__FALLBACK_M__', `${lang}.rec.${code} metricSummary fell back`);
        }
        assertNoImperialLeak(res.area, `${lang}.rec.${code}.area`);
        assertNoImperialLeak(res.headline, `${lang}.rec.${code}.headline`);
        assertNoImperialLeak(res.detail, `${lang}.rec.${code}.detail`);
        assertNoImperialLeak(res.metricSummary, `${lang}.rec.${code}.metricSummary`);
      }

      // Also verify real generateRecommendations(..., 'imperial') output
      const realRecs = generateRecommendations(
        { kneeFlex: 47, torso: 33, shoulder: 97, elbow: 9, hip: 86 },
        'road_endurance',
        82,
        'imperial',
        { strokeCount: 5, frameCount: 150, hipBounceMm: 22, ankleRangeDeg: 24, footPitchDownDeg: 12, cadenceRpm: 65 }
      );
      for (const raw of realRecs) {
        const loc = localizeRecommendation(raw, 'imperial', lang);
        assertNoImperialLeak(loc.headline, `${lang}.realRec.${raw.code}.headline`);
        assertNoImperialLeak(loc.detail, `${lang}.realRec.${raw.code}.detail`);
      }
    });

    it(`localizes all 10 dynamic alert codes & all 6 rear-view finding codes cleanly for ${lang}`, () => {
      assert.equal(DYN_ALERT_CASES.length, 10);
      for (const alert of DYN_ALERT_CASES) {
        const loc = localizeDynamicAlert(
          { ...alert, title: '__FALLBACK_T__', detail: '__FALLBACK_D__' },
          'imperial',
          lang
        );
        if (lang !== 'en') {
          assert.notEqual(loc.title, '__FALLBACK_T__', `${lang}.dyn.${alert.code} title fell back`);
          assert.notEqual(loc.detail, '__FALLBACK_D__', `${lang}.dyn.${alert.code} detail fell back`);
        }
        assertNoImperialLeak(loc.title, `${lang}.dyn.${alert.code}.title`);
        assertNoImperialLeak(loc.detail, `${lang}.dyn.${alert.code}.detail`);
      }

      assert.equal(REAR_FINDING_CASES.length, 6);
      for (const finding of REAR_FINDING_CASES) {
        const loc = localizeRearFinding(finding, 'imperial', lang);
        assertNoImperialLeak(loc.title, `${lang}.rear.${finding.code}.title`);
        assertNoImperialLeak(loc.detail, `${lang}.rear.${finding.code}.detail`);
      }
    });

    it(`localizes MTB Attack Position report cleanly without Imperial leaks for ${lang}`, () => {
      const rawAttack = analyzeMtbAttackPosition(
        {
          hip: { x: 0.4, y: 0.4 },
          knee: { x: 0.5, y: 0.6 },
          ankle: { x: 0.45, y: 0.85 },
          shoulder: { x: 0.6, y: 0.3 },
          elbow: { x: 0.7, y: 0.4 },
          wrist: { x: 0.8, y: 0.5 },
          foot: { x: 0.55, y: 0.87 }
        },
        'mtb_trail',
        960,
        640,
        true,
        null,
        'imperial',
        { barWidthMm: 780 }
      );
      const loc = localizeMtbAttackReport(rawAttack, 'imperial', lang);
      assertNoImperialLeak(loc.headline, `${lang}.atk.headline`);
      assertNoImperialLeak(loc.flatGroundNote, `${lang}.atk.flatGroundNote`);
      assert.equal(loc.checks.length, rawAttack.checks.length);
      loc.checks.forEach((c, idx) => {
        assertNoImperialLeak(c.label, `${lang}.atk.${c.id}.label`);
        assertNoImperialLeak(c.valueText, `${lang}.atk.${c.id}.valueText`);
        assertNoImperialLeak(c.targetText, `${lang}.atk.${c.id}.targetText`);
        assertNoImperialLeak(c.detail, `${lang}.atk.${c.id}.detail`);
        if (lang !== 'en') {
          assert.notEqual(c.detail, rawAttack.checks[idx].detail, `${lang}.atk.${c.id}.detail stayed English`);
          if (c.id === 'wrist_levers') {
            assert.notEqual(c.valueText, rawAttack.checks[idx].valueText, `${lang}.atk.wrist_levers.valueText stayed English`);
          }
        }
      });
    });
  }
});
