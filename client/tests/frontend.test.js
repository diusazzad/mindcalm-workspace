import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  ANATOMICAL_LANDMARKS,
  clampHeadRatio,
  computeDynamicGuideDimensions,
  analyzeSkinMorphology,
} from "../src/utils/framingGeometry.js";
import {
  isPulseReady,
  getRespPhaseLabel,
  classifyOpticalCognitiveState,
  getStressIndexFromState,
  normalizeCalibrationProfile,
  computeReconnectDelayMs,
} from "../src/utils/vitalsHelpers.js";
import { OpticalEngine } from "../src/services/opticalEngine.js";

function createSyntheticFaceBuffer(width = 320, height = 240) {
  const buf = new Uint8ClampedArray(width * height * 4);
  // Warm skin RGB roughly maps into YCbCr skin gamut: R=210, G=150, B=120
  const paintRect = (x0, y0, x1, y1, r, g, b) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
        const idx = (y * width + x) * 4;
        buf[idx] = r;
        buf[idx + 1] = g;
        buf[idx + 2] = b;
        buf[idx + 3] = 255;
      }
    }
  };

  // Face oval block centered horizontally (w ~ 90, h ~ 120)
  paintRect(115, 36, 205, 156, 210, 150, 120);
  // Wider shoulder flare below chin (w ~ 180)
  paintRect(70, 164, 250, 216, 210, 150, 120);

  return buf;
}

describe("Frontend Framing Geometry & Vitals Helpers", () => {
  test("clampHeadRatio enforces anatomical 1.25 - 1.45 bounds", () => {
    assert.equal(clampHeadRatio(0.9), 1.25);
    assert.equal(clampHeadRatio(1.364), 1.36);
    assert.equal(clampHeadRatio(2.1), 1.45);
    assert.equal(clampHeadRatio(Number.NaN), 1.35);
  });

  test("computeDynamicGuideDimensions scales cleanly from calibration profile or live faceBox", () => {
    const fromProfile = computeDynamicGuideDimensions({
      calibratedProfile: { headRatio: 1.4, headWidthPx: 140 },
    });
    assert.equal(fromProfile.guideWidth, 161);
    assert.equal(fromProfile.guideHeight, Math.round(161 * 1.4));

    const fromBox = computeDynamicGuideDimensions({
      faceBox: { w: 120, h: 162 },
    });
    assert.equal(fromBox.headRatio, 1.35);
    assert.equal(fromBox.guideWidth, 138);
  });

  test("analyzeSkinMorphology detects centered face and shoulder flare from RGBA buffer", () => {
    const pixels = createSyntheticFaceBuffer(320, 240);
    const morph = analyzeSkinMorphology(pixels, 320, 240);

    assert.equal(morph.detected, true);
    assert.ok(morph.faceW >= 55 && morph.faceW <= 180);
    assert.ok(morph.headRatio >= 1.25 && morph.headRatio <= 1.45);
    assert.ok(morph.shoulderSpan >= morph.faceW * 2.0);
  });

  test("vitalsHelpers enforce warm-up confidence gating and talking-aware cognitive states", () => {
    assert.equal(isPulseReady({ isMeasuring: true, pulseConfidence: 30 }), false);
    assert.equal(isPulseReady({ isMeasuring: true, pulseConfidence: 40 }), true);
    assert.equal(isPulseReady({ isMeasuring: false, pulseConfidence: 90 }), false);

    assert.equal(getRespPhaseLabel({ isAligned: false, respWave: 0.5 }), "Standby");
    assert.equal(getRespPhaseLabel({ isAligned: true, respWave: 0.4 }), "Inhale (Rising)");
    assert.equal(getRespPhaseLabel({ isAligned: true, respWave: -0.4 }), "Exhale (Falling)");
    assert.equal(getRespPhaseLabel({ isAligned: true, respWave: 0.0 }), "Hold / Neutral");

    assert.equal(
      classifyOpticalCognitiveState({
        blinkRateCpm: 8,
        respirationRpm: 14,
        isTalking: false,
      }),
      "COGNITIVE_STRAIN",
    );
    // Talking should gate high respiratory artifacts instead of flagging strain
    assert.equal(
      classifyOpticalCognitiveState({
        blinkRateCpm: 16,
        respirationRpm: 24,
        isTalking: true,
      }),
      "DEEP_FOCUS",
    );
    assert.equal(
      classifyOpticalCognitiveState({
        blinkRateCpm: 16,
        respirationRpm: 13.5,
        isTalking: false,
      }),
      "CALM_FLOW",
    );
    assert.equal(getStressIndexFromState("COGNITIVE_STRAIN"), 80);
    assert.equal(computeReconnectDelayMs(0), 1500);
    assert.equal(computeReconnectDelayMs(1), 3000);
    assert.equal(computeReconnectDelayMs(2), 6000);
    assert.equal(computeReconnectDelayMs(5), 15000);
  });

  test("normalizeCalibrationProfile averages scan samples with landmark defaults", () => {
    const profile = normalizeCalibrationProfile({
      ratios: [1.3, 1.4],
      widths: [110, 130],
      shoulders: [250, 270],
    });
    assert.equal(profile.headRatio, 1.35);
    assert.equal(profile.headWidthPx, 120);
    assert.equal(profile.shoulderSpan, 260);
    assert.equal(profile.eyeLevelPct, ANATOMICAL_LANDMARKS.eyeLevelPct);
  });

  test("OpticalEngine processes synthetic RGBA frames cleanly without DOM dependencies", () => {
    const engine = new OpticalEngine();
    const pixels = createSyntheticFaceBuffer(320, 240);
    const result = engine.processPixelBuffer(pixels, 320, 240, 1000);

    assert.ok(result);
    assert.equal(result.faceDetected, true);
    assert.equal(result.isAligned, true);
    assert.ok(result.pulseBpm >= 50 && result.pulseBpm <= 120);
    assert.ok(result.respirationRpm >= 8 && result.respirationRpm <= 25);
    assert.ok(result.rois?.leftEye && result.rois?.nose && result.rois?.shoulders);
    assert.ok(result.pulseConfidence < 40, "First frame should remain in warm-up gating");

    let warmed = result;
    for (let i = 1; i <= 32; i++) {
      warmed = engine.processPixelBuffer(pixels, 320, 240, 1000 + i * 33);
    }
    assert.ok(warmed.pulseConfidence >= 40, "Confidence should unlock after 30-frame PPG buffer fill");
  });
});
