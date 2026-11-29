import { ANATOMICAL_LANDMARKS, clampHeadRatio } from "./framingGeometry.js";

export function isPulseReady({
  isMeasuring,
  pulseConfidence = 0,
  threshold = 40,
}) {
  return Boolean(isMeasuring && pulseConfidence >= threshold);
}

export function getRespPhaseLabel({ isAligned, respWave = 0 }) {
  if (!isAligned) return "Standby";
  if (respWave > 0.15) return "Inhale (Rising)";
  if (respWave < -0.15) return "Exhale (Falling)";
  return "Hold / Neutral";
}

export function classifyOpticalCognitiveState({
  blinkRateCpm = 16,
  respirationRpm = 14,
  isTalking = false,
}) {
  if (blinkRateCpm < 11 || (!isTalking && respirationRpm > 20)) {
    return "COGNITIVE_STRAIN";
  }
  if (!isTalking && respirationRpm > 0 && respirationRpm <= 15 && blinkRateCpm >= 14) {
    return "CALM_FLOW";
  }
  return "DEEP_FOCUS";
}

export function getStressIndexFromState(cognitiveState) {
  if (cognitiveState === "COGNITIVE_STRAIN") return 80;
  if (cognitiveState === "DEEP_FOCUS") return 45;
  return 20;
}

export function normalizeCalibrationProfile(acc = {}) {
  const avg = (arr, fallback) =>
    Array.isArray(arr) && arr.length > 0
      ? arr.reduce((a, b) => a + b, 0) / arr.length
      : fallback;

  const clampedRatio = clampHeadRatio(avg(acc.ratios, 1.35));
  const avgWidth = Math.round(avg(acc.widths, 120));
  const avgShoulder = Math.round(avg(acc.shoulders, 260));

  return {
    headRatio: clampedRatio,
    headWidthPx: avgWidth,
    headHeightPx: Math.round(avgWidth * clampedRatio),
    shoulderSpan: avgShoulder,
    ...ANATOMICAL_LANDMARKS,
  };
}

export function computeReconnectDelayMs(attempt, baseMs = 1500, maxMs = 15000) {
  const safeAttempt = Math.max(0, Math.floor(Number(attempt) || 0));
  return Math.min(maxMs, baseMs * Math.pow(2, Math.min(safeAttempt, 6)));
}
