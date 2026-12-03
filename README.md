# VeloFit v2.0 — On-Device AI Photo Bike Fitter (iPhone & Android PWA)

An evidence-based, offline-first Progressive Web App (PWA) for fitting **Road Bikes** (Endurance & Race/Aero) and **Mountain Bikes** (Cross-Country & Trail/Enduro) from a single side-profile photo taken by yourself (5s/10s/15s self-timer) or a friend.

## What's Inside
- **On-Device AI Joint Auto-Detection**: Locally vendored MediaPipe Pose Landmarker (`@mediapipe/tasks-vision`, WASM SIMD Web Worker) automatically detects and snaps all 6 anatomical landmarks (*Wrist, Elbow, Shoulder, Hip, Knee, Ankle*), detects left/right facing direction, and scores pin confidence — **100% private and on-device** with instant manual fallback offline.
- **Aspect-Preserving Photo Editor**: Handles portrait and landscape phone photos without distortion, featuring a Safari-safe **2.2× magnifier loupe**, bony landmark cues, D-pad & keyboard micro-nudging, and Undo.
- **Instant Metric / Imperial Switch**: Toggle `Metric (mm / cm)` ↔ `Imperial (in + nearest 1/16")` across every angle, adjustment, pain card, comparison table, and calculator output.
- **Clinical Pain & Ache Prevention**: Covers all **9 cycling pain zones** (*Anterior, Posterior, Lateral, and Medial Knee; Lower Back; Neck & Shoulders; Hands & Wrists; Saddle Area; Hot Foot & Achilles*). Clicking any `Prevents` badge on your Fit Plan jumps straight to the matching guide.
- **Multi-Bike Garage & Before/After Fit History**: Save multiple Road & MTB bikes in IndexedDB, track sessions with compressed photos, compare **Side-by-Side** or via **Ghost Skeleton Overlay** with opacity slider, inspect angle/score/measurement deltas and resolved pain risks, and export/import versioned JSON backups.

## Run Locally
Serve `/home/antigravity/velofit-app/` over HTTP/HTTPS (ES modules & Service Workers require a server):
```bash
python3 -m http.server 8080 --directory /home/antigravity/velofit-app
```

## Install on iPhone or Android
1. Deploy this folder to any HTTPS static host (Netlify Drop, Vercel, Cloudflare Pages, or GitHub Pages).
2. **iPhone (Safari)**: Open the URL → tap **Share** → **Add to Home Screen**.
3. **Android (Chrome)**: Open the URL → tap **Install App** (or menu → **Add to Home screen**).

## Run Tests
```bash
# Unit tests (Biomechanics, KB, Units, Pose Post-Processor, Storage)
node --test tests/core.test.mjs tests/pose.test.mjs tests/storage.test.mjs

# End-to-End Playwright tests (Chromium + WebKit)
python3 e2e/run_e2e.py
```
