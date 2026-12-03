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
  LANDMARK_META,
  LANDMARK_ORDER,
  PAIN_BY_ID,
  PAIN_DATABASE,
  STATIC_VS_DYNAMIC_NOTE,
  getPhotoProtocol
} from './kb.js';
import {
  cmToInputValue,
  formatCm,
  formatCrankMm,
  formatMm,
  formatMmRange,
  inputValueToCm
} from './units.js';
import {
  METRIC_KEYS,
  computeBaselineCalculator,
  computeFitScore,
  computeMetrics,
  evaluateStatus,
  extractPainRisks,
  generateRecommendations,
  mirrorLandmarks
} from './biomechanics.js?v=21';
import { createDemoRider, getDefaultLandmarks } from './demo-generator.js';
import { POSE_STATES, createPoseService } from './pose-service.js?v=21';
import { compressPhotoForStorage, storage } from './storage.js';
import { createCanvasEditor, loadNormalizedImage } from './canvas-editor.js?v=22';
import { createCameraController } from './camera.js?v=22';
import { createHistoryController } from './history-ui.js';
import {
  analyzeCapturedFrames,
  analyzeRearViewFile,
  analyzeRearViewFrames,
  analyzeVideoFile,
  createDynamicDemoClip,
  drawAngleGraph,
  drawDynamicFrame,
  refineYellowTapeMarkers
} from './video-analyzer.js?v=22';
import {
  renderInteractivePainMap,
  renderPainZoneSvg,
  renderPaintersTapeSvg,
  renderPinGuideSvg
} from './diagrams.js';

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
const state = {
  units: 'metric',
  activeTab: 'fit',
  step: 1,
  bikeType: 'road_endurance',
  activeBikeId: null,
  inseamCm: 82,
  shoulderCm: 42,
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
  lastSavedBikeId: null,
  dynamicClip: null,
  dynamicFrameIdx: 0,
  dynamicPlaying: false,
  dynamicSpeed: 0.5,
  dynamicTimerId: null
};

const LOCAL_FULL_MODEL = new URL('../vendor/mediapipe/models/pose_landmarker_full.task', import.meta.url).href;
const HEAVY_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/latest/pose_landmarker_heavy.task';
const LOCAL_BUNDLE = new URL('../vendor/mediapipe/vision_bundle.mjs', import.meta.url).href;
const LOCAL_WASM = new URL('../vendor/mediapipe/wasm', import.meta.url).href;

let poseService = createPoseService({
  modelUrls: [LOCAL_FULL_MODEL],
  visionBundleUrls: [LOCAL_BUNDLE],
  wasmBaseUrls: [LOCAL_WASM]
});

function setHighAccuracyMode(enabled) {
  try { poseService.dispose(); } catch (_) {}
  poseService = createPoseService({
    modelUrls: enabled ? [HEAVY_MODEL_URL, LOCAL_FULL_MODEL] : [LOCAL_FULL_MODEL],
    visionBundleUrls: [LOCAL_BUNDLE],
    wasmBaseUrls: [LOCAL_WASM],
    expectedModelBytes: enabled ? null : undefined
  });
}
let canvasEditor = null;
let cameraCtrl = null;
let historyCtrl = null;

// =========================================================================
// TOAST NOTIFICATIONS
// =========================================================================
function showToast(message, variant = 'info', durationMs = 3200) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `vf-toast vf-toast--${variant}`;
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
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
  if (state.step === 3) renderReport();
  if (historyCtrl) historyCtrl.rerender();

  if (persist) {
    storage.savePreferences({ units: state.units });
  }
}

function syncBodyInputsFromState() {
  const step1In = document.getElementById('step1-inseam-input');
  const calcIn = document.getElementById('calc-inseam-input');
  const calcSh = document.getElementById('calc-shoulder-input');

  const inseamVal = cmToInputValue(state.inseamCm, state.units);
  const shoulderVal = cmToInputValue(state.shoulderCm, state.units);

  if (step1In && document.activeElement !== step1In) step1In.value = inseamVal;
  if (calcIn && document.activeElement !== calcIn) calcIn.value = inseamVal;
  if (calcSh && document.activeElement !== calcSh) calcSh.value = shoulderVal;

  updateInseamHint();
}

function updateInseamHint() {
  const hint = document.getElementById('step1-inseam-hint');
  if (!hint) return;
  const lemondCm = state.inseamCm * 0.883;
  hint.textContent = `LeMond est.: ${formatCm(lemondCm, state.units)}`;
}

function handleInseamInput(rawValue, sourceId) {
  const cm = inputValueToCm(rawValue, state.units);
  if (cm === null || cm < 45 || cm > 115) return;
  state.inseamCm = cm;
  storage.savePreferences({ inseamCm: cm });

  // Sync the other inseam input
  const otherId = sourceId === 'step1-inseam-input' ? 'calc-inseam-input' : 'step1-inseam-input';
  const otherEl = document.getElementById(otherId);
  if (otherEl) otherEl.value = cmToInputValue(cm, state.units);

  updateInseamHint();
  renderCalculator();
  if (state.step === 3) renderReport();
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
      if (active) btn.setAttribute('aria-current', 'step');
      else btn.removeAttribute('aria-current');
    }
  }
  if (stepNum === 2) {
    requestAnimationFrame(() => {
      syncEditorData();
      renderPinChips();
      renderLiveAngles();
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
      return `
        <button
          type="button"
          data-testid="profile-${escapeHtml(p.id)}"
          data-profile-id="${escapeHtml(p.id)}"
          aria-pressed="${active ? 'true' : 'false'}"
          class="vf-profile-card ${active ? 'active' : ''}"
        >
          <div class="vf-row-between">
            <strong>${escapeHtml(p.name)}</strong>
            <span class="vf-badge vf-badge--muted">${escapeHtml(p.category.toUpperCase())}</span>
          </div>
          <span class="vf-card-subtitle">${escapeHtml(p.summary)}</span>
        </button>
      `;
    })
    .join('');
}

function selectBikeType(bikeTypeId) {
  if (!BIKE_PROFILES[bikeTypeId]) return;
  state.bikeType = bikeTypeId;
  storage.savePreferences({ bikeType: bikeTypeId });
  renderBikeProfiles();
  renderCalculator();
  if (state.step === 2) {
    syncEditorData();
    renderLiveAngles();
  }
  if (state.step === 3) renderReport();
}

function renderActiveBikeSelect(bikes = [], activeBikeId = null) {
  const sel = document.getElementById('active-bike-select');
  if (!sel) return;
  const opts = ['<option value="">No saved bike (quick fit)</option>'];
  for (const b of bikes) {
    opts.push(`<option value="${escapeHtml(b.id)}">${escapeHtml(b.name)}</option>`);
  }
  sel.innerHTML = opts.join('');
  sel.value = activeBikeId && bikes.some((b) => b.id === activeBikeId) ? activeBikeId : '';
  state.activeBikeId = sel.value || null;
}

function renderPhotoProtocol() {
  const grid = document.getElementById('photo-protocol-grid');
  if (!grid) return;
  const proto = getPhotoProtocol(state.units);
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
    state.dynamicClip = null;
    const dynPanel = document.getElementById('dynamic-video-panel');
    if (dynPanel) dynPanel.classList.add('vf-hidden');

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
        facingRight: state.facingRight,
        clearUndo: true
      });
    }

    runAiDetection();
  } catch (err) {
    showToast(err && err.message ? err.message : 'Could not load image file.', 'error');
  }
}

async function runAiDetection({ force = false } = {}) {
  if (!state.photoImage) return;
  if (state.isDemoPhoto && !force) {
    setAiBanner('DEMO_BYPASS', 'Demo Rider — calibrated joints pre-pinned (AI bypassed)');
    return;
  }

  if (force) {
    state.userOverridden = false;
  }

  setAiBanner('LOADING_MODEL', 'Loading on-device AI pose model… (manual pinning stays active)', {
    progress: 0.08
  });

  const result = await poseService.detect(state.photoImage, {
    isUserOverridden: () => state.userOverridden,
    onProgress: (ratio) => {
      if (state.aiState === 'LOADING_MODEL') {
        const pct = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
        setAiBanner('LOADING_MODEL', `Loading on-device AI model (${pct}%)…`, { progress: ratio });
      }
    },
    onStateChange: (nextState) => {
      if (nextState === POSE_STATES.DETECTING) {
        setAiBanner('DETECTING', 'Analyzing cyclist joints on-device…', { progress: 0.85 });
      }
    }
  });

  if (!result || result.stale || result.status === 'STALE') return;

  if (result.status === POSE_STATES.USER_OVERRIDDEN) {
    setAiBanner(
      'USER_OVERRIDDEN',
      'Keeping your manual pin edits — tap Re-run AI anytime to auto-snap.'
    );
    return;
  }

  if (result.status === POSE_STATES.SNAPPED_HIGH || result.status === POSE_STATES.SNAPPED_CHECK) {
    if (canvasEditor) canvasEditor.pushUndoSnapshot();
    const refined = refineYellowTapeMarkers(result.landmarks, state.photoImage);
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
        ? `AI auto-pinned 6 joints (${pct} confidence) — drag any pin to fine-tune.`
        : `AI pinned joints (${pct} confidence) — double-check highlighted pins.`;

    setAiBanner(result.status, msg, { hints: result.hints || [] });
    syncEditorData();
    renderPinChips();
    renderLiveAngles();
    return;
  }

  if (result.status === POSE_STATES.NO_POSE) {
    setAiBanner(
      'NO_POSE',
      'No full cyclist pose detected — drag the 6 pins onto your joints manually.',
      { hints: result.hints || [] }
    );
    return;
  }

  if (result.status === POSE_STATES.OFFLINE_MANUAL) {
    setAiBanner(
      'OFFLINE_MANUAL',
      'Offline mode: AI model not cached yet — manual pinning is ready now.'
    );
    return;
  }

  setAiBanner(
    'RUNTIME_ERROR',
    'On-device AI unavailable on this photo — drag the 6 pins manually.'
  );
}

async function loadDemo(kind = 'road', navigate = true) {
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

  setAiBanner('DEMO_BYPASS', `${demo.label} — realistic studio rider (AI bypassed)`);
  if (navigate) goToStep(2);
  else syncEditorData();
}

// =========================================================================
// STEP 2: PIN EDITOR UI, MICRO-NUDGE & LIVE ANGLES
// =========================================================================
function updateFacingButton() {
  const btn = document.getElementById('toggle-facing-btn');
  if (btn) {
    btn.textContent = state.facingRight ? 'Facing: Right →' : 'Facing: ← Left';
  }
}

function syncEditorData() {
  if (!canvasEditor || !state.photoImage) return;
  canvasEditor.setData({
    image: state.photoImage,
    photoWidth: state.photoWidth,
    photoHeight: state.photoHeight,
    landmarks: state.landmarks,
    bikeType: state.bikeType,
    facingRight: state.facingRight
  });
}

function renderPinChips() {
  const wrap = document.getElementById('pin-chips');
  if (!wrap) return;

  wrap.innerHTML = LANDMARK_ORDER.map((k) => {
    const meta = LANDMARK_META[k];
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
      confDot = `<span class="vf-conf-dot" style="background:${col}" title="AI confidence ${Math.round(lm.confidence * 100)}%"></span>`;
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
  const meta = LANDMARK_META[state.selectedPin] || LANDMARK_META.knee;
  cueEl.innerHTML = `<strong>${escapeHtml(meta.label)} (${escapeHtml(meta.bonyTarget)}):</strong> ${escapeHtml(meta.cue)} <span style="color:var(--color-accent);font-weight:700;">· Tap for diagram ↗</span>`;
}

function renderLiveAngles() {
  const grid = document.getElementById('live-angles-grid');
  if (!grid) return;
  const metrics = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight);
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const shortLabels = {
    kneeFlex: 'Knee Flex',
    torso: 'Torso',
    shoulder: 'Shoulder',
    elbow: 'Elbow',
    hip: 'Hip BDC'
  };

  grid.innerHTML = METRIC_KEYS.map((k) => {
    const tg = profile.targets[k];
    const val = metrics[k];
    const st = evaluateStatus(val, tg);
    const dotColor =
      st === 'optimal'
        ? 'var(--vf-success)'
        : st === 'borderline'
          ? 'var(--vf-warning)'
          : 'var(--vf-error)';
    return `
      <div class="vf-angle-pill" data-testid="live-angle-${escapeHtml(k)}">
        <div class="vf-row-between">
          <span class="vf-card-subtitle">${escapeHtml(shortLabels[k])}</span>
          <span class="vf-conf-dot" style="background:${dotColor}"></span>
        </div>
        <strong class="vf-mono vf-tabular" style="font-size:1rem;">${val.toFixed(1).replace(/\.0$/, '')}°</strong>
        <span class="vf-card-subtitle vf-mono">Target ${tg.min}–${tg.max}°</span>
      </div>
    `;
  }).join('');
}

// =========================================================================
// STEP 3: FIT REPORT, PAIN BADGES, SAVE FIT & COPY SUMMARY
// =========================================================================
function renderReport() {
  const metrics = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight);
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const isDynamic = Boolean(state.dynamicClip?.summary);
  // Dynamic pedaling reads ~5° more flexed than static; adjust kneeFlex target to 30°-40° when in Dynamic Video mode
  const effectiveMetrics = isDynamic
    ? { ...metrics, kneeFlex: Math.max(0, metrics.kneeFlex - 5) }
    : metrics;
  const scoreObj = computeFitScore(effectiveMetrics, state.bikeType);
  const recs = generateRecommendations(effectiveMetrics, state.bikeType, state.inseamCm, state.units);

  // Score ring + unified headline
  const ring = document.getElementById('score-ring');
  const circ = 2 * Math.PI * 26;
  if (ring) {
    ring.style.strokeDashoffset = String(circ * (1 - scoreObj.score / 100));
    ring.style.stroke = `var(--vf-${scoreObj.colorToken})`;
  }
  const scoreValEl = document.getElementById('fit-score-value');
  if (scoreValEl) scoreValEl.textContent = String(scoreObj.score);

  const headlineEl = document.getElementById('fit-score-headline');
  if (headlineEl) headlineEl.textContent = scoreObj.headline;

  const bikeLabelEl = document.getElementById('report-bike-label');
  if (bikeLabelEl) {
    const modeTag = isDynamic ? 'Dynamic Video' : 'Static Photo';
    bikeLabelEl.textContent = `${profile.name} · ${modeTag} · ${state.units === 'metric' ? 'Metric (mm)' : 'Imperial (in)'}`;
  }

  // 5 Angle Bars
  const barsWrap = document.getElementById('angle-bars-list');
  if (barsWrap) {
    barsWrap.innerHTML = METRIC_KEYS.map((k) => {
      const val = metrics[k];
      const baseTg = profile.targets[k];
      const tg =
        isDynamic && k === 'kneeFlex'
          ? { ...baseTg, min: 30, max: 40, ideal: 35, label: 'Dynamic Knee Flex (BDC)' }
          : baseTg;
      const st = evaluateStatus(val, tg);
      const statusText =
        st === 'optimal' ? 'Optimal' : val < tg.min ? 'Too Low / Tight' : 'Too High / Open';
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
            <strong>${escapeHtml(tg.label)}</strong>
            <span class="vf-mono vf-tabular">
              <strong style="color:${colorVar}">${val.toFixed(1).replace(/\.0$/, '')}°</strong>
              <span class="vf-card-subtitle"> (target ${tg.min}–${tg.max}° · ${statusText})</span>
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

  // Clinical Static vs Dynamic Note
  const noteEl = document.getElementById('static-dynamic-note');
  if (noteEl) noteEl.textContent = STATIC_VS_DYNAMIC_NOTE;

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
        const statusLabel =
          r.status === 'optimal' ? 'Optimal' : r.status === 'borderline' ? 'Fine-Tune' : 'Priority Fix';

        const preventsHtml =
          r.preventsIds && r.preventsIds.length > 0
            ? r.preventsIds
                .map((pid, idx) => {
                  const lbl =
                    (r.preventsLabels && r.preventsLabels[idx]) ||
                    (PAIN_BY_ID[pid] ? PAIN_BY_ID[pid].title : pid);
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
                  <div class="vf-card-subtitle">Step ${r.stepNumber} · ${escapeHtml(r.area)}</div>
                  <h4 class="vf-card-title">${escapeHtml(r.headline)}</h4>
                </div>
              </label>
              <span class="vf-badge ${badgeCls}">${statusLabel}</span>
            </div>
            <p class="vf-card-subtitle" style="line-height:1.5;">${escapeHtml(r.detail)}</p>
            <div class="vf-prevents-row">
              <strong style="font-size:0.78rem;">Prevents:</strong>
              ${preventsHtml}
            </div>
          </article>
        `;
      })
      .join('');
  }

  // Dynamic Video Clinical Alerts (v4.0: BDC, TDC, KOPS, True Ankle, Cadence RPM, Hip Bounce)
  const dynAlertsCard = document.getElementById('dynamic-alerts-card');
  const dynAlertsList = document.getElementById('dynamic-alerts-list');
  if (dynAlertsCard && dynAlertsList) {
    const dyn = state.dynamicClip?.summary;
    if (dyn) {
      dynAlertsCard.classList.remove('vf-hidden');
      const alertItems = dyn.alerts.length
        ? dyn.alerts
            .map(
              (a) => `
            <div class="vf-pain-adj-card">
              <strong>${escapeHtml(a.title)}</strong>
              <div class="vf-card-subtitle">${escapeHtml(a.detail)}</div>
            </div>
          `
            )
            .join('')
        : '<div class="vf-pain-adj-card"><strong>Smooth Dynamic Pedal Stroke</strong><div class="vf-card-subtitle">BDC knee (30°–40°), 3 o\'clock KOPS, TDC hip clearance, ankle stability, and hip bounce are all within clinical Retül targets.</div></div>';
      const rpmBadge = dyn.cadenceRpm ? `<span class="vf-badge vf-badge--muted vf-mono">${dyn.cadenceRpm} RPM</span>` : '';
      const kopsLabel = dyn.kopsStatus === 'forward' ? 'KOPS Ahead' : dyn.kopsStatus === 'behind' ? 'KOPS Behind' : 'KOPS Neutral';
      const kopsCls = dyn.kopsStatus === 'neutral' ? 'vf-badge--success' : 'vf-badge--warning';
      dynAlertsList.innerHTML = `
        <div class="vf-row vf-wrap">
          <span class="vf-badge vf-badge--accent vf-mono">BDC Knee: ${dyn.bdcMetrics.kneeFlex.toFixed(0)}° (${dyn.strokeCount || 1} strokes)</span>
          <span class="vf-badge ${kopsCls} vf-mono">${kopsLabel}</span>
          <span class="vf-badge vf-badge--muted vf-mono">TDC Hip: ${dyn.tdcMetrics.hip.toFixed(0)}°</span>
          <span class="vf-badge vf-badge--muted vf-mono">Ankle: ${dyn.ankleRangeDeg.toFixed(0)}°</span>
          <span class="vf-badge ${dyn.hipBouncePct > 3.2 ? 'vf-badge--warning' : 'vf-badge--success'} vf-mono">Bounce: ${dyn.hipBouncePct.toFixed(1)}%</span>
          ${rpmBadge}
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
  const metrics = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight);
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const isDynamic = Boolean(state.dynamicClip?.summary);
  const eff = isDynamic ? { ...metrics, kneeFlex: Math.max(0, metrics.kneeFlex - 5) } : metrics;
  const scoreObj = computeFitScore(eff, state.bikeType);
  const recs = generateRecommendations(eff, state.bikeType, state.inseamCm, state.units);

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
  g.fillText('VeloFit Summary Card', 102, 66);
  g.fillStyle = '#98a89f';
  g.font = '600 15px system-ui, sans-serif';
  g.fillText(`${profile.name} · ${isDynamic ? 'Dynamic Video' : 'Static Photo'} · ${state.units.toUpperCase()}`, 102, 88);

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
  const pills = [
    ['Knee BDC', `${metrics.kneeFlex.toFixed(0)}°`],
    ['Torso', `${metrics.torso.toFixed(0)}°`],
    ['Shoulder', `${metrics.shoulder.toFixed(0)}°`],
    ['Elbow', `${metrics.elbow.toFixed(0)}°`],
    ['Hip BDC', `${metrics.hip.toFixed(0)}°`]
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
    g.font = '800 24px ui-monospace, monospace';
    g.fillText(val, x + 14, 184);
  });

  // Top 4 Priority Adjustments
  g.fillStyle = '#f1f5f2';
  g.font = '700 17px system-ui, sans-serif';
  g.fillText('Prioritized Workshop Adjustments', 42, 236);
  recs.slice(0, 4).forEach((r, idx) => {
    const y = 256 + idx * 62;
    g.fillStyle = '#161f1a';
    g.fillRect(42, y, 876, 52);
    g.fillStyle = '#2fb373';
    g.fillRect(42, y, 5, 52);
    g.fillStyle = '#f1f5f2';
    g.font = '700 15px system-ui, sans-serif';
    g.fillText(`Step ${r.stepNumber} · ${r.headline}`, 60, y + 23);
    g.fillStyle = '#98a89f';
    g.font = '500 13px system-ui, sans-serif';
    g.fillText(`${r.area}${r.preventsLabels?.length ? ' · Prevents: ' + r.preventsLabels.slice(0, 2).join(', ') : ''}`, 60, y + 42);
  });

  const link = document.createElement('a');
  link.download = `velofit-card-${new Date().toISOString().slice(0, 10)}.png`;
  link.href = c.toDataURL('image/png');
  document.body.appendChild(link);
  link.click();
  link.remove();
  showToast('Saved Fit Summary Card PNG!', 'success');
}

// =========================================================================
// DYNAMIC VIDEO PLAYBACK & UNIFIED CANVAS SCRUBBER (v4.0)
// =========================================================================
function stopDynamicPlayback() {
  state.dynamicPlaying = false;
  if (state.dynamicTimerId !== null) {
    cancelAnimationFrame(state.dynamicTimerId);
    state.dynamicTimerId = null;
  }
  const btn = document.getElementById('vid-play-btn');
  if (btn) btn.textContent = 'Play';
}

function renderDynamicMetricsStrip(clip) {
  const strip = document.getElementById('dynamic-metrics-strip');
  if (!strip || !clip?.summary) return;
  const s = clip.summary;
  const kopsTxt = s.kopsStatus === 'forward' ? 'Ahead' : s.kopsStatus === 'behind' ? 'Behind' : 'Neutral';
  strip.innerHTML = `
    <div class="vf-angle-pill"><span class="vf-card-subtitle">BDC Knee</span><strong class="vf-mono">${s.bdcMetrics.kneeFlex.toFixed(0)}°</strong><span class="vf-card-subtitle">30–40°</span></div>
    <div class="vf-angle-pill"><span class="vf-card-subtitle">TDC Hip</span><strong class="vf-mono">${s.tdcMetrics.hip.toFixed(0)}°</strong><span class="vf-card-subtitle">45–65°</span></div>
    <div class="vf-angle-pill"><span class="vf-card-subtitle">3h KOPS</span><strong class="vf-mono">${kopsTxt}</strong><span class="vf-card-subtitle">Fore-Aft</span></div>
    <div class="vf-angle-pill"><span class="vf-card-subtitle">Ankle</span><strong class="vf-mono">${s.ankleRangeDeg.toFixed(0)}°</strong><span class="vf-card-subtitle">&lt;25°</span></div>
    <div class="vf-angle-pill"><span class="vf-card-subtitle">Bounce</span><strong class="vf-mono">${s.hipBouncePct.toFixed(1)}%</strong><span class="vf-card-subtitle">${s.cadenceRpm ? s.cadenceRpm + ' RPM' : '&lt;3.2%'}</span></div>
  `;
}

function renderDynamicView({ lightweight = false } = {}) {
  const clip = state.dynamicClip;
  const panel = document.getElementById('dynamic-video-panel');
  if (!clip || !panel) return;
  panel.classList.remove('vf-hidden');

  const idx = Math.max(0, Math.min(clip.frames.length - 1, state.dynamicFrameIdx));
  state.dynamicFrameIdx = idx;
  const frame = clip.frames[idx];

  // Unified Canvas: push the active video frame & its landmarks straight into the main interactive #fit-canvas
  if (frame) {
    state.photoImage = frame.image;
    state.photoWidth = clip.width;
    state.photoHeight = clip.height;
    state.landmarks = cloneLandmarks(frame.landmarks);
    syncEditorData();
    if (!lightweight || idx % 2 === 0) {
      renderLiveAngles();
    }
  }

  const graphCanvas = document.getElementById('dynamic-graph-canvas');
  const scrubber = document.getElementById('vid-scrubber');
  const readout = document.getElementById('vid-frame-readout');

  drawAngleGraph(graphCanvas, clip.summary, idx);

  if (scrubber) {
    scrubber.max = String(Math.max(0, clip.frames.length - 1));
    scrubber.value = String(idx);
  }
  if (readout) {
    const tag =
      idx === clip.summary?.bdcIndex
        ? ' · BDC'
        : idx === clip.summary?.tdcIndex
          ? ' · TDC'
          : idx === clip.summary?.threeOclockIndex
            ? " · 3 o'clock"
            : '';
    readout.textContent = `${idx + 1}/${clip.frames.length}${tag}`;
  }
}

function activateDynamicClip(clip, bannerText) {
  stopDynamicPlayback();
  state.dynamicClip = clip;
  const bdcIdx = clip.summary?.bdcIndex || 0;
  state.dynamicFrameIdx = bdcIdx;

  // Load the auto-detected BDC keyframe into the main pin editor so user can fine-tune or save to History
  const bdcFrame = clip.frames[bdcIdx] || clip.frames[0];
  state.photoImage = bdcFrame.image;
  state.photoWidth = clip.width;
  state.photoHeight = clip.height;
  state.facingRight = clip.facingRight;
  state.isDemoPhoto = false;
  state.landmarks = cloneLandmarks(bdcFrame.landmarks);
  state.aiSnapshotLandmarks = cloneLandmarks(bdcFrame.landmarks);
  state.aiMeta = {
    status: 'SNAPPED_HIGH',
    mode: 'dynamic',
    frameCount: clip.frames.length,
    bdcIndex: bdcIdx,
    tdcIndex: clip.summary?.tdcIndex || 0,
    hipBouncePct: clip.summary?.hipBouncePct || 0,
    ankleRangeDeg: clip.summary?.ankleRangeDeg || 0
  };
  updateFacingButton();
  setAiBanner('SNAPPED_HIGH', bannerText);
  renderDynamicMetricsStrip(clip);
  goToStep(2);
  requestAnimationFrame(() => renderDynamicView());
}

async function handleVideoUpload(file) {
  const progWrap = document.getElementById('video-progress-wrap');
  const progBar = document.getElementById('video-progress-bar');
  const progPct = document.getElementById('video-progress-pct');
  const progTxt = document.getElementById('video-progress-text');
  const enableTapeSnap = Boolean(document.getElementById('ai-tape-toggle')?.checked);

  if (progWrap) progWrap.classList.remove('vf-hidden');
  try {
    const clip = await analyzeVideoFile(file, poseService, {
      fps: 15,
      maxSeconds: 5,
      bikeType: state.bikeType,
      enableTapeSnap,
      onProgress: (ratio, cur, total) => {
        const pct = Math.round(ratio * 100);
        if (progBar) progBar.style.width = `${pct}%`;
        if (progPct) progPct.textContent = `${pct}%`;
        if (progTxt) progTxt.textContent = `Analyzing frame ${cur}/${total} on-device…`;
      }
    });
    if (progWrap) progWrap.classList.add('vf-hidden');
    activateDynamicClip(
      clip,
      `Dynamic ${clip.fps} fps AI analyzed ${clip.frames.length} frames — auto-jumped to BDC (6 o'clock).`
    );
  } catch (err) {
    if (progWrap) progWrap.classList.add('vf-hidden');
    showToast(err && err.message ? err.message : 'Could not analyze video.', 'error');
  }
}

async function handleLiveVideoFrames({ frames, width, height, fps }) {
  const progWrap = document.getElementById('video-progress-wrap');
  const progBar = document.getElementById('video-progress-bar');
  const progPct = document.getElementById('video-progress-pct');
  const progTxt = document.getElementById('video-progress-text');
  const enableTapeSnap = Boolean(document.getElementById('ai-tape-toggle')?.checked);

  if (progWrap) progWrap.classList.remove('vf-hidden');
  try {
    const clip = await analyzeCapturedFrames(frames, width, height, poseService, {
      fps,
      bikeType: state.bikeType,
      enableTapeSnap,
      onProgress: (ratio, cur, total) => {
        const pct = Math.round(ratio * 100);
        if (progBar) progBar.style.width = `${pct}%`;
        if (progPct) progPct.textContent = `${pct}%`;
        if (progTxt) progTxt.textContent = `Analyzing recorded frame ${cur}/${total} on-device…`;
      }
    });
    if (progWrap) progWrap.classList.add('vf-hidden');
    activateDynamicClip(
      clip,
      `Solo ${clip.fps} fps recording analyzed (${clip.frames.length} frames) — auto-jumped to BDC (6 o'clock).`
    );
  } catch (err) {
    if (progWrap) progWrap.classList.add('vf-hidden');
    showToast(err && err.message ? err.message : 'Could not analyze recorded frames.', 'error');
  }
}

function showRearViewReport(report) {
  const modal = document.getElementById('rear-report-modal');
  const body = document.getElementById('rear-report-body');
  if (!modal || !body) return;
  body.innerHTML = `
    <div class="vf-live-angles">
      <div class="vf-angle-pill">
        <span class="vf-card-subtitle">Pelvic Drop</span>
        <strong class="vf-mono">${report.pelvicDropDeg.toFixed(1)}°</strong>
        <span class="vf-card-subtitle">Target &lt; 5.5°</span>
      </div>
      <div class="vf-angle-pill">
        <span class="vf-card-subtitle">Left Knee</span>
        <strong class="vf-mono">${report.leftValgusPct > 0 ? '+' : ''}${report.leftValgusPct.toFixed(0)}%</strong>
        <span class="vf-card-subtitle">${report.leftValgusPct > 14 ? 'Valgus' : report.leftValgusPct < -16 ? 'Varus' : 'Neutral'}</span>
      </div>
      <div class="vf-angle-pill">
        <span class="vf-card-subtitle">Right Knee</span>
        <strong class="vf-mono">${report.rightValgusPct > 0 ? '+' : ''}${report.rightValgusPct.toFixed(0)}%</strong>
        <span class="vf-card-subtitle">${report.rightValgusPct > 14 ? 'Valgus' : report.rightValgusPct < -16 ? 'Varus' : 'Neutral'}</span>
      </div>
    </div>
    ${report.findings
      .map(
        (f) => `
      <div class="vf-pain-adj-card">
        <strong>${escapeHtml(f.title)}</strong>
        <div class="vf-card-subtitle">${escapeHtml(f.detail)}</div>
      </div>
    `
      )
      .join('')}
  `;
  modal.classList.remove('vf-hidden');
  modal.setAttribute('aria-hidden', 'false');
}

async function handleRearViewUpload(file) {
  const progWrap = document.getElementById('video-progress-wrap');
  const progBar = document.getElementById('video-progress-bar');
  const progPct = document.getElementById('video-progress-pct');
  const progTxt = document.getElementById('video-progress-text');
  if (progWrap) progWrap.classList.remove('vf-hidden');
  try {
    const report = await analyzeRearViewFile(file, poseService, {
      onProgress: (ratio, cur, total) => {
        const pct = Math.round(ratio * 100);
        if (progBar) progBar.style.width = `${pct}%`;
        if (progPct) progPct.textContent = `${pct}%`;
        if (progTxt) progTxt.textContent = `Analyzing rear-view frame ${cur}/${total}…`;
      }
    });
    if (progWrap) progWrap.classList.add('vf-hidden');
    showRearViewReport(report);
  } catch (err) {
    if (progWrap) progWrap.classList.add('vf-hidden');
    showToast(err && err.message ? err.message : 'Could not analyze rear-view clip.', 'error');
  }
}

async function handleRearViewFrames({ frames, fps }) {
  const progWrap = document.getElementById('video-progress-wrap');
  const progBar = document.getElementById('video-progress-bar');
  const progPct = document.getElementById('video-progress-pct');
  const progTxt = document.getElementById('video-progress-text');
  if (progWrap) progWrap.classList.remove('vf-hidden');
  try {
    const report = await analyzeRearViewFrames(frames, poseService, {
      fps,
      onProgress: (ratio, cur, total) => {
        const pct = Math.round(ratio * 100);
        if (progBar) progBar.style.width = `${pct}%`;
        if (progPct) progPct.textContent = `${pct}%`;
        if (progTxt) progTxt.textContent = `Analyzing rear-view frame ${cur}/${total}…`;
      }
    });
    if (progWrap) progWrap.classList.add('vf-hidden');
    showRearViewReport(report);
  } catch (err) {
    if (progWrap) progWrap.classList.add('vf-hidden');
    showToast(err && err.message ? err.message : 'Could not analyze rear-view recording.', 'error');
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
  const metrics = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight);
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;
  const scoreObj = computeFitScore(metrics, state.bikeType);
  const recs = generateRecommendations(metrics, state.bikeType, state.inseamCm, state.units);

  const lines = [
    `VeloFit Report — ${profile.name} (${state.units === 'metric' ? 'Metric' : 'Imperial'})`,
    `Fit Score: ${scoreObj.score}/100 (${scoreObj.headline})`,
    `Angles: Knee Flexion ${metrics.kneeFlex.toFixed(1)}° | Torso ${metrics.torso.toFixed(1)}° | Shoulder ${metrics.shoulder.toFixed(1)}° | Elbow ${metrics.elbow.toFixed(1)}° | Hip ${metrics.hip.toFixed(1)}°`,
    '',
    'Prioritized Adjustments:'
  ];

  for (const r of recs) {
    lines.push(`Step ${r.stepNumber}. [${r.area}] ${r.headline}`);
    if (r.preventsLabels && r.preventsLabels.length > 0) {
      lines.push(`   Prevents: ${r.preventsLabels.join(', ')}`);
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
      btn.textContent = 'Copied ✓';
      setTimeout(() => {
        btn.textContent = 'Copy Summary';
      }, 1800);
    }
    showToast('Fit summary copied to clipboard.', 'success');
  } else {
    showToast('Could not copy automatically.', 'warning');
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
  opts.push('<option value="__new__">+ Create New Bike…</option>');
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

  // Suggest smart defaults
  const existingSessions =
    bikeSelect.value !== '__new__' ? await storage.listSessions(bikeSelect.value) : [];
  labelInput.value = existingSessions.length === 0 ? 'Baseline Fit' : `Fit Check #${existingSessions.length + 1}`;
  tagSelect.value = existingSessions.length === 0 ? 'before' : 'after';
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
  const saddleInput = document.getElementById('save-saddle-height');
  const notesInput = document.getElementById('save-session-notes');

  try {
    let bikeId = bikeSelect.value;
    if (bikeId === '__new__' || !bikeId) {
      const name = (newBikeInput.value || '').trim();
      if (!name) {
        showToast('Please enter a name for your bike.', 'warning');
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

    const metrics = computeMetrics(state.landmarks, state.photoWidth, state.photoHeight, state.facingRight);
    const scoreObj = computeFitScore(metrics, state.bikeType);
    const recs = generateRecommendations(metrics, state.bikeType, state.inseamCm, 'metric');
    const painRisks = extractPainRisks(recs);

    let compressed = {
      compareImageDataUrl: null,
      thumbnailDataUrl: null,
      photoWidth: state.photoWidth,
      photoHeight: state.photoHeight
    };
    if (state.photoImage) {
      try {
        compressed = await compressPhotoForStorage(state.photoImage);
      } catch (_) {}
    }

    const measurementsMm = {};
    const rawSaddle = parseFloat(saddleInput.value);
    if (Number.isFinite(rawSaddle) && rawSaddle > 0) {
      measurementsMm.saddleHeight =
        state.units === 'metric' ? Math.round(rawSaddle * 10) / 10 : Math.round(rawSaddle * 25.4 * 10) / 10;
    }

    await storage.saveSession({
      bikeId,
      bikeType: state.bikeType,
      label: (labelInput.value || 'Fit Session').trim(),
      tag: tagSelect.value || 'check',
      inseamCm: state.inseamCm,
      facingRight: state.facingRight,
      photoWidth: compressed.photoWidth || state.photoWidth,
      photoHeight: compressed.photoHeight || state.photoHeight,
      thumbnailDataUrl: compressed.thumbnailDataUrl,
      compareImageDataUrl: compressed.compareImageDataUrl,
      landmarks: cloneLandmarks(state.landmarks),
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
    showToast('Fit session saved to your garage!', 'success');
  } catch (err) {
    showToast(err && err.message ? err.message : 'Could not save fit session.', 'error');
  }
}

// =========================================================================
// TAB 3: PAIN & ACHE FINDER (ALL 9 ZONES)
// =========================================================================
function renderPainChips() {
  const wrap = document.getElementById('pain-chips');
  if (!wrap) return;
  wrap.innerHTML = PAIN_DATABASE.map((p) => {
    const active = p.id === state.selectedPainId;
    return `
      <button
        type="button"
        data-testid="pain-chip-${escapeHtml(p.id)}"
        data-pain-id="${escapeHtml(p.id)}"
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
  const p = PAIN_BY_ID[painId] || PAIN_DATABASE[0];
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
  if (mapEl) mapEl.innerHTML = renderInteractivePainMap(state.selectedPainId);
  const card = document.getElementById('pain-detail-card');
  if (!card) return;
  const p = PAIN_BY_ID[state.selectedPainId] || PAIN_DATABASE[0];
  const adjList = typeof p.adjustments === 'function' ? p.adjustments(state.units) : [];
  const rMtb = typeof p.roadVsMtb === 'function' ? p.roadVsMtb(state.units) : '';

  card.innerHTML = `
    <div class="vf-row-between vf-wrap">
      <div>
        <h3 class="vf-card-title" style="font-size:1rem;">${escapeHtml(p.title)}</h3>
        <p class="vf-card-subtitle">${escapeHtml(p.symptoms)}</p>
      </div>
      <span class="vf-badge vf-badge--accent">${escapeHtml(p.severity)}</span>
    </div>

    ${renderPainZoneSvg(p.id)}

    <div class="vf-stack-sm">
      <strong style="font-size:0.8rem;text-transform:uppercase;letter-spacing:0.04em;color:var(--vf-muted);">
        Primary Bike-Fit Causes
      </strong>
      <ul class="vf-pain-causes">
        ${p.causes.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}
      </ul>
    </div>

    <div class="vf-stack-sm">
      <strong style="font-size:0.8rem;text-transform:uppercase;letter-spacing:0.04em;color:var(--vf-muted);">
        Recommended Adjustments (${state.units === 'metric' ? 'Metric' : 'Imperial'})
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
      <strong>Road vs. MTB Note: </strong>
      <span>${escapeHtml(rMtb)}</span>
    </div>
  `;
}

// =========================================================================
// TAB 4: BASELINE CALCULATOR (ALL 6 CARDS)
// =========================================================================
function renderCalculator() {
  const res = computeBaselineCalculator(state.inseamCm, state.shoulderCm, state.bikeType);
  const u = state.units;
  const profile = BIKE_PROFILES[state.bikeType] || BIKE_PROFILES.road_endurance;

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
    'Saddle Height — LeMond (BB to Saddle Top)',
    formatCm(res.lemondSaddleCm, u),
    'Inseam × 0.883 starting baseline; fine-tune via photo knee flexion (25°–35°).'
  );
  setCard(
    'calc-109',
    'Saddle Height — 109% Method (Pedal BDC to Top)',
    formatCm(res.method109Cm, u),
    'Inseam × 1.09 measured along seat tube; accounts for crank length.'
  );
  setCard(
    'calc-crank',
    'Suggested Crank Arm Length',
    formatCrankMm(res.crankMm, u),
    'Shorter cranks open top-of-stroke hip angle and reduce front-knee stress.'
  );
  setCard(
    'calc-bars',
    'Handlebar Width (Road / MTB XC / MTB Trail)',
    `Road ${formatMm(res.roadBarMm, u)} · XC ${formatMmRange(res.mtbXcBarRangeMm[0], res.mtbXcBarRangeMm[1], u)} · Trail ${formatMmRange(res.mtbTrailBarRangeMm[0], res.mtbTrailBarRangeMm[1], u)}`,
    'Road matches shoulder acromion width; MTB adds leverage and control.'
  );
  setCard(
    'calc-stem',
    `Stem Length & Bar Drop (${profile.name})`,
    `Stem ${formatMmRange(res.stemRangeMm[0], res.stemRangeMm[1], u)} · Drop ${formatMmRange(res.barDropRangeMm[0], res.barDropRangeMm[1], u)}`,
    'Adjust stem length only after saddle height & setback are balanced.'
  );
  setCard(
    'calc-frame',
    'Estimated Frame Size',
    `Road ~${formatCm(res.approxFrameCm, u)} · MTB ${res.approxMtbSize}`,
    'Approximate starting point; always verify frame stack & reach geometry.'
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
      if (meta && meta.userEdited) {
        state.userOverridden = true;
        if (state.aiState === 'LOADING_MODEL' || state.aiState === 'DETECTING') {
          setAiBanner(
            'USER_OVERRIDDEN',
            'Keeping your manual pin edits — tap Re-run AI anytime to auto-snap.'
          );
        }
      }
      renderLiveAngles();
      if (state.step === 3) renderReport();
    },
    onUndoStateChange: (canUndo) => {
      const btn = document.getElementById('undo-pin-btn');
      if (btn) btn.disabled = !canUndo;
    }
  });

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

  // Bind Header Units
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
  document.getElementById('ai-heavy-toggle')?.addEventListener('change', (e) => {
    const on = Boolean(e.target.checked);
    setHighAccuracyMode(on);
    showToast(
      on
        ? 'High-Accuracy AI enabled (30 MB model loads on next scan, falls back offline).'
        : 'Fast Offline AI enabled (9.4 MB local model).',
      'info'
    );
  });
  const accModal = document.getElementById('accuracy-modal');
  const openAccModal = () => {
    if (!accModal) return;
    const tapeBox = document.getElementById('painters-tape-diagram');
    if (tapeBox && !tapeBox.innerHTML) tapeBox.innerHTML = renderPaintersTapeSvg();
    accModal.classList.remove('vf-hidden');
    accModal.setAttribute('aria-hidden', 'false');
  };
  const closeAccModal = () => {
    if (!accModal) return;
    accModal.classList.add('vf-hidden');
    accModal.setAttribute('aria-hidden', 'true');
  };
  document.getElementById('open-accuracy-guide-btn')?.addEventListener('click', openAccModal);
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
    cueBox.title = 'Tap for visual placement guide';
  }
  document.getElementById('demo-video-btn')?.addEventListener('click', async () => {
    selectBikeType('indoor_trainer');
    let backdrop = null;
    try {
      const norm = await loadNormalizedImage('./images/cyclist-tape-guide.jpg', 960);
      backdrop = norm.image;
    } catch (_) {}
    const clip = createDynamicDemoClip('indoor_trainer', backdrop);
    activateDynamicClip(
      clip,
      'Dynamic Indoor Trainer Demo (36 frames @ 12 fps) — scrub or tap Play / Jump BDC / TDC.'
    );
  });
  document.getElementById('vid-play-btn')?.addEventListener('click', () => {
    if (!state.dynamicClip || state.dynamicClip.frames.length < 2) return;
    if (state.dynamicPlaying) {
      stopDynamicPlayback();
      return;
    }
    state.dynamicPlaying = true;
    document.getElementById('vid-play-btn').textContent = 'Pause';
    const frames = state.dynamicClip.frames;
    const totalFrames = frames.length;
    const fallbackStepMs = 1000 / Math.max(5, state.dynamicClip.fps || 15);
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
      // Advance smoothly to frame matching playhead timestamp
      if (targetSec < (frames[nextIdx]?.timeSec ?? 0)) nextIdx = 0;
      while (nextIdx + 1 < totalFrames && (frames[nextIdx + 1]?.timeSec ?? (nextIdx + 1) * (fallbackStepMs / 1000)) <= targetSec) {
        nextIdx++;
      }
      if (nextIdx !== state.dynamicFrameIdx) {
        state.dynamicFrameIdx = nextIdx;
        renderDynamicView({ lightweight: true });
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
    state.dynamicFrameIdx = state.dynamicClip.summary.bdcIndex;
    renderDynamicView();
  });
  document.getElementById('vid-jump-tdc')?.addEventListener('click', () => {
    if (!state.dynamicClip?.summary) return;
    stopDynamicPlayback();
    state.dynamicFrameIdx = state.dynamicClip.summary.tdcIndex;
    renderDynamicView();
  });
  document.getElementById('vid-scrubber')?.addEventListener('input', (e) => {
    if (!state.dynamicClip) return;
    stopDynamicPlayback();
    state.dynamicFrameIdx = Number(e.target.value) || 0;
    renderDynamicView();
  });

  // Step 2 controls
  document.getElementById('ai-detect-btn').addEventListener('click', () => runAiDetection({ force: true }));
  document.getElementById('toggle-facing-btn').addEventListener('click', () => {
    if (canvasEditor) canvasEditor.pushUndoSnapshot();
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
    if (canvasEditor) canvasEditor.pushUndoSnapshot();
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

  // Step 1 Video vs Photo Mode Switcher (Above the fold)
  const setCaptureMode = (mode) => {
    const isVid = mode === 'video';
    const vTab = document.getElementById('mode-tab-video');
    const pTab = document.getElementById('mode-tab-photo');
    document.getElementById('capture-video-card')?.classList.toggle('vf-hidden', !isVid);
    document.getElementById('capture-photo-card')?.classList.toggle('vf-hidden', isVid);
    if (vTab) { vTab.classList.toggle('active', isVid); vTab.setAttribute('aria-selected', String(isVid)); }
    if (pTab) { pTab.classList.toggle('active', !isVid); pTab.setAttribute('aria-selected', String(!isVid)); }
  };
  document.getElementById('mode-tab-video')?.addEventListener('click', () => setCaptureMode('video'));
  document.getElementById('mode-tab-photo')?.addEventListener('click', () => setCaptureMode('photo'));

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

  // Initial render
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
