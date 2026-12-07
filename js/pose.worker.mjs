/**
 * VeloFit ES Module Web Worker for On-Device MediaPipe PoseLandmarker Inference
 *
 * Runs MediaPipe PoseLandmarker (CPU WASM SIMD, runningMode: 'IMAGE') off the main thread
 * using FilesetResolver.forVisionTasks(wasmBaseUrl, true) so vision_wasm_module_internal.{js,wasm}
 * is loaded natively via dynamic ES import().
 */

// Route harmless TFLite Emscripten INFO / delegate logs to console.info
const _origConsoleError = console.error.bind(console);
console.error = (...args) => {
  if (typeof args[0] === 'string' && /^(?:INFO:|WARNING:\s*Created TensorFlow Lite)/i.test(args[0])) {
    console.info(...args);
    return;
  }
  _origConsoleError(...args);
};

function hasWorkerWebGL2() {
  try {
    return typeof OffscreenCanvas !== 'undefined' && Boolean(new OffscreenCanvas(1, 1).getContext('webgl2'));
  } catch {
    return false;
  }
}

let landmarker = null;
let currentRunningMode = 'IMAGE';
let lastVideoTimestampMs = -1;
let videoClockOffsetMs = 0;

function toPlainLandmarks(nested) {
  if (!Array.isArray(nested)) return [];
  return nested.map((pose) =>
    Array.isArray(pose)
      ? pose.map((lm) => ({
          x: lm.x,
          y: lm.y,
          z: lm.z,
          visibility: lm.visibility,
          presence: lm.presence,
        }))
      : []
  );
}

self.addEventListener('message', async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  const { id, type } = msg;

  try {
    if (type === 'init') {
      const { visionBundleUrl, wasmBaseUrl, modelBuffer } = msg;
      if (!visionBundleUrl || !wasmBaseUrl || !modelBuffer) {
        throw new Error('Missing required init parameters (visionBundleUrl, wasmBaseUrl, modelBuffer).');
      }

      if (landmarker) {
        try {
          landmarker.close();
        } catch {
          // Ignore prior instance close errors
        }
        landmarker = null;
      }

      const { FilesetResolver, PoseLandmarker } = await import(visionBundleUrl);
      const fileset = await FilesetResolver.forVisionTasks(wasmBaseUrl, true);
      const modelBytes =
        modelBuffer instanceof Uint8Array
          ? modelBuffer
          : new Uint8Array(modelBuffer);

      const baseCfg = {
        runningMode: 'IMAGE',
        numPoses: 1,
        minPoseDetectionConfidence: 0.35,
        minPosePresenceConfidence: 0.35,
        minTrackingConfidence: 0.35,
        outputSegmentationMasks: false,
      };

      let activeDelegate = null;
      if (hasWorkerWebGL2()) {
        try {
          landmarker = await PoseLandmarker.createFromOptions(fileset, {
            ...baseCfg,
            baseOptions: {
              modelAssetBuffer: modelBytes.slice(),
              delegate: 'GPU',
            },
          });
          activeDelegate = 'GPU';
        } catch {
          landmarker = null;
          activeDelegate = null;
        }
      }

      if (!landmarker) {
        landmarker = await PoseLandmarker.createFromOptions(fileset, {
          ...baseCfg,
          baseOptions: {
            modelAssetBuffer: modelBytes,
            delegate: 'CPU',
          },
        });
        activeDelegate = 'CPU';
      }
      currentRunningMode = 'IMAGE';
      lastVideoTimestampMs = -1;
      videoClockOffsetMs = 0;

      self.postMessage({ id, type: 'init:ok', delegate: activeDelegate });
      return;
    }

    if (type === 'detect') {
      const { bitmap, timestampMs, useVideoMode, resetVideoTrack } = msg;
      try {
        if (!landmarker) {
          throw new Error('PoseLandmarker is not initialized.');
        }
        if (!bitmap || !(bitmap.width > 0 && bitmap.height > 0)) {
          throw new Error('Invalid image bitmap dimensions (width and height must be > 0).');
        }

        const wantVideo = Boolean(useVideoMode) && Number.isFinite(timestampMs);
        const targetMode = wantVideo ? 'VIDEO' : 'IMAGE';

        if (wantVideo && resetVideoTrack) {
          videoClockOffsetMs = Math.max(videoClockOffsetMs + 5000, lastVideoTimestampMs + 5000);
          if (currentRunningMode === 'VIDEO' && typeof landmarker.setOptions === 'function') {
            await landmarker.setOptions({ runningMode: 'IMAGE' });
            await landmarker.setOptions({ runningMode: 'VIDEO' });
          }
        }

        if (currentRunningMode !== targetMode && typeof landmarker.setOptions === 'function') {
          await landmarker.setOptions({ runningMode: targetMode });
          currentRunningMode = targetMode;
          if (targetMode === 'VIDEO' && !resetVideoTrack) {
            videoClockOffsetMs = Math.max(videoClockOffsetMs, lastVideoTimestampMs + 100);
          }
        }

        let raw;
        if (currentRunningMode === 'VIDEO' && typeof landmarker.detectForVideo === 'function') {
          const safeTs = Math.max(videoClockOffsetMs + Math.round(timestampMs), lastVideoTimestampMs + 1);
          lastVideoTimestampMs = safeTs;
          raw = landmarker.detectForVideo(bitmap, safeTs);
        } else {
          raw = landmarker.detect(bitmap);
        }

        const result = {
          landmarks: toPlainLandmarks(raw?.landmarks),
          worldLandmarks: toPlainLandmarks(raw?.worldLandmarks),
        };
        self.postMessage({ id, type: 'detect:ok', result });
      } finally {
        try {
          bitmap?.close?.();
        } catch {
          // Ignore close errors
        }
      }
      return;
    }

    if (type === 'dispose') {
      try {
        landmarker?.close?.();
      } finally {
        landmarker = null;
      }
      self.postMessage({ id, type: 'dispose:ok' });
      return;
    }

    throw new Error(`Unknown worker message type: ${String(type)}`);
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      name: err?.name || 'Error',
      message: err?.message || String(err),
    });
  }
});
