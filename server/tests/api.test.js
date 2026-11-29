import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { app, server } from "../index.js";
import WebSocket from "ws";
import { smartSpectraService, getSessionService, removeSessionService } from "../services/smartspectra.js";

describe("API Route Integration Tests", () => {
  let baseUrl;

  before(async () => {
    if (!server.listening) {
      await new Promise((resolve) => server.listen(0, resolve));
    }
    const port = server.address().port;
    baseUrl = `http://localhost:${port}`;
  });

  after(async () => {
    smartSpectraService.stopSession();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("GET /health returns 200 and healthy status", async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "healthy");
    assert.ok(data.sdkEngine.includes("Presage SmartSpectra"));
  });

  test("POST /api/consent validates boolean input", async () => {
    const invalidRes = await fetch(`${baseUrl}/api/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ granted: "yes" }),
    });
    assert.equal(invalidRes.status, 400);

    const validRes = await fetch(`${baseUrl}/api/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ granted: true }),
    });
    assert.equal(validRes.status, 200);
    const data = await validRes.json();
    assert.equal(data.consentGranted, true);
  });

  test("POST /api/session/start requires consent", async () => {
    smartSpectraService.setConsent(false);
    const res = await fetch(`${baseUrl}/api/session/start`, { method: "POST" });
    assert.equal(res.status, 403);

    // Now grant consent and verify success
    smartSpectraService.setConsent(true);
    const successRes = await fetch(`${baseUrl}/api/session/start`, {
      method: "POST",
    });
    assert.equal(successRes.status, 200);
    const data = await successRes.json();
    assert.equal(data.status, "started");
  });

  test("GET /api/vitals/current returns current telemetry snapshot", async () => {
    const res = await fetch(`${baseUrl}/api/vitals/current`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.ok(typeof data.pulseBpm === "number");
    assert.ok(typeof data.respirationRpm === "number");
    assert.ok(typeof data.hrvRmssdMs === "number");
  });

  test("POST /api/session/stop halts the active session", async () => {
    const res = await fetch(`${baseUrl}/api/session/stop`, { method: "POST" });
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.status, "stopped");
  });

  test("WebSocket StrictMode overlap keeps consented session intact across first-socket close", async () => {
    const sid = "strictmode_test_" + Date.now();
    await fetch(`${baseUrl}/api/consent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-session-id": sid },
      body: JSON.stringify({ granted: true }),
    });

    const wsUrl = baseUrl.replace(/^http/, "ws") + `/ws/vitals?sessionId=${sid}`;
    const ws1 = new WebSocket(wsUrl);
    await new Promise((resolve) => ws1.once("open", resolve));

    const ws2 = new WebSocket(wsUrl);
    const secondState = await new Promise((resolve) => {
      ws2.once("message", (raw) => resolve(JSON.parse(raw.toString())));
    });
    assert.equal(secondState.consent_granted, true);

    ws1.close();
    await new Promise((resolve) => setTimeout(resolve, 60));

    const consentCheck = await fetch(`${baseUrl}/api/consent`, {
      headers: { "x-session-id": sid },
    }).then((r) => r.json());
    assert.equal(consentCheck.consent_granted, true);

    ws2.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    removeSessionService(sid);
  });

  test("WebSocket parses binary MFRM frames cleanly and updates session activity", async () => {
    const sid = "mfrm_test_" + Date.now();
    const wsUrl = baseUrl.replace(/^http/, "ws") + `/ws/vitals?sessionId=${sid}`;
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve) => ws.once("message", resolve));

    const svc = getSessionService(sid);
    const beforeTouch = svc.lastActivityMs;
    await new Promise((resolve) => setTimeout(resolve, 15));

    const w = 4;
    const h = 4;
    const packet = Buffer.alloc(16 + w * h * 3, 128);
    packet.write("MFRM", 0, "ascii");
    packet.writeUInt16LE(w, 4);
    packet.writeUInt16LE(h, 6);
    packet.writeDoubleLE(Date.now() * 1000, 8);

    ws.send(packet);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.ok(svc.lastActivityMs > beforeTouch, "Binary MFRM frame should reach sessionService.pushFrame");

    ws.close();
    await new Promise((resolve) => setTimeout(resolve, 40));
    removeSessionService(sid);
  });
});
