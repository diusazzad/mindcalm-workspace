import React, { useState, useEffect, useRef, useCallback } from "react";
import Navbar from "./components/Navbar";
import VitalsHUD from "./components/VitalsHUD";
import CameraPreviewHUD from "./components/CameraPreviewHUD";
import WaveformVisualizer from "./components/WaveformVisualizer";
import AcousticCapturePanel from "./components/AcousticCapturePanel";
import SoundscapeController from "./components/SoundscapeController";
import ConsentGateModal from "./components/ConsentGateModal";
import FaceCalibrationModal from "./components/FaceCalibrationModal";
import { useAudioCapture } from "./hooks/useAudioCapture";
import {
  classifyOpticalCognitiveState,
  fuseMultimodalVitals,
  computeReconnectDelayMs,
} from "./utils/vitalsHelpers";
import {
  Play,
  Square,
  RefreshCw,
  Activity,
  Scan,
  ShieldAlert,
} from "lucide-react";

function getClientSessionId() {
  try {
    let id = window.sessionStorage.getItem("mindcalm_session_id");
    if (!id) {
      id =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      window.sessionStorage.setItem("mindcalm_session_id", id);
    }
    return id;
  } catch {
    return "default";
  }
}

const INITIAL_VITALS = {
  pulse_bpm: 0,
  pulse_confidence: 0,
  pulse_source: "standby",
  hrv_rmssd_ms: 0,
  respiration_rpm: 0,
  respiration_source: "standby",
  blink_rate_cpm: 0,
  blinks_total: 0,
  cognitive_state: "STANDBY",
  eye_strain_risk: false,
  is_talking: false,
  talking_source: "none",
};

export default function App() {
  const sessionIdRef = useRef(getClientSessionId());
  const [isConnected, setIsConnected] = useState(false);
  const [isSessionActive, setIsSessionActive] = useState(false);
  const [isConsentGranted, setIsConsentGranted] = useState(false);
  const [isConsentModalOpen, setIsConsentModalOpen] = useState(false);
  const [isCalibrationModalOpen, setIsCalibrationModalOpen] = useState(false);
  const [calibratedProfile, setCalibratedProfile] = useState(null);
  const [isHumanDetected, setIsHumanDetected] = useState(false);
  const [sessionDuration, setSessionDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [micEnabled, setMicEnabled] = useState(true);
  const [sdkMode, setSdkMode] = useState("simulation_fallback");
  const [validationHint, setValidationHint] = useState("");

  // Optical wave histories for 30Hz visualizers (120 samples)
  const [ppgHistory, setPpgHistory] = useState([]);
  const [respHistory, setRespHistory] = useState([]);

  // Physiological vitals initialized cleanly to 0
  const [vitals, setVitals] = useState(INITIAL_VITALS);

  // Ephemeral In-RAM Microphone Audio Analysis (active when consented, session running, & mic enabled)
  const { micActive, micError, acousticTelemetry } = useAudioCapture({
    enabled: Boolean(isConsentGranted && isSessionActive && micEnabled),
  });

  const wsRef = useRef(null);
  const sessionTimerRef = useRef(null);
  const lastOpticalTimeRef = useRef(0);
  const lastNativePulseTimeRef = useRef(0);
  const lastNativeRespTimeRef = useRef(0);

  // Refs synced cleanly so persistent WebSocket & 30Hz optical callbacks never stale-close
  const isSessionActiveRef = useRef(isSessionActive);
  const isHumanDetectedRef = useRef(isHumanDetected);
  const sdkModeRef = useRef(sdkMode);
  const micActiveRef = useRef(micActive);
  const acousticRef = useRef(acousticTelemetry);

  useEffect(() => {
    isSessionActiveRef.current = isSessionActive;
  }, [isSessionActive]);

  useEffect(() => {
    isHumanDetectedRef.current = isHumanDetected;
  }, [isHumanDetected]);

  useEffect(() => {
    sdkModeRef.current = sdkMode;
  }, [sdkMode]);

  useEffect(() => {
    micActiveRef.current = micActive;
  }, [micActive]);

  useEffect(() => {
    acousticRef.current = acousticTelemetry;
  }, [acousticTelemetry]);

  const apiHeaders = useCallback(
    (extra = {}) => ({
      "x-session-id": sessionIdRef.current,
      ...extra,
    }),
    [],
  );

  // Fetch initial isolated session telemetry state on mount (retries cleanly on Render 503 cold-start)
  useEffect(() => {
    let isCancelled = false;
    const timers = new Set();

    const fetchWithRetry = async (url, onSuccess, attempt = 0) => {
      if (isCancelled) return;
      try {
        const res = await fetch(url, { headers: apiHeaders() });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = await res.json();
        if (!isCancelled) {
          onSuccess(data);
        }
      } catch (e) {
        if (isCancelled) return;
        if (attempt < 4) {
          const timer = setTimeout(
            () => {
              timers.delete(timer);
              fetchWithRetry(url, onSuccess, attempt + 1);
            },
            computeReconnectDelayMs(attempt, 1500, 10000),
          );
          timers.add(timer);
        } else {
          console.error(`Initial fetch failed (${url}):`, e);
        }
      }
    };

    fetchWithRetry("/api/consent", (data) => {
      setIsConsentGranted(!!data.consent_granted);
      if (data.sdkMode || data.mode) {
        setSdkMode(data.sdkMode || data.mode);
      }
    });

    fetchWithRetry("/api/vitals/current", (data) => {
      if (data.isActive || data.session_active) {
        setIsSessionActive(true);
        if (data.validationHint) {
          setValidationHint(data.validationHint);
        }
      }
      if (data.sdkMode) {
        setSdkMode(data.sdkMode);
      }
    });

    return () => {
      isCancelled = true;
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
    };
  }, [apiHeaders]);

  // Persistent per-session WebSocket connection with exponential-backoff auto-reconnect
  useEffect(() => {
    let isCancelled = false;
    let activeSocket = null;
    let reconnectTimer = null;
    let retryAttempt = 0;

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws/vitals?sessionId=${encodeURIComponent(sessionIdRef.current)}`;

    const connect = () => {
      if (isCancelled) return;
      const socket = new WebSocket(wsUrl);
      activeSocket = socket;
      wsRef.current = socket;

      socket.onopen = () => {
        if (isCancelled) {
          socket.close();
          return;
        }
        retryAttempt = 0;
        setIsConnected(true);
      };

      socket.onerror = () => {
        // Handled by onclose backoff reconnect
      };

      socket.onclose = () => {
        if (wsRef.current === socket) {
          wsRef.current = null;
        }
        if (isCancelled) return;
        setIsConnected(false);
        const delayMs = computeReconnectDelayMs(retryAttempt++);
        reconnectTimer = setTimeout(connect, delayMs);
      };

      socket.onmessage = (event) => {
        if (isCancelled) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "vitals" && msg.data) {
            const d = msg.data;
            const v = d.vitals || {};

            if (v.sdkMode) {
              setSdkMode(v.sdkMode);
            }
            if (v.validationHint) {
              setValidationHint(v.validationHint);
            }

            if (d.waveformCleared) {
              lastNativePulseTimeRef.current = 0;
              lastNativeRespTimeRef.current = 0;
              setPpgHistory([]);
              setRespHistory([]);
              setVitals((prev) => ({
                ...prev,
                pulse_bpm: 0,
                pulse_confidence: 0,
                hrv_rmssd_ms: 0,
                respiration_rpm: 0,
              }));
              return;
            }

            const isOpticalActive =
              Date.now() - lastOpticalTimeRef.current < 2000;

            const hasNativeSignal =
              v.sdkMode === "native_smartspectra_v3.4" &&
              (v.pulseConfidence > 0 ||
                v.respirationConfidence > 0 ||
                v.hrvConfidence > 0 ||
                d.hasPpgWave ||
                d.hasRespWave ||
                d.ppgWave !== 0 ||
                d.respWave !== 0 ||
                (v.blinksTotal ?? 0) > 0);

            if (isSessionActiveRef.current && hasNativeSignal) {
              const nowMs = Date.now();
              if (
                (v.pulseConfidence ?? 0) >= 10 ||
                v.pulseStable ||
                d.hasPpgWave
              ) {
                lastNativePulseTimeRef.current = nowMs;
              }
              if (
                (v.respirationConfidence ?? 0) >= 10 ||
                v.respirationStable ||
                d.hasRespWave
              ) {
                lastNativeRespTimeRef.current = nowMs;
              }

              if (
                typeof d.ppgWave === "number" &&
                (d.hasPpgWave !== false || d.ppgWave !== 0)
              ) {
                setPpgHistory((prev) => [...prev.slice(-119), d.ppgWave]);
              }
              if (
                typeof d.respWave === "number" &&
                (d.hasRespWave !== false || d.respWave !== 0)
              ) {
                setRespHistory((prev) => [...prev.slice(-119), d.respWave]);
              }

              setVitals((prev) => {
                const nextBlinkRate = v.blinkRatePerMin ?? prev.blink_rate_cpm;
                const hrvReady = (v.hrvConfidence ?? 0) > 0 || v.hrvStable;
                const pulseReady =
                  ((v.pulseConfidence ?? 0) >= 10 || v.pulseStable) &&
                  v.pulseBpm > 0;
                const respReady =
                  ((v.respirationConfidence ?? 0) >= 10 ||
                    v.respirationStable) &&
                  v.respirationRpm > 0;

                const fused = fuseMultimodalVitals({
                  visualTalking: Boolean(v.isTalking),
                  visualMouthOpenAmount: v.isTalking ? 0.7 : 0,
                  visualRespirationRpm: respReady
                    ? v.respirationRpm
                    : prev.respiration_rpm,
                  visualRespirationConf: v.respirationConfidence ?? 0,
                  acoustic: acousticRef.current,
                  micActive: micActiveRef.current,
                });

                const nextPulse = pulseReady ? v.pulseBpm : prev.pulse_bpm;

                return {
                  ...prev,
                  pulse_bpm: nextPulse,
                  pulse_confidence: pulseReady
                    ? v.pulseConfidence
                    : prev.pulse_confidence,
                  pulse_source: pulseReady ? "presage_sdk" : prev.pulse_source,
                  hrv_rmssd_ms:
                    hrvReady && v.hrvRmssdMs ? v.hrvRmssdMs : prev.hrv_rmssd_ms,
                  respiration_rpm: fused.respirationRpm,
                  respiration_source: fused.respirationSource,
                  blink_rate_cpm: nextBlinkRate,
                  blinks_total: v.blinksTotal ?? prev.blinks_total,
                  eye_strain_risk: nextBlinkRate > 0 && nextBlinkRate < 12,
                  is_talking: fused.isTalking,
                  talking_source: fused.talkingSource,
                  cognitive_state: v.cognitiveState || prev.cognitive_state,
                };
              });
            } else if (
              isSessionActiveRef.current &&
              v.sdkMode !== "native_smartspectra_v3.4" &&
              isHumanDetectedRef.current &&
              isOpticalActive
            ) {
              setVitals((prev) => ({
                ...prev,
                hrv_rmssd_ms:
                  v.hrvRmssdMs ?? d.hrv_rmssd_ms ?? prev.hrv_rmssd_ms,
              }));
            }
          } else if (msg.type === "session_state") {
            setIsSessionActive(!!msg.is_running);
            if (typeof msg.consent_granted === "boolean") {
              setIsConsentGranted(msg.consent_granted);
            }
            if (msg.sdk_mode) {
              setSdkMode(msg.sdk_mode);
            }
            if (msg.is_running && msg.validation_hint) {
              setValidationHint(msg.validation_hint);
            }
          } else if (msg.type === "validation_status") {
            if (msg.data?.hint) {
              setValidationHint(msg.data.hint);
            }
            if (msg.data?.waveformCleared) {
              lastNativePulseTimeRef.current = 0;
              lastNativeRespTimeRef.current = 0;
              setPpgHistory([]);
              setRespHistory([]);
              setVitals((prev) => ({
                ...prev,
                pulse_bpm: 0,
                pulse_confidence: 0,
                hrv_rmssd_ms: 0,
                respiration_rpm: 0,
              }));
            }
          }
        } catch (e) {
          console.error("WS parse error:", e);
        }
      };
    };

    connect();

    return () => {
      isCancelled = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (
        activeSocket &&
        (activeSocket.readyState === WebSocket.OPEN ||
          activeSocket.readyState === WebSocket.CONNECTING)
      ) {
        activeSocket.close();
      }
    };
  }, []);

  // Stream binary RGB frames over WebSocket when Native SDK pipeline is active (with backpressure guard)
  const handleSendFrame = useCallback(
    (rgbBytes, width, height, timestampUs) => {
      const ws = wsRef.current;
      if (
        sdkModeRef.current === "native_smartspectra_v3.4" &&
        ws &&
        ws.readyState === WebSocket.OPEN &&
        ws.bufferedAmount < 512 * 1024 &&
        rgbBytes instanceof Uint8Array
      ) {
        const packet = new Uint8Array(16 + rgbBytes.length);
        packet[0] = 0x4d; // 'M'
        packet[1] = 0x46; // 'F'
        packet[2] = 0x52; // 'R'
        packet[3] = 0x4d; // 'M'
        const view = new DataView(packet.buffer);
        view.setUint16(4, width, true);
        view.setUint16(6, height, true);
        view.setFloat64(8, timestampUs, true);
        packet.set(rgbBytes, 16);
        ws.send(packet.buffer);
      }
    },
    [],
  );

  // Optical Telemetry Callback from CameraPreviewHUD + Multimodal Acoustic Fusion
  const handleOpticalTelemetry = useCallback((telemetry) => {
    if (!telemetry) return;
    const now = Date.now();
    lastOpticalTimeRef.current = now;

    const isLockedAndAligned = Boolean(telemetry.isAligned);
    setIsHumanDetected(isLockedAndAligned);

    if (!isLockedAndAligned) {
      setPpgHistory([]);
      setRespHistory([]);
      return;
    }

    const isNativeSdk = sdkModeRef.current === "native_smartspectra_v3.4";
    const nativePulseLive =
      isNativeSdk && now - lastNativePulseTimeRef.current < 4000;
    const nativeRespLive =
      isNativeSdk && now - lastNativeRespTimeRef.current < 4000;

    if (!nativePulseLive && typeof telemetry.ppgWave === "number") {
      setPpgHistory((prev) => [...prev.slice(-119), telemetry.ppgWave]);
    }
    if (!nativeRespLive && typeof telemetry.respWave === "number") {
      setRespHistory((prev) => [...prev.slice(-119), telemetry.respWave]);
    }

    setVitals((prev) => {
      const baseResp = nativeRespLive
        ? prev.respiration_rpm
        : telemetry.respirationRpm || prev.respiration_rpm;

      const fused = fuseMultimodalVitals({
        visualTalking: Boolean(telemetry.isTalking),
        visualMouthOpenAmount: telemetry.mouthOpenAmount ?? 0,
        visualRespirationRpm: baseResp,
        visualRespirationConf: telemetry.pulseConfidence || 0,
        acoustic: acousticRef.current,
        micActive: micActiveRef.current,
      });

      const bridgeReady = (telemetry.pulseConfidence ?? 0) >= 40;
      const nextPulse = nativePulseLive
        ? prev.pulse_bpm
        : bridgeReady
          ? telemetry.pulseBpm || prev.pulse_bpm
          : prev.pulse_bpm;

      const nextPulseConf = nativePulseLive
        ? prev.pulse_confidence
        : bridgeReady
          ? telemetry.pulseConfidence || prev.pulse_confidence
          : telemetry.pulseConfidence || 0;

      const nextHrv = nativePulseLive
        ? prev.hrv_rmssd_ms
        : telemetry.hrvRmssdMs > 0
          ? telemetry.hrvRmssdMs
          : prev.hrv_rmssd_ms;

      const nextBlinkRate = nativePulseLive
        ? prev.blink_rate_cpm || telemetry.blinkRateCpm
        : telemetry.blinkRateCpm;

      const cognitive = classifyOpticalCognitiveState({
        blinkRateCpm: nextBlinkRate,
        respirationRpm: fused.respirationRpm,
        isTalking: fused.isTalking,
        ambientDistraction: fused.ambientDistraction,
      });

      return {
        ...prev,
        pulse_bpm: nextPulse,
        pulse_confidence: nextPulseConf,
        pulse_source: nativePulseLive
          ? "presage_sdk"
          : isNativeSdk && bridgeReady
            ? "optical_bridge"
            : isNativeSdk
              ? prev.pulse_source
              : "browser_optical",
        hrv_rmssd_ms: nextHrv,
        respiration_rpm: fused.respirationRpm,
        respiration_source: fused.respirationSource,
        blink_rate_cpm: nextBlinkRate,
        blinks_total: nativePulseLive
          ? Math.max(prev.blinks_total, telemetry.totalBlinks)
          : telemetry.totalBlinks,
        is_talking: fused.isTalking,
        talking_source: fused.talkingSource,
        eye_strain_risk: nextBlinkRate > 0 && nextBlinkRate < 12,
        cognitive_state: nextPulse > 0 ? cognitive : prev.cognitive_state,
      };
    });
  }, []);

  // Session duration timer
  useEffect(() => {
    if (isSessionActive) {
      sessionTimerRef.current = setInterval(() => {
        setSessionDuration((prev) => prev + 1);
      }, 1000);
    } else {
      if (sessionTimerRef.current) {
        clearInterval(sessionTimerRef.current);
      }
      setSessionDuration(0);
    }
    return () => {
      if (sessionTimerRef.current) {
        clearInterval(sessionTimerRef.current);
      }
    };
  }, [isSessionActive]);

  const handleGrantConsent = async () => {
    try {
      const res = await fetch("/api/consent", {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ granted: true }),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.sdkMode || data.mode) setSdkMode(data.sdkMode || data.mode);
        setIsConsentGranted(true);
        setIsCalibrationModalOpen(true);
      }
    } catch (e) {
      console.error("Grant consent failed:", e);
    }
  };

  const handleRevokeConsent = async () => {
    try {
      await fetch("/api/consent", {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ granted: false }),
      });
      lastNativePulseTimeRef.current = 0;
      lastNativeRespTimeRef.current = 0;
      setValidationHint("");
      setIsConsentGranted(false);
      setIsSessionActive(false);
      setIsHumanDetected(false);
      setPpgHistory([]);
      setRespHistory([]);
      setVitals(INITIAL_VITALS);
    } catch (e) {
      console.error("Revoke consent failed:", e);
    }
  };

  const handleStartSession = async () => {
    if (!isConsentGranted) {
      setIsConsentModalOpen(true);
      return;
    }

    setIsCalibrationModalOpen(true);
  };

  const handleCalibrationComplete = async (profile) => {
    setCalibratedProfile(profile);
    try {
      const res = await fetch("/api/session/start", {
        method: "POST",
        headers: apiHeaders(),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.mode) setSdkMode(data.mode);
        if (data.vitals?.validationHint) {
          setValidationHint(data.vitals.validationHint);
        }
        lastNativePulseTimeRef.current = 0;
        lastNativeRespTimeRef.current = 0;
        setIsSessionActive(true);
      }
    } catch (e) {
      console.error("Start session error:", e);
    }
  };

  const handleStopSession = async () => {
    try {
      const res = await fetch("/api/session/stop", {
        method: "POST",
        headers: apiHeaders(),
      });
      if (res.ok) {
        lastNativePulseTimeRef.current = 0;
        lastNativeRespTimeRef.current = 0;
        setValidationHint("");
        setIsSessionActive(false);
        setIsHumanDetected(false);
        setPpgHistory([]);
        setRespHistory([]);
        setVitals((prev) => ({
          ...prev,
          pulse_bpm: 0,
          pulse_confidence: 0,
          pulse_source: "standby",
          hrv_rmssd_ms: 0,
          respiration_rpm: 0,
          respiration_source: "standby",
          blink_rate_cpm: 0,
          cognitive_state: "STANDBY",
        }));
      }
    } catch (e) {
      console.error("Stop session error:", e);
    }
  };

  const handleResetSession = async () => {
    try {
      await fetch("/api/session/reset", {
        method: "POST",
        headers: apiHeaders(),
      });
      lastNativePulseTimeRef.current = 0;
      lastNativeRespTimeRef.current = 0;
      setValidationHint("");
      setPpgHistory([]);
      setRespHistory([]);
      setIsHumanDetected(false);
      setVitals(INITIAL_VITALS);
    } catch (e) {
      console.error("Reset session error:", e);
    }
  };

  const isLiveNativeSdk = sdkMode === "native_smartspectra_v3.4";

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col antialiased">
      <Navbar
        isConnected={isConnected}
        isSessionActive={isSessionActive}
        sessionDuration={sessionDuration}
        isConsentGranted={isConsentGranted}
        sdkMode={sdkMode}
        isHumanDetected={isHumanDetected}
        onOpenConsent={() => setIsConsentModalOpen(true)}
        onResetSession={handleResetSession}
        isMuted={isMuted}
        onToggleMute={() => setIsMuted(!isMuted)}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
        {/* Session Control Strip */}
        <div className="p-4 rounded-2xl border border-slate-800 bg-slate-900/90 shadow-xl flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center space-x-3.5">
            <div
              className={`p-2.5 rounded-xl border flex items-center justify-center ${
                isSessionActive
                  ? "bg-emerald-950/60 border-emerald-500/40 text-emerald-400 animate-pulse"
                  : "bg-slate-800 border-slate-700 text-slate-400"
              }`}
            >
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                <span>MindCalm Workspace</span>
                <span
                  className={`text-[10px] px-2 py-0.5 rounded-full border font-mono ${
                    isLiveNativeSdk
                      ? "bg-emerald-950/80 text-emerald-300 border-emerald-700/70"
                      : "bg-amber-950/80 text-amber-300 border-amber-700/70"
                  }`}
                >
                  {isLiveNativeSdk
                    ? "LIVE PRESAGE SDK v3.4"
                    : isSessionActive && isHumanDetected
                      ? "OPTICAL + ACOUSTIC SYNC"
                      : "DEMO / SIMULATED MODE"}
                </span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {validationHint && isSessionActive
                  ? validationHint
                  : "Contactless optical + acoustic ergonomic sensing. Framing scan (5s) precedes signal stabilization."}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-3 w-full sm:w-auto justify-end">
            {isSessionActive && (
              <button
                onClick={() => setIsCalibrationModalOpen(true)}
                className="px-3 py-2 rounded-xl border border-cyan-700/60 bg-cyan-950/60 hover:bg-cyan-900/60 text-xs font-semibold text-cyan-300 flex items-center space-x-1.5 transition-colors shadow-sm"
                title="Recalibrate head, nose and shoulder framing"
              >
                <Scan className="h-4 w-4 text-cyan-400" />
                <span>Recalibrate Framing</span>
              </button>
            )}

            {isSessionActive ? (
              <button
                onClick={handleStopSession}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white shadow-lg shadow-rose-600/20 flex items-center space-x-1.5 transition-colors"
              >
                <Square className="h-4 w-4" />
                <span>Pause Session</span>
              </button>
            ) : (
              <button
                onClick={handleStartSession}
                className="px-4 py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-emerald-500 hover:from-cyan-400 hover:to-emerald-400 text-xs font-semibold text-white shadow-lg shadow-cyan-500/20 flex items-center space-x-1.5 transition-all"
                title="Perform 5s framing scan, then start optical + acoustic physiological sensing"
              >
                <Play className="h-4 w-4" />
                <span>Start Session (15–30s Warm-up)</span>
              </button>
            )}

            <button
              onClick={handleResetSession}
              className="p-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-300 transition-colors"
              title="Reset All Buffers"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Real-time Physiological Vitals Cards */}
        <VitalsHUD
          vitals={vitals}
          isSessionActive={isSessionActive}
          isHumanDetected={isHumanDetected}
          sdkMode={sdkMode}
        />

        {/* Center Grid: Optical Viewport (Left) & Clinical Dual-Waveform Oscilloscope (Right) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-4 flex flex-col">
            <CameraPreviewHUD
              isConsentGranted={isConsentGranted}
              isSessionActive={isSessionActive}
              calibratedProfile={calibratedProfile}
              onOpenCalibration={() => setIsCalibrationModalOpen(true)}
              onOpticalTelemetry={handleOpticalTelemetry}
              onSendFrame={isLiveNativeSdk ? handleSendFrame : null}
            />
          </div>
          <div className="lg:col-span-8 flex flex-col">
            <WaveformVisualizer
              ppgHistory={ppgHistory}
              respHistory={respHistory}
              isConnected={isConnected}
              isSessionActive={isSessionActive}
              isHumanDetected={isHumanDetected}
              vitals={vitals}
              micActive={micActive}
              acousticTelemetry={acousticTelemetry}
            />
          </div>
        </div>

        {/* Lower Multimodal Grid: Ephemeral Acoustic Capture & Fusion (Left) & Adaptive Soundscape (Right) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 flex flex-col">
            <AcousticCapturePanel
              isConsentGranted={isConsentGranted}
              isSessionActive={isSessionActive}
              micEnabled={micEnabled}
              micActive={micActive}
              micError={micError}
              onToggleMic={() => setMicEnabled((v) => !v)}
              onOpenConsent={() => setIsConsentModalOpen(true)}
              acousticTelemetry={acousticTelemetry}
              vitals={vitals}
            />
          </div>
          <div className="lg:col-span-5 flex flex-col">
            <SoundscapeController
              cognitiveState={vitals.cognitive_state}
              isMuted={isMuted}
            />
          </div>
        </div>
      </main>

      {/* Always-Visible Non-Medical Ergonomic Wellness Disclaimer Footer */}
      <footer className="border-t border-slate-800/80 bg-slate-950/90 py-3 px-4">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex items-center space-x-2">
            <ShieldAlert className="h-3.5 w-3.5 text-amber-400 flex-shrink-0" />
            <span>
              <strong className="text-slate-300">
                Non-Medical Ergonomic Wellness Tool:
              </strong>{" "}
              Not a medical device. Does not provide diagnosis, treatment, or
              clinical advice.
            </span>
          </div>
          <span className="font-mono text-slate-500">
            100% Ephemeral In-RAM (Video + FFT Audio) • enableTelemetry: false •
            Mode: {isLiveNativeSdk ? "LIVE SDK" : "DEMO/OPTICAL"}
          </span>
        </div>
      </footer>

      <ConsentGateModal
        isOpen={isConsentModalOpen}
        onClose={() => setIsConsentModalOpen(false)}
        onGrantConsent={handleGrantConsent}
        onRevokeConsent={handleRevokeConsent}
        isConsentGranted={isConsentGranted}
      />

      <FaceCalibrationModal
        isOpen={isCalibrationModalOpen}
        onClose={() => setIsCalibrationModalOpen(false)}
        onCalibrationComplete={handleCalibrationComplete}
      />
    </div>
  );
}
