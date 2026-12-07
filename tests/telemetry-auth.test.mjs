import test from "node:test";
import assert from "node:assert/strict";
import { createTelemetryAuth } from "../scripts/telemetry-auth.mjs";

const token = "test-token-0123456789abcdefghijklmnopqrstuvwxyz-ABCDEFG";

function verify(auth, { origin, protocols = [] } = {}) {
  return new Promise((resolve) => {
    auth.verifyClient({
      origin,
      req: { headers: { "sec-websocket-protocol": protocols.join(", ") } },
    }, (verified, code, message) => resolve({ verified, code, message }));
  });
}

test("rejects bridge startup with a missing or weak token", () => {
  assert.throws(() => createTelemetryAuth({ token: "", allowedOrigins: ["http://localhost:4000"] }), /KOKO_TELEMETRY_TOKEN/);
  assert.throws(() => createTelemetryAuth({ token: "short", allowedOrigins: ["http://localhost:4000"] }), /KOKO_TELEMETRY_TOKEN/);
});

test("rejects unauthenticated WebSocket handshakes", async () => {
  const auth = createTelemetryAuth({ token, allowedOrigins: ["http://localhost:4000"] });
  const result = await verify(auth, { origin: "http://localhost:4000", protocols: ["koko-telemetry"] });
  assert.equal(result.verified, false);
  assert.equal(result.code, 401);
});

test("rejects an otherwise authenticated request from an untrusted Origin", async () => {
  const auth = createTelemetryAuth({ token, allowedOrigins: ["http://localhost:4000"] });
  const result = await verify(auth, { origin: "https://attacker.example", protocols: ["koko-telemetry", "koko-auth." + token] });
  assert.equal(result.verified, false);
  assert.equal(result.code, 403);
});

test("accepts an authenticated same-origin browser handshake", async () => {
  const auth = createTelemetryAuth({ token, allowedOrigins: ["http://localhost:4000"] });
  const result = await verify(auth, { origin: "http://localhost:4000", protocols: ["koko-telemetry", "koko-auth." + token] });
  assert.equal(result.verified, true);
  assert.equal(auth.handleProtocols(new Set(["koko-telemetry", "koko-auth." + token])), "koko-telemetry");
});

test("accepts an authenticated non-browser client without an Origin header", async () => {
  const auth = createTelemetryAuth({ token, allowedOrigins: ["http://localhost:4000"] });
  const result = await verify(auth, { protocols: ["koko-telemetry", "koko-auth." + token] });
  assert.equal(result.verified, true);
});

test("rejects malformed and non-exact allowed origins", () => {
  assert.throws(() => createTelemetryAuth({ token, allowedOrigins: ["http://localhost:4000/path"] }), /exact HTTP\(S\) origins/);
});
