/**
 * VeloFit v2.0 — Main Application Controller
 *
 * Orchestrates:
 * - Tab 1: Photo Fit Wizard (Bike/Photo -> Pin Joints w/ On-Device AI -> Fit Plan & Pain Risks)
 * - Tab 2: Bikes & History (Multi-bike Garage, Timeline, Before/After Compare, JSON Backup)
 * - Tab 3: Pain & Ache Finder (9 Clinical Zones, reactive Metric/Imperial)
 * - Tab 4: Synced Baseline Calculator (LeMond, 109%, Cranks, Bars, Stem, Frame)
 */

import {
  BIKE_PROFILES,
  HANDS_OFF_BALANCE_PROMPT,
  LANDMARK_META,
  LANDMARK_ORDER,
  PAIN_BY_ID,
  PAIN_DATABASE,
  REAR_VIEW_CAVEAT,
  REAR_VIEW_MARKERS,
  STATIC_VS_DYNAMIC_NOTE,
  getDisciplineTargets,
  getPhotoProtocol
} from './kb.js?v=25';
import {
  cmToInputValue,
  formatCm,
  formatCrankMm,
  formatDeltaMm,
  formatMm,
  formatMmRange,
  inputValueToCm
} from './units.js';
import {
  METRIC_KEYS,
  analyzeMtbAttackPosition,
  computeBaselineCalculator,
  computeBikeCalibration,
  computeDynamicSummary,
  computeFitConfidence,
  computeFitScore,
  computeMetrics,
  computePedalClockProfile,
  computeRecommendedSliders,
  evaluateStatus,
  extractPainRisks,
  generateRecommendations,
  mergeBikeCalibration,
  mirrorLandmarks,
  simulateDynamicClipFit,
  simulateFitAdjustment
} from './biomechanics.js?v=32';
import { createDemoRider, getDefaultLandmarks } from './demo-generator.js';
import { POSE_STATES, createPoseService } from './pose-service.js?v=30';
import { compressPhotoForStorage, storage } from './storage.js?v=25';
import { createCanvasEditor, loadNormalizedImage } from './canvas-editor.js?v=32';
import { createCameraController } from './camera.js?v=32';
import { createHistoryController } from './history-ui.js?v=32';
import {
  MAX_VIDEO_SECONDS,
  analyzeCapturedFrames,
  analyzeRearViewFile,
  analyzeRearViewFrames,
  analyzeVideoFile,
  createDynamicDemoClip,
  drawAngleGraph,
  drawDynamicFrame,
  drawPedalClockChart,
  drawSanityWaveform,
  refineYellowTapeMarkers
} from './video-analyzer.js?v=32';
import {
  mountTapeVideoGuide,
  renderInteractivePainMap,
  renderPainZoneSvg,
  renderPaintersTapeSvg,
  renderPinGuideSvg
} from './diagrams.js?v=32';
import {
  applyDomTranslations,
  detectInitialLang,
  getLang,
  localizeConfidence,
  localizeDynamicAlert,
  localizeMtbAttackReport,
  localizeRearFinding,
  localizeRecommendation,
  setLang,
  t,
  tAngleLabel,
  tAngleShort,
  tBikeProfile,
  tLandmark,
  tPain,
  tPainBadgeLabel,
  tProtocol,
  tScoreHeadline
} from './i18n.js?v=32';

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function cloneLandmarks(src) {
  const out = {};
  for (const k of LANDMARK_ORDER) {
    if (src && src[k]) out[k] = { ...src[k] };
  }
  return out;
}

// =========================================================================
// APPLICATION STATE
// =========================================================================
let dynamicFrameLoadGen = 0;

const state = {
  units: 'metric',
  activeTab: 'fit',
  step: 1,
  bikeType: 'road_endurance',
  activeBikeId: null,
  inseamCm: 82,
  heightCm: 176,
  shoulderCm: 42,
  crankLengthMm: 172.5,
  pedalType: 'road_clipless',
  mtbPosture: 'seated', // 'seated' | 'attack'
  facingRight: true,
  selectedPainId: 'knee_front',
  selectedPin: 'knee',
  photoImage: null,
  photoWidth: 960,
  photoHeight: 640,
  isDemoPhoto: false,
  landmarks: getDefaultLandmarks(true),
  aiSnapshotLandmarks: null,
  aiState: 'IDLE',
  aiMeta: null,
  aiHints: [],
  userOverridden: false,
  usedTapeSnap: false,
  calibration: null,
  lastSavedBikeId: null,
  dynamicClip: null,
  dynamicFrameIdx: 0,
  dynamicPlaying: false,
  dynamicSpeed: 0.5,
  dynamicTimerId: null,
  showTrails: true,
  simDelta: { saddleHeightMm: 0, saddleForeAftMm: 0, reachMm: 0, stackMm: 0 }
};

const LOCAL_FULL_MODEL = new URL('../vendor/mediapipe/models/pose_landmarker_full.task', import.meta.url).href;
const HEAVY_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task';
const LOCAL_BUNDLE = new URL('../vendor/mediapipe/vision_bundle.mjs', import.meta.url).href;
const LOCAL_WASM = new URL('../vendor/mediapipe/wasm', import.meta.url).href;

const AI_PREFS_KEY = 'velofit_ai_prefs_v1';

function loadAiPrefs() {
  try {
    const raw = localStorage.getItem(AI_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        heavy: parsed?.heavy !== false,
        tapeSnap: Boolean(parsed?.tapeSnap)
      };
    }
  } catch (_) {}
  return { heavy: true, tapeSnap: false };
}

function saveAiPrefs(patch) {
  try {
    const next = { ...loadAiPrefs(), ...patch };
    localStorage.setItem(AI_PREFS_KEY, JSON.stringify(next));
    return next;
  } catch (_) {
    return { heavy: true, tapeSnap: false, ...patch };
  }
}

const initialAiPrefs = loadAiPrefs();
let poseService = null;
let tapeGuideCleanup = null;

function setHighAccuracyMode(enabled) {
  try { poseService?.dispose?.(); } catch (_) {}
  poseService = createPoseService({
    modelUrls: enabled ? [HEAVY_MODEL_URL, LOCAL_FULL_MODEL] : [LOCAL_FULL_MODEL],
    visionBundleUrls: [LOCAL_BUNDLE],
    wasmBaseUrls: [LOCAL_WASM],
    expectedModelBytes: enabled ? null : undefined
  });
}

const FIXED_ANCHOR_KEYS = new Set(['hip', 'shoulder', 'elbow', 'wrist']);
let activeAnalysisController = null;
let dynamicUndoPropagationStack = [];

setHighAccuracyMode(initialAiPrefs.heavy);
let canvasEditor = null;
let cameraCtrl = null;
let historyCtrl = null;

function beginVideoAnalysisUi() {
  if (activeAnalysisController) {
    try { activeAnalysisController.abort(); } catch (_) {}
  }
  const controller = new AbortController();
  activeAnalysisController = controller;

  const progWrap = document.getElementById('video-progress-wrap');
  const progBar = document.getElementById('video-progress-bar');
  const progPct = document.getElementById('video-progress-pct');
  const progTxt = document.getElementById('video-progress-text');
  const progEta = document.getElementById('video-progress-eta');
  const progEng = document.getElementById('video-progress-engine');

  if (progWrap) progWrap.classList.remove('vf-hidden');
  if (progBar) progBar.style.width = '0%';
  if (progPct) progPct.textContent = '0%';
  if (progTxt) progTxt.textContent = t('analyzingDefaultText');
  if (progEta) progEta.textContent = t('etaWarmupTxt');

  const updateEngineBadge = () => {
    if (!progEng) return;
    const info = poseService?.getModelInfo?.();
    if (info?.delegate) {
      const modelShort = info.isHeavy ? 'AI Pro' : 'AI Fast';
      progEng.textContent = t('qEnginePill', { model: modelShort, delegate: info.delegate });
      progEng.classList.remove('vf-hidden');
    } else {
      progEng.classList.add('vf-hidden');
    }
  };
  updateEngineBadge();

  let trackStartMs = 0;
  let trackStartCur = 0;

  return {
    signal: controller.signal,
    updateProgress(ratio, cur, total, labelText, { isTrackingPhase = true } = {}) {
      if (activeAnalysisController !== controller) return;
      const pct = Math.max(0, Math.min(100, Math.round(ratio * 100)));
      if (progBar) progBar.style.width = `${pct}%`;
      if (progPct) progPct.textContent = `${pct}%`;
      if (progTxt && labelText) progTxt.textContent = labelText;
      updateEngineBadge();
      if (progEta) {
        if (isTrackingPhase && cur >= 2 && total > cur) {
          const now = performance.now();
          if (!trackStartMs) {
            trackStartMs = now;
            trackStartCur = cur;
          } else if (cur > trackStartCur) {
            const elapsedSec = (now - trackStartMs) / 1000;
            const rate = (cur - trackStartCur) / Math.max(0.05, elapsedSec);
            const secLeft = Math.max(1, Math.round((total - cur) / Math.max(0.1, rate)));
            progEta.textContent = t('etaSecPrefix', { sec: secLeft });
          }
        } else {
          progEta.textContent = t('etaWarmupTxt');
        }
      }
    },
    finish() {
      if (activeAnalysisController === controller) {
        activeAnalysisController = null;
        if (progWrap) progWrap.classList.add('vf-hidden');
      }
    }
  };
}

// =========================================================================
// TOAST NOTIFICATIONS
// =========================================================================
function showToast(message, variant = 'info', durationMs = 2400) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  region.replaceChildren();
  const el = document.createElement('div');
  el.className = `vf-toast vf-toast--${variant}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    if (el.isConnected) el.remove();
  }, durationMs);
}

// =========================================================================
// UNIT SYSTEM (METRIC <-> IMPERIAL)
// =========================================================================
function applyUnits(unit, { persist = true } = {}) {
  state.units = unit === 'imperial' ? 'imperial' : 'metric';

  const mBtn = document.getElementById('btn-metric');
  const iBtn = document.getElementById('btn-imperial');
  const isMetric = state.units === 'metric';

  mBtn.classList.toggle('active', isMetric);
  mBtn.setAttribute('aria-pressed', isMetric ? 'true' : 'false');
  iBtn.classList.toggle('active', !isMetric);
  iBtn.setAttribute('aria-pressed', !isMetric ? 'true' : 'false');

  document.querySelectorAll('.unit-cm-in').forEach((el) => {
    el.textContent = isMetric ? 'cm' : 'in';
  });
  document.querySelectorAll('.unit-mm-in').forEach((el) => {
    el.textContent = isMetric ? 'mm' : 'in';
  });

  const saddleInput = document.getElementById('save-saddle-height');
  if (saddleInput) {
    saddleInput.placeholder = isMetric ? 'e.g. 724' : 'e.g. 28.5';
  }

  syncBodyInputsFromState();
  renderPhotoProtocol();
  renderPainDetail();
  renderCalculator();
  renderVideoFindingsCard();
  renderDynamicMetricsStrip(state.dynamicClip);
  renderWhatIfSimulator();
  if (state.step === 3) renderReport();
  if (historyCtrl) historyCtrl.rerender();

  if (persist) {
    storage.savePreferences({ units: state.units });
  }
}

function applyLanguage(lang, { persist = true } = {}) {
  setLang(lang, { persist });
  const langSelect = document.getElementById('lang-select');
  if (langSelect) langSelect.value = getLang();

  applyDomTranslations(document);
  applyUnits(state.units, { persist: false });

  renderBikeProfiles();
  renderActiveBikeSelect(historyCtrl?.getBikes?.() || [], state.activeBikeId);
  updateMtbContextUi();
  renderPainChips();
  updateFacingButton();
  updateCalibrationUi();
  renderPinChips();
  renderLiveAngles();
  syncEditorData();
  renderVideoFindingsCard();
  renderDynamicMetricsStrip(state.dynamicClip);
  renderWhatIfSimulator();
  if (state.dynamicClip) renderDynamicView();

  const playBtn = document.getElementById('vid-play-btn');
  if (state.dynamicPlaying) {
    if (playBtn) playBtn.textContent = t('pauseBtn');
  } else {
    stopDynamicPlayback();
  }

  cameraCtrl?.refreshLocale?.();

  const accModal = document.getElementById('accuracy-modal');
  if (accModal && !accModal.classList.contains('vf-hidden')) {
    const tapeDiagram = document.getElementById('painters-tape-diagram');
    if (tapeDiagram) {
      tapeGuideCleanup?.();
      tapeGuideCleanup = mountTapeVideoGuide(tapeDiagram, { units: state.units, autoplay: false });
    }
  }

  const painModal = document.getElementById('pain-modal');
  if (painModal && !painModal.classList.contains('vf-hidden')) {
    const painId = state.selectedPain || state.activePainId || painModal.dataset.painId;
    if (painId && typeof openPainModal === 'function') {
      openPainModal(painId);
    }
  }

  const pinModal = document.getElementById('pin-guide-modal');
  if (pinModal && !pinModal.classList.contains('vf-hidden') && state.selectedPin) {
    const info = renderPinGuideSvg(state.selectedPin);
    const titleEl = document.getElementById('pin-guide-title');
    const svgEl = document.getElementById('pin-guide-svg');
    const txtEl = document.getElementById('pin-guide-text');
    if (titleEl) titleEl.textContent = info.title;
    if (svgEl) svgEl.innerHTML = info.svg;
    if (txtEl) txtEl.textContent = info.tip;
  }
}

function syncBodyInputsFromState() {
  const step1In = document.getElementById('step1-inseam-input');
  const calcIn = document.getElementById('calc-inseam-input');
  const calcHt = document.getElementById('calc-height-input');
  const calcSh = document.getElementById('calc-shoulder-input');
  const calcCrank = document.getElementById('calc-crank-select');
  const calcPedal = document.getElementById('calc-pedal-select');

  const inseamVal = cmToInputValue(state.inseamCm, state.units);
  const heightVal = cmToInputValue(state.heightCm, state.units);
  const shoulderVal = cmToInputValue(state.shoulderCm, state.units);

  if (step1In && document.activeElement !== step1In) step1In.value = inseamVal;
  if (calcIn && document.activeElement !== calcIn) calcIn.value = inseamVal;
  if (calcHt && document.activeElement !== calcHt) calcHt.value = heightVal;
  if (calcSh && document.activeElement !== calcSh) calcSh.value = shoulderVal;
  if (calcCrank) calcCrank.value = String(state.crankLengthMm);
  if (calcPedal) calcPedal.value = state.pedalType;

  updateInseamHint();
}

function updateInseamHint() {
  const hint = document.getElementById('step1-inseam-hint');
  if (!hint) return;
  const lemondCm = state.inseamCm * 0.883;
  hint.textContent = `${t('lemondPrefix')} ${formatCm(lemondCm, state.units)}`;
}

function handleInseamInput(rawValue, sourceId) {
  const cm = inputValueToCm(rawValue, state.units);
  if (cm === null || cm < 45 || cm > 115) return;
  state.inseamCm = cm;
  storage.savePreferences({ inseamCm: cm });

  const otherId = sourceId === 'step1-inseam-input' ? 'calc-inseam-input' : 'step1-inseam-input';
  const otherEl = document.getElementById(otherId);
  if (otherEl) otherEl.value = cmToInputValue(cm, state.units);

  updateInseamHint();
  renderCalculator();
  if (state.step === 3) renderReport();
}

function handleHeightInput(rawValue) {
  const cm = inputValueToCm(rawValue, state.units);
  if (cm === null || cm < 130 || cm > 220) return;
  state.heightCm = cm;
  renderCalculator();
}

function handleShoulderInput(rawValue) {
  const cm = inputValueToCm(rawValue, state.units);
  if (cm === null || cm < 25 || cm > 65) return;
  state.shoulderCm = cm;
  storage.savePreferences({ shoulderCm: cm });
  renderCalculator();
}

// =========================================================================
// TAB & STEP NAVIGATION
// =========================================================================
function switchTab(tab) {
  state.activeTab = tab;
  const tabs = ['fit', 'history', 'pain', 'calc'];
  for (const t of tabs) {
    const view = document.getElementById(`view-${t}`);
    const btn = document.getElementById(`tab-${t}`);
    const active = t === tab;
    if (view) view.classList.toggle('vf-hidden', !active);
    if (btn) {
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    }
  }
  if (tab === 'history' && historyCtrl) {
    historyCtrl.refresh(historyCtrl.getSelectedBikeId());
  }
  if (tab === 'pain') renderPainDetail();
  if (tab === 'calc') renderCalculator();
  if (tab === 'fit' && state.step === 2 && canvasEditor) {
    requestAnimationFrame(() => {
      canvasEditor.resize();
      canvasEditor.render();
    });
  }
}

function goToStep(stepNum) {
  if ((stepNum === 2 || stepNum === 3) && !state.photoImage) {
    loadDemo(state.bikeType.startsWith('mtb') ? 'mtb' : 'road', false);
  }
  state.step = stepNum;
  for (const s of [1, 2, 3]) {
    const el = document.getElementById(`step-${s}`);
    const btn = document.getElementById(`step-btn-${s}`);
    const active = s === stepNum;
    if (el) el.classList.toggle('vf-hidden', !active);
    if (btn) {
      btn.classList.toggle('active', active);
      btn.classList.toggle('is-complete', s < stepNum);
      if (active) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
    }
  }
  if (stepNum === 2) {
    requestAnimationFrame(() => {
      syncEditorData();
      renderPinChips();
      renderLiveAngles();
      renderWhatIfSimulator();
    });
  }
  if (stepNum === 3) {
    renderReport();
  }
}

// =========================================================================
// STEP 1: BIKE PROFILES, ACTIVE BIKE & PHOTO PROTOCOL
// =========================================================================
function renderBikeProfiles() {
  const grid = document.getElementById('bike-type-grid');
  if (!grid) return;
  grid.innerHTML = Object.values(BIKE_PROFILES)
    .map((p) => {
      const active = p.id === state.bikeType;
      const lp = tBikeProfile(p.id);
      return `
        <button
          type="button"
          data-testid="profile-${escapeHtml(p.id)}"
          data-profile-id="${escapeHtml(p.id)}"
          aria-pressed="${active ? 'true' : 'false'}"
          class="vf-profile-card ${active ? 'active' : ''}"
        >
          <div class="vf-row-between">
            <strong>${escapeHtml(lp?.name || p.name)}</strong>
            <span class="vf-badge vf-badge--muted">${escapeHtml((lp?.cat || p.category).toUpperCase())}</span>
          </div>
          <span class="vf-card-subtitle">${escapeHtml(lp?.summary || p.summary)}</span>
        </button>
      `;
    })
    .join('');
}

function getActiveBikeMeta() {
  if (!historyCtrl || !state.activeBikeId) return null;
  const bikes = historyCtrl.getBikes ? historyCtrl.getBikes() : [];
  return bikes.find((b) => b.id === state.activeBikeId) || null;
}

function updateMtbContextUi() {
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const isMtb = profile.category === 'mtb';
  const bikeMeta = getActiveBikeMeta();

  const sagBanner = document.getElementById('mtb-sag-banner');
  if (sagBanner) {
    const showSag = isMtb && (bikeMeta?.suspensionType === 'full_suspension' || state.bikeType === 'mtb_trail');
    sagBanner.classList.toggle('vf-hidden', !showSag);
  }

  const postureSwitch = document.getElementById('mtb-posture-switch');
  const attackCue = document.getElementById('mtb-attack-cue');
  if (!isMtb && state.mtbPosture === 'attack') {
    state.mtbPosture = 'seated';
  }
  if (postureSwitch) postureSwitch.classList.toggle('vf-hidden', !isMtb);
  const seatedBtn = document.getElementById('mtb-posture-seated');
  const attackBtn = document.getElementById('mtb-posture-attack');
  if (seatedBtn) {
    seatedBtn.classList.toggle('active', state.mtbPosture !== 'attack');
    seatedBtn.setAttribute('aria-selected', state.mtbPosture !== 'attack' ? 'true' : 'false');
  }
  if (attackBtn) {
    attackBtn.classList.toggle('active', state.mtbPosture === 'attack');
    attackBtn.setAttribute('aria-selected', state.mtbPosture === 'attack' ? 'true' : 'false');
  }
  if (attackCue) attackCue.classList.toggle('vf-hidden', !(isMtb && state.mtbPosture === 'attack'));

  // Sync default wheelbase for Step 2 Bike-Plane Calibration
  const wbInput = document.getElementById('cal-wheelbase-input');
  if (wbInput && !wbInput.dataset.touched) {
    wbInput.value = String(profile.defaultWheelbaseMm || 1005);
  }
  const crankSel = document.getElementById('cal-crank-select');
  if (crankSel && bikeMeta?.crankLengthMm) {
    crankSel.value = String(bikeMeta.crankLengthMm);
  }
}

function recomputeDynamicSummary() {
  const clip = state.dynamicClip;
  if (!clip?.frames?.length) return;
  const summary = computeDynamicSummary(
    clip.frames,
    state.bikeType,
    clip.width,
    clip.height,
    clip.facingRight,
    state.calibration
  );
  clip.summary = summary;
  if (clip.crankCircle) {
    clip.clockProfile = computePedalClockProfile(
      clip.frames,
      clip.crankCircle,
      clip.width,
      clip.height,
      clip.facingRight,
      state.calibration
    );
  }
  if (summary) {
    clip.pinFrames?.([summary.bdcIndex, summary.tdcIndex, summary.threeOclockIndex]).catch(() => {});
    if (state.step === 2) {
      const graphCanvas = document.getElementById('dynamic-graph-canvas');
      if (graphCanvas) {
        drawAngleGraph(graphCanvas, summary, state.dynamicFrameIdx, clip.frames.length, state.bikeType);
      }
    }
  }
  renderDynamicMetricsStrip(clip);
  renderVideoFindingsCard();
  renderWhatIfSimulator();
}

function renderTrackingQualityStrip(clip = state.dynamicClip) {
  const strip = document.getElementById('tracking-quality-strip');
  if (!strip) return;
  if (!clip) {
    strip.classList.add('vf-hidden');
    strip.innerHTML = '';
    return;
  }

  const ts = clip.trackingStats || {};
  const pills = [];

  // 1. Engine / Delegate pill
  const info = poseService?.getModelInfo?.();
  if (info?.delegate) {
    const modelShort = info.isHeavy ? 'AI Pro' : 'AI Fast';
    pills.push(`<span class="vf-q-pill">${escapeHtml(t('qEnginePill', { model: modelShort, delegate: info.delegate }))}</span>`);
  } else {
    pills.push(`<span class="vf-q-pill">${escapeHtml(t('qEnginePill', { model: 'Demo', delegate: `${clip.fps || 30}fps` }))}</span>`);
  }

  // 2. Cleat / Crank circle fit %
  if (ts.crankCircle && Number.isFinite(ts.crankCircle.inlierRatio)) {
    const fitPct = Math.round(ts.crankCircle.inlierRatio * 100);
    const cls = fitPct >= 80 ? 'vf-q-pill--ok' : fitPct >= 55 ? '' : 'vf-q-pill--warn';
    const isCleat = ts.crankCircle.source === 'cleat_tape' || ts.crankCircle.source === 'cleat_est';
    pills.push(`<span class="vf-q-pill ${cls}">${escapeHtml(t(isCleat ? 'qCleatOrbit' : 'qCrankFit', { pct: fitPct }))}</span>`);
  }

  // 3. Viterbi swaps & physics glitches repaired
  const swaps = ts.viterbiSwapsFixed || 0;
  const glitches = ts.physicsGlitchesFixed || 0;
  if (swaps > 0) {
    pills.push(`<span class="vf-q-pill vf-q-pill--accent">${escapeHtml(t('qSwapsFixed', { count: swaps }))}</span>`);
  }
  if (glitches > 0) {
    pills.push(`<span class="vf-q-pill vf-q-pill--accent">${escapeHtml(t('qGlitchesFixed', { count: glitches }))}</span>`);
  }
  if (swaps === 0 && glitches === 0) {
    pills.push(`<span class="vf-q-pill vf-q-pill--ok">${escapeHtml(t('qCleanTrack'))}</span>`);
  }

  // 4. Scale source pill
  const cal = state.calibration;
  if (cal?.mmPerPx > 0) {
    const isAuto = cal.scaleMode === 'auto_crank' || cal.mode === 'auto_crank';
    const refTxt = formatMm(cal.referenceMm || ts.autoScaleCrankMm || state.crankLengthMm || 172.5, state.units);
    const label = isAuto
      ? t('qAutoCrankScale', { mm: refTxt })
      : t('qManualScale', { mm: refTxt });
    pills.push(`<span class="vf-q-pill ${isAuto ? 'vf-q-pill--accent' : 'vf-q-pill--ok'}">${escapeHtml(label)}</span>`);
  }

  // 5. Tape Lock % (only when yellow tape tracking enabled/active)
  if (ts.tapeStats && Number.isFinite(ts.tapeStats.overallPct)) {
    const tPct = ts.tapeStats.overallPct;
    const tCls = tPct >= 75 ? 'vf-q-pill--ok' : 'vf-q-pill--warn';
    pills.push(`<span class="vf-q-pill ${tCls}">${escapeHtml(t('qTapeLock', { pct: tPct }))}</span>`);
  }

  strip.innerHTML = pills.join('');
  strip.classList.remove('vf-hidden');
}

function updateCalibrationUi() {
  const statusEl = document.getElementById('cal-status-text');
  const readoutEl = document.getElementById('cal-readout-pill');
  const clearBtn = document.getElementById('cal-clear-btn');
  const cal = state.calibration;
  if (readoutEl) {
    const scaleTxt = cal?.mmPerPx > 0 ? `${cal.mmPerPx.toFixed(2)} mm/px` : t('calEstLabel');
    const tiltTxt = cal?.hasAutoLevel ? `${cal.tiltDeg > 0 ? '+' : ''}${cal.tiltDeg.toFixed(1)}°` : '0.0°';
    readoutEl.textContent = t('calReadoutBadge', { scale: scaleTxt, tilt: tiltTxt });
    readoutEl.className = `vf-badge ${cal ? 'vf-badge--accent' : 'vf-badge--muted'} vf-mono vf-tabular`;
  }
  renderTrackingQualityStrip();
  if (!statusEl) return;
  if (cal) {
    const parts = [];
    if (cal.hasAutoLevel) {
      parts.push(t('calAutoLeveled', { deg: `${cal.tiltDeg > 0 ? '+' : ''}${cal.tiltDeg.toFixed(1)}` }));
    }
    if (cal.mmPerPx > 0) {
      const refMmTxt = formatMm(cal.referenceMm, state.units);
      const src =
        cal.scaleMode === 'auto_crank' || cal.mode === 'auto_crank'
          ? t('calSrcAutoCrank', { mm: refMmTxt })
          : cal.scaleMode === 'rim' || cal.mode === 'rim'
            ? t('calSrcRim', { mm: refMmTxt })
            : cal.scaleMode === 'crank' || cal.mode === 'crank'
              ? t('calSrcCrank', { mm: refMmTxt })
              : t('calSrcWheelbase', { mm: refMmTxt });
      parts.push(`${cal.mmPerPx.toFixed(2)} mm/px (${src})`);
    }
    statusEl.innerHTML = `<strong style="color:var(--color-accent);">${escapeHtml(t('calCalibratedPrefix'))}</strong> ${escapeHtml(parts.join(' · '))}`;
    if (clearBtn) clearBtn.classList.remove('vf-hidden');
  } else {
    statusEl.innerHTML = t('calPromptDefaultHtml');
    if (clearBtn) clearBtn.classList.add('vf-hidden');
  }
}

function selectBikeType(bikeTypeId) {
  if (!BIKE_PROFILES[bikeTypeId]) return;
  state.bikeType = bikeTypeId;
  // Auto-sync calculator pedal default when switching disciplines
  if (bikeTypeId === 'mtb_trail') state.pedalType = 'mtb_flat';
  else if (bikeTypeId === 'mtb_xc') state.pedalType = 'mtb_spd';
  else if (bikeTypeId === 'road_endurance' || bikeTypeId === 'road_race') state.pedalType = 'road_clipless';
  storage.savePreferences({ bikeType: bikeTypeId });
  renderBikeProfiles();
  updateMtbContextUi();
  syncBodyInputsFromState();
  renderCalculator();
  recomputeDynamicSummary();
  renderWhatIfSimulator();
  if (state.step === 2) {
    syncEditorData();
    renderLiveAngles();
  }
  if (state.step === 3) renderReport();
}

function renderActiveBikeSelect(bikes = [], activeBikeId = null) {
  const sel = document.getElementById('active-bike-select');
  if (!sel) return;
  const opts = [`<option value="">${escapeHtml(t('noSavedBikeOption'))}</option>`];
  for (const b of bikes) {
    opts.push(`<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`);
  }
  sel.innerHTML = opts.join('');
  sel.value = activeBikeId && bikes.some((b) => b.id === activeBikeId) ? activeBikeId : '';
  state.activeBikeId = sel.value || null;
  updateMtbContextUi();
}

function renderPhotoProtocol() {
  const grid = document.getElementById('photo-protocol-grid');
  if (!grid) return;
  const proto = tProtocol(state.units);
  grid.innerHTML = proto.rules
    .map(
      (r) => `
      <div class="vf-protocol-card">
        <strong>${r.step}. ${escapeHtml(r.title)}</strong>
        <div class="vf-card-subtitle">${escapeHtml(r.detail)}</div>
      </div>
    `
    )
    .join('');
}

// =========================================================================
// PHOTO INGESTION & ON-DEVICE AI POSE DETECTION
// =========================================================================
function setAiBanner(aiState, text, { progress = null, hints = [] } = {}) {
  state.aiState = aiState;
  state.aiHints = hints || [];

  const banner = document.getElementById('ai-status-banner');
  const dot = document.getElementById('ai-status-dot');
  const txt = document.getElementById('ai-status-text');
  const progWrap = document.getElementById('ai-progress-wrap');
  const progBar = document.getElementById('ai-progress-bar');
  const hintsList = document.getElementById('ai-hints-list');

  if (banner) banner.setAttribute('data-ai-state', aiState);
  if (txt) txt.textContent = text;

  if (dot) {
    let col = 'var(--vf-muted)';
    if (aiState === 'SNAPPED_HIGH' || aiState === 'DEMO_BYPASS') col = 'var(--vf-success)';
    else if (aiState === 'SNAPPED_CHECK' || aiState === 'LOADING_MODEL' || aiState === 'DETECTING' || aiState === 'USER_OVERRIDDEN') col = 'var(--vf-warning)';
    else if (aiState === 'NO_POSE' || aiState === 'OFFLINE_MANUAL' || aiState === 'RUNTIME_ERROR') col = 'var(--vf-error)';
    dot.style.background = col;
  }

  if (progWrap && progBar) {
    const showProg =
      (aiState === 'LOADING_MODEL' || aiState === 'DETECTING') &&
      typeof progress === 'number' &&
      Number.isFinite(progress);
    progWrap.classList.toggle('vf-hidden', !showProg);
    if (showProg) {
      progBar.style.width = `${Math.max(4, Math.min(100, Math.round(progress * 100)))}%`;
    }
  }

  if (hintsList) {
    if (hints && hints.length > 0) {
      hintsList.classList.remove('vf-hidden');
      hintsList.innerHTML = hints.map((h) => `<li>${escapeHtml(h.message || h)}</li>`).join('');
    } else {
      hintsList.classList.add('vf-hidden');
      hintsList.innerHTML = '';
    }
  }
}

async function ingestRealPhoto(source) {
  try {
    stopDynamicPlayback();
    state.dynamicClip?.dispose?.();
    state.dynamicClip = null;
    state.calibration = null;
    state.usedTapeSnap = false;
    dynamicUndoPropagationStack = [];
    resetWhatIfSimulator({ rerender: false });
    updateCalibrationUi();
    document.getElementById('dynamic-video-panel')?.classList.add('vf-hidden');
    document.getElementById('dynamic-metrics-strip')?.classList.add('vf-hidden');
    document.getElementById('video-findings-card')?.classList.add('vf-hidden');
    document.getElementById('tracking-quality-strip')?.classList.add('vf-hidden');
    document.getElementById('pin-propagate-moving-row')?.classList.add('vf-hidden');
    const propChk = document.getElementById('pin-propagate-moving-toggle');
    if (propChk) propChk.checked = false;
    const manDrawer = document.getElementById('manual-adjust-drawer');
    if (manDrawer) manDrawer.open = true;
    const calDrawer = document.getElementById('calibration-drawer');
    if (calDrawer) calDrawer.open = false;

    const normalized = await loadNormalizedImage(source, 1600);
    state.photoImage = normalized.image;
    state.photoWidth = normalized.width;
    state.photoHeight = normalized.height;
    state.isDemoPhoto = false;
    state.facingRight = true;
    state.userOverridden = false;
    state.aiSnapshotLandmarks = null;
    state.aiMeta = null;
    state.landmarks = getDefaultLandmarks(true);
    updateFacingButton();

    goToStep(2);
    if (canvasEditor) {
      canvasEditor.setData({
        image: state.photoImage,
        photoWidth: state.photoWidth,
        photoHeight: state.photoHeight,
        landmarks: state.landmarks,
        bikeType: state.bikeType,
        isDynamic: false,
        facingRight: state.facingRight,
        calibration: null,
        crankCircle: null,
        trails: null,
        ghostLandmarks: null,
        clearUndo: true
      });
    }

    runAiDetection();
  } catch (err) {
    showToast(err && err.message ? err.message : t('toastLoadImgErr'), 'error');
  }
}

async function runAiDetection({ force = false } = {}) {
  if (!state.photoImage) return;
  if (state.isDemoPhoto && !force) {
    setAiBanner('DEMO_BYPASS', t('aiDemoBypass'));
    return;
  }

  if (force) {
    state.userOverridden = false;
  }

  setAiBanner('LOADING_MODEL', t('aiLoadingModel'), {
    progress: 0.08
  });

  const result = await poseService.detect(state.photoImage, {
    isUserOverridden: () => state.userOverridden,
    onProgress: (ratio) => {
      if (state.aiState === 'LOADING_MODEL') {
        const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
        setAiBanner('LOADING_MODEL', t('aiLoadingModelPct', { pct }), { progress: ratio });
      }
    },
    onStateChange: (nextState) => {
      if (nextState === POSE_STATES.DETECTING) {
        setAiBanner('DETECTING', t('aiDetecting'), { progress: 0.85 });
      }
    }
  });

  if (!result || result.stale || result.status === 'STALE') return;

  if (result.status === POSE_STATES.USER_OVERRIDDEN) {
    setAiBanner('USER_OVERRIDDEN', t('aiUserOverridden'));
    return;
  }

  if (result.status === POSE_STATES.SNAPPED_HIGH || result.status === POSE_STATES.SNAPPED_CHECK) {
    if (canvasEditor) canvasEditor.pushUndoSnapshot();
    const enableTapeSnap = Boolean(document.getElementById('ai-tape-toggle')?.checked);
    const refined = enableTapeSnap
      ? refineYellowTapeMarkers(result.landmarks, state.photoImage)
      : result.landmarks;
    state.usedTapeSnap = Object.values(refined || {}).some((l) => l?.tapeLocked);
    state.landmarks = cloneLandmarks(refined);
    state.aiSnapshotLandmarks = cloneLandmarks(refined);
    if (typeof result.facingRight === 'boolean') {
      state.facingRight = result.facingRight;
      updateFacingButton();
    }
    state.aiMeta = {
      status: result.status,
      cameraSide: result.cameraSide || null,
      avgConfidence: result.avgConfidence || null
    };

    const pct = result.avgConfidence ? `${Math.round(result.avgConfidence * 100)}%` : '';
    const msg =
      result.status === POSE_STATES.SNAPPED_HIGH
        ? t('aiSnappedHigh', { pct })
        : t('aiSnappedCheck', { pct });

    setAiBanner(result.status, msg, { hints: result.hints || [] });
    syncEditorData();
    renderPinChips();
    renderLiveAngles();
    return;
  }

  if (result.status === POSE_STATES.NO_POSE) {
    setAiBanner('NO_POSE', t('aiNoPose'), { hints: result.hints || [] });
    return;
  }

  if (result.status === POSE_STATES.OFFLINE_MANUAL) {
    setAiBanner('OFFLINE_MANUAL', t('aiOfflineManual'));
    return;
  }

  setAiBanner('RUNTIME_ERROR', t('aiRuntimeError'));
}

async function loadDemo(kind = 'road', navigate = true) {
  stopDynamicPlayback();
  state.dynamicClip?.dispose?.();
  state.dynamicClip = null;
  state.calibration = null;
  state.usedTapeSnap = false;
  dynamicUndoPropagationStack = [];
  resetWhatIfSimulator({ rerender: false });
  updateCalibrationUi();
  document.getElementById('dynamic-video-panel')?.classList.add('vf-hidden');
  document.getElementById('dynamic-metrics-strip')?.classList.add('vf-hidden');
  document.getElementById('video-findings-card')?.classList.add('vf-hidden');
  document.getElementById('tracking-quality-strip')?.classList.add('vf-hidden');
  document.getElementById('pin-propagate-moving-row')?.classList.add('vf-hidden');
  const propChk = document.getElementById('pin-propagate-moving-toggle');
  if (propChk) propChk.checked = false;
  const manDrawer = document.getElementById('manual-adjust-drawer');
  if (manDrawer) manDrawer.open = true;
  const calDrawer = document.getElementById('calibration-drawer');
  if (calDrawer) calDrawer.open = false;

  const demo = createDemoRider(kind);
  const isMtb = kind === 'mtb';
  const irlSrc = isMtb ? './images/demo-mtb.jpg' : './images/cyclist-tape-guide.jpg';
  const irlLandmarks = isMtb
    ? {
        wrist:    { x: 0.590, y: 0.435, label: 'Wrist',    source: 'demo', confidence: 1 },
        elbow:    { x: 0.515, y: 0.340, label: 'Elbow',    source: 'demo', confidence: 1 },
        shoulder: { x: 0.460, y: 0.215, label: 'Shoulder', source: 'demo', confidence: 1 },
        hip:      { x: 0.425, y: 0.470, label: 'Hip',      source: 'demo', confidence: 1 },
        knee:     { x: 0.530, y: 0.530, label: 'Knee',     source: 'demo', confidence: 1 },
        ankle:    { x: 0.485, y: 0.725, label: 'Ankle',    source: 'demo', confidence: 1 }
      }
    : {
        wrist:    { x: 0.655, y: 0.445, label: 'Wrist',    source: 'demo', confidence: 1 },
        elbow:    { x: 0.588, y: 0.335, label: 'Elbow',    source: 'demo', confidence: 1 },
        shoulder: { x: 0.556, y: 0.165, label: 'Shoulder', source: 'demo', confidence: 1 },
        hip:      { x: 0.406, y: 0.375, label: 'Hip',      source: 'demo', confidence: 1 },
        knee:     { x: 0.488, y: 0.605, label: 'Knee',     source: 'demo', confidence: 1 },
        ankle:    { x: 0.424, y: 0.810, label: 'Ankle',    source: 'demo', confidence: 1 }
      };

  state.bikeType = demo.bikeType;
  state.facingRight = true;
  state.isDemoPhoto = true;
  state.userOverridden = false;
  state.landmarks = cloneLandmarks(irlLandmarks);
  state.aiSnapshotLandmarks = cloneLandmarks(irlLandmarks);
  state.aiMeta = { status: 'DEMO_BYPASS' };

  renderBikeProfiles();
  updateFacingButton();

  try {
    const normalized = await loadNormalizedImage(irlSrc, 1600);
    state.photoImage = normalized.image;
    state.photoWidth = normalized.width;
    state.photoHeight = normalized.height;
  } catch (_) {
    const normalized = await loadNormalizedImage(demo.dataUrl, 1600);
    state.photoImage = normalized.image;
    state.photoWidth = demo.width;
    state.photoHeight = demo.height;
    state.landmarks = cloneLandmarks(demo.landmarks);
  }

  const profLoc = tBikeProfile(demo.bikeType);
  setAiBanner('DEMO_BYPASS', t('aiDemoStudio', { label: profLoc.name || demo.label }));
  if (navigate) goToStep(2);
  else {
    syncEditorData();
    renderWhatIfSimulator();
  }
}

// =========================================================================
// STEP 2: PIN EDITOR UI, WHAT-IF IK SIMULATOR, MICRO-NUDGE & LIVE ANGLES
// =========================================================================
function updateFacingButton() {
  const btn = document.getElementById('toggle-facing-btn');
  if (btn) {
    btn.textContent = t(state.facingRight ? 'facingRightBtn' : 'facingLeftBtn');
  }
}

function hasActiveSimDelta() {
  const d = state.simDelta;
  return Boolean(
    d && (Math.abs(d.saddleHeightMm) > 0.01 || Math.abs(d.saddleForeAftMm) > 0.01 || Math.abs(d.reachMm) > 0.01 || Math.abs(d.stackMm) > 0.01)
  );
}

function computeLiveGhostLandmarks() {
  if (!hasActiveSimDelta() || !state.landmarks) return null;
  const res = simulateFitAdjustment(state.landmarks, state.simDelta, {
    photoWidth: state.photoWidth,
    photoHeight: state.photoHeight,
    facingRight: state.facingRight,
    calibration: state.calibration,
    crankCircle: state.dynamicClip?.crankCircle || null
  });
  return res?.landmarks || null;
}

function resetWhatIfSimulator({ rerender = true } = {}) {
  state.simDelta = { saddleHeightMm: 0, saddleForeAftMm: 0, reachMm: 0, stackMm: 0 };
  const ids = ['sim-saddle-h', 'sim-saddle-fa', 'sim-reach', 'sim-stack'];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.value = '0';
  }
  canvasEditor?.setGhostLandmarks(null);
  if (rerender) renderWhatIfSimulator();
}

function renderWhatIfSimulator() {
  const d = state.simDelta || { saddleHeightMm: 0, saddleForeAftMm: 0, reachMm: 0, stackMm: 0 };
  const fmtSlider = (mm) => (Math.abs(mm) < 0.01 ? formatMm(0, state.units) : formatDeltaMm(mm, state.units));
  const mapVals = [
    ['sim-saddle-h-val', d.saddleHeightMm],
    ['sim-saddle-fa-val', d.saddleForeAftMm],
    ['sim-reach-val', d.reachMm],
    ['sim-stack-val', d.stackMm]
  ];
  for (const [id, val] of mapVals) {
    const el = document.getElementById(id);
    if (el) el.textContent = fmtSlider(val);
  }

  const active = hasActiveSimDelta();
  const ghost = active ? computeLiveGhostLandmarks() : null;
  canvasEditor?.setGhostLandmarks(ghost);

  const badgeEl = document.getElementById('sim-status-badge');
  const kpiWrap = document.getElementById('sim-kpi-strip');
  if (!kpiWrap) return;

  const clip = state.dynamicClip;
  const isDynamic = Boolean(clip?.frames?.length && clip?.summary);
  const targets = getDisciplineTargets(state.bikeType, isDynamic);

  let sim = null;
  if (isDynamic) {
    sim = simulateDynamicClipFit(
      clip.frames,
      d,
      state.bikeType,
      clip.width,
      clip.height,
      clip.facingRight,
      state.calibration,
      clip.crankCircle,
      clip.summary
    );
  } else if (state.landmarks) {
    const beforeM = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight, state.calibration);
    const res = simulateFitAdjustment(state.landmarks, d, {
      photoWidth: state.photoWidth,
      photoHeight: state.photoHeight,
      facingRight: state.facingRight,
      calibration: state.calibration,
      crankCircle: null
    });
    const afterM = res.metrics;
    sim = {
      before: {
        kneeFlex: beforeM.kneeFlex,
        tdcHip: null,
        torso: beforeM.torso,
        shoulder: beforeM.shoulder,
        elbow: beforeM.elbow
      },
      after: {
        kneeFlex: afterM.kneeFlex,
        tdcHip: null,
        torso: afterM.torso,
        shoulder: afterM.shoulder,
        elbow: afterM.elbow
      },
      beforeScore: computeFitScore(beforeM, state.bikeType, { isDynamic: false }).score,
      afterScore: computeFitScore(afterM, state.bikeType, { isDynamic: false }).score,
      overExtended: Boolean(res.overExtended)
    };
  }

  if (badgeEl) {
    if (active && sim) {
      const diff = sim.afterScore - sim.beforeScore;
      const sign = diff > 0 ? '+' : '';
      badgeEl.textContent = `${sim.beforeScore} → ${sim.afterScore} (${sign}${diff})`;
      badgeEl.className = `vf-badge ${sim.afterScore >= 85 ? 'vf-badge--success' : sim.afterScore >= sim.beforeScore ? 'vf-badge--accent' : 'vf-badge--warning'} vf-mono`;
    } else {
      badgeEl.textContent = t('simDrawerBadge');
      badgeEl.className = 'vf-badge vf-badge--accent';
    }
  }

  if (!sim) {
    kpiWrap.innerHTML = '';
    return;
  }

  const tileCls = (val, tg) => {
    const st = evaluateStatus(val, tg);
    return st === 'optimal' ? 'vf-sim-kpi--ok' : st === 'borderline' ? 'vf-sim-kpi--warn' : 'vf-sim-kpi--err';
  };
  const fmtPair = (b, a, unit = '°') => {
    const br = Math.round(b);
    const ar = Math.round(a);
    return active && br !== ar ? `${br}${unit} → ${ar}${unit}` : `${ar}${unit}`;
  };

  const scoreCls = sim.afterScore >= 85 ? 'vf-sim-kpi--ok' : sim.afterScore >= 65 ? 'vf-sim-kpi--warn' : 'vf-sim-kpi--err';
  const cards = [
    {
      label: t('simScoreLabel'),
      val: active && sim.beforeScore !== sim.afterScore ? `${sim.beforeScore} → ${sim.afterScore}` : `${sim.afterScore}/100`,
      sub: active && sim.afterScore !== sim.beforeScore ? `${sim.afterScore > sim.beforeScore ? '+' : ''}${sim.afterScore - sim.beforeScore} pts` : '0–100',
      cls: scoreCls
    },
    {
      label: isDynamic ? t('metricPeakExt') : tAngleShort('kneeFlex'),
      val: fmtPair(sim.before.kneeFlex, sim.after.kneeFlex),
      sub: `${targets.kneeFlex.min}–${targets.kneeFlex.max}°`,
      cls: tileCls(sim.after.kneeFlex, targets.kneeFlex)
    },
    ...(isDynamic && Number.isFinite(sim.after.tdcHip)
      ? [{
          label: t('metricMinTdcHip'),
          val: fmtPair(sim.before.tdcHip, sim.after.tdcHip),
          sub: `≥${targets.hipClosedTdc?.min ?? 48}°`,
          cls: sim.after.tdcHip >= (targets.hipClosedTdc?.min ?? 48) ? 'vf-sim-kpi--ok' : 'vf-sim-kpi--warn'
        }]
      : []),
    {
      label: tAngleShort('torso'),
      val: fmtPair(sim.before.torso, sim.after.torso),
      sub: `${targets.torso.min}–${targets.torso.max}°`,
      cls: tileCls(sim.after.torso, targets.torso)
    },
    {
      label: tAngleShort('shoulder'),
      val: fmtPair(sim.before.shoulder, sim.after.shoulder),
      sub: `${targets.shoulder.min}–${targets.shoulder.max}°`,
      cls: tileCls(sim.after.shoulder, targets.shoulder)
    },
    {
      label: tAngleShort('elbow'),
      val: fmtPair(sim.before.elbow, sim.after.elbow),
      sub: `${targets.elbow.min}–${targets.elbow.max}°`,
      cls: tileCls(sim.after.elbow, targets.elbow)
    }
  ];

  const warnHtml = sim.overExtended && active
    ? `<div class="vf-callout vf-callout--warning" style="grid-column:1/-1;padding:0.35rem 0.55rem;font-size:0.76rem;">${escapeHtml(t('simOverExtWarn'))}</div>`
    : '';

  kpiWrap.innerHTML =
    cards
      .map(
        (c) => `
      <div class="vf-sim-kpi ${c.cls}">
        <span class="vf-card-subtitle">${escapeHtml(c.label)}</span>
        <strong class="vf-sim-kpi-val vf-mono vf-tabular">${escapeHtml(c.val)}</strong>
        <span class="vf-card-subtitle vf-mono" style="font-size:0.7rem;">${escapeHtml(c.sub)}</span>
      </div>`
      )
      .join('') + warnHtml;
}

function syncEditorData() {
  if (!canvasEditor || !state.photoImage) return;
  canvasEditor.setData({
    image: state.photoImage,
    photoWidth: state.photoWidth,
    photoHeight: state.photoHeight,
    landmarks: state.landmarks,
    bikeType: state.bikeType,
    isDynamic: Boolean(state.dynamicClip),
    facingRight: state.facingRight,
    calibration: state.calibration,
    crankCircle: state.dynamicClip?.crankCircle || null,
    trails: state.dynamicClip?.trails || null,
    showTrails: state.showTrails,
    ghostLandmarks: computeLiveGhostLandmarks()
  });
}

function renderPinChips() {
  const wrap = document.getElementById('pin-chips');
  if (!wrap) return;

  wrap.innerHTML = LANDMARK_ORDER.map((k) => {
    const meta = tLandmark(k);
    const lm = state.landmarks[k];
    const active = state.selectedPin === k;
    let confDot = '';
    if (lm && lm.source === 'ai' && typeof lm.confidence === 'number') {
      const col =
        lm.confidence >= 0.7
          ? 'var(--vf-success)'
          : lm.confidence >= 0.4
            ? 'var(--vf-warning)'
            : 'var(--vf-error)';
      const tipTxt = t('aiConfTooltip', { pct: Math.round(lm.confidence * 100) });
      confDot = `<span class="vf-conf-dot" style="background:${col}" title="${escapeHtml(tipTxt)}"></span>`;
    }
    return `
      <button
        type="button"
        data-testid="pin-select-${escapeHtml(k)}"
        data-pin-key="${escapeHtml(k)}"
        aria-pressed="${active ? 'true' : 'false'}"
        class="vf-pin-chip ${active ? 'active' : ''}"
      >
        ${confDot}
        <span>${escapeHtml(meta.shortLabel)}</span>
      </button>
    `;
  }).join('');

  renderBonyCue();
}

function renderBonyCue() {
  const cueEl = document.getElementById('bony-landmark-cue');
  if (!cueEl) return;
  const meta = tLandmark(state.selectedPin || 'knee');
  cueEl.innerHTML = `<strong>${escapeHtml(meta.label)} (${escapeHtml(meta.bonyTarget)}):</strong> ${escapeHtml(meta.cue)} <span style="color:var(--color-accent);font-weight:700;">· ${escapeHtml(t('tapForDiagram'))}</span>`;
}

function renderLiveAngles() {
  const grid = document.getElementById('live-angles-grid');
  if (!grid) return;
  const metrics = computeMetrics(
    state.landmarks,
    state.photoWidth,
    state.photoHeight,
    state.facingRight,
    state.calibration
  );
  const isDynamic = Boolean(state.dynamicClip?.summary);
  const targets = getDisciplineTargets(state.bikeType, isDynamic);

  grid.innerHTML = METRIC_KEYS.map((k) => {
    const tg = targets[k];
    const val = metrics[k];
    const st = evaluateStatus(val, tg);
    const tileCls =
      st === 'optimal'
        ? 'vf-metric-tile--ok'
        : st === 'borderline'
          ? 'vf-metric-tile--warn'
          : 'vf-metric-tile--err';
    return `
      <div class="vf-metric-tile ${tileCls}" data-testid="live-angle-${escapeHtml(k)}">
        <span class="vf-card-subtitle">${escapeHtml(tAngleShort(k))}</span>
        <strong class="vf-metric-val vf-mono vf-tabular">${Math.round(val)}°</strong>
        <span class="vf-card-subtitle vf-mono">${tg.min}–${tg.max}°</span>
      </div>
    `;
  }).join('');
}

// =========================================================================
// STEP 3: FIT REPORT, CONFIDENCE LAYER, MTB ATTACK, SAVE FIT & COPY SUMMARY
// =========================================================================
function getActiveReportContext(unitsOverride) {
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const units = unitsOverride || state.units;
  const clip = state.dynamicClip;
  const dyn = clip?.summary || null;
  const isDynamic = Boolean(dyn);
  const isMtbAttack = profile.category === 'mtb' && state.mtbPosture === 'attack' && !isDynamic;
  const bikeMeta = getActiveBikeMeta();

  const rawAttack = isMtbAttack
    ? analyzeMtbAttackPosition(
        state.landmarks,
        state.bikeType,
        state.photoWidth,
        state.photoHeight,
        state.facingRight,
        state.calibration,
        units,
        { barWidthMm: bikeMeta?.barWidthMm }
      )
    : null;
  const attackReport = rawAttack ? localizeMtbAttackReport(rawAttack, units) : null;

  const metrics = isDynamic
    ? { ...(dyn.overallMetrics || dyn.bdcMetrics) }
    : computeMetrics(
        state.landmarks,
        state.photoWidth,
        state.photoHeight,
        state.facingRight,
        state.calibration
      );

  const rawScoreObj = isMtbAttack
    ? {
        score: attackReport.score,
        colorToken: attackReport.colorToken,
        headline: attackReport.headline,
        statuses: {}
      }
    : computeFitScore(metrics, state.bikeType, {
        isDynamic,
        dynamicSummary: dyn
      });
  const scoreTier = rawScoreObj.score >= 85 ? 'dialed' : rawScoreObj.score >= 65 ? 'good' : 'needs_work';
  const scoreObj = {
    ...rawScoreObj,
    headline: isMtbAttack ? attackReport.headline : (tScoreHeadline(scoreTier) || rawScoreObj.headline)
  };

  const recs = isMtbAttack
    ? attackReport.checks.map((c, idx) => {
        const prevIds = c.id === 'elbow_flex' || c.id === 'wrist_levers' ? ['hands_wrists', 'neck_shoulder'] : [];
        return {
          stepNumber: idx + 1,
          area: c.label,
          headline: `${c.valueText} · ${c.targetText}`,
          detail: c.detail,
          status: c.status,
          preventsIds: prevIds,
          preventsLabels: prevIds.map((pid) => tPainBadgeLabel(pid))
        };
      })
    : generateRecommendations(metrics, state.bikeType, state.inseamCm, units, dyn, { bikeMeta }).map((r) =>
        localizeRecommendation(r, units)
      );

  const rawConfidence = computeFitConfidence({
    isDynamic,
    strokeCount: dyn?.strokeCount || 0,
    peakExtSdDeg: dyn?.peakExtSdDeg ?? null,
    calibration: state.calibration,
    usedTapeSnap: Boolean(state.usedTapeSnap || Object.values(state.landmarks || {}).some((l) => l?.tapeLocked)),
    userAdjusted: Boolean(state.userOverridden)
  });
  const confidence = localizeConfidence(rawConfidence, units);

  // For saving sessions from a dynamic clip, always pull representative Peak Extension frame & landmarks
  const bdcFrameIdx = isDynamic ? (dyn.scrubberBdcIndex ?? dyn.bdcIndex) : 0;
  const bdcFrame = isDynamic ? clip.frames?.[bdcFrameIdx] || clip.frames?.[0] : null;
  const representativeImage = isDynamic
    ? (clip.getFrameImageSync?.(bdcFrameIdx) || bdcFrame?.image || state.photoImage)
    : state.photoImage;
  const representativeLandmarks = bdcFrame?.landmarks || state.landmarks;

  return {
    profile,
    isDynamic,
    isMtbAttack,
    attackReport,
    dyn,
    metrics,
    scoreObj,
    recs,
    confidence,
    representativeImage,
    representativeLandmarks
  };
}

function renderReport() {
  const { profile, isDynamic, isMtbAttack, attackReport, dyn, metrics, scoreObj, recs, confidence } =
    getActiveReportContext();
  const profLoc = tBikeProfile(profile.id);

  // Score ring (r = 33 in 80x80 viewBox -> circ = 2 * PI * 33) + Confidence badge
  const ring = document.getElementById('score-ring');
  const circ = 2 * Math.PI * 33;
  if (ring) {
    ring.style.strokeDasharray = circ.toFixed(2);
    ring.style.strokeDashoffset = String(circ * (1 - scoreObj.score / 100));
    ring.style.stroke = `var(--vf-${scoreObj.colorToken})`;
  }
  const scoreValEl = document.getElementById('fit-score-value');
  if (scoreValEl) scoreValEl.textContent = String(scoreObj.score);

  const heroConfEl = document.getElementById('hero-confidence-badge');
  if (heroConfEl) {
    heroConfEl.textContent = t('confidenceBadge', { level: confidence.level, score: confidence.score });
    heroConfEl.className = `vf-badge ${confidence.badgeClass} vf-mono`;
  }

  const headlineEl = document.getElementById('fit-score-headline');
  if (headlineEl) headlineEl.textContent = scoreObj.headline;

  const bikeLabelEl = document.getElementById('report-bike-label');
  if (bikeLabelEl) {
    const revs = dyn?.strokeCount || 1;
    const revWord = t(revs === 1 ? 'revSingular' : 'revPlural');
    const modeTag = isMtbAttack
      ? t('reportModeAttack')
      : isDynamic
        ? t('reportModeVideo', { fps: dyn.fps || 30, frames: dyn.frameCount, revs, revWord })
        : t('reportModePhoto');
    const unitTag = t(state.units === 'metric' ? 'unitSystemMetric' : 'unitSystemImperial');
    bikeLabelEl.textContent = `${profLoc.name} · ${modeTag} · ${unitTag}`;
  }

  // Fit Confidence Card
  const confCard = document.getElementById('fit-confidence-card');
  if (confCard) {
    const chips = confidence.factors
      .map(
        (f) =>
          `<span class="vf-badge ${f.met ? 'vf-badge--success' : 'vf-badge--muted'}">${f.met ? '✓ ' : ''}${escapeHtml(f.label)}</span>`
      )
      .join('');
    const warnHtml = confidence.lowWarning
      ? `<div class="vf-callout vf-callout--warning"><strong>${escapeHtml(t('directionalEstimateTitle'))}</strong><span class="vf-card-subtitle">${escapeHtml(confidence.lowWarning)}</span></div>`
      : '';
    confCard.innerHTML = `
      <div class="vf-row-between vf-wrap">
        <div>
          <strong style="font-size:0.86rem;">${escapeHtml(t('confidenceHeading'))}</strong>
          <div class="vf-card-subtitle">${escapeHtml(t('confidenceSubtitle'))}</div>
        </div>
        <span class="vf-badge ${confidence.badgeClass} vf-mono">${escapeHtml(confidence.level)} (${confidence.score}/100)</span>
      </div>
      <div class="vf-row vf-wrap">${chips}</div>
      ${warnHtml}
    `;
  }

  // Angle Bars (Seated Static/Dynamic) OR MTB Standing Attack Checks
  const barsWrap = document.getElementById('angle-bars-list');
  const angleHeading = document.getElementById('angle-check-heading');
  if (angleHeading) {
    angleHeading.textContent = t(isMtbAttack ? 'angleCheckAttackHeading' : 'angleCheckHeading');
  }

  if (barsWrap) {
    if (isMtbAttack && attackReport) {
      barsWrap.innerHTML = attackReport.checks
        .map((c) => {
          const bCls =
            c.status === 'optimal' ? 'vf-badge--success' : c.status === 'borderline' ? 'vf-badge--warning' : 'vf-badge--error';
          return `
            <div class="vf-pain-adj-card">
              <div class="vf-row-between vf-wrap">
                <strong>${escapeHtml(c.label)}</strong>
                <span class="vf-badge ${bCls} vf-mono">${escapeHtml(c.valueText)} · ${escapeHtml(c.targetText)}</span>
              </div>
              <div class="vf-card-subtitle" style="margin-top:0.25rem;">${escapeHtml(c.detail)}</div>
            </div>
          `;
        })
        .join('');
    } else {
      const targets = getDisciplineTargets(state.bikeType, isDynamic);
      barsWrap.innerHTML = METRIC_KEYS.map((k) => {
        const val = metrics[k];
        const tg = targets[k] || profile.targets[k];
        const isMaskedKnee = isDynamic && k === 'kneeFlex' && dyn?.maskedHighSaddle;
        const st = isMaskedKnee ? 'borderline' : evaluateStatus(val, tg);
        const statusText = isMaskedKnee
          ? t('maskedHighSaddleBadge')
          : st === 'optimal'
            ? t('statusOptimal')
            : val < tg.min
              ? t('angleTooLow')
              : t('angleTooHigh');
        const colorVar =
          st === 'optimal'
            ? 'var(--vf-success)'
            : st === 'borderline'
              ? 'var(--vf-warning)'
              : 'var(--vf-error)';
        const toPct = (x) =>
          Math.max(0, Math.min(100, ((x - tg.scaleMin) / Math.max(1, tg.scaleMax - tg.scaleMin)) * 100));

        return `
          <div class="vf-angle-bar-row" data-testid="report-bar-${escapeHtml(k)}">
            <div class="vf-row-between vf-wrap">
              <strong>${escapeHtml(tAngleLabel(k, isDynamic))}</strong>
              <span class="vf-mono vf-tabular">
                <strong style="color:${colorVar}">${Math.round(val)}° ± 2°</strong>
                <span class="vf-card-subtitle"> ${escapeHtml(t('angleTargetSuffix', { min: tg.min, max: tg.max, status: statusText }))}</span>
              </span>
            </div>
            <div class="vf-angle-track">
              <div class="vf-angle-optimal-band" style="left:${toPct(tg.min)}%;width:${Math.max(2, toPct(tg.max) - toPct(tg.min))}%;"></div>
              <div class="vf-angle-needle" style="left:${toPct(val)}%;background:${colorVar};"></div>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // Clinical Static vs Dynamic Note
  const noteEl = document.getElementById('static-dynamic-note');
  if (noteEl) {
    const trimLabel =
      dyn?.trimWindowSec?.start > 0
        ? t('trimWindowFmt', { start: dyn.trimWindowSec.start, end: dyn.trimWindowSec.end })
        : t('steadyRevsWords');
    noteEl.textContent = isMtbAttack
      ? `${attackReport?.flatGroundNote || ''} ${t('attackSwitchNote')}`.trim()
      : isDynamic
        ? `${t('dynSynthNote', { frames: dyn.frameCount, fps: dyn.fps || 30, revs: dyn.strokeCount || 1, trim: trimLabel })} ${t('staticVsDynamicNote')}`
        : t('staticVsDynamicNote');
  }

  // Hands-off balance prompt (hidden only in standing attack mode)
  const balPrompt = document.getElementById('balance-test-prompt');
  if (balPrompt) {
    balPrompt.classList.toggle('vf-hidden', isMtbAttack);
  }

  // Recommendations with sequential Step 1..N & clickable pain-prevention badges
  const recWrap = document.getElementById('recommendations-list');
  if (recWrap) {
    recWrap.innerHTML = recs
      .map((r) => {
        const badgeCls =
          r.status === 'optimal'
            ? 'vf-badge--success'
            : r.status === 'borderline'
              ? 'vf-badge--warning'
              : 'vf-badge--error';
        const statusLabel = t(
          r.status === 'optimal' ? 'statusOptimal' : r.status === 'borderline' ? 'statusBorderline' : 'statusAdjust'
        );

        const preventsHtml =
          r.preventsIds && r.preventsIds.length > 0
            ? r.preventsIds
                .map((pid, idx) => {
                  const lbl =
                    (r.preventsLabels && r.preventsLabels[idx]) ||
                    tPainBadgeLabel(pid);
                  return `<button type="button" class="vf-prevents-btn" data-testid="prevents-badge-${escapeHtml(pid)}" data-pain-jump="${escapeHtml(pid)}">${escapeHtml(lbl)}</button>`;
                })
                .join('')
            : (r.preventsLabels || [])
                .map((lbl) => `<span class="vf-badge vf-badge--muted">${escapeHtml(lbl)}</span>`)
                .join('');

        return `
          <article class="vf-card vf-rec-card">
            <div class="vf-row-between vf-wrap">
              <label class="vf-row" style="gap:0.55rem;cursor:pointer;flex:1;min-width:0;">
                <input type="checkbox" class="vf-rec-check" style="width:18px;height:18px;accent-color:var(--color-accent);flex-shrink:0;" />
                <div style="min-width:0;">
                  <div class="vf-card-subtitle">${escapeHtml(t('stepPrefix', { step: r.stepNumber, area: r.area }))}</div>
                  <h4 class="vf-card-title">${escapeHtml(r.headline)}</h4>
                </div>
              </label>
              <span class="vf-badge ${badgeCls}">${escapeHtml(statusLabel)}</span>
            </div>
            <p class="vf-card-subtitle" style="line-height:1.5;">${escapeHtml(r.detail)}</p>
            ${
              preventsHtml
                ? `<div class="vf-prevents-row"><strong style="font-size:0.78rem;">${escapeHtml(t('preventsPrefix'))}</strong>${preventsHtml}</div>`
                : ''
            }
          </article>
        `;
      })
      .join('');
  }

  // Dynamic Video Clinical Alerts + Tracking Waveform Sanity Plot + 360° Polar Clock
  const dynAlertsCard = document.getElementById('dynamic-alerts-card');
  const dynAlertsList = document.getElementById('dynamic-alerts-list');
  if (dynAlertsCard && dynAlertsList) {
    if (dyn && !isMtbAttack) {
      dynAlertsCard.classList.remove('vf-hidden');
      const wfCanvas = document.getElementById('step3-waveform-canvas');
      if (wfCanvas) requestAnimationFrame(() => drawSanityWaveform(wfCanvas, dyn, state.bikeType));

      const polarWrap = document.getElementById('step3-polar-wrap');
      const polarCanvas = document.getElementById('step3-polar-canvas');
      const clockProf = state.dynamicClip?.clockProfile || null;
      if (polarWrap) polarWrap.classList.toggle('vf-hidden', !clockProf);
      if (polarCanvas && clockProf) {
        const curClockDeg = clockProf.frameClockDegs?.[state.dynamicFrameIdx] ?? null;
        requestAnimationFrame(() => drawPedalClockChart(polarCanvas, clockProf, curClockDeg, state.bikeType));
      }

      const locAlerts = (dyn.alerts || []).map((a) => localizeDynamicAlert(a, state.units));
      const alertItems = locAlerts.length
        ? locAlerts
            .map(
              (a) => `
            <div class="vf-callout ${a.severity === 'adjust' ? 'vf-callout--error' : 'vf-callout--warning'}">
              <strong>${escapeHtml(a.title)}</strong>
              <span class="vf-card-subtitle">${escapeHtml(a.detail)}</span>
            </div>
          `
            )
            .join('')
        : `<div class="vf-callout vf-callout--accent"><strong>${escapeHtml(t('videoFindingsSmoothTitle'))}</strong><span class="vf-card-subtitle">${escapeHtml(t('videoFindingsSmoothDetail'))}</span></div>`;

      const dynTg = getDisciplineTargets(state.bikeType, true);
      const sdCls = Number.isFinite(dyn.peakExtSdDeg)
        ? (dyn.highTrackingNoise ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok')
        : '';
      const kopsDir = dyn.kopsOffsetMm >= 0 ? t('spindleFwd') : t('spindleBack');
      const kopsVal = Number.isFinite(dyn.kopsOffsetMm)
        ? `${dyn.kopsOffsetMm > 0 ? '+' : ''}${formatMm(dyn.kopsOffsetMm, state.units)} ${kopsDir}`
        : t('naLabel');
      const bounceTileCls =
        dyn.hipBounceMm > 18 ? 'vf-metric-tile--err' : dyn.hipBounceMm > 10 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';
      const pitchTxt = Number.isFinite(dyn.footPitchDownDeg) ? `${Math.round(dyn.footPitchDownDeg)}°` : t('naLabel');
      const pitchCls = dyn.maskedHighSaddle || dyn.hasHeelDrop ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';
      const ankleCls = dyn.ankleRangeDeg > 20 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';

      dynAlertsList.innerHTML = `
        <div class="vf-metric-grid">
          <div class="vf-metric-tile vf-metric-tile--ok">
            <span class="vf-card-subtitle">${escapeHtml(t('metricPeakExt'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${Math.round(dyn.bdcMetrics.kneeFlex)}°</strong>
            <span class="vf-card-subtitle">${escapeHtml(t('metricRevsBand', { revs: dyn.strokeCount || 1, band: `${dynTg.kneeFlex.min}–${dynTg.kneeFlex.max}°` }))}</span>
          </div>
          ${Number.isFinite(dyn.peakExtSdDeg) ? `
          <div class="vf-metric-tile ${sdCls}">
            <span class="vf-card-subtitle">${escapeHtml(t('metricStrokeSd'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${dyn.peakExtSdDeg.toFixed(1)}°</strong>
            <span class="vf-card-subtitle">${escapeHtml(t(dyn.highTrackingNoise ? 'metricNoisySd' : 'metricCleanSd'))}</span>
          </div>` : ''}
          <div class="vf-metric-tile">
            <span class="vf-card-subtitle">${escapeHtml(t('metricTdcKneeHip'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${Math.round(dyn.tdcMetrics.kneeFlex)}° / ${Math.round(dyn.tdcMetrics.hip)}°</strong>
            <span class="vf-card-subtitle">${escapeHtml(t('metricTargetFmt', { range: `≥${dynTg.hipClosedTdc?.min ?? 48}°` }))}</span>
          </div>
          <div class="vf-metric-tile ${pitchCls}">
            <span class="vf-card-subtitle">${escapeHtml(t('metricFootPitch'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${escapeHtml(pitchTxt)}</strong>
            <span class="vf-card-subtitle">${escapeHtml(t('metricTargetFmt', { range: '0°–22°' }))}</span>
          </div>
          <div class="vf-metric-tile ${ankleCls}">
            <span class="vf-card-subtitle">${escapeHtml(t('metricAnklingDelta'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${Math.round(dyn.ankleRangeDeg)}°</strong>
            <span class="vf-card-subtitle">${escapeHtml(t('metricTargetUnder20'))}</span>
          </div>
          <div class="vf-metric-tile ${bounceTileCls}">
            <span class="vf-card-subtitle">${escapeHtml(t('metricHipBounce'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${formatMm(Math.round(dyn.hipBounceMm), state.units)}</strong>
            <span class="vf-card-subtitle">${dyn.cadenceRpm ? dyn.cadenceRpm + ' RPM' : '<' + formatMm(10, state.units)}</span>
          </div>
          <div class="vf-metric-tile ${dyn.kopsOutlier ? 'vf-metric-tile--warn' : ''}">
            <span class="vf-card-subtitle">${escapeHtml(t('metricSpindleInfo'))}</span>
            <strong class="vf-metric-val vf-mono vf-tabular">${escapeHtml(kopsVal)}</strong>
            <span class="vf-card-subtitle">${escapeHtml(t('metricRefLong'))}</span>
          </div>
        </div>
        ${alertItems}
      `;
    } else {
      dynAlertsCard.classList.add('vf-hidden');
      dynAlertsList.innerHTML = '';
    }
  }

  updateComparePrevButton();
}

function downloadFitCardPng() {
  const { profile, isDynamic, isMtbAttack, attackReport, metrics, scoreObj, recs, confidence } = getActiveReportContext();
  const profLoc = tBikeProfile(profile.id);

  const c = document.createElement('canvas');
  c.width = 960;
  c.height = 540;
  const g = c.getContext('2d');

  // Deep Trail Carbon card background
  g.fillStyle = '#0e1411';
  g.fillRect(0, 0, 960, 540);
  g.strokeStyle = '#28362e';
  g.lineWidth = 4;
  g.strokeRect(18, 18, 924, 504);

  // Header
  g.fillStyle = '#2fb373';
  g.fillRect(42, 42, 44, 44);
  g.fillStyle = '#07140d';
  g.font = '800 20px system-ui, sans-serif';
  g.fillText('VF', 52, 71);

  g.fillStyle = '#f1f5f2';
  g.font = '800 28px system-ui, sans-serif';
  g.fillText(t('fitCardTitle'), 102, 66);
  g.fillStyle = '#98a89f';
  g.font = '600 15px system-ui, sans-serif';
  const modeLabel = t(isMtbAttack ? 'fitCardModeAttack' : isDynamic ? 'fitCardModeDynamic' : 'fitCardModePhoto');
  const confText = t('confidenceBadge', { level: confidence.level, score: confidence.score });
  g.fillText(`${profLoc.name} · ${modeLabel} · ${confText}`, 102, 88);

  // Score circle
  g.beginPath();
  g.arc(856, 86, 44, 0, Math.PI * 2);
  g.strokeStyle = '#28362e';
  g.lineWidth = 8;
  g.stroke();
  g.beginPath();
  g.arc(856, 86, 44, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * scoreObj.score) / 100);
  g.strokeStyle = '#2fb373';
  g.stroke();
  g.fillStyle = '#ffffff';
  g.font = '800 26px ui-monospace, monospace';
  g.textAlign = 'center';
  g.fillText(String(scoreObj.score), 856, 95);
  g.textAlign = 'left';

  // Angle pills row
  const pills = isMtbAttack && attackReport
    ? attackReport.checks.slice(0, 5).map((chk) => [chk.label.split(' ')[0], chk.valueText])
    : [
        [isDynamic ? t('metricPeakExt') : tAngleShort('kneeFlex'), `${Math.round(metrics.kneeFlex)}°`],
        [tAngleShort('torso'), `${Math.round(metrics.torso)}°`],
        [tAngleShort('shoulder'), `${Math.round(metrics.shoulder)}°`],
        [tAngleShort('elbow'), `${Math.round(metrics.elbow)}°`],
        [tAngleShort('hip'), `${Math.round(metrics.hip)}°`]
      ];
  pills.forEach(([lbl, val], idx) => {
    const x = 42 + idx * 178;
    g.fillStyle = '#161f1a';
    g.fillRect(x, 128, 164, 72);
    g.strokeStyle = '#28362e';
    g.lineWidth = 1.5;
    g.strokeRect(x, 128, 164, 72);
    g.fillStyle = '#98a89f';
    g.font = '600 13px system-ui, sans-serif';
    g.fillText(lbl, x + 14, 152);
    g.fillStyle = '#4ade80';
    g.font = '800 22px ui-monospace, monospace';
    g.fillText(val, x + 14, 184);
  });

  // Top 4 Priority Adjustments
  g.fillStyle = '#f1f5f2';
  g.font = '700 17px system-ui, sans-serif';
  g.fillText(t('fitCardPriorityAdj'), 42, 236);
  recs.slice(0, 4).forEach((r, idx) => {
    const y = 256 + idx * 62;
    g.fillStyle = '#161f1a';
    g.fillRect(42, y, 876, 52);
    g.fillStyle = '#2fb373';
    g.fillRect(42, y, 5, 52);
    g.fillStyle = '#f1f5f2';
    g.font = '700 15px system-ui, sans-serif';
    g.fillText(t('stepPrefix', { step: r.stepNumber, area: r.headline }), 60, y + 23);
    g.fillStyle = '#98a89f';
    g.font = '500 13px system-ui, sans-serif';
    const prevPart = r.preventsLabels?.length ? ` · ${t('preventsPrefix')} ${r.preventsLabels.slice(0, 2).join(', ')}` : '';
    g.fillText(`${r.area}${prevPart}`, 60, y + 42);
  });

  const link = document.createElement('a');
  link.download = `velofit-card-${new Date().toISOString().slice(0, 10)}.png`;
  link.href = c.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast(t('toastSavedPng'), 'success');
}

// =========================================================================
// DYNAMIC VIDEO PLAYBACK, FINDINGS HERO CARD & CANVAS SCRUBBER (v5.3)
// =========================================================================
function stopDynamicPlayback() {
  state.dynamicPlaying = false;
  if (state.dynamicTimerId !== null) {
    cancelAnimationFrame(state.dynamicTimerId);
    state.dynamicTimerId = null;
  }
  const btn = document.getElementById('vid-play-btn');
  if (btn) btn.textContent = t('playBtn');
}

function renderVideoFindingsCard() {
  const card = document.getElementById('video-findings-card');
  const badgeEl = document.getElementById('video-findings-badge');
  const metaEl = document.getElementById('video-findings-meta');
  const listEl = document.getElementById('video-findings-list');
  if (!card || !listEl) return;

  const dyn = state.dynamicClip?.summary;
  if (!dyn) {
    card.classList.add('vf-hidden');
    listEl.innerHTML = '';
    renderTrackingQualityStrip(null);
    return;
  }

  card.classList.remove('vf-hidden');
  renderTrackingQualityStrip(state.dynamicClip);
  if (metaEl) {
    metaEl.textContent = t('videoFindingsMeta', {
      frames: dyn.frameCount,
      fps: dyn.fps || 30,
      revs: dyn.strokeCount || 1
    });
  }

  const locAlerts = (dyn.alerts || []).map((a) => localizeDynamicAlert(a, state.units));
  if (badgeEl) {
    if (locAlerts.length === 0) {
      badgeEl.className = 'vf-badge vf-badge--success';
      badgeEl.textContent = t('findingsAllGoodBadge');
    } else {
      const hasAdjust = locAlerts.some((a) => a.severity === 'adjust');
      badgeEl.className = `vf-badge ${hasAdjust ? 'vf-badge--error' : 'vf-badge--warning'}`;
      badgeEl.textContent =
        locAlerts.length === 1
          ? t('findingsOneBadge')
          : t('findingsManyBadge', { count: locAlerts.length });
    }
  }

  if (locAlerts.length === 0) {
    listEl.innerHTML = `
      <div class="vf-finding-item vf-finding-item--optimal">
        <div class="vf-stack-xs" style="min-width:0;">
          <strong>${escapeHtml(t('videoFindingsSmoothTitle'))}</strong>
          <span class="vf-card-subtitle">${escapeHtml(t('videoFindingsSmoothDetail'))}</span>
        </div>
      </div>
    `;
    return;
  }

  listEl.innerHTML = locAlerts
    .map((a) => {
      const cls = a.severity === 'adjust' ? 'vf-finding-item--adjust' : 'vf-finding-item--borderline';
      return `
        <div class="vf-finding-item ${cls}">
          <div class="vf-stack-xs" style="min-width:0;">
            <strong>${escapeHtml(a.title)}</strong>
            <span class="vf-card-subtitle">${escapeHtml(a.detail)}</span>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderDynamicMetricsStrip(clip) {
  const strip = document.getElementById('dynamic-metrics-strip');
  if (!strip || !clip?.summary) return;
  const s = clip.summary;
  const dynTg = getDisciplineTargets(state.bikeType, true);
  const naTxt = t('naLabel');
  const kopsTxt = Number.isFinite(s.kopsOffsetMm)
    ? `${s.kopsOffsetMm > 0 ? '+' : ''}${formatMm(s.kopsOffsetMm, state.units)}`
    : naTxt;
  const pitchTxt = Number.isFinite(s.footPitchDownDeg) ? `${Math.round(s.footPitchDownDeg)}°` : naTxt;

  const kneeSt = evaluateStatus(s.bdcMetrics.kneeFlex, dynTg.kneeFlex);
  const kneeCls = s.maskedHighSaddle ? 'vf-metric-tile--warn' : kneeSt === 'optimal' ? 'vf-metric-tile--ok' : kneeSt === 'borderline' ? 'vf-metric-tile--warn' : 'vf-metric-tile--err';
  const hipCls = s.tdcMetrics.hip < (dynTg.hipClosedTdc?.min ?? 48) ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';
  const footCls = (Number.isFinite(s.footPitchDownDeg) && (s.footPitchDownDeg > 22 || s.footPitchDownDeg < 0)) || s.ankleRangeDeg > 20 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';
  const bounceCls = s.hipBounceMm > 18 ? 'vf-metric-tile--err' : s.hipBounceMm > 10 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';

  strip.innerHTML = `
    <div class="vf-metric-tile ${kneeCls}"><span class="vf-card-subtitle">${escapeHtml(t('metricPeakExt'))}</span><strong class="vf-metric-val vf-mono vf-tabular">${Math.round(s.bdcMetrics.kneeFlex)}°</strong><span class="vf-card-subtitle">${dynTg.kneeFlex.min}–${dynTg.kneeFlex.max}°</span></div>
    <div class="vf-metric-tile ${hipCls}"><span class="vf-card-subtitle">${escapeHtml(t('metricMinTdcHip'))}</span><strong class="vf-metric-val vf-mono vf-tabular">${Math.round(s.tdcMetrics.hip)}°</strong><span class="vf-card-subtitle">≥${dynTg.hipClosedTdc?.min ?? 48}°</span></div>
    <div class="vf-metric-tile ${footCls}"><span class="vf-card-subtitle">${escapeHtml(t('metricFootAnkle'))}</span><strong class="vf-metric-val vf-mono vf-tabular">${escapeHtml(pitchTxt)} / ${Math.round(s.ankleRangeDeg)}°</strong><span class="vf-card-subtitle">&lt;22° / &lt;20°</span></div>
    <div class="vf-metric-tile ${bounceCls}"><span class="vf-card-subtitle">${escapeHtml(t('metricHipBounce'))}</span><strong class="vf-metric-val vf-mono vf-tabular">${formatMm(Math.round(s.hipBounceMm ?? 0), state.units)}</strong><span class="vf-card-subtitle">${s.cadenceRpm ? s.cadenceRpm + ' RPM' : '<' + formatMm(10, state.units)}</span></div>
    <div class="vf-metric-tile ${s.kopsOutlier ? 'vf-metric-tile--warn' : ''}"><span class="vf-card-subtitle">${escapeHtml(t('metricSpindleInfo'))}</span><strong class="vf-metric-val vf-mono vf-tabular">${escapeHtml(kopsTxt)}</strong><span class="vf-card-subtitle">${escapeHtml(t('metricRefOnly'))}</span></div>
  `;
}

function renderDynamicView({ lightweight = false, stepDir = 1 } = {}) {
  const clip = state.dynamicClip;
  const panel = document.getElementById('dynamic-video-panel');
  const strip = document.getElementById('dynamic-metrics-strip');
  if (!clip || !panel) return;
  panel.classList.remove('vf-hidden');
  if (strip) strip.classList.remove('vf-hidden');

  const idx = Math.max(0, Math.min(clip.frames.length - 1, state.dynamicFrameIdx));
  state.dynamicFrameIdx = idx;
  const frame = clip.frames[idx];

  if (frame) {
    state.photoWidth = clip.width;
    state.photoHeight = clip.height;
    state.landmarks = cloneLandmarks(frame.landmarks);

    const syncImg = clip.getFrameImageSync ? clip.getFrameImageSync(idx) : frame.image;
    if (syncImg) {
      state.photoImage = syncImg;
      syncEditorData();
    } else if (clip.getFrameImage) {
      const gen = ++dynamicFrameLoadGen;
      syncEditorData();
      clip.getFrameImage(idx).then((bmp) => {
        if (gen === dynamicFrameLoadGen && bmp && state.dynamicClip === clip && state.dynamicFrameIdx === idx) {
          state.photoImage = bmp;
          syncEditorData();
        }
      });
    }
    clip.prefetchAround?.(idx, stepDir);

    if (!lightweight || idx % 2 === 0) {
      renderLiveAngles();
    }
  }

  const graphCanvas = document.getElementById('dynamic-graph-canvas');
  const scrubber = document.getElementById('vid-scrubber');
  const readout = document.getElementById('vid-frame-readout');

  drawAngleGraph(graphCanvas, clip.summary, idx, clip.frames.length, state.bikeType);

  if (scrubber) {
    scrubber.max = String(Math.max(0, clip.frames.length - 1));
    scrubber.value = String(idx);
  }
  if (readout) {
    const bdcScrub = clip.summary?.scrubberBdcIndex ?? clip.summary?.bdcIndex;
    const tdcScrub = clip.summary?.scrubberTdcIndex ?? clip.summary?.tdcIndex;
    const threeScrub = clip.summary?.scrubberThreeOclockIndex ?? clip.summary?.threeOclockIndex;
    const tag =
      idx === bdcScrub
        ? t('tagPeakExt')
        : idx === tdcScrub
          ? t('tagPeakFlex')
          : idx === threeScrub
            ? t('tagThreeOclock')
            : '';
    readout.textContent = `${idx + 1}/${clip.frames.length}${tag}`;
  }
}

async function activateDynamicClip(clip, bannerText) {
  stopDynamicPlayback();
  if (state.dynamicClip && state.dynamicClip !== clip) {
    state.dynamicClip.dispose?.();
  }
  state.dynamicClip = clip;
  state.userOverridden = false;
  state.usedTapeSnap = Boolean(
    clip.frames?.some((f) => Object.values(f.landmarks || {}).some((l) => l?.tapeLocked))
  );
  dynamicUndoPropagationStack = [];
  resetWhatIfSimulator({ rerender: false });

  // Video Findings Hero mode: hide manual pin/calibration drawers until requested
  const manDrawer = document.getElementById('manual-adjust-drawer');
  if (manDrawer) manDrawer.open = false;
  const calDrawer = document.getElementById('calibration-drawer');
  if (calDrawer) calDrawer.open = false;

  document.getElementById('pin-propagate-moving-row')?.classList.remove('vf-hidden');
  const propChk = document.getElementById('pin-propagate-moving-toggle');
  if (propChk) propChk.checked = false;

  // Compose Solo cameraRollDeg Floor Level + Auto-Crank mm/px estimate cleanly
  let nextCal = null;
  if (Number.isFinite(clip.cameraRollDeg) && Math.abs(clip.cameraRollDeg) >= 0.4 && Math.abs(clip.cameraRollDeg) <= 15) {
    const rollRad = (clip.cameraRollDeg * Math.PI) / 180;
    nextCal = mergeBikeCalibration(nextCal, {
      mode: 'level',
      p1: null,
      p2: null,
      levelP1: null,
      levelP2: null,
      scaleP1: null,
      scaleP2: null,
      scaleMode: null,
      referenceMm: null,
      distPx: null,
      mmPerPx: null,
      tiltRad: rollRad,
      tiltDeg: clip.cameraRollDeg,
      hasAutoLevel: true
    });
  }
  if (clip.trackingStats?.autoScaleMmPerPx > 0) {
    nextCal = mergeBikeCalibration(nextCal, {
      mode: 'auto_crank',
      p1: null,
      p2: null,
      levelP1: null,
      levelP2: null,
      scaleP1: null,
      scaleP2: null,
      scaleMode: 'auto_crank',
      referenceMm: clip.trackingStats.autoScaleCrankMm || getActiveBikeMeta()?.crankLengthMm || state.crankLengthMm || 172.5,
      distPx: clip.crankCircle?.r || null,
      mmPerPx: clip.trackingStats.autoScaleMmPerPx,
      tiltRad: 0,
      tiltDeg: 0,
      hasAutoLevel: false
    });
  }
  state.calibration = nextCal;
  if (state.calibration) {
    recomputeDynamicSummary();
  }
  updateCalibrationUi();

  const bdcIdx = clip.summary?.scrubberBdcIndex ?? clip.summary?.bdcIndex ?? 0;
  const tdcIdx = clip.summary?.scrubberTdcIndex ?? clip.summary?.tdcIndex ?? 0;
  const threeIdx = clip.summary?.scrubberThreeOclockIndex ?? clip.summary?.threeOclockIndex ?? 0;
  state.dynamicFrameIdx = bdcIdx;

  // Pin critical keyframe bitmaps BEFORE entering Step 2 so canvas paints immediately
  if (clip.pinFrames) {
    await clip.pinFrames([bdcIdx, tdcIdx, threeIdx]);
  }

  const bdcFrame = clip.frames[bdcIdx] || clip.frames[0];
  state.photoImage = (clip.getFrameImageSync ? clip.getFrameImageSync(bdcIdx) : null) || bdcFrame.image;
  state.photoWidth = clip.width;
  state.photoHeight = clip.height;
  state.facingRight = clip.facingRight;
  state.isDemoPhoto = false;
  state.landmarks = cloneLandmarks(bdcFrame.landmarks);
  state.aiSnapshotLandmarks = cloneLandmarks(bdcFrame.landmarks);
  state.aiMeta = {
    status: 'SNAPPED_HIGH',
    mode: 'dynamic',
    frameCount: clip.summary?.frameCount || clip.frames.length,
    bdcIndex: bdcIdx,
    tdcIndex: tdcIdx,
    hipBounceMm: clip.summary?.hipBounceMm || 0,
    hipBouncePct: clip.summary?.hipBouncePct || 0,
    ankleRangeDeg: clip.summary?.ankleRangeDeg || 0
  };
  updateFacingButton();
  setAiBanner('SNAPPED_HIGH', bannerText);
  renderVideoFindingsCard();
  renderDynamicMetricsStrip(clip);
  renderWhatIfSimulator();
  goToStep(2);
  requestAnimationFrame(() => renderDynamicView());
}

async function handleVideoUpload(file) {
  const prog = beginVideoAnalysisUi();
  const enableTapeSnap = Boolean(document.getElementById('ai-tape-toggle')?.checked);
  const crankLengthMm = getActiveBikeMeta()?.crankLengthMm || state.crankLengthMm || 172.5;

  try {
    const clip = await analyzeVideoFile(file, poseService, {
      fps: 30,
      maxSeconds: MAX_VIDEO_SECONDS,
      bikeType: state.bikeType,
      enableTapeSnap,
      crankLengthMm,
      signal: prog.signal,
      onProgress: (ratio, cur, total) => {
        prog.updateProgress(
          ratio,
          cur,
          total,
          ratio <= 0.25 ? t('progExtract30', { cur, total }) : t('progTrack30', { cur, total }),
          { isTrackingPhase: ratio > 0.25 }
        );
      }
    });
    prog.finish();
    await activateDynamicClip(
      clip,
      t('aiDynUploadDone', { frames: clip.frames.length, revs: clip.summary?.strokeCount || 1 })
    );
  } catch (err) {
    prog.finish();
    if (err?.name === 'AbortError') {
      showToast(t('toastAnalysisCancelled'), 'info');
      return;
    }
    showToast(err && err.message ? err.message : t('toastVideoErr'), 'error');
  }
}

async function handleLiveVideoFrames({ frames, width, height, fps, cameraRollDeg = null }) {
  const prog = beginVideoAnalysisUi();
  const enableTapeSnap = Boolean(document.getElementById('ai-tape-toggle')?.checked);
  const crankLengthMm = getActiveBikeMeta()?.crankLengthMm || state.crankLengthMm || 172.5;

  try {
    const effFps = fps || 30;
    const clip = await analyzeCapturedFrames(frames, width, height, poseService, {
      fps: effFps,
      bikeType: state.bikeType,
      enableTapeSnap,
      crankLengthMm,
      cameraRollDeg,
      signal: prog.signal,
      onProgress: (ratio, cur, total) => {
        prog.updateProgress(ratio, cur, total, t('progTrack30', { cur, total }), { isTrackingPhase: true });
      }
    });
    prog.finish();
    await activateDynamicClip(
      clip,
      t('aiDynSoloDone', {
        fps: clip.fps,
        frames: clip.frames.length,
        revs: clip.summary?.strokeCount || 1
      })
    );
  } catch (err) {
    prog.finish();
    if (err?.name === 'AbortError') {
      showToast(t('toastAnalysisCancelled'), 'info');
      return;
    }
    showToast(err && err.message ? err.message : t('toastRecordedErr'), 'error');
  }
}

function showRearViewReport(report) {
  const modal = document.getElementById('rear-report-modal');
  const body = document.getElementById('rear-report-body');
  if (!modal || !body || !report) return;

  const u = state.units;
  const rockBand = t(
    report.pelvicDropDeg > 7
      ? 'rearRockBandRed'
      : report.pelvicDropDeg >= 4
        ? 'rearRockBandAmber'
        : 'rearRockBandGreen'
  );
  const rockCls = report.pelvicDropDeg > 7 ? 'vf-metric-tile--err' : report.pelvicDropDeg >= 4 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok';
  const lMm = Number.isFinite(report.leftKneeMm) ? report.leftKneeMm : 0;
  const rMm = Number.isFinite(report.rightKneeMm) ? report.rightKneeMm : 0;
  const kneeTag = (mm) => t(mm > 18 ? 'rearKneeValgus' : mm < -18 ? 'rearKneeVarus' : 'rearKneeNeutral');
  const kneeCls = (mm) => (Math.abs(mm) > 18 ? 'vf-metric-tile--warn' : 'vf-metric-tile--ok');

  const rollDegTxt = `${report.appliedRollDeg > 0 ? '+' : ''}${report.appliedRollDeg.toFixed(1)}`;
  const rollBanner =
    report.rollSource && report.rollSource !== 'none'
      ? `<div class="vf-callout vf-callout--accent">
          <strong>${escapeHtml(t('rearRollTitle', { deg: rollDegTxt }))}</strong>
          <span class="vf-card-subtitle">${escapeHtml(t(report.rollSource === 'seatpost_dots' ? 'rearRollDots' : 'rearRollSensor'))}</span>
        </div>`
      : '';
  const spinBanner = report.spinQFactorNote
    ? `<div class="vf-callout vf-callout--accent">
        <strong>${escapeHtml(t('rearSpinTitle'))}</strong>
        <span class="vf-card-subtitle">${escapeHtml(t('rearSpinNote'))}</span>
      </div>`
    : '';

  body.innerHTML = `
    <div class="vf-metric-grid">
      <div class="vf-metric-tile ${rockCls}">
        <span class="vf-card-subtitle">${escapeHtml(t('rearMetricPelvicRock'))}</span>
        <strong class="vf-metric-val vf-mono vf-tabular">${report.pelvicDropDeg.toFixed(1)}°</strong>
        <span class="vf-card-subtitle">${escapeHtml(rockBand)}</span>
      </div>
      <div class="vf-metric-tile ${kneeCls(lMm)}">
        <span class="vf-card-subtitle">${escapeHtml(t('rearMetricLeftKnee'))}</span>
        <strong class="vf-metric-val vf-mono vf-tabular">${lMm > 0 ? '+' : ''}${formatMm(lMm, u)}</strong>
        <span class="vf-card-subtitle">${escapeHtml(kneeTag(lMm))}</span>
      </div>
      <div class="vf-metric-tile ${kneeCls(rMm)}">
        <span class="vf-card-subtitle">${escapeHtml(t('rearMetricRightKnee'))}</span>
        <strong class="vf-metric-val vf-mono vf-tabular">${rMm > 0 ? '+' : ''}${formatMm(rMm, u)}</strong>
        <span class="vf-card-subtitle">${escapeHtml(kneeTag(rMm))}</span>
      </div>
    </div>
    ${rollBanner}
    ${report.findings
      .map((raw) => {
        const f = localizeRearFinding(raw, u);
        return `
      <div class="vf-pain-adj-card">
        <strong>${escapeHtml(f.title)}</strong>
        <div class="vf-card-subtitle">${escapeHtml(f.detail)}</div>
      </div>
    `;
      })
      .join('')}
    ${spinBanner}
    <div class="vf-callout vf-callout--warning">
      <strong>${escapeHtml(t('rearLimitTitle'))}</strong>
      <span class="vf-card-subtitle">${escapeHtml(t('rearCaveat'))}</span>
    </div>
    <div class="vf-card-subtitle" style="font-size:0.75rem;">${escapeHtml(t('rearMarkers'))}</div>
  `;
  modal.classList.remove('vf-hidden');
  modal.setAttribute('aria-hidden', 'false');
}

async function handleRearViewUpload(file) {
  const prog = beginVideoAnalysisUi();
  try {
    const report = await analyzeRearViewFile(file, poseService, {
      fps: 30,
      maxSeconds: MAX_VIDEO_SECONDS,
      bikeType: state.bikeType,
      signal: prog.signal,
      onProgress: (ratio, cur, total) => {
        prog.updateProgress(
          ratio,
          cur,
          total,
          ratio <= 0.25 ? t('progRearExtract') : t('progRearTrack', { cur, total }),
          { isTrackingPhase: ratio > 0.25 }
        );
      }
    });
    prog.finish();
    showRearViewReport(report);
  } catch (err) {
    prog.finish();
    if (err?.name === 'AbortError') {
      showToast(t('toastAnalysisCancelled'), 'info');
      return;
    }
    showToast(err && err.message ? err.message : t('toastRearFileErr'), 'error');
  }
}

async function handleRearViewFrames({ frames, fps, cameraRollDeg = null }) {
  const prog = beginVideoAnalysisUi();
  try {
    const effFps = fps || 30;
    const report = await analyzeRearViewFrames(frames, poseService, {
      fps: effFps,
      bikeType: state.bikeType,
      cameraRollDeg,
      signal: prog.signal,
      onProgress: (ratio, cur, total) => {
        prog.updateProgress(ratio, cur, total, t('progRearTrack', { cur, total }), { isTrackingPhase: true });
      }
    });
    prog.finish();
    showRearViewReport(report);
  } catch (err) {
    prog.finish();
    if (err?.name === 'AbortError') {
      showToast(t('toastAnalysisCancelled'), 'info');
      return;
    }
    showToast(err && err.message ? err.message : t('toastRearRecErr'), 'error');
  }
}

function updateComparePrevButton() {
  const btn = document.getElementById('compare-prev-btn');
  if (!btn || !historyCtrl) return;
  const targetBikeId = state.lastSavedBikeId || state.activeBikeId;
  if (!targetBikeId) {
    btn.classList.add('vf-hidden');
    return;
  }
  const bikeSessions = historyCtrl.getSessions().filter((s) => s.bikeId === targetBikeId);
  btn.classList.toggle('vf-hidden', bikeSessions.length < 2);
}

async function copyReportSummary() {
  const { profile, isDynamic, isMtbAttack, dyn, metrics, scoreObj, recs, confidence } = getActiveReportContext();
  const profLoc = tBikeProfile(profile.id);
  const revs = dyn?.strokeCount || 1;
  const revWord = t(revs === 1 ? 'revSingular' : 'revPlural');
  const modeSummary = isMtbAttack
    ? t('reportModeAttack')
    : isDynamic
      ? t('reportModeVideo', { fps: dyn.fps || 30, frames: dyn.frameCount, revs, revWord })
      : t('reportModePhoto');
  const kopsTxt =
    isDynamic && Number.isFinite(dyn.kopsOffsetMm)
      ? `${dyn.kopsOffsetMm > 0 ? '+' : ''}${formatMm(dyn.kopsOffsetMm, state.units)}`
      : t('naLabel');

  const lines = [
    t('copyReportHeader', {
      profile: profLoc.name,
      mode: modeSummary,
      unit: t(state.units === 'metric' ? 'unitMetricWordPlain' : 'unitImperialWordPlain')
    }),
    t('copyFitScoreLine', {
      score: scoreObj.score,
      headline: scoreObj.headline,
      level: confidence.level,
      confScore: confidence.score
    }),
    ...(isMtbAttack
      ? []
      : [
          t('copyAnglesLine', {
            knee: Math.round(metrics.kneeFlex),
            torso: Math.round(metrics.torso),
            shoulder: Math.round(metrics.shoulder),
            elbow: Math.round(metrics.elbow),
            hip: Math.round(metrics.hip)
          })
        ]),
    ...(isDynamic && !isMtbAttack
      ? [
          t('copyDynamicsLine', {
            tdcHip: Math.round(dyn.tdcMetrics.hip),
            kops: kopsTxt,
            bounce: formatMm(Math.round(dyn.hipBounceMm), state.units),
            ankle: Math.round(dyn.ankleRangeDeg),
            rpm: dyn.cadenceRpm ? ` | ${dyn.cadenceRpm} RPM` : ''
          })
        ]
      : []),
    '',
    t('copyPrioritizedHeading')
  ];

  for (const r of recs) {
    lines.push(t('copyStepLine', { step: r.stepNumber, area: r.area, headline: r.headline }));
    if (r.preventsLabels && r.preventsLabels.length > 0) {
      lines.push(t('copyPreventsLine', { labels: r.preventsLabels.join(', ') }));
    }
  }

  const text = lines.join('\n');
  let copied = false;

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      copied = true;
    }
  } catch (_) {
    copied = false;
  }

  if (!copied) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      copied = document.execCommand('copy');
      ta.remove();
    } catch (_) {
      copied = false;
    }
  }

  const btn = document.getElementById('copy-report-btn');
  if (copied) {
    if (btn) {
      btn.textContent = t('copiedCheckBtn');
      setTimeout(() => {
        btn.textContent = t('copySummaryBtn');
      }, 1800);
    }
    showToast(t('toastCopied'), 'success');
  } else {
    showToast(t('toastCopyFail'), 'warning');
  }
}

// =========================================================================
// SAVE FIT MODAL
// =========================================================================
async function openSaveFitModal() {
  const modal = document.getElementById('save-fit-modal');
  const bikeSelect = document.getElementById('save-bike-select');
  const newBikeWrap = document.getElementById('save-new-bike-wrap');
  const newBikeInput = document.getElementById('save-new-bike-name');
  const labelInput = document.getElementById('save-session-label');
  const tagSelect = document.getElementById('save-session-tag');
  const saddleInput = document.getElementById('save-saddle-height');
  const notesInput = document.getElementById('save-session-notes');

  const bikes = await storage.listBikes();
  const opts = [];
  for (const b of bikes) {
    opts.push(`<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`);
  }
  opts.push(`<option value="__new__">${escapeHtml(t('createNewBikeOption'))}</option>`);
  bikeSelect.innerHTML = opts.join('');

  if (state.activeBikeId && bikes.some((b) => b.id === state.activeBikeId)) {
    bikeSelect.value = state.activeBikeId;
  } else if (bikes.length > 0) {
    bikeSelect.value = bikes[0].id;
  } else {
    bikeSelect.value = '__new__';
  }

  const toggleNewBike = () => {
    const isNew = bikeSelect.value === '__new__';
    newBikeWrap.classList.toggle('vf-hidden', !isNew);
    if (isNew && newBikeInput) newBikeInput.focus();
  };
  bikeSelect.onchange = toggleNewBike;
  toggleNewBike();

  // Suggest smart defaults (auto-tag side from Facing: Right -> vs <- Left for L/R Asymmetry Compare)
  const existingSessions =
    bikeSelect.value !== '__new__' ? await storage.listSessions(bikeSelect.value) : [];
  labelInput.value = existingSessions.length === 0 ? t('baselineFitDefault') : t('fitCheckDefault', { n: existingSessions.length + 1 });
  tagSelect.value = existingSessions.length === 0 ? 'before' : 'after';
  const sideSelect = document.getElementById('save-session-side');
  if (sideSelect) sideSelect.value = state.facingRight ? 'right' : 'left';
  saddleInput.value = '';
  notesInput.value = '';
  if (newBikeInput) newBikeInput.value = '';

  modal.classList.remove('vf-hidden');
  modal.setAttribute('aria-hidden', 'false');
}

function closeSaveFitModal() {
  const modal = document.getElementById('save-fit-modal');
  modal.classList.add('vf-hidden');
  modal.setAttribute('aria-hidden', 'true');
}

async function confirmSaveFit() {
  const bikeSelect = document.getElementById('save-bike-select');
  const newBikeInput = document.getElementById('save-new-bike-name');
  const labelInput = document.getElementById('save-session-label');
  const tagSelect = document.getElementById('save-session-tag');
  const sideSelect = document.getElementById('save-session-side');
  const saddleInput = document.getElementById('save-saddle-height');
  const notesInput = document.getElementById('save-session-notes');

  try {
    let bikeId = bikeSelect.value;
    if (bikeId === '__new__' || !bikeId) {
      const name = (newBikeInput.value || '').trim();
      if (!name) {
        showToast(t('toastEnterBikeSave'), 'warning');
        newBikeInput.focus();
        return;
      }
      const savedBike = await storage.saveBike({
        name,
        bikeType: state.bikeType,
        inseamCm: state.inseamCm
      });
      bikeId = savedBike.id;
    }

    let {
      metrics,
      scoreObj,
      recs,
      representativeImage,
      representativeLandmarks
    } = getActiveReportContext('metric');
    if (!representativeImage && state.dynamicClip?.getFrameImage) {
      const bdcIdx = state.dynamicClip.summary?.scrubberBdcIndex ?? state.dynamicClip.summary?.bdcIndex ?? 0;
      representativeImage = await state.dynamicClip.getFrameImage(bdcIdx);
    }
    const painRisks = extractPainRisks(recs);

    let compressed = {
      compareImageDataUrl: null,
      thumbnailDataUrl: null,
      photoWidth: state.photoWidth,
      photoHeight: state.photoHeight
    };
    if (representativeImage) {
      try {
        compressed = await compressPhotoForStorage(representativeImage);
      } catch (_) {}
    }

    const measurementsMm = {};
    const rawSaddle = parseFloat(saddleInput.value);
    if (Number.isFinite(rawSaddle) && rawSaddle > 0) {
      measurementsMm.saddleHeight =
        state.units === 'metric' ? Math.round(rawSaddle * 10) / 10 : Math.round(rawSaddle * 25.4 * 10) / 10;
    }

    const sideVal = sideSelect?.value === 'left' || sideSelect?.value === 'right'
      ? sideSelect.value
      : state.facingRight ? 'right' : 'left';

    await storage.saveSession({
      bikeId,
      bikeType: state.bikeType,
      label: (labelInput.value || t('fitSessionFallback')).trim(),
      tag: tagSelect.value || 'check',
      side: sideVal,
      inseamCm: state.inseamCm,
      facingRight: state.facingRight,
      photoWidth: compressed.photoWidth || state.photoWidth,
      photoHeight: compressed.photoHeight || state.photoHeight,
      thumbnailDataUrl: compressed.thumbnailDataUrl,
      compareImageDataUrl: compressed.compareImageDataUrl,
      landmarks: cloneLandmarks(representativeLandmarks),
      aiMeta: state.aiMeta ? { ...state.aiMeta } : null,
      metrics,
      statuses: scoreObj.statuses,
      fitScore: scoreObj.score,
      painRisks,
      recommendations: recs,
      measurementsMm,
      notes: (notesInput.value || '').trim()
    });

    state.activeBikeId = bikeId;
    state.lastSavedBikeId = bikeId;
    storage.savePreferences({ activeBikeId: bikeId });

    closeSaveFitModal();
    if (historyCtrl) await historyCtrl.refresh(bikeId);
    updateComparePrevButton();
    showToast(t('toastSavedGarage'), 'success');
  } catch (err) {
    showToast(err && err.message ? err.message : t('toastSaveErr'), 'error');
  }
}

// =========================================================================
// TAB 3: PAIN & ACHE FINDER (ALL 9 ZONES)
// =========================================================================
function renderPainChips() {
  const wrap = document.getElementById('pain-chips');
  if (!wrap) return;
  wrap.innerHTML = PAIN_DATABASE.map((raw) => {
    const p = tPain(raw.id, state.units) || raw;
    const active = raw.id === state.selectedPainId;
    return `
      <button
        type="button"
        data-testid="pain-chip-${escapeHtml(raw.id)}"
        data-pain-id="${escapeHtml(raw.id)}"
        aria-pressed="${active ? 'true' : 'false'}"
        class="vf-pain-chip ${active ? 'active' : ''}"
      >
        ${escapeHtml(p.title)}
      </button>
    `;
  }).join('');
}

function selectPain(painId, { openModal = false } = {}) {
  if (!PAIN_BY_ID[painId]) return;
  state.selectedPainId = painId;
  renderPainChips();
  renderPainDetail();
  if (openModal) openPainModal(painId);
}

function openPainModal(painId) {
  const modal = document.getElementById('pain-modal');
  const titleEl = document.getElementById('pain-modal-title');
  const bodyEl = document.getElementById('pain-modal-body');
  const card = document.getElementById('pain-detail-card');
  const p = tPain(painId, state.units) || PAIN_BY_ID[painId] || PAIN_DATABASE[0];
  if (!modal || !bodyEl || !card) return;
  if (titleEl) titleEl.textContent = p.title;
  bodyEl.innerHTML = card.innerHTML;
  modal.classList.remove('vf-hidden');
  modal.setAttribute('aria-hidden', 'false');
}

function closePainModal() {
  const modal = document.getElementById('pain-modal');
  if (!modal) return;
  modal.classList.add('vf-hidden');
  modal.setAttribute('aria-hidden', 'true');
}

function renderPainDetail() {
  const mapEl = document.getElementById('pain-body-map');
  if (mapEl) mapEl.innerHTML = renderInteractivePainMap(state.selectedPainId, state.units);
  const card = document.getElementById('pain-detail-card');
  if (!card) return;
  const p = tPain(state.selectedPainId, state.units) || tPain(PAIN_DATABASE[0].id, state.units);
  const adjList = Array.isArray(p.adjustments)
    ? p.adjustments
    : typeof p.adjustments === 'function'
      ? p.adjustments(state.units)
      : [];
  const rMtb = typeof p.roadVsMtb === 'function' ? p.roadVsMtb(state.units) : (p.roadVsMtb || '');
  const checkBefore = Array.isArray(p.checkBeforeFit) ? p.checkBeforeFit : [];
  const unitName = t(state.units === 'metric' ? 'unitMetricWordPlain' : 'unitImperialWordPlain');

  card.innerHTML = `
    <div class="vf-row-between vf-wrap">
      <div>
        <h3 class="vf-card-title" style="font-size:1rem;">${escapeHtml(p.title)}</h3>
        <p class="vf-card-subtitle">${escapeHtml(p.symptoms)}</p>
      </div>
      <span class="vf-badge vf-badge--accent">${escapeHtml(p.severity)}</span>
    </div>

    ${
      checkBefore.length
        ? `<div class="vf-pain-adj-card" style="border-left:4px solid var(--color-warning);">
            <strong>${escapeHtml(t('checkBeforeFitTitle'))}</strong>
            <ul class="vf-pain-causes" style="margin-top:0.35rem;">
              ${checkBefore.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
            </ul>
          </div>`
        : ''
    }

    ${renderPainZoneSvg(p.id, state.units)}

    <div class="vf-stack-sm">
      <strong style="font-size:0.8rem;text-transform:uppercase;letter-spacing:0.04em;color:var(--vf-muted);">
        ${escapeHtml(t('causesHeading'))}
      </strong>
      <ul class="vf-pain-causes">
        ${p.causes.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
      </ul>
    </div>

    <div class="vf-stack-sm">
      <strong style="font-size:0.8rem;text-transform:uppercase;letter-spacing:0.04em;color:var(--vf-muted);">
        ${escapeHtml(t('adjustmentsHeading', { unit: unitName }))}
      </strong>
      <div class="vf-pain-adj-grid">
        ${adjList
          .map(
            (line) => `
          <div class="vf-pain-adj-card">
            ${escapeHtml(line)}
          </div>
        `
          )
          .join('')}
      </div>
    </div>

    <div class="vf-pain-compare-note">
      <strong>${escapeHtml(t('roadVsMtbHeading'))}</strong>
      <span>${escapeHtml(rMtb)}</span>
    </div>
  `;
}

// =========================================================================
// TAB 4: BASELINE CALCULATOR (PHASE 4.2 UPGRADED — ALL 6 CARDS)
// =========================================================================
function renderCalculator() {
  const res = computeBaselineCalculator(state.inseamCm, state.shoulderCm, state.bikeType, {
    heightCm: state.heightCm,
    crankLengthMm: state.crankLengthMm,
    pedalType: state.pedalType
  });
  const u = state.units;
  const profile = tBikeProfile(state.bikeType);
  const pedalLabel =
    res.pedalType === 'mtb_flat'
      ? t('calcMtbFlatsShort', { val: formatMm(-4, u, { signed: true }) })
      : res.pedalType === 'mtb_spd'
        ? t('calcMtbSpdShort', { val: formatMm(-2, u, { signed: true }) })
        : t('calcRoadCliplessShort');

  const setCard = (id, title, value, note) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.innerHTML = `
      <div class="vf-card-subtitle">${escapeHtml(title)}</div>
      <div class="vf-calc-value vf-mono vf-tabular">${escapeHtml(value)}</div>
      <div class="vf-card-subtitle">${escapeHtml(note)}</div>
    `;
  };

  setCard(
    'calc-lemond',
    t('calcCardSaddleTitle'),
    formatMmRange(res.saddleWindowMm[0], res.saddleWindowMm[1], u),
    t('calcCardSaddleNote', {
      crank: formatCrankMm(res.crankLengthMm, u),
      pedal: pedalLabel
    })
  );
  setCard(
    'calc-109',
    t('calcCard109Title'),
    formatCm(res.method109Cm, u),
    t('calcCard109Note', { lemond: formatCm(res.lemondSaddleCm, u) })
  );
  setCard(
    'calc-crank',
    t('calcCardCrankTitle'),
    `${formatCrankMm(res.crankRangeMm[0], u)}–${formatCrankMm(res.crankRangeMm[1], u)}`,
    t('calcCardCrankNote', {
      cMin: formatCrankMm(165, u),
      cMax: formatCrankMm(175, u),
      step: formatMm(5, u)
    })
  );
  setCard(
    'calc-bars',
    t('calcCardBarsTitle'),
    t('calcCardBarsVal', {
      road: formatMm(res.roadBarMm, u),
      xc: formatMm(res.mtbXcBarMm, u),
      trail: formatMm(res.mtbTrailBarMm, u)
    }),
    t('calcCardBarsNote', {
      sh: formatCm(res.shoulderCm, u),
      ht: formatCm(res.heightCm, u),
      xcR: formatMmRange(res.mtbXcBarRangeMm[0], res.mtbXcBarRangeMm[1], u),
      trR: formatMmRange(res.mtbTrailBarRangeMm[0], res.mtbTrailBarRangeMm[1], u)
    })
  );
  setCard(
    'calc-stem',
    t('calcCardStemTitle', { profile: profile.name }),
    t('calcCardStemVal', {
      stem: formatMmRange(res.stemRangeMm[0], res.stemRangeMm[1], u),
      drop: formatMmRange(res.barDropRangeMm[0], res.barDropRangeMm[1], u)
    }),
    t('calcCardStemNote')
  );
  setCard(
    'calc-frame',
    t('calcCardFrameTitle'),
    t('calcCardFrameVal', {
      road: formatCm(res.approxFrameCm, u),
      mtb: res.approxMtbSize
    }),
    t('calcCardFrameNote')
  );
}

// =========================================================================
// BOOTSTRAP & EVENT WIRING
// =========================================================================
async function boot() {
  await storage.init();
  const prefs = storage.getPreferences();

  state.units = prefs.units === 'imperial' ? 'imperial' : 'metric';
  state.bikeType = BIKE_PROFILES[prefs.bikeType] ? prefs.bikeType : 'road_endurance';
  state.inseamCm = typeof prefs.inseamCm === 'number' && prefs.inseamCm > 40 ? prefs.inseamCm : 82;
  state.heightCm = Math.round(state.inseamCm / 0.465);
  state.shoulderCm = typeof prefs.shoulderCm === 'number' && prefs.shoulderCm > 20 ? prefs.shoulderCm : 42;
  state.activeBikeId = prefs.activeBikeId || null;

  // Initialize Canvas Editor
  const canvasEl = document.getElementById('fit-canvas');
  canvasEditor = createCanvasEditor(canvasEl, {
    onSelectPin: (key) => {
      state.selectedPin = key;
      renderPinChips();
    },
    onLandmarksChange: (_lms, meta) => {
      if (meta && meta.isUndo) {
        const propEntry = dynamicUndoPropagationStack.pop();
        const clipFrames = state.dynamicClip?.frames;
        if (clipFrames?.length) {
          if (meta.singleKey && Number.isFinite(meta.dx) && Number.isFinite(meta.dy)) {
            const k = meta.singleKey;
            const isProp = Boolean(propEntry?.propagatedKeys?.includes(k));
            if (isProp) {
              for (let i = 0; i < clipFrames.length; i++) {
                const pt = clipFrames[i]?.landmarks?.[k];
                if (!pt) continue;
                clipFrames[i].landmarks[k] = {
                  ...pt,
                  x: Math.max(0.02, Math.min(0.98, pt.x + meta.dx)),
                  y: Math.max(0.02, Math.min(0.98, pt.y + meta.dy))
                };
              }
            } else {
              const targetIdx = Number.isInteger(propEntry?.frameIdx) ? propEntry.frameIdx : state.dynamicFrameIdx;
              const pt = clipFrames[targetIdx]?.landmarks?.[k];
              if (pt) {
                clipFrames[targetIdx].landmarks[k] = {
                  ...pt,
                  x: Math.max(0.02, Math.min(0.98, pt.x + meta.dx)),
                  y: Math.max(0.02, Math.min(0.98, pt.y + meta.dy))
                };
              }
            }
          } else if (meta.fullSnapshot) {
            const targetIdx = Number.isInteger(propEntry?.frameIdx) ? propEntry.frameIdx : state.dynamicFrameIdx;
            if (clipFrames[targetIdx]) {
              clipFrames[targetIdx].landmarks = cloneLandmarks(meta.fullSnapshot);
            }
          }
          const activeFrame = clipFrames[state.dynamicFrameIdx];
          if (activeFrame?.landmarks) {
            state.landmarks = cloneLandmarks(activeFrame.landmarks);
          }
          syncEditorData();
          recomputeDynamicSummary();
        }
        renderLiveAngles();
        renderWhatIfSimulator();
        if (state.step === 3) renderReport();
        return;
      }

      if (meta && meta.userEdited) {
        state.userOverridden = true;
        if (state.dynamicClip?.frames?.[state.dynamicFrameIdx]) {
          state.dynamicClip.frames[state.dynamicFrameIdx].landmarks = cloneLandmarks(state.landmarks);
          if (meta.dragFinished) {
            const propMoving = Boolean(document.getElementById('pin-propagate-moving-toggle')?.checked);
            const k = meta.editedKey;
            const shouldPropagate = Boolean(
              k && (FIXED_ANCHOR_KEYS.has(k) || (propMoving && (k === 'knee' || k === 'ankle')))
            );
            const dx = meta.totalDx ?? meta.dx ?? 0;
            const dy = meta.totalDy ?? meta.dy ?? 0;
            if (shouldPropagate && (Math.abs(dx) > 1e-6 || Math.abs(dy) > 1e-6)) {
              const clipFrames = state.dynamicClip.frames;
              for (let i = 0; i < clipFrames.length; i++) {
                if (i === state.dynamicFrameIdx) continue;
                const pt = clipFrames[i]?.landmarks?.[k];
                if (!pt) continue;
                clipFrames[i].landmarks[k] = {
                  ...pt,
                  x: Math.max(0.02, Math.min(0.98, pt.x + dx)),
                  y: Math.max(0.02, Math.min(0.98, pt.y + dy)),
                  source: 'user',
                  confidence: 1
                };
              }
              dynamicUndoPropagationStack.push({ frameIdx: state.dynamicFrameIdx, propagatedKeys: [k] });
            } else {
              dynamicUndoPropagationStack.push({ frameIdx: state.dynamicFrameIdx, propagatedKeys: [] });
            }
            if (dynamicUndoPropagationStack.length > 30) dynamicUndoPropagationStack.shift();
            recomputeDynamicSummary();
          }
        }
        if (state.aiState === 'LOADING_MODEL' || state.aiState === 'DETECTING') {
          setAiBanner('USER_OVERRIDDEN', t('aiUserOverridden'));
        }
      }
      renderLiveAngles();
      if (meta?.dragFinished || hasActiveSimDelta()) renderWhatIfSimulator();
      if (state.step === 3) renderReport();
    },
    onUndoStateChange: (canUndo) => {
      const btn = document.getElementById('undo-pin-btn');
      if (btn) btn.disabled = !canUndo;
    }
  });

  // Bind Phase 2.1 Bike-Plane Calibration Controls (Step 2)
  const wbInput = document.getElementById('cal-wheelbase-input');
  if (wbInput) {
    wbInput.addEventListener('input', () => { wbInput.dataset.touched = 'true'; });
  }
  const clearActiveCalButtons = () => {
    document.querySelectorAll('.vf-cal-btn').forEach((b) => b.classList.remove('is-active'));
  };
  const startCal = (mode) => {
    if (!canvasEditor || !state.photoImage) return;
    const calDrawer = document.getElementById('calibration-drawer');
    if (calDrawer) calDrawer.open = true;
    clearActiveCalButtons();
    document.getElementById(`cal-${mode}-btn`)?.classList.add('is-active');
    document.getElementById('fit-canvas')?.scrollIntoView?.({ behavior: 'instant', block: 'center' });
    const statusEl = document.getElementById('cal-status-text');
    if (statusEl) {
      const promptMap = {
        crank: t('calPromptCrankHtml'),
        rim: t('calPromptRimHtml'),
        level: t('calPromptLevelHtml'),
        axles: t('calPromptAxlesHtml')
      };
      statusEl.innerHTML = promptMap[mode] || promptMap.axles;
    }
    canvasEditor.startCalibration(mode, ({ p1, p2, mode: m }) => {
      clearActiveCalButtons();
      const refMm =
        m === 'crank'
          ? parseFloat(document.getElementById('cal-crank-select')?.value || '172.5') || 172.5
          : m === 'rim'
            ? parseFloat(document.getElementById('cal-rim-select')?.value || '622') || 622
            : m === 'level'
              ? 1000
              : parseFloat(document.getElementById('cal-wheelbase-input')?.value || '1005') || 1005;
      const rawCal = computeBikeCalibration({
        p1,
        p2,
        mode: m,
        referenceMm: refMm,
        photoWidth: state.photoWidth,
        photoHeight: state.photoHeight
      });
      if (!rawCal) {
        showToast(t('toastCalPointsTooClose'), 'warning');
        updateCalibrationUi();
        return;
      }
      const cal = mergeBikeCalibration(state.calibration, rawCal);
      state.calibration = cal;
      canvasEditor.setCalibration(cal);
      updateCalibrationUi();
      recomputeDynamicSummary();
      renderLiveAngles();
      if (state.step === 3) renderReport();
      const msgParts = [];
      if (cal.hasAutoLevel) {
        msgParts.push(`${t('calTiltWord')} ${cal.tiltDeg > 0 ? '+' : ''}${cal.tiltDeg.toFixed(1)}°`);
      }
      if (cal.mmPerPx > 0) {
        msgParts.push(`${t('calScaleWord')} ${cal.mmPerPx.toFixed(2)} mm/px`);
      }
      showToast(t('toastCalibrated', { summary: msgParts.join(' · ') }), 'success');
    });
  };
  document.getElementById('cal-axles-btn')?.addEventListener('click', () => startCal('axles'));
  document.getElementById('cal-rim-btn')?.addEventListener('click', () => startCal('rim'));
  document.getElementById('cal-level-btn')?.addEventListener('click', () => startCal('level'));
  document.getElementById('cal-crank-btn')?.addEventListener('click', () => startCal('crank'));
  document.getElementById('cal-clear-btn')?.addEventListener('click', () => {
    clearActiveCalButtons();
    state.calibration = null;
    canvasEditor?.cancelCalibration();
    canvasEditor?.setCalibration(null);
    updateCalibrationUi();
    recomputeDynamicSummary();
    renderLiveAngles();
    if (state.step === 3) renderReport();
  });

  // Bind Phase 3.2 MTB Seated vs Standing Attack Position Toggle (Step 1)
  document.getElementById('mtb-posture-seated')?.addEventListener('click', () => {
    state.mtbPosture = 'seated';
    updateMtbContextUi();
    if (state.step === 3) renderReport();
  });
  document.getElementById('mtb-posture-attack')?.addEventListener('click', () => {
    state.mtbPosture = 'attack';
    updateMtbContextUi();
    // Standing Attack Position is a static photo check — open the optional Static Photo drawer
    const photoDrawer = document.getElementById('static-photo-drawer');
    if (photoDrawer) {
      photoDrawer.open = true;
      photoDrawer.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    if (state.step === 3) renderReport();
  });

  // Bind Phase 4.2 Upgraded Calculator Inputs (Height, Crank, Pedal Type)
  document.getElementById('calc-height-input')?.addEventListener('input', (e) => handleHeightInput(e.target.value));
  document.getElementById('calc-crank-select')?.addEventListener('change', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v)) {
      state.crankLengthMm = v;
      renderCalculator();
    }
  });
  document.getElementById('calc-pedal-select')?.addEventListener('change', (e) => {
    state.pedalType = e.target.value || 'road_clipless';
    renderCalculator();
  });

  updateMtbContextUi();
  updateCalibrationUi();

  // Keyboard arrow micro-nudge on canvas
  canvasEl.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 0.02 : 0.005;
    if (e.key === 'ArrowUp') { e.preventDefault(); canvasEditor.nudgeSelected(0, -step); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); canvasEditor.nudgeSelected(0, step); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); canvasEditor.nudgeSelected(-step, 0); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); canvasEditor.nudgeSelected(step, 0); }
  });

  // Initialize Camera Modal Controller
  cameraCtrl = createCameraController(
    {
      modal: document.getElementById('camera-modal'),
      video: document.getElementById('camera-video'),
      countdownEl: document.getElementById('camera-countdown'),
      errorEl: document.getElementById('camera-error'),
      flipBtn: document.getElementById('camera-flip-btn'),
      beepBtn: document.getElementById('camera-beep-toggle'),
      startBtn: document.getElementById('camera-start-btn'),
      closeBtn: document.getElementById('camera-close-btn'),
      timerBtns: {
        5: document.getElementById('timer-5s'),
        10: document.getElementById('timer-10s'),
        15: document.getElementById('timer-15s')
      }
    },
    {
      onCapture: ({ image }) => ingestRealPhoto(image),
      onVideoCapture: (blob) => handleVideoUpload(blob),
      onVideoFramesCapture: (payload) => handleLiveVideoFrames(payload),
      onRearFramesCapture: (payload) => handleRearViewFrames(payload),
      onRequestNativeCamera: (camMode) => {
        const inputId =
          camMode === 'rear'
            ? 'rear-video-input'
            : camMode === 'video'
              ? 'video-camera-input'
              : 'camera-input';
        document.getElementById(inputId)?.click();
      },
      onTimerChange: (sec) => storage.savePreferences({ timerSec: sec })
    }
  );

  // Initialize Bikes & History UI Controller
  historyCtrl = createHistoryController({
    storage,
    getUnits: () => state.units,
    onGarageUpdated: (bikes, _sessions, selectedBikeId) => {
      renderActiveBikeSelect(bikes, selectedBikeId || state.activeBikeId);
      updateComparePrevButton();
    },
    onToast: showToast,
    onOpenPain: (painId) => {
      selectPain(painId);
      switchTab('pain');
    }
  });

  // Bind Language & Header Units
  document.getElementById('lang-select')?.addEventListener('change', (e) => {
    applyLanguage(e.target.value, { persist: true });
  });
  document.getElementById('btn-metric').addEventListener('click', () => applyUnits('metric'));
  document.getElementById('btn-imperial').addEventListener('click', () => applyUnits('imperial'));

  // Bind Main Tabs
  document.getElementById('tab-fit').addEventListener('click', () => switchTab('fit'));
  document.getElementById('tab-history').addEventListener('click', () => switchTab('history'));
  document.getElementById('tab-pain').addEventListener('click', () => switchTab('pain'));
  document.getElementById('tab-calc').addEventListener('click', () => switchTab('calc'));

  // Bind Stepper
  document.getElementById('step-btn-1').addEventListener('click', () => goToStep(1));
  document.getElementById('step-btn-2').addEventListener('click', () => goToStep(2));
  document.getElementById('step-btn-3').addEventListener('click', () => goToStep(3));

  // Step 1 controls
  document.getElementById('bike-type-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-profile-id]');
    if (btn) selectBikeType(btn.getAttribute('data-profile-id'));
  });

  document.getElementById('active-bike-select').addEventListener('change', async (e) => {
    const id = e.target.value || null;
    state.activeBikeId = id;
    storage.savePreferences({ activeBikeId: id });
    if (id) {
      const bike = await storage.getBike(id);
      if (bike) {
        if (bike.bikeType && BIKE_PROFILES[bike.bikeType]) selectBikeType(bike.bikeType);
        if (typeof bike.inseamCm === 'number' && bike.inseamCm > 40) {
          state.inseamCm = bike.inseamCm;
          syncBodyInputsFromState();
          renderCalculator();
        }
      }
    }
  });

  document.getElementById('step1-inseam-input').addEventListener('input', (e) =>
    handleInseamInput(e.target.value, 'step1-inseam-input')
  );
  document.getElementById('calc-inseam-input').addEventListener('input', (e) =>
    handleInseamInput(e.target.value, 'calc-inseam-input')
  );
  document.getElementById('calc-shoulder-input').addEventListener('input', (e) =>
    handleShoulderInput(e.target.value)
  );

  // Photo inputs
  const onFilePick = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) ingestRealPhoto(file);
  };
  document.getElementById('camera-input').addEventListener('change', onFilePick);
  document.getElementById('gallery-input').addEventListener('change', onFilePick);
  document.getElementById('open-timer-btn').addEventListener('click', () =>
    cameraCtrl.open(prefs.timerSec || 5, 'photo')
  );
  document.getElementById('open-video-timer-btn')?.addEventListener('click', () =>
    cameraCtrl.open(prefs.timerSec || 5, 'video')
  );
  document.getElementById('open-rear-timer-btn')?.addEventListener('click', () =>
    cameraCtrl.open(prefs.timerSec || 5, 'rear')
  );
  document.getElementById('rear-video-input')?.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handleRearViewUpload(file);
  });
  const closeRearModal = () => {
    const m = document.getElementById('rear-report-modal');
    if (m) { m.classList.add('vf-hidden'); m.setAttribute('aria-hidden', 'true'); }
  };
  document.getElementById('close-rear-modal-btn')?.addEventListener('click', closeRearModal);
  document.getElementById('done-rear-modal-btn')?.addEventListener('click', closeRearModal);
  document.getElementById('demo-road-btn').addEventListener('click', () => {
    stopDynamicPlayback();
    state.dynamicClip = null;
    document.getElementById('dynamic-video-panel')?.classList.add('vf-hidden');
    loadDemo('road', true);
  });
  document.getElementById('demo-mtb-btn').addEventListener('click', () => {
    stopDynamicPlayback();
    state.dynamicClip = null;
    document.getElementById('dynamic-video-panel')?.classList.add('vf-hidden');
    loadDemo('mtb', true);
  });

  // Dynamic Video Mode controls (v3.0)
  const onVideoPick = (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) handleVideoUpload(file);
  };
  document.getElementById('video-camera-input')?.addEventListener('change', onVideoPick);
  document.getElementById('video-input')?.addEventListener('change', onVideoPick);
  const heavyToggle = document.getElementById('ai-heavy-toggle');
  if (heavyToggle) {
    heavyToggle.checked = initialAiPrefs.heavy;
    heavyToggle.addEventListener('change', (e) => {
      const on = Boolean(e.target.checked);
      saveAiPrefs({ heavy: on });
      setHighAccuracyMode(on);
      showToast(on ? t('toastHighAccOn') : t('toastHighAccOff'), 'info');
    });
  }
  const tapeToggle = document.getElementById('ai-tape-toggle');
  if (tapeToggle) {
    tapeToggle.checked = initialAiPrefs.tapeSnap;
    tapeToggle.addEventListener('change', (e) => {
      saveAiPrefs({ tapeSnap: Boolean(e.target.checked) });
    });
  }
  const accModal = document.getElementById('accuracy-modal');
  const openAccModal = () => {
    if (!accModal) return;
    const tapeBox = document.getElementById('painters-tape-diagram');
    if (tapeBox) {
      tapeGuideCleanup?.();
      tapeGuideCleanup = mountTapeVideoGuide(tapeBox, { units: state.units, autoplay: true });
    }
    accModal.classList.remove('vf-hidden');
    accModal.setAttribute('aria-hidden', 'false');
  };
  const closeAccModal = () => {
    if (!accModal) return;
    tapeGuideCleanup?.();
    tapeGuideCleanup = null;
    accModal.classList.add('vf-hidden');
    accModal.setAttribute('aria-hidden', 'true');
  };
  document.getElementById('open-accuracy-guide-btn')?.addEventListener('click', openAccModal);
  document.getElementById('open-tape-guide-btn')?.addEventListener('click', openAccModal);
  document.getElementById('close-accuracy-modal-btn')?.addEventListener('click', closeAccModal);
  document.getElementById('done-accuracy-modal-btn')?.addEventListener('click', closeAccModal);

  // Pinpoint Guide popup modal (Step 2)
  const pinModal = document.getElementById('pin-guide-modal');
  const openPinGuide = (pinKey) => {
    if (!pinModal) return;
    const info = renderPinGuideSvg(pinKey);
    const titleEl = document.getElementById('pin-guide-title');
    const svgEl = document.getElementById('pin-guide-svg');
    const txtEl = document.getElementById('pin-guide-text');
    if (titleEl) titleEl.textContent = info.title;
    if (svgEl) svgEl.innerHTML = info.svg;
    if (txtEl) txtEl.textContent = info.tip;
    pinModal.classList.remove('vf-hidden');
    pinModal.setAttribute('aria-hidden', 'false');
  };
  const closePinGuide = () => {
    if (!pinModal) return;
    pinModal.classList.add('vf-hidden');
    pinModal.setAttribute('aria-hidden', 'true');
  };
  document.getElementById('close-pin-guide-btn')?.addEventListener('click', closePinGuide);
  document.getElementById('done-pin-guide-btn')?.addEventListener('click', closePinGuide);
  document.getElementById('bony-landmark-cue')?.addEventListener('click', () => {
    openPinGuide(state.selectedPin);
  });
  const cueBox = document.getElementById('bony-landmark-cue');
  if (cueBox) {
    cueBox.style.cursor = 'pointer';
    cueBox.title = t('tapForDiagram');
  }
  document.getElementById('cancel-video-analysis-btn')?.addEventListener('click', () => {
    activeAnalysisController?.abort();
  });
  document.getElementById('demo-video-btn')?.addEventListener('click', async () => {
    selectBikeType('indoor_trainer');
    let backdrop = null;
    try {
      const norm = await loadNormalizedImage('./images/cyclist-tape-guide.jpg', 960);
      backdrop = norm.image;
    } catch (_) {}
    const crankLengthMm = getActiveBikeMeta()?.crankLengthMm || state.crankLengthMm || 172.5;
    const clip = createDynamicDemoClip('indoor_trainer', backdrop, crankLengthMm);
    await activateDynamicClip(
      clip,
      t('aiDynDemoDone', { frames: clip.frames.length })
    );
  });
  document.getElementById('vid-prev-frame')?.addEventListener('click', () => {
    if (!state.dynamicClip?.frames?.length) return;
    stopDynamicPlayback();
    const len = state.dynamicClip.frames.length;
    state.dynamicFrameIdx = (state.dynamicFrameIdx - 1 + len) % len;
    renderDynamicView({ stepDir: -1 });
  });
  document.getElementById('vid-next-frame')?.addEventListener('click', () => {
    if (!state.dynamicClip?.frames?.length) return;
    stopDynamicPlayback();
    const len = state.dynamicClip.frames.length;
    state.dynamicFrameIdx = (state.dynamicFrameIdx + 1) % len;
    renderDynamicView({ stepDir: 1 });
  });
  document.getElementById('vid-play-btn')?.addEventListener('click', () => {
    if (!state.dynamicClip || state.dynamicClip.frames.length < 2) return;
    if (state.dynamicPlaying) {
      stopDynamicPlayback();
      return;
    }
    state.dynamicPlaying = true;
    document.getElementById('vid-play-btn').textContent = t('pauseBtn');
    const frames = state.dynamicClip.frames;
    const totalFrames = frames.length;
    const fallbackStepMs = 1000 / Math.max(5, state.dynamicClip.fps || 30);
    const firstT = Number.isFinite(frames[0]?.timeSec) ? frames[0].timeSec : 0;
    const lastT = Number.isFinite(frames[totalFrames - 1]?.timeSec) ? frames[totalFrames - 1].timeSec : (totalFrames - 1) * (fallbackStepMs / 1000);
    const clipDurationMs = Math.max(fallbackStepMs * totalFrames, (lastT - firstT) * 1000 + fallbackStepMs);

    const startOffsetMs = Math.max(0, ((frames[state.dynamicFrameIdx]?.timeSec ?? 0) - firstT) * 1000);
    let lastPerf = performance.now();
    let playheadMs = startOffsetMs;

    const tick = (now) => {
      if (!state.dynamicPlaying || !state.dynamicClip) return;
      const dtMs = Math.min(100, Math.max(0, now - lastPerf));
      lastPerf = now;
      playheadMs = (playheadMs + dtMs * state.dynamicSpeed) % clipDurationMs;
      const targetSec = firstT + playheadMs / 1000;

      let nextIdx = state.dynamicFrameIdx;
      if (targetSec < (frames[nextIdx]?.timeSec ?? 0)) nextIdx = 0;
      while (nextIdx + 1 < totalFrames && (frames[nextIdx + 1]?.timeSec ?? (nextIdx + 1) * (fallbackStepMs / 1000)) <= targetSec) {
        nextIdx++;
      }
      if (nextIdx !== state.dynamicFrameIdx) {
        state.dynamicFrameIdx = nextIdx;
        renderDynamicView({ lightweight: true, stepDir: 1 });
      }
      state.dynamicTimerId = requestAnimationFrame(tick);
    };
    state.dynamicTimerId = requestAnimationFrame(tick);
  });
  document.getElementById('vid-speed-btn')?.addEventListener('click', () => {
    const speeds = [0.25, 0.5, 1];
    const next = speeds[(speeds.indexOf(state.dynamicSpeed) + 1) % speeds.length];
    state.dynamicSpeed = next;
    document.getElementById('vid-speed-btn').textContent = `${next}×`;
    if (state.dynamicPlaying) {
      stopDynamicPlayback();
      document.getElementById('vid-play-btn').click();
    }
  });
  document.getElementById('vid-jump-bdc')?.addEventListener('click', () => {
    if (!state.dynamicClip?.summary) return;
    stopDynamicPlayback();
    state.dynamicFrameIdx = state.dynamicClip.summary.scrubberBdcIndex ?? state.dynamicClip.summary.bdcIndex;
    renderDynamicView();
  });
  document.getElementById('vid-jump-tdc')?.addEventListener('click', () => {
    if (!state.dynamicClip?.summary) return;
    stopDynamicPlayback();
    state.dynamicFrameIdx = state.dynamicClip.summary.scrubberTdcIndex ?? state.dynamicClip.summary.tdcIndex;
    renderDynamicView();
  });
  document.getElementById('vid-scrubber')?.addEventListener('input', (e) => {
    if (!state.dynamicClip) return;
    stopDynamicPlayback();
    const next = Number(e.target.value) || 0;
    const dir = next >= state.dynamicFrameIdx ? 1 : -1;
    state.dynamicFrameIdx = next;
    renderDynamicView({ stepDir: dir });
  });
  document.getElementById('vid-trails-btn')?.addEventListener('click', (e) => {
    state.showTrails = !state.showTrails;
    const btn = e.currentTarget;
    btn.classList.toggle('is-active', state.showTrails);
    btn.setAttribute('aria-pressed', state.showTrails ? 'true' : 'false');
    canvasEditor?.setShowTrails(state.showTrails);
  });

  // Live "What-If" Interactive IK Fit Simulator (v32)
  const simSliderMap = [
    ['sim-saddle-h', 'saddleHeightMm'],
    ['sim-saddle-fa', 'saddleForeAftMm'],
    ['sim-reach', 'reachMm'],
    ['sim-stack', 'stackMm']
  ];
  for (const [elId, prop] of simSliderMap) {
    document.getElementById(elId)?.addEventListener('input', (e) => {
      state.simDelta[prop] = Number(e.target.value) || 0;
      renderWhatIfSimulator();
    });
  }
  document.getElementById('sim-auto-btn')?.addEventListener('click', () => {
    const clip = state.dynamicClip;
    const dyn = clip?.summary || null;
    const curMetrics = dyn
      ? (dyn.overallMetrics || dyn.bdcMetrics)
      : computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight, state.calibration);
    const rec = computeRecommendedSliders(dyn, curMetrics, state.bikeType, {
      frames: clip?.frames || null,
      landmarks: state.landmarks,
      photoWidth: clip?.width || state.photoWidth,
      photoHeight: clip?.height || state.photoHeight,
      facingRight: clip ? clip.facingRight : state.facingRight,
      calibration: state.calibration,
      crankCircle: clip?.crankCircle || null
    });
    state.simDelta = { ...rec };
    for (const [elId, prop] of simSliderMap) {
      const el = document.getElementById(elId);
      if (el) el.value = String(rec[prop] ?? 0);
    }
    const drawer = document.getElementById('whatif-simulator-drawer');
    if (drawer) drawer.open = true;
    renderWhatIfSimulator();
  });
  document.getElementById('sim-reset-btn')?.addEventListener('click', () => {
    resetWhatIfSimulator({ rerender: true });
  });

  // Step 2 controls
  document.getElementById('ai-detect-btn').addEventListener('click', () => runAiDetection({ force: true }));
  document.getElementById('toggle-facing-btn').addEventListener('click', () => {
    if (canvasEditor) {
      canvasEditor.pushUndoSnapshot();
      if (state.dynamicClip?.frames?.length) {
        dynamicUndoPropagationStack.push({ frameIdx: state.dynamicFrameIdx, propagatedKeys: [] });
        if (dynamicUndoPropagationStack.length > 30) dynamicUndoPropagationStack.shift();
      }
    }
    state.facingRight = !state.facingRight;
    state.landmarks = mirrorLandmarks(state.landmarks);
    updateFacingButton();
    syncEditorData();
    renderLiveAngles();
  });
  document.getElementById('undo-pin-btn').addEventListener('click', () => {
    if (canvasEditor) canvasEditor.undo();
  });
  document.getElementById('reset-pins-btn').addEventListener('click', () => {
    if (canvasEditor) {
      canvasEditor.pushUndoSnapshot();
      if (state.dynamicClip?.frames?.length) {
        dynamicUndoPropagationStack.push({ frameIdx: state.dynamicFrameIdx, propagatedKeys: [] });
        if (dynamicUndoPropagationStack.length > 30) dynamicUndoPropagationStack.shift();
      }
    }
    state.landmarks = state.aiSnapshotLandmarks
      ? cloneLandmarks(state.aiSnapshotLandmarks)
      : getDefaultLandmarks(state.facingRight);
    syncEditorData();
    renderPinChips();
    renderLiveAngles();
  });

  document.getElementById('pin-chips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pin-key]');
    if (!btn) return;
    state.selectedPin = btn.getAttribute('data-pin-key');
    if (canvasEditor) canvasEditor.setSelectedPin(state.selectedPin);
    renderPinChips();
  });

  const NUDGE_STEP = 0.002;
  document.getElementById('nudge-up').addEventListener('click', () => canvasEditor.nudgeSelected(0, -NUDGE_STEP));
  document.getElementById('nudge-down').addEventListener('click', () => canvasEditor.nudgeSelected(0, NUDGE_STEP));
  document.getElementById('nudge-left').addEventListener('click', () => canvasEditor.nudgeSelected(-NUDGE_STEP, 0));
  document.getElementById('nudge-right').addEventListener('click', () => canvasEditor.nudgeSelected(NUDGE_STEP, 0));

  document.getElementById('back-step1-btn').addEventListener('click', () => goToStep(1));
  document.getElementById('analyze-fit-btn').addEventListener('click', () => goToStep(3));

  // Step 3 controls
  document.getElementById('edit-pins-btn').addEventListener('click', () => goToStep(2));
  document.getElementById('copy-report-btn').addEventListener('click', copyReportSummary);
  document.getElementById('download-card-btn')?.addEventListener('click', downloadFitCardPng);
  document.getElementById('save-fit-btn').addEventListener('click', openSaveFitModal);
  document.getElementById('compare-prev-btn').addEventListener('click', async () => {
    const bikeId = state.lastSavedBikeId || state.activeBikeId;
    switchTab('history');
    if (bikeId && historyCtrl) await historyCtrl.openBikeComparison(bikeId);
  });

  // Clickable pain badges + workshop checkboxes in Step 3
  document.getElementById('recommendations-list').addEventListener('click', (e) => {
    const badge = e.target.closest('[data-pain-jump]');
    if (!badge) return;
    const pid = badge.getAttribute('data-pain-jump');
    selectPain(pid, { openModal: true });
    switchTab('pain');
  });
  document.getElementById('recommendations-list').addEventListener('change', (e) => {
    const chk = e.target.closest('.vf-rec-check');
    if (!chk) return;
    chk.closest('.vf-rec-card')?.classList.toggle('is-done', chk.checked);
  });

  // Save Fit Modal controls
  document.getElementById('cancel-save-fit-btn').addEventListener('click', closeSaveFitModal);
  document.getElementById('close-save-fit-btn').addEventListener('click', closeSaveFitModal);
  document.getElementById('confirm-save-fit-btn').addEventListener('click', confirmSaveFit);

  // Tab 3 Pain chips & Interactive Body Map
  document.getElementById('pain-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-pain-id]');
    if (chip) selectPain(chip.getAttribute('data-pain-id'), { openModal: true });
  });
  document.getElementById('pain-body-map')?.addEventListener('click', (e) => {
    const dot = e.target.closest('[data-map-pain]');
    if (dot) selectPain(dot.getAttribute('data-map-pain'), { openModal: true });
  });
  document.getElementById('close-pain-modal-btn')?.addEventListener('click', closePainModal);
  document.getElementById('done-pain-modal-btn')?.addEventListener('click', closePainModal);

  // Backdrop click-to-close + Escape key for all dialogs
  const modalClosers = [
    ['save-fit-modal', closeSaveFitModal],
    ['accuracy-modal', closeAccModal],
    ['pin-guide-modal', closePinGuide],
    ['pain-modal', closePainModal],
    ['rear-report-modal', closeRearModal]
  ];
  for (const [mId, closeFn] of modalClosers) {
    const el = document.getElementById(mId);
    el?.addEventListener('click', (e) => {
      if (e.target === el) closeFn();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (cameraCtrl?.isOpen?.()) {
      cameraCtrl.close();
      return;
    }
    for (const [mId, closeFn] of modalClosers) {
      const el = document.getElementById(mId);
      if (el && !el.classList.contains('vf-hidden')) closeFn();
    }
  });

  // Responsive canvas resize & theme change
  window.addEventListener('resize', () => {
    if (state.activeTab === 'fit' && state.step === 2 && canvasEditor) {
      canvasEditor.resize();
      canvasEditor.render();
    }
  });
  window.addEventListener('themechange', () => {
    if (state.activeTab === 'fit' && state.step === 2 && canvasEditor) {
      canvasEditor.render();
    }
  });

  // Initial language & render
  setLang(detectInitialLang(), { persist: false });
  const langSelectEl = document.getElementById('lang-select');
  if (langSelectEl) langSelectEl.value = getLang();
  applyDomTranslations(document);

  renderBikeProfiles();
  renderPainChips();
  applyUnits(state.units, { persist: false });
  await historyCtrl.refresh(state.activeBikeId);
  switchTab('fit');
  goToStep(1);

  // Register offline Service Worker immediately (load event may already have fired)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

boot();
