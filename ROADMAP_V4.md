# VeloFit v4.0 — Comprehensive Audit & Transferable Upgrade Blueprint

> **Purpose**: A self-contained, copy-paste-ready engineering & design handoff for upgrading **VeloFit** (`https://github.com/mindire/Bikefitt-MTB`, live at `https://mindire.github.io/Bikefitt-MTB/`). Hand this document directly to any future AI coding session to continue seamlessly with zero lost context.

---

## 1. Current State Snapshot (as of v3.7 / commit `1d3984b`)

- **Live Repo**: `https://github.com/mindire/Bikefitt-MTB` (`main` branch, GitHub Pages, Network-First SW `velofit-shell-v16`).
- **Workspace Paths**: Source at `/home/antigravity/velofit-app/` (13,009 LOC across HTML/CSS/JS + tests); deploy mirror at `/home/antigravity/Bikefit-MTB/` (59 MB total, including vendored 9.4 MB MediaPipe WASM/model).
- **What Works Well**:
  - Offline-first PWA with zero external CDN dependencies and real PNG icons.
  - 5 bike profiles (`road_endurance`, `road_race`, `mtb_xc`, `mtb_trail`, `indoor_trainer`).
  - Dynamic Video mode (native camera upload + solo 5s self-timer → 6s 10 fps direct canvas capture + slow-motion player + BDC/TDC graph + multi-stroke averaging + 3-point temporal smoothing).
  - Local MediaPipe Pose Landmarker in Web Worker + optional High-Accuracy 30 MB toggle.
  - Interactive full-body Pain Map + 4 dedicated IRL close-up images in centered popups.
  - IndexedDB Multi-Bike Garage, Before/After Side-by-Side & Ghost Overlay compare, JSON Backup Export/Import, and zero-leak Metric/Imperial toggle.

---

## 2. Priority Improvements Roadmap (Ordered by Impact)

### Priority 1 — GUI, Visual Craft & Mobile Flow (Biggest UX Win)

**Diagnosed Issues**:
1. **CSS Cascade Bloat (`css/styles.css` is 2,177 lines)**: Contains 3 stacked theme overrides (v2.0 Slate/Blue → v3.2 Vermilion Atelier → v3.3 Forest Pine) plus `!important` modal patches. This causes brittle layouts and accidental style leaks.
2. **Above-the-Fold Friction in Step 1**: Users must scroll past Active Bike, 5 profile cards, Inseam, Dynamic Video, Static Photo, and 3 Rules before reaching actions on small phones.
3. **Duplicate Canvases in Step 2 (Dynamic Mode)**: Renders *both* `#dynamic-video-canvas` (slow-mo player) and `#fit-canvas` (pin editor) vertically stacked.
4. **Duplicate Detail Content in Tab 3 (Pain Finder)**: Shows both the centered `#pain-modal` popup AND the full `#pain-detail-card` below the body map.

**Actionable Spec**:
- **Rewrite `css/styles.css` cleanly (~600 lines max)**: Single unified design system using Forest Pine (`#1b5e3c` light / `#2fb373` dark), warm stone/chalk surfaces, crisp typography with tight display tracking (`-0.025em`) and `tabular-nums`, generous touch targets (`>= 48px`), zero `!important` hacks, zero leftover blue tokens.
- **Redesign Step 1 for Instant Thumb Action (Above the Fold)**:
  - Compact horizontally scrollable **Bike Type pill bar** at top (`Road Endurance`, `Road Race`, `MTB XC`, `MTB Trail`, `Indoor`).
  - Clean 2-tab mode switch: **`Video Fit (Recommended)` | `Static Photo`**, hiding the inactive mode so the primary **Record / Self-Timer** CTA sits immediately visible without scrolling.
  - Move Inseam & Active Bike into a slim collapsible **"Rider Profile (82 cm · Quick Fit) ▾"** strip.
- **Unify Step 2 into One Interactive Canvas**:
  - In Dynamic Video mode, allow scrubbing/playing directly on the main `#fit-canvas` and dragging pins right on the paused BDC (or TDC) frame—eliminating the duplicate second canvas.
- **Clean Up Tab 3 (Pain Finder)**:
  - Keep the **Interactive Full-Body Pain Map** + compact 9-zone pill list as the clean main screen; open the detailed close-up illustration + causes + adjustments strictly inside the centered `#pain-modal` popup (no duplicated card underneath).
- **Visual Action Checklist in Step 3 (Fit Plan)**:
  - Turn adjustment steps into scannable workshop checklist items with directional badges (e.g., `⬆ Raise Saddle +8 mm`, `⬅ Shorten Stem −15 mm`) and tappable checkboxes so riders can wrench step-by-step next to their bike.
  - Add a **Download/Share Fit Card** button that renders a clean PNG summary card (angles + score + adjustments).

---

### Priority 2 — AI Pinpoint Accuracy Upgrades

**Diagnosed Issues**:
1. MediaPipe runs in `runningMode: 'IMAGE'` frame-by-frame during video analysis rather than `runningMode: 'VIDEO'`, missing MediaPipe's native temporal tracking filter.
2. Only 6 landmarks are extracted (stopping at Ankle), discarding **Heel (#29/#30)** and **Foot Index / Toe (#31/#32)** that MediaPipe already computes.
3. No color-assisted locking when riders actually apply bright yellow painter's tape dots.
4. Tilted phones skew **Torso Angle** because horizon reference assumes a perfectly level camera.

**Actionable Spec**:
- **Switch Video Inference to MediaPipe `VIDEO` Mode (`js/pose.worker.mjs`)**: Pass monotonic `timestampMs` to `landmarker.detectForVideo(bitmap, timestampMs)` for smoother, lower-jitter tracking across all 60–72 frames.
- **Extract 8 Landmarks (Add Heel + Foot Index/Toe)**:
  - Update `js/pose-postprocessor.js` to capture `heel` (#29/#30) and `footIndex` (#31/#32).
  - Compute **true biomechanical Ankle Angle** (Knee → Ankle → Foot Index) and **true Ankling Range** across the pedal stroke instead of the current shin-pitch approximation.
- **Painter's Tape Sub-Pixel Auto-Snap (`js/pose-postprocessor.js`)**:
  - Add an optional **"Tape Marker Snap"** mode: inside a 24 px window around each MediaPipe prediction, detect high-saturation yellow/neon HSV pixel clusters and refine the pin to the exact tape centroid (pro-level `±1°` repeatability).
- **Camera Level Indicator (`js/camera.js`)**:
  - Read `DeviceOrientationEvent` (`beta`/`gamma`) inside the camera overlay to turn the horizon line **green when within ±2° of level** and amber when tilted, eliminating torso-angle parallax error.

---

### Priority 3 — Biomechanical Knowledge & Clinical Depth

**Actionable Spec**:
- **Auto-Detect 3 O'Clock Frame (Forward Power Stroke) for KOPS**:
  - In `computeDynamicSummary()` (`js/biomechanics.js`), find the frame halfway between TDC and BDC where `ankle.x` is furthest forward (3 o'clock).
  - Measure **Knee-Over-Pedal-Spindle (KOPS)** offset (horizontal delta between Knee and Foot Index/Pedal Spindle) to give **evidence-based Saddle Fore-Aft recommendations** instead of relying solely on hip angle.
- **Auto-Measure Cadence (RPM) from Video**:
  - Calculate live RPM from timestamps between consecutive BDC peaks (`60 / avgPeriodSec`) and display it in Dynamic Insights—flagging low-cadence grinding (`< 70 RPM` → anterior knee load) vs. high-cadence bouncing (`> 100 RPM`).
- **Dedicated Saddle-Area Close-Up Illustration**:
  - Generate `images/closeup-saddle.jpg` (sit-bone / pelvis contact close-up) so `saddle_area` no longer reuses the full-body image.
- **Optional Rear-View Check (Phase 2)**:
  - Add an optional quick 5s **Rear-View** capture to measure **true lateral pelvic drop** (saddle too high) and **knee tracking wobble** (varus/valgus → cleat float / insole cue).

---

### Priority 4 — Codebase & Test Hygiene

**Actionable Spec**:
- **Single Source of Truth Repo**: Retire the manual copy workflow between `/home/antigravity/velofit-app/` and `/home/antigravity/Bikefit-MTB/`. Work directly inside a single git clone of `mindire/Bikefitt-MTB` (keeping `tests/` and `e2e/` in `.gitignore` or a `dev` branch if you want GitHub Pages tiny).
- **Sync Automated Test Suites**:
  - Update `tests/core.test.mjs` and `e2e/tier1_features.py` for the 5th profile (`indoor_trainer`), Dynamic Video mode, Interactive Pain Map, and centered `#pain-modal` UX.
  - Keep `node --test` and `python3 e2e/run_e2e.py` passing at 100% after every UI refactor.
- **Asset Size Optimization**: Check whether `vendor/mediapipe/wasm/` includes unused non-module classic WASM files (`vision_wasm_internal.*` if only module ES Worker is used) to trim repo size by ~10 MB.

---

## 3. Ready-to-Paste Kickoff Prompt for Your Next Session

When your tokens refresh, start a new session and paste this:

```text
Clone or open https://github.com/mindire/Bikefitt-MTB and read ROADMAP_V4.md.
Execute VeloFit v4.0 in focused phases:
1. Rewrite css/styles.css into a single clean ~600-line Forest Pine mobile-first design system and simplify Step 1 (compact bike pills + Video/Photo toggle above the fold), unify Step 2 into one video+pin canvas, and remove the duplicate card under Tab 3's interactive pain map + popup.
2. Upgrade AI accuracy: MediaPipe VIDEO mode tracking, 8-joint extraction (add Heel & Foot Index for true Ankle Angle), 3 o'clock KOPS fore-aft detection, live RPM cadence, and live camera level bubble.
3. Add a dedicated closeup-saddle.jpg illustration and a Shareable Fit Card PNG export.
Verify on mobile (390x844) & desktop viewports, run tests, and push to main.
```
