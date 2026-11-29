import { useCallback, useEffect, useRef, useState } from "react";
import { AcousticEngine } from "../services/acousticEngine";

const INITIAL_ACOUSTIC_TELEMETRY = {
  active: false,
  rms: 0,
  dbfs: -72,
  noiseFloorRms: 0.008,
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

/**
 * Ephemeral In-RAM Microphone Audio Analysis Hook.
 * Uses Web Audio AnalyserNode FFT/time-domain magnitudes ONLY.
 * Zero MediaRecorder usage, zero audio disk/network persistence.
 */
export function useAudioCapture({ enabled, sampleIntervalMs = 80 }) {
  const [micStream, setMicStream] = useState(null);
  const [micError, setMicError] = useState(null);
  const [acousticTelemetry, setAcousticTelemetry] = useState(
    INITIAL_ACOUSTIC_TELEMETRY,
  );

  const streamRef = useRef(null);
  const audioCtxRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const analyserRef = useRef(null);
  const engineRef = useRef(new AcousticEngine());
  const timerRef = useRef(null);

  const cleanupAudio = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      sourceNodeRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      analyserRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    engineRef.current.reset();
    setMicStream(null);
    setAcousticTelemetry(INITIAL_ACOUSTIC_TELEMETRY);
  }, []);

  useEffect(() => {
    let cancelled = false;

    if (!enabled) {
      setMicError(null);
      cleanupAudio();
      return undefined;
    }

    if (!navigator?.mediaDevices?.getUserMedia) {
      setMicError("Microphone API unavailable in this browser context");
      return undefined;
    }

    const AudioContextClass =
      typeof window !== "undefined"
        ? window.AudioContext || window.webkitAudioContext
        : null;
    if (!AudioContextClass) {
      setMicError("Web Audio API unavailable in this browser");
      return undefined;
    }

    setMicError(null);

    navigator.mediaDevices
      .getUserMedia({
        video: false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      .then(async (stream) => {
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const ctx = new AudioContextClass();
        if (ctx.state === "suspended") {
          await ctx.resume().catch(() => {});
        }
        if (cancelled) {
          ctx.close().catch(() => {});
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        streamRef.current = stream;
        audioCtxRef.current = ctx;
        sourceNodeRef.current = source;
        analyserRef.current = analyser;
        engineRef.current.reset();
        setMicStream(stream);

        const timeData = new Uint8Array(analyser.fftSize);
        const freqData = new Uint8Array(analyser.frequencyBinCount);

        timerRef.current = setInterval(() => {
          if (!analyserRef.current || !audioCtxRef.current) return;
          analyserRef.current.getByteTimeDomainData(timeData);
          analyserRef.current.getByteFrequencyData(freqData);

          const snapshot = engineRef.current.analyzeFrame({
            timeDomain: timeData,
            frequencyBins: freqData,
            sampleRate: audioCtxRef.current.sampleRate,
            fftSize: analyserRef.current.fftSize,
            nowMs: Date.now(),
          });
          setAcousticTelemetry(snapshot);
        }, sampleIntervalMs);
      })
      .catch((err) => {
        if (!cancelled) {
          console.warn("Microphone capture error:", err?.message || err);
          setMicError(err?.message || "Microphone permission denied");
          cleanupAudio();
        }
      });

    return () => {
      cancelled = true;
      cleanupAudio();
    };
  }, [enabled, sampleIntervalMs, cleanupAudio]);

  return {
    micStream,
    micActive: Boolean(micStream),
    micError,
    acousticTelemetry,
    stopMic: cleanupAudio,
  };
}
