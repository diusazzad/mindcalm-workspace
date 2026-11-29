import React, { useRef, useEffect, useState } from "react";
import { Activity, Wind, Mic } from "lucide-react";
import { getRespPhaseLabel } from "../utils/vitalsHelpers";

function computeStats(samples) {
  if (!samples || samples.length === 0) {
    return { peakToPeak: "0.00", latest: 0 };
  }
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return {
    peakToPeak: (max - min).toFixed(2),
    latest: samples[samples.length - 1],
  };
}

function drawClinicalOscilloscope({
  canvas,
  samples,
  isConnected,
  isNoHuman,
  idleText,
  lostText,
  accentHex,
  glowRgba,
  fillTopRgba,
  fillBottomRgba,
}) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const cssWidth = Math.max(280, Math.round(rect.width || 540));
  const cssHeight = Math.max(150, Math.round(rect.height || 168));
  const dpr = Math.min(2, window.devicePixelRatio || 1);

  const targetW = Math.round(cssWidth * dpr);
  const targetH = Math.round(cssHeight * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);

  // 1. Dark clinical monitor background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, 0, cssHeight);
  bgGrad.addColorStop(0, "rgba(15, 23, 42, 0.95)");
  bgGrad.addColorStop(1, "rgba(2, 6, 23, 0.98)");
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  // 2. Minor + Major Oscilloscope Graticule
  const minorX = 24;
  const minorY = 21;
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(30, 41, 59, 0.45)";
  for (let x = minorX; x < cssWidth; x += minorX) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssHeight);
    ctx.stroke();
  }
  for (let y = minorY; y < cssHeight; y += minorY) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cssWidth, y);
    ctx.stroke();
  }

  ctx.strokeStyle = "rgba(51, 65, 85, 0.55)";
  for (let x = minorX * 4; x < cssWidth; x += minorX * 4) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, cssHeight);
    ctx.stroke();
  }

  // Zero-baseline dashed axis + reference scale labels
  const midY = cssHeight / 2;
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(100, 116, 139, 0.45)";
  ctx.beginPath();
  ctx.moveTo(0, midY);
  ctx.lineTo(cssWidth, midY);
  ctx.stroke();
  ctx.restore();

  ctx.fillStyle = "rgba(100, 116, 139, 0.65)";
  ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillText("+1.0", 6, 13);
  ctx.fillText(" 0.0", 6, midY - 4);
  ctx.fillText("-1.0", 6, cssHeight - 6);

  if (isNoHuman) {
    ctx.fillStyle = "#f59e0b";
    ctx.font = "11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(lostText, 38, midY + 4);
    return;
  }

  if (!samples.length || !isConnected) {
    ctx.fillStyle = "#64748b";
    ctx.font = "11.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillText(idleText, 38, midY + 4);
    return;
  }

  // 3. Map normalized samples (-1..1) with horizontal right padding for glow sweep dot
  const usableWidth = cssWidth - 10;
  const ampScale = cssHeight * 0.39;
  const count = samples.length;
  const step = count > 1 ? usableWidth / (count - 1) : 0;

  const points = samples.map((val, idx) => ({
    x: 4 + idx * step,
    y: midY - Math.max(-1, Math.min(1, val)) * ampScale,
  }));

  const traceSmoothPath = () => {
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    if (points.length === 1) {
      ctx.lineTo(points[0].x + 1, points[0].y);
      return;
    }
    for (let i = 1; i < points.length - 1; i++) {
      const midPtX = (points[i].x + points[i + 1].x) / 2;
      const midPtY = (points[i].y + points[i + 1].y) / 2;
      ctx.quadraticCurveTo(points[i].x, points[i].y, midPtX, midPtY);
    }
    const last = points[points.length - 1];
    ctx.lineTo(last.x, last.y);
  };

  // 4. Translucent vertical gradient area fill beneath waveform
  traceSmoothPath();
  const lastPt = points[points.length - 1];
  ctx.lineTo(lastPt.x, cssHeight);
  ctx.lineTo(points[0].x, cssHeight);
  ctx.closePath();
  const areaGrad = ctx.createLinearGradient(0, 8, 0, cssHeight);
  areaGrad.addColorStop(0, fillTopRgba);
  areaGrad.addColorStop(0.65, fillBottomRgba);
  areaGrad.addColorStop(1, "rgba(2, 6, 23, 0)");
  ctx.fillStyle = areaGrad;
  ctx.fill();

  // 5. Horizontal sweep fade stroke (dimmer tail -> bright leading edge)
  const strokeGrad = ctx.createLinearGradient(points[0].x, 0, lastPt.x, 0);
  strokeGrad.addColorStop(0, "rgba(148, 163, 184, 0.25)");
  strokeGrad.addColorStop(0.25, accentHex);
  strokeGrad.addColorStop(1, accentHex);

  traceSmoothPath();
  ctx.strokeStyle = strokeGrad;
  ctx.lineWidth = 2.25;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.shadowColor = glowRgba;
  ctx.shadowBlur = 10;
  ctx.stroke();
  ctx.shadowBlur = 0;

  // 6. Glowing leading-edge sweep dot
  const halo = ctx.createRadialGradient(
    lastPt.x,
    lastPt.y,
    1,
    lastPt.x,
    lastPt.y,
    11,
  );
  halo.addColorStop(0, "rgba(255, 255, 255, 0.95)");
  halo.addColorStop(0.35, glowRgba);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(lastPt.x, lastPt.y, 11, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(lastPt.x, lastPt.y, 2.3, 0, Math.PI * 2);
  ctx.fill();
}

export default function WaveformVisualizer({
  ppgHistory = [],
  respHistory = [],
  isConnected,
  isSessionActive,
  isHumanDetected = true,
  vitals = {},
  micActive = false,
  acousticTelemetry = null,
}) {
  const ppgCanvasRef = useRef(null);
  const respCanvasRef = useRef(null);
  const [resizeTick, setResizeTick] = useState(0);

  const isNoHuman = isSessionActive && !isHumanDetected;
  const ppgStats = computeStats(ppgHistory);
  const respStats = computeStats(respHistory);
  const respPhase = getRespPhaseLabel({
    isAligned: isSessionActive && isHumanDetected && respHistory.length > 0,
    respWave: respStats.latest,
  });

  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setResizeTick((t) => t + 1);
    });
    if (ppgCanvasRef.current) observer.observe(ppgCanvasRef.current);
    if (respCanvasRef.current) observer.observe(respCanvasRef.current);
    return () => observer.disconnect();
  }, []);

  // Render Clinical PPG Canvas
  useEffect(() => {
    drawClinicalOscilloscope({
      canvas: ppgCanvasRef.current,
      samples: ppgHistory,
      isConnected,
      isNoHuman,
      idleText: "Awaiting 30Hz optical PPG telemetry stream...",
      lostText: "Optical Lock Lost — Position face & shoulders in guide",
      accentHex: "#06b6d4",
      glowRgba: "rgba(6, 182, 212, 0.85)",
      fillTopRgba: "rgba(6, 182, 212, 0.28)",
      fillBottomRgba: "rgba(6, 182, 212, 0.05)",
    });
  }, [ppgHistory, isConnected, isNoHuman, resizeTick]);

  // Render Clinical Respiration Canvas
  useEffect(() => {
    drawClinicalOscilloscope({
      canvas: respCanvasRef.current,
      samples: respHistory,
      isConnected,
      isNoHuman,
      idleText: "Awaiting thoracic respiration trajectory...",
      lostText: "Awaiting thoracic motion — Position face & torso in reticle",
      accentHex: "#10b981",
      glowRgba: "rgba(16, 185, 129, 0.85)",
      fillTopRgba: "rgba(16, 185, 129, 0.26)",
      fillBottomRgba: "rgba(16, 185, 129, 0.04)",
    });
  }, [respHistory, isConnected, isNoHuman, resizeTick]);

  const breathPct = micActive
    ? Math.min(100, Math.round((acousticTelemetry?.breathEnvelope || 0) * 100))
    : 0;

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 shadow-xl flex flex-col justify-between h-full space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-3 border-b border-slate-800 gap-2">
        <div className="flex items-center space-x-2">
          <Activity className="h-5 w-5 text-cyan-400" />
          <h3 className="font-bold text-sm text-white uppercase tracking-wider">
            Live Dual-Waveform Oscilloscope (30Hz Telemetry)
          </h3>
        </div>
        <div className="flex items-center space-x-2 text-[11px] font-mono">
          <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 text-cyan-300">
            Buffer: {ppgHistory.length}/120
          </span>
          {micActive && (
            <span className="px-2 py-0.5 rounded-md bg-indigo-950/70 border border-indigo-700/60 text-indigo-300 flex items-center space-x-1">
              <Mic className="h-3 w-3" />
              <span>ACOUSTIC SYNC</span>
            </span>
          )}
        </div>
      </div>

      {/* Dual Clinical Channels */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 flex-1">
        {/* Channel 1: PPG Waveform */}
        <div className="rounded-xl border border-slate-800/90 bg-slate-950/95 p-3.5 flex flex-col justify-between space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-cyan-400 flex items-center space-x-1.5">
              <span className="h-2 w-2 rounded-full bg-cyan-400 animate-pulse" />
              <span>CH1 • Optical PPG Pulse Wave</span>
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-cyan-950/60 border border-cyan-800/50 text-cyan-300">
              {isSessionActive && isHumanDetected && vitals?.pulse_bpm > 0
                ? `${vitals.pulse_bpm} BPM`
                : "Warming"}
            </span>
          </div>

          <div className="w-full overflow-hidden rounded-lg bg-slate-950 border border-slate-800/90">
            <canvas ref={ppgCanvasRef} className="w-full h-[172px] block" />
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1">
            <span>
              Conf: {isHumanDetected ? (vitals?.pulse_confidence ?? 0) : 0}%
            </span>
            <span>P-P Amp: {ppgStats.peakToPeak}</span>
            <span>Sweep: 4.0s @ 30Hz</span>
          </div>
        </div>

        {/* Channel 2: Respiration Waveform */}
        <div className="rounded-xl border border-slate-800/90 bg-slate-950/95 p-3.5 flex flex-col justify-between space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-emerald-400 flex items-center space-x-1.5">
              <Wind className="h-3.5 w-3.5 text-emerald-400" />
              <span>CH2 • Thoracic Respiration Cycle</span>
            </span>
            <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-emerald-950/60 border border-emerald-800/50 text-emerald-300">
              {isSessionActive && isHumanDetected && vitals?.respiration_rpm > 0
                ? `${vitals.respiration_rpm} RPM`
                : "Warming"}
            </span>
          </div>

          <div className="w-full overflow-hidden rounded-lg bg-slate-950 border border-slate-800/90">
            <canvas ref={respCanvasRef} className="w-full h-[172px] block" />
          </div>

          <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 pt-1">
            <span>Phase: {respPhase}</span>
            <span>P-P Disp: {respStats.peakToPeak}</span>
            <span>
              {vitals?.respiration_source === "fused"
                ? "Optical + Mic"
                : "Thoracic ROI"}
            </span>
          </div>
        </div>
      </div>

      {/* Acoustic Sync Strip */}
      <div className="rounded-xl border border-slate-800/80 bg-slate-950/80 px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex items-center space-x-2 text-slate-300">
          <span
            className={`h-2 w-2 rounded-full ${
              micActive
                ? acousticTelemetry?.isSpeaking
                  ? "bg-indigo-400 animate-ping"
                  : "bg-emerald-400"
                : "bg-slate-600"
            }`}
          />
          <span>
            {micActive
              ? acousticTelemetry?.isSpeaking
                ? "CH3 Acoustic Envelope: Vocal Activity Detected (Respiration & Apnea Gated)"
                : `CH3 Acoustic Envelope: Breath Airflow ${breathPct}% • ${acousticTelemetry?.dbfs ?? -72} dBFS`
              : "CH3 Acoustic Envelope: Enable Mic Fusion below for speech gating & acoustic breath mapping"}
          </span>
        </div>
        <div className="w-full sm:w-40 h-2 rounded-full bg-slate-900 border border-slate-800 overflow-hidden">
          <div
            style={{ width: `${micActive ? Math.max(4, breathPct) : 0}%` }}
            className={`h-full transition-all duration-100 ${
              acousticTelemetry?.isSpeaking
                ? "bg-indigo-400"
                : "bg-gradient-to-r from-emerald-500 to-cyan-400"
            }`}
          />
        </div>
      </div>
    </div>
  );
}
