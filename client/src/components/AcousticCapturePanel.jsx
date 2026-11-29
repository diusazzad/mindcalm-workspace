import React from "react";
import {
  Mic,
  MicOff,
  Radio,
  ShieldCheck,
  Volume2,
  Wind,
  MessageSquare,
  AlertCircle,
} from "lucide-react";

const ACOUSTIC_STATE_META = {
  SPEECH_ACTIVE: {
    label: "Speech Verified (Apnea Gated)",
    badge: "bg-indigo-950/70 text-indigo-300 border-indigo-600/60",
    barClass: "from-indigo-500 to-violet-400",
  },
  BREATH_FLOW: {
    label: "Breath Airflow Mapped",
    badge: "bg-emerald-950/70 text-emerald-300 border-emerald-600/60",
    barClass: "from-emerald-500 to-cyan-400",
  },
  AMBIENT_NOISE: {
    label: "Elevated Ambient Noise",
    badge: "bg-amber-950/70 text-amber-300 border-amber-600/60",
    barClass: "from-amber-500 to-orange-400",
  },
  SILENT: {
    label: "Quiet Baseline",
    badge: "bg-cyan-950/70 text-cyan-300 border-cyan-700/60",
    barClass: "from-cyan-500 to-emerald-400",
  },
  STANDBY: {
    label: "Mic Standby",
    badge: "bg-slate-900 text-slate-400 border-slate-700",
    barClass: "from-slate-600 to-slate-500",
  },
};

export default function AcousticCapturePanel({
  isConsentGranted,
  isSessionActive,
  micEnabled,
  micActive,
  micError,
  onToggleMic,
  onOpenConsent,
  acousticTelemetry,
  vitals,
}) {
  const stateKey = micActive
    ? acousticTelemetry?.acousticState || "SILENT"
    : "STANDBY";
  const stateMeta = ACOUSTIC_STATE_META[stateKey] || ACOUSTIC_STATE_META.STANDBY;
  const bandLevels = acousticTelemetry?.bandLevels || new Array(16).fill(0);
  const dbfs = micActive ? (acousticTelemetry?.dbfs ?? -72) : -72;
  const noiseFloorDbfs = micActive
    ? (acousticTelemetry?.noiseFloorDbfs ?? -60)
    : -60;
  const acousticRpm = micActive ? (acousticTelemetry?.acousticRpm ?? 0) : 0;

  const handleActionClick = () => {
    if (!isConsentGranted) {
      onOpenConsent?.();
      return;
    }
    onToggleMic?.();
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl flex flex-col justify-between h-full">
      <div className="space-y-4">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-800 gap-2">
          <div className="flex items-center space-x-2">
            <Radio className="h-5 w-5 text-indigo-400" />
            <div>
              <h3 className="font-bold text-sm text-white uppercase tracking-wider">
                Acoustic Telemetry & Sensor Fusion
              </h3>
              <p className="text-[11px] text-slate-400">
                Ephemeral 80–4500 Hz FFT mapping (Vocal Gate + Breath Airflow)
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            <span
              className={`text-[10px] px-2.5 py-1 rounded-full border font-mono font-semibold ${stateMeta.badge}`}
            >
              {stateMeta.label}
            </span>
            <button
              onClick={handleActionClick}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center space-x-1.5 transition-all shadow-sm border ${
                !isConsentGranted
                  ? "bg-slate-800 hover:bg-slate-700 border-slate-700 text-slate-300"
                  : micEnabled
                    ? "bg-rose-950/70 hover:bg-rose-900/80 border-rose-600/60 text-rose-200"
                    : "bg-indigo-600 hover:bg-indigo-500 border-indigo-500 text-white shadow-indigo-500/20"
              }`}
            >
              {micEnabled && isConsentGranted ? (
                <>
                  <MicOff className="h-3.5 w-3.5" />
                  <span>Disable Mic</span>
                </>
              ) : (
                <>
                  <Mic className="h-3.5 w-3.5" />
                  <span>
                    {isConsentGranted ? "Enable Mic Fusion" : "Grant Consent"}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>

        {micError && (
          <div className="p-2.5 rounded-xl bg-rose-950/50 border border-rose-700/60 text-rose-200 text-xs flex items-center space-x-2">
            <AlertCircle className="h-4 w-4 text-rose-400 flex-shrink-0" />
            <span>{micError}</span>
          </div>
        )}

        {/* 16-Band Live FFT Spectrum Visualizer */}
        <div className="rounded-xl border border-slate-800/80 bg-slate-950 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-slate-300 flex items-center space-x-1.5">
              <span
                className={`h-2 w-2 rounded-full ${
                  micActive ? "bg-emerald-400 animate-pulse" : "bg-slate-600"
                }`}
              />
              <span>
                {micActive
                  ? "Live In-RAM Acoustic Spectrum (AnalyserNode FFT)"
                  : isSessionActive
                    ? "Mic paused — click Enable Mic Fusion to fuse speech & breath acoustics"
                    : "Start session & enable mic for multimodal optical + sound mapping"}
              </span>
            </span>
            <span className="font-mono text-[11px] text-cyan-300">
              {micActive ? `${dbfs} dBFS` : "-- dBFS"}
            </span>
          </div>

          <div className="h-20 flex items-end justify-between gap-1.5 px-1 pt-2 bg-slate-900/60 rounded-lg border border-slate-800/70">
            {bandLevels.map((lvl, idx) => {
              const pct = micActive ? Math.max(8, Math.round(lvl * 100)) : 8;
              return (
                <div
                  key={idx}
                  className="flex-1 h-full flex flex-col justify-end items-center"
                >
                  <div
                    style={{ height: `${pct}%` }}
                    className={`w-full rounded-t bg-gradient-to-t ${stateMeta.barClass} transition-all duration-100 opacity-90`}
                  />
                </div>
              );
            })}
          </div>

          <div className="flex justify-between text-[10px] font-mono text-slate-500">
            <span>120 Hz (Breath Airflow)</span>
            <span>300–3400 Hz (Vocal Formants)</span>
            <span>Floor: {noiseFloorDbfs} dBFS</span>
          </div>
        </div>

        {/* Sensor Fusion Accuracy Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-indigo-300">
              <span className="flex items-center space-x-1">
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Vocal Gate</span>
              </span>
              <span>
                {vitals?.talking_source && vitals.talking_source !== "none"
                  ? vitals.talking_source.toUpperCase()
                  : micActive
                    ? "READY"
                    : "OPTICAL"}
              </span>
            </div>
            <div className="text-sm font-bold text-white">
              {vitals?.is_talking
                ? "Speech Active"
                : micActive
                  ? "Mic Verified Rest"
                  : "Camera Only"}
            </div>
            <p className="text-[10px] text-slate-400 leading-snug">
              Prevents talking from triggering false screen-apnea or beard shadows.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-emerald-300">
              <span className="flex items-center space-x-1">
                <Wind className="h-3.5 w-3.5" />
                <span>Breath Acoustic</span>
              </span>
              <span>
                {vitals?.respiration_source
                  ? vitals.respiration_source.toUpperCase()
                  : "SYNC"}
              </span>
            </div>
            <div className="text-sm font-bold text-white font-mono">
              {acousticRpm > 0 ? `${acousticRpm.toFixed(1)} RPM` : "Calibrating"}
            </div>
            <p className="text-[10px] text-slate-400 leading-snug">
              Blends 120–850 Hz airflow cycles with thoracic camera tracking.
            </p>
          </div>

          <div className="p-3 rounded-xl bg-slate-950/80 border border-slate-800 space-y-1">
            <div className="flex items-center justify-between text-[11px] font-mono text-cyan-300">
              <span className="flex items-center space-x-1">
                <Volume2 className="h-3.5 w-3.5" />
                <span>Room Acoustics</span>
              </span>
              <span>{micActive ? "LIVE" : "OFF"}</span>
            </div>
            <div className="text-sm font-bold text-white">
              {!micActive
                ? "Standby"
                : acousticTelemetry?.ambientDistraction
                  ? "Noisy Room"
                  : "Quiet Focus"}
            </div>
            <p className="text-[10px] text-slate-400 leading-snug">
              Adaptive HVAC/fan floor filtering avoids false speech spikes.
            </p>
          </div>
        </div>
      </div>

      {/* Zero-Audio-Storage Privacy Footer */}
      <div className="mt-4 pt-3 border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
        <span className="flex items-center space-x-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          <span>Zero Audio Recording — FFT Magnitudes Only in RAM</span>
        </span>
        <span className="font-mono text-indigo-300">
          {micActive ? "Multimodal Fusion Active" : "Optional Mic Sensor"}
        </span>
      </div>
    </div>
  );
}
