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
  ambientDistraction = false,
}) {
  if (blinkRateCpm < 11 || (!isTalking && respirationRpm > 20)) {
    return "COGNITIVE_STRAIN";
  }
  if (
    !isTalking &&
    !ambientDistraction &&
    respirationRpm > 0 &&
    respirationRpm <= 15 &&
    blinkRateCpm >= 14
  ) {
    return "CALM_FLOW";
  }
  return "DEEP_FOCUS";
}

/**
 * Multimodal Optical + Acoustic Sensor Fusion:
 * 1. Speech/Talking Gate: Cross-verifies visual lip/mouth motion against live microphone
 *    vocal-band activity (300-3400 Hz) so quiet talking triggers vocal gating accurately
 *    while silent shadow/facial-hair flicker is suppressed when mic hears silence.
 * 2. Respiration Fusion: Blends camera thoracic breathing pace with 120-850 Hz acoustic
 *    airflow cadence (75% visual + 25% acoustic) or uses acoustic cadence when torso is paused.
 */
export function fuseMultimodalVitals({
  visualTalking = false,
  visualMouthOpenAmount = 0,
  visualRespirationRpm = 0,
  visualRespirationConf = 0,
  acoustic = null,
  micActive = false,
}) {
  if (!micActive || !acoustic || !acoustic.active) {
    return {
      isTalking: Boolean(visualTalking),
      respirationRpm: visualRespirationRpm,
      respirationSource: visualRespirationRpm > 0 ? "optical" : "standby",
      talkingSource: visualTalking ? "optical" : "none",
      ambientDistraction: false,
    };
  }

  const micSpeaking = Boolean(acoustic.isSpeaking);
  const strongOpticalOpening =
    Boolean(visualTalking) && visualMouthOpenAmount >= 0.62;

  let isTalking = false;
  let talkingSource = "none";
  if (micSpeaking && visualTalking) {
    isTalking = true;
    talkingSource = "mic+optical";
  } else if (micSpeaking) {
    isTalking = true;
    talkingSource = "mic";
  } else if (
    strongOpticalOpening &&
    acoustic.rms > acoustic.noiseFloorRms * 1.1
  ) {
    isTalking = true;
    talkingSource = "optical";
  }

  let respirationRpm = visualRespirationRpm;
  let respirationSource = visualRespirationRpm > 0 ? "optical" : "standby";
  const acousticRpm = acoustic.acousticRpm || 0;

  if (!isTalking && acousticRpm > 0) {
    if (visualRespirationRpm > 0) {
      const visualWeight = visualRespirationConf >= 45 ? 0.8 : 0.7;
      respirationRpm =
        Math.round(
          (visualRespirationRpm * visualWeight +
            acousticRpm * (1 - visualWeight)) *
            10,
        ) / 10;
      respirationSource = "fused";
    } else {
      respirationRpm = acousticRpm;
      respirationSource = "acoustic";
    }
  }

  return {
    isTalking,
    respirationRpm,
    respirationSource,
    talkingSource,
    ambientDistraction: Boolean(acoustic.ambientDistraction),
  };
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

export function resolveDisplayStateKey({
  isSessionActive,
  isHumanDetected,
  rawState,
  pulseBpm = 0,
  respirationRpm = 0,
}) {
  if (!isSessionActive) return "STANDBY";
  if (!isHumanDetected) return "OUT_OF_CIRCLE";
  if (
    !rawState ||
    rawState === "STANDBY" ||
    (pulseBpm <= 0 && respirationRpm <= 0)
  ) {
    return "WARMING_UP";
  }
  return rawState;
}
