# VeloFit v5.5 — On-Device 30fps Video & Photo Bike Fitter (PWA)

Live App: **https://mindire.github.io/Bikefitt-MTB/**

An evidence-based, offline-first Progressive Web App for fitting **Road**, **MTB**, and **Indoor / Spin** bikes privately on-device with native **30 fps × 7 s (210-frame)** motion tracking, calibrated clinical adjustments, multi-bike comparison history, and 5-language localization.

## Features

- **Native 30 fps Video Tracking & Physics Engine**
  - On-device MediaPipe `PoseLandmarker` running in `VIDEO` mode via Web Worker (WebGL2 **GPU** delegate with automatic **CPU** fallback, 30 MB Heavy Pro model cached offline with local Full model fallback).
  - Live progress telemetry with active engine/delegate badge, ETA countdown, and instant AbortSignal **Cancel**.
  - **Multi-frame Viterbi leg-lock solver** resolving consecutive left/right leg swaps across frames, **2-pass Kåsa crank-circle physics** & shin-checked **Auto-Crank `mm/px` scaling**, zero-phase **Savitzky-Golay** smoothing, and **3-point parabolic sub-frame extrema** for true Peak Extension (BDC) and Peak Flexion / Closed Hip (TDC).
  - Compact **Tracking Quality** strip reporting model/delegate, crank orbit fit %, Viterbi/physics fixes, scale source, and tape lock rate.
- **Indoor Yellow-Tape Tracker & Placement Guide**
  - Optional 4-dot indoor-LED HSV + chroma-dominance + 4-connected BFS compact-blob tracker with temporal velocity prediction leashed to MediaPipe anchors, paired with an interactive step-by-step visual guide.
- **Interactive Pin Editor & Decoupled Calibration**
  - Unified aspect-preserving Step 2 canvas with dashed crank-orbit overlay, `tapeLocked` pin halos, Safari-safe **2.2× magnifier loupe**, multi-frame pin propagation (`Hip`, `Shoulder`, `Elbow`, `Wrist`, plus optional `Knee`/`Ankle` toggle) with cross-frame Undo reversal, and decoupled **Bike-Plane Calibration** (**Wheel Rim**, **Axles**, **Floor Level**, **Crank**).
- **5 Bike Disciplines & Clinical Biomechanics**
  - Distinct targets & deadbands for **Road — Endurance**, **Road — Race / Aero**, **MTB — Cross-Country (XC)**, **MTB — Trail / Enduro** (including **Standing Attack Position** photo mode & suspension sag context), and **Indoor Trainer / Spin**.
  - Detects **Masked High Saddle** toe-down compensation, **Unstable Ankle / Heel Drop**, informational **Knee-to-Spindle Offset** with Hands-Off Balance Test prompt, and **Quantified 7 s Rear-View Alignment** (pelvic rocking + lateral Valgus/Varus knee excursion in mm with seatpost-dot or gravity-sensor roll cancellation).
- **5 Languages, Dual Units, Garage & Pain Finder**
  - Full UI parity in **English (`EN`)**, **Nederlands (`NL`)**, **Deutsch (`DE`)**, **Français (`FR`)**, and **Español (`ES`)** with reactive **Metric (`mm` / `cm`) ↔ Imperial (`in` + `1/16"`)** switching.
  - IndexedDB **Multi-Bike Garage** with **Side-by-Side** & **Ghost Skeleton Overlay** before/after comparison, versioned JSON backup export/import, interactive **9-Zone Pain & Ache Finder**, and synced **Baseline Setup Calculator**.

## Run Locally

Serve the repository over HTTP/HTTPS (ES modules, Web Workers, and Service Workers require a server):

```bash
python3 -m http.server 8080
```

Then open `http://localhost:8080` in your browser.

## Install on iPhone or Android

1. Open **https://mindire.github.io/Bikefitt-MTB/** (or any HTTPS static host).
2. **iPhone (Safari)**: Tap **Share** → **Add to Home Screen**.
3. **Android (Chrome)**: Tap **Install App** (or menu → **Add to Home screen**).

## Run Unit Tests

Requires **Node.js 22+**:

```bash
node --test tests/*.test.mjs
```

## Project Structure

```text
.
├── index.html              # 3-step Wizard, Garage, Pain Finder & Calculator UI
├── manifest.json           # PWA manifest (Forest Pine palette)
├── sw.js                   # Offline-first Service Worker & AI model cache
├── css/styles.css          # Single unified responsive stylesheet
├── js/
│   ├── app.js              # Application controller & state/DOM wiring
│   ├── video-analyzer.js   # 30 fps frame extraction, Viterbi solver, crank physics & BFS tape snap
│   ├── biomechanics.js     # Angle metrics, stroke extrema, fit score & calibration engine
│   ├── canvas-editor.js    # Interactive pin canvas, loupe, crank orbit & calibration overlay
│   ├── pose-service.js     # Worker/main-thread MediaPipe lifecycle, offline cache & delegate info
│   ├── pose.worker.mjs     # Dedicated ES Module inference Web Worker
│   ├── pose-postprocessor.js # Side lock, facing detection & anatomical landmark mapping
│   ├── camera.js           # Zero-crop 30 fps solo camera studio & roll leveler
│   ├── diagrams.js         # Interactive full-body pain SVG map & tape video guide
│   ├── history-ui.js       # Multi-bike garage, ghost overlay & before/after comparisons
│   ├── storage.js          # IndexedDB persistence & schema-validated JSON backup/restore
│   ├── kb.js               # Discipline targets, pain zones & anatomical cues
│   ├── i18n.js / i18n-locales.js # 5-language runtime & localization dictionaries
│   ├── units.js            # Metric / Imperial formatting & conversions
│   └── demo-generator.js   # Synthetic demo rider generator
├── images/ & icons/        # Anatomical/pain illustrations & PWA icons
├── vendor/mediapipe/       # Vendored WASM runtime & local Pose Landmarker model
└── tests/                  # Node unit test suites & pose fixtures
```
