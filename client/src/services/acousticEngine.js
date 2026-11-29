/**
 * Ephemeral In-RAM Web Audio Acoustic & Respiratory Airflow Telemetry Engine.
 *
 * Biomedical & Ergonomic Features:
 * 1. Zero-Storage Privacy: Reads transient AnalyserNode FFT/time-domain arrays in RAM only.
 *    No MediaRecorder, no audio buffers saved, no network transmission.
 * 2. Spectral Band Separation:
 *    - Breath / Airflow Band (120 - 850 Hz): Soft exhalation / sigh airflow cadence.
 *    - Vocal Formant Band (300 - 3400 Hz) + Spectral Tonality Ratio: Distinguishes
 *      real human speech from steady background fan hum or desk clicks.
 * 3. Adaptive Ambient Noise Floor: Slowly tracks room baseline so steady HVAC/fan noise
 *    does not trigger false vocal or breath alerts.
 * 4. Acoustic Breath Cycle Tracking: Extracts airflow envelope & breath cadence (RPM)
 *    during quiet breathing windows for multimodal fusion with camera thoracic sensing.
 */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export class AcousticEngine {
  constructor() {
    this.reset();
  }

  reset() {
    this.noiseFloorRms = 0.008;
    this.lastSpeechMs = 0;
    this.isSpeaking = false;
    this.smoothedBreathEnv = 0;
    this.breathHistory = [];
    this.breathIntervalsMs = [];
    this.lastBreathPeakMs = 0;
    this.acousticRpm = 0;
    this.peakRmsSinceStart = 0.02;
  }

  /**
   * Pure DSP analyzer decoupled from DOM/AudioContext for deterministic unit testing.
   *
   * @param {Object} params
   * @param {Float32Array|Uint8Array|number[]} params.timeDomain - Normalized [-1..1] or byte [0..255] samples
   * @param {Uint8Array|Float32Array|number[]} params.frequencyBins - FFT byte magnitudes [0..255] (preferred) or dB
   * @param {number} [params.sampleRate=48000]
   * @param {number} [params.fftSize=1024]
   * @param {number} [params.nowMs=Date.now()]
   */
  analyzeFrame({
    timeDomain,
    frequencyBins,
    sampleRate = 48000,
    fftSize = 1024,
    nowMs = Date.now(),
  }) {
    if (!timeDomain || timeDomain.length === 0) {
      return this._idleSnapshot();
    }

    // 1. Compute RMS & dBFS from time-domain frame
    let sumSq = 0;
    const isByteTime = timeDomain instanceof Uint8Array;
    for (let i = 0; i < timeDomain.length; i++) {
      const s = isByteTime ? (timeDomain[i] - 128) / 128 : timeDomain[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / timeDomain.length);
    const dbfs = Math.round(clamp(20 * Math.log10(Math.max(rms, 1e-4)), -72, 0));

    // 2. Frequency-domain band energies (Hz -> FFT bin mapping)
    const numBins = frequencyBins ? frequencyBins.length : 0;
    const binHz = sampleRate / Math.max(fftSize, numBins * 2 || 1024);

    let breathSum = 0;
    let breathCount = 0;
    let vocalSum = 0;
    let vocalPeak = 0;
    let vocalCount = 0;
    let highSum = 0;
    let highCount = 0;

    if (numBins > 0) {
      for (let i = 0; i < numBins; i++) {
        const freq = i * binHz;
        const raw = frequencyBins[i];
        // Normalize byte [0..255] to [0..1]; if negative dB array, map [-100..0] -> [0..1]
        const mag = raw < 0 ? clamp((raw + 100) / 100, 0, 1) : clamp(raw / 255, 0, 1);

        if (freq >= 120 && freq <= 850) {
          breathSum += mag;
          breathCount++;
        }
        if (freq >= 300 && freq <= 3400) {
          vocalSum += mag;
          if (mag > vocalPeak) vocalPeak = mag;
          vocalCount++;
        }
        if (freq > 3400 && freq <= 8000) {
          highSum += mag;
          highCount++;
        }
      }
    }

    const breathBand = breathCount > 0 ? breathSum / breathCount : 0;
    const vocalBand = vocalCount > 0 ? vocalSum / vocalCount : 0;
    const highBand = highCount > 0 ? highSum / highCount : 0;
    const vocalTonality =
      vocalBand > 0.01 ? vocalPeak / Math.max(0.02, vocalBand) : 1.0;

    // 3. Adaptive room noise floor tracking (only updates quickly during non-speech quiet frames)
    const likelySpeechInstant =
      rms > Math.max(0.022, this.noiseFloorRms * 2.4) &&
      vocalBand > 0.14 &&
      (vocalTonality >= 1.45 || vocalBand > highBand * 1.25);

    if (!likelySpeechInstant) {
      const adaptRate = rms < this.noiseFloorRms ? 0.08 : 0.015;
      this.noiseFloorRms = clamp(
        this.noiseFloorRms * (1 - adaptRate) + rms * adaptRate,
        0.003,
        0.08,
      );
    }

    // 4. Voice Activity Detection with 450ms syllable hangover
    if (likelySpeechInstant) {
      this.lastSpeechMs = nowMs;
      this.isSpeaking = true;
    } else if (this.isSpeaking && nowMs - this.lastSpeechMs > 450) {
      this.isSpeaking = false;
    }

    // 5. Soft Breath / Airflow Envelope (120-850 Hz non-speech airflow above room floor)
    const excessRms = Math.max(0, rms - this.noiseFloorRms * 1.15);
    const rawBreathEnv = this.isSpeaking
      ? 0
      : clamp(breathBand * 0.7 + excessRms * 6.0, 0, 1);

    this.smoothedBreathEnv =
      this.smoothedBreathEnv * 0.78 + rawBreathEnv * 0.22;

    const breathFlowActive =
      !this.isSpeaking &&
      this.smoothedBreathEnv > 0.16 &&
      rms > this.noiseFloorRms * 1.25;

    // Track acoustic breath cadence (2.6s - 6.5s intervals => 9.2 - 23.0 RPM)
    this.breathHistory.push({ val: this.smoothedBreathEnv, time: nowMs });
    if (this.breathHistory.length > 90) {
      this.breathHistory.shift();
    }

    if (!this.isSpeaking && this.breathHistory.length >= 6) {
      const len = this.breathHistory.length;
      const curr = this.breathHistory[len - 1].val;
      const prev = this.breathHistory[len - 2].val;
      const prev2 = this.breathHistory[len - 3].val;

      if (prev > curr && prev > prev2 && prev > 0.2) {
        const dt = nowMs - this.lastBreathPeakMs;
        if (this.lastBreathPeakMs > 0 && dt >= 2600 && dt <= 6500) {
          const instantRpm = 60000 / dt;
          this.breathIntervalsMs.push(instantRpm);
          if (this.breathIntervalsMs.length > 5) {
            this.breathIntervalsMs.shift();
          }
          const avg =
            this.breathIntervalsMs.reduce((a, b) => a + b, 0) /
            this.breathIntervalsMs.length;
          this.acousticRpm = Math.round(clamp(avg, 9.0, 23.0) * 10) / 10;
          this.lastBreathPeakMs = nowMs;
        } else if (this.lastBreathPeakMs === 0 || dt > 6500) {
          this.lastBreathPeakMs = nowMs;
        }
      }
    }

    // 6. 16-band spectrum downsample for UI meter (80 Hz - 4500 Hz ergonomic range)
    const bandLevels = new Array(16).fill(0);
    if (numBins > 0) {
      const minBin = Math.max(1, Math.floor(80 / binHz));
      const maxBin = Math.min(numBins - 1, Math.ceil(4500 / binHz));
      const span = Math.max(16, maxBin - minBin);
      const stride = span / 16;
      for (let b = 0; b < 16; b++) {
        const bStart = Math.floor(minBin + b * stride);
        const bEnd = Math.max(bStart + 1, Math.floor(minBin + (b + 1) * stride));
        let sum = 0;
        let count = 0;
        for (let k = bStart; k < bEnd && k < numBins; k++) {
          const raw = frequencyBins[k];
          sum += raw < 0 ? clamp((raw + 100) / 100, 0, 1) : clamp(raw / 255, 0, 1);
          count++;
        }
        bandLevels[b] = Math.round((count > 0 ? sum / count : 0) * 100) / 100;
      }
    }

    const isAmbientLoud = !this.isSpeaking && dbfs > -24;
    let acousticState = "SILENT";
    if (this.isSpeaking) {
      acousticState = "SPEECH_ACTIVE";
    } else if (breathFlowActive) {
      acousticState = "BREATH_FLOW";
    } else if (isAmbientLoud) {
      acousticState = "AMBIENT_NOISE";
    }

    return {
      active: true,
      rms: Math.round(rms * 10000) / 10000,
      dbfs,
      noiseFloorRms: Math.round(this.noiseFloorRms * 10000) / 10000,
      noiseFloorDbfs: Math.round(
        clamp(20 * Math.log10(Math.max(this.noiseFloorRms, 1e-4)), -72, 0),
      ),
      isSpeaking: this.isSpeaking,
      speechConfidence: Math.round(clamp(vocalBand * 100, 0, 99)),
      breathFlowActive,
      breathEnvelope: Math.round(this.smoothedBreathEnv * 1000) / 1000,
      acousticRpm: this.acousticRpm,
      ambientDistraction: isAmbientLoud,
      acousticState,
      bandLevels,
    };
  }

  _idleSnapshot() {
    return {
      active: false,
      rms: 0,
      dbfs: -72,
      noiseFloorRms: this.noiseFloorRms,
      noiseFloorDbfs: -60,
      isSpeaking: false,
      speechConfidence: 0,
      breathFlowActive: false,
      breathEnvelope: 0,
      acousticRpm: 0,
      ambientDistraction: false,
      acousticState: "STANDBY",
      bandLevels: new Array(16).fill(0),
    };
  }
}
