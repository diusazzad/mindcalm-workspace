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
  fuseMultimodalVitals,
  getStressIndexFromState,
  normalizeCalibrationProfile,
  computeReconnectDelayMs,
  resolveDisplayStateKey,
} from "../src/utils/vitalsHelpers.js";
import { OpticalEngine } from "../src/services/opticalEngine.js";
import { AcousticEngine } from "../src/services/acousticEngine.js";

function createSyntheticFaceBuffer(width = 320, height = 240, options = {}) {
  const buf = new Uint8ClampedArray(width * height * 4);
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
  const foreheadGreen = options.foreheadGreen ?? 150;
  paintRect(115, 36, 205, 156, 210, foreheadGreen, 120);
  // Wider shoulder flare below chin (w ~ 180)
  paintRect(70, 164, 250, 216, 210, 150, 120);

  if (options.mouthRgb) {
    const [mr, mg, mb] = options.mouthRgb;
    // Mouth ROI sits roughly at x: 115 + 90*0.26..0.74 (138..182), y: 36 + 120*0.78..0.96 (129..151)
    paintRect(136, 128, 184, 152, mr, mg, mb);
  }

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
    assert.equal(
      isPulseReady({ isMeasuring: true, pulseConfidence: 30 }),
      false,
    );
    assert.equal(
      isPulseReady({ isMeasuring: true, pulseConfidence: 40 }),
      true,
    );
    assert.equal(
      isPulseReady({ isMeasuring: false, pulseConfidence: 90 }),
      false,
    );

    assert.equal(
      getRespPhaseLabel({ isAligned: false, respWave: 0.5 }),
      "Standby",
    );
    assert.equal(
      getRespPhaseLabel({ isAligned: true, respWave: 0.4 }),
      "Inhale (Rising)",
    );
    assert.equal(
      getRespPhaseLabel({ isAligned: true, respWave: -0.4 }),
      "Exhale (Falling)",
    );
    assert.equal(
      getRespPhaseLabel({ isAligned: true, respWave: 0.0 }),
      "Hold / Neutral",
    );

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
    assert.equal(
      resolveDisplayStateKey({
        isSessionActive: false,
        isHumanDetected: true,
        rawState: "CALM_FLOW",
      }),
      "STANDBY",
    );
    assert.equal(
      resolveDisplayStateKey({
        isSessionActive: true,
        isHumanDetected: false,
        rawState: "CALM_FLOW",
      }),
      "OUT_OF_CIRCLE",
    );
    assert.equal(
      resolveDisplayStateKey({
        isSessionActive: true,
        isHumanDetected: true,
        rawState: "CALM_FLOW",
        pulseBpm: 0,
        respirationRpm: 0,
      }),
      "WARMING_UP",
    );
    assert.equal(
      resolveDisplayStateKey({
        isSessionActive: true,
        isHumanDetected: true,
        rawState: "DEEP_FOCUS",
        pulseBpm: 72,
        respirationRpm: 14,
      }),
      "DEEP_FOCUS",
    );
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
    assert.ok(
      result.rois?.leftEye && result.rois?.nose && result.rois?.shoulders,
    );
    assert.ok(
      result.pulseConfidence < 40,
      "First frame should remain in warm-up gating",
    );

    const frameRgb = engine.getLastFrameRgb();
    assert.ok(frameRgb && frameRgb.width === 320 && frameRgb.height === 240);
    assert.equal(frameRgb.rgb.length, 320 * 240 * 3);

    let warmed = result;
    for (let i = 1; i <= 32; i++) {
      const greenOsc = 150 + Math.round(Math.sin(i * 0.35) * 3);
      const frame = createSyntheticFaceBuffer(320, 240, {
        foreheadGreen: greenOsc,
      });
      warmed = engine.processPixelBuffer(frame, 320, 240, 1000 + i * 33);
      assert.ok(
        Math.abs(warmed.ppgWave) < 0.95,
        "PPG waveform should stay smooth without clipping at ±1.0",
      );
    }
    assert.ok(
      warmed.pulseConfidence >= 40,
      "Confidence should unlock after 30-frame PPG buffer fill",
    );
  });

  test("OpticalEngine adaptive mouth baseline prevents facial-hair false positives while detecting real speech/openings", () => {
    const engine = new OpticalEngine();
    // Simulate resting face with dark beard/mustache shadow around mouth ROI (R=60, G=45, B=40)
    const beardedRest = createSyntheticFaceBuffer(320, 240, {
      mouthRgb: [60, 45, 40],
    });
    for (let i = 0; i < 10; i++) {
      const res = engine.processPixelBuffer(
        beardedRest,
        320,
        240,
        2000 + i * 33,
      );
      assert.equal(
        res.isTalking,
        false,
        "Resting dark mouth shadow must not trigger MOUTH OPEN",
      );
    }

    // Sudden inner-mouth cavity darkening should trigger MOUTH OPEN
    const mouthOpen = createSyntheticFaceBuffer(320, 240, {
      mouthRgb: [15, 12, 12],
    });
    const openRes = engine.processPixelBuffer(mouthOpen, 320, 240, 2500);
    assert.equal(
      openRes.isTalking,
      true,
      "Dynamic mouth darkening relative to baseline should trigger MOUTH OPEN",
    );
  });

  test("AcousticEngine separates silence, vocal speech formants, and breath airflow cadence", () => {
    const acoustic = new AcousticEngine();
    const fftSize = 1024;
    const sampleRate = 48000;
    const binHz = sampleRate / fftSize; // ~46.875 Hz/bin

    // 1. Quiet baseline frame
    const quietTime = new Float32Array(fftSize).fill(0.002);
    const quietFreq = new Uint8Array(fftSize / 2).fill(5);
    const quietSnap = acoustic.analyzeFrame({
      timeDomain: quietTime,
      frequencyBins: quietFreq,
      sampleRate,
      fftSize,
      nowMs: 1000,
    });
    assert.equal(quietSnap.isSpeaking, false);
    assert.equal(quietSnap.acousticState, "SILENT");

    // 2. Vocal formant frame (strong harmonic peak in 300-3400 Hz band + RMS > 0.05)
    const speechTime = new Float32Array(fftSize);
    for (let i = 0; i < fftSize; i++) {
      speechTime[i] = 0.08 * Math.sin((2 * Math.PI * 500 * i) / sampleRate);
    }
    const speechFreq = new Uint8Array(fftSize / 2).fill(12);
    const vocalBin = Math.round(500 / binHz);
    const harmonicBin = Math.round(1000 / binHz);
    speechFreq[vocalBin] = 220;
    speechFreq[vocalBin + 1] = 175;
    speechFreq[harmonicBin] = 180;
    for (let k = Math.round(320 / binHz); k <= Math.round(2200 / binHz); k++) {
      if (speechFreq[k] < 60) speechFreq[k] = 55;
    }

    const speechSnap = acoustic.analyzeFrame({
      timeDomain: speechTime,
      frequencyBins: speechFreq,
      sampleRate,
      fftSize,
      nowMs: 1200,
    });
    assert.equal(speechSnap.isSpeaking, true);
    assert.equal(speechSnap.acousticState, "SPEECH_ACTIVE");

    // Wait past 450ms speech hangover and feed two soft breath airflow peaks spaced 4000ms apart (15.0 RPM)
    const breathFreq = new Uint8Array(fftSize / 2).fill(8);
    for (let k = Math.round(150 / binHz); k <= Math.round(750 / binHz); k++) {
      breathFreq[k] = 110;
    }
    const breathTime = new Float32Array(fftSize).fill(0.014);

    // Let speech hangover clear cleanly
    acoustic.analyzeFrame({
      timeDomain: quietTime,
      frequencyBins: quietFreq,
      sampleRate,
      fftSize,
      nowMs: 1800,
    });

    // Simulate two soft inhale/exhale cycles at t=3000..4200 and t=7000..8200
    for (let t = 2000; t <= 9000; t += 100) {
      const isBreathPeak = (t >= 2800 && t <= 3300) || (t >= 6800 && t <= 7300);
      acoustic.analyzeFrame({
        timeDomain: isBreathPeak ? breathTime : quietTime,
        frequencyBins: isBreathPeak ? breathFreq : quietFreq,
        sampleRate,
        fftSize,
        nowMs: t,
      });
    }
    const postBreath = acoustic.analyzeFrame({
      timeDomain: breathTime,
      frequencyBins: breathFreq,
      sampleRate,
      fftSize,
      nowMs: 7400,
    });
    assert.ok(
      postBreath.acousticRpm >= 12 && postBreath.acousticRpm <= 18,
      `Expected acoustic breath cadence near 15 RPM, got ${postBreath.acousticRpm}`,
    );
  });

  test("fuseMultimodalVitals cross-verifies vocal gating and blends acoustic breath cadence", () => {
    // Silent mic should damp noisy partial visual mouth flicker
    const damped = fuseMultimodalVitals({
      visualTalking: true,
      visualMouthOpenAmount: 0.35,
      visualRespirationRpm: 14.0,
      visualRespirationConf: 70,
      micActive: true,
      acoustic: {
        active: true,
        isSpeaking: false,
        rms: 0.005,
        noiseFloorRms: 0.008,
        acousticRpm: 16.0,
        ambientDistraction: false,
      },
    });
    assert.equal(damped.isTalking, false);
    assert.equal(damped.respirationSource, "fused");
    assert.equal(damped.respirationRpm, 14.4); // 14*0.8 + 16*0.2

    // Mic + optical agreement confirms vocal gating
    const verified = fuseMultimodalVitals({
      visualTalking: true,
      visualMouthOpenAmount: 0.75,
      visualRespirationRpm: 15.0,
      visualRespirationConf: 40,
      micActive: true,
      acoustic: {
        active: true,
        isSpeaking: true,
        rms: 0.06,
        noiseFloorRms: 0.008,
        acousticRpm: 15.0,
        ambientDistraction: false,
      },
    });
    assert.equal(verified.isTalking, true);
    assert.equal(verified.talkingSource, "mic+optical");
  });
});
