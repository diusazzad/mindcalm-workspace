import "dotenv/config";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { WebSocketServer } from "ws";
import apiRouter from "./routes/api.js";
import {
  getSessionService,
  removeSessionService,
  smartSpectraService,
} from "./services/smartspectra.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Mount API routes
app.use(apiRouter);

// Serve static frontend assets if built
const clientDistPath = path.join(__dirname, "../client/dist");
app.use(express.static(clientDistPath));

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api") || req.path.startsWith("/ws")) {
    return next();
  }
  res.sendFile(path.join(clientDistPath, "index.html"), (err) => {
    if (err) {
      next();
    }
  });
});

// HTTP Server
const server = http.createServer(app);

// WebSocket Server for High-Speed 30Hz Waveform & Frame Streaming
const wss = new WebSocketServer({ server, path: "/ws/vitals" });

const activeSessionSockets = new Map();
const pendingCleanupTimers = new Map();

// Per-client isolated telemetry & optional native frame ingestion
wss.on("connection", async (ws, req) => {
  let sessionId = "default";
  try {
    const reqUrl = new URL(req.url || "/ws/vitals", "http://localhost");
    sessionId = reqUrl.searchParams.get("sessionId") || "default";
  } catch {
    sessionId = "default";
  }

  // Cancel any pending teardown if the client reconnected quickly (e.g. React 18 StrictMode)
  if (pendingCleanupTimers.has(sessionId)) {
    clearTimeout(pendingCleanupTimers.get(sessionId));
    pendingCleanupTimers.delete(sessionId);
  }

  if (!activeSessionSockets.has(sessionId)) {
    activeSessionSockets.set(sessionId, new Set());
  }
  activeSessionSockets.get(sessionId).add(ws);

  let sessionService = null;
  let telemetryHandler = null;
  let validationHandler = null;

  const cleanupSocket = () => {
    if (sessionService && telemetryHandler) {
      sessionService.off("telemetry", telemetryHandler);
    }
    if (sessionService && validationHandler) {
      sessionService.off("validation", validationHandler);
    }

    const sockets = activeSessionSockets.get(sessionId);
    if (sockets) {
      sockets.delete(ws);
      if (sockets.size === 0) {
        activeSessionSockets.delete(sessionId);
      }
    }

    if (
      sessionId !== "default" &&
      (!activeSessionSockets.has(sessionId) ||
        activeSessionSockets.get(sessionId).size === 0)
    ) {
      if (pendingCleanupTimers.has(sessionId)) {
        clearTimeout(pendingCleanupTimers.get(sessionId));
      }
      const timer = setTimeout(() => {
        pendingCleanupTimers.delete(sessionId);
        const currentSockets = activeSessionSockets.get(sessionId);
        if (!currentSockets || currentSockets.size === 0) {
          removeSessionService(sessionId);
        }
      }, 1500);
      timer.unref?.();
      pendingCleanupTimers.set(sessionId, timer);
    }
  };

  ws.once("close", cleanupSocket);

  sessionService = await getSessionService(sessionId).ensureReady();
  if (ws.readyState !== ws.OPEN) {
    cleanupSocket();
    return;
  }

  // Send initial session & SDK mode state
  ws.send(
    JSON.stringify({
      type: "session_state",
      session_id: sessionId,
      is_running: sessionService.isActive,
      consent_granted: sessionService.hasConsent,
      sdk_mode: sessionService.currentVitals.sdkMode,
      validation_hint: sessionService.currentVitals.validationHint,
    }),
  );

  telemetryHandler = (data) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(
        JSON.stringify({
          type: "vitals",
          data,
        }),
      );
    }
  };

  validationHandler = (validation) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(
        JSON.stringify({
          type: "validation_status",
          data: validation,
        }),
      );
    }
  };

  const sdkErrorHandler = (err) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(
        JSON.stringify({
          type: "validation_status",
          data: {
            code: err?.code ?? -1,
            valid: false,
            waveformCleared: false,
            hint: err?.message ? `SDK Notice: ${err.message}` : "SDK Notice",
          },
        }),
      );
    }
  };

  sessionService.on("telemetry", telemetryHandler);
  sessionService.on("validation", validationHandler);
  sessionService.on("sdk_error", sdkErrorHandler);

  // Also detach sdkErrorHandler on cleanup
  ws.once("close", () => {
    sessionService?.off("sdk_error", sdkErrorHandler);
  });

  // Raw RGB frame ingestion (fast binary 'MFRM' frames + backwards-compatible JSON)
  ws.on("message", (raw, isBinary) => {
    try {
      if (
        isBinary &&
        Buffer.isBuffer(raw) &&
        raw.length >= 16 &&
        raw[0] === 0x4d &&
        raw[1] === 0x46 &&
        raw[2] === 0x52 &&
        raw[3] === 0x4d
      ) {
        const width = raw.readUInt16LE(4);
        const height = raw.readUInt16LE(6);
        const tsUs = raw.readDoubleLE(8);
        const expectedLen = width * height * 3;
        if (width > 0 && height > 0 && raw.length === 16 + expectedLen) {
          sessionService.pushFrame(raw.subarray(16), width, height, tsUs);
        }
        return;
      }

      if (typeof raw === "string" || raw instanceof Buffer) {
        const msg = JSON.parse(raw.toString());
        if (
          msg.type === "video_frame" &&
          msg.rgbBase64 &&
          msg.width &&
          msg.height
        ) {
          const buf = Buffer.from(msg.rgbBase64, "base64");
          const tsUs = Number(msg.timestampUs) || Date.now() * 1000;
          sessionService.pushFrame(buf, msg.width, msg.height, tsUs);
        }
      }
    } catch {
      // Ignore malformed client payloads
    }
  });
});

if (
  process.env.NODE_ENV !== "test" &&
  !process.env.npm_lifecycle_event?.includes("test")
) {
  server.listen(PORT, () => {
    console.log(
      `[MindCalm Workspace] Server listening on http://localhost:${PORT}`,
    );
    console.log(
      `[MindCalm Workspace] Live WebSocket available at ws://localhost:${PORT}/ws/vitals`,
    );
  });
}

export { app, server, smartSpectraService };
