import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

const telemetryToken = "test-token-0123456789abcdefghijklmnopqrstuvwxyz-ABCDEFG";

async function reservePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function connect(url, protocols, origin) {
  return new Promise((resolve) => {
    const socket = new WebSocket(url, protocols, origin ? { origin } : {});
    let settled = false;
    const timer = setTimeout(() => finish({ open: false, timeout: true }), 5_000);
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket.readyState === WebSocket.OPEN) socket.close();
      else socket.terminate();
      resolve(result);
    };
    socket.once("open", () => finish({ open: true, protocol: socket.protocol }));
    socket.once("unexpected-response", (_request, response) => {
      const status = response.statusCode;
      response.resume();
      finish({ open: false, status });
    });
    socket.once("error", () => finish({ open: false }));
  });
}

test("telemetry bridge rejects missing auth and untrusted origins before accepting commands", { timeout: 20_000 }, async () => {
  const port = await reservePort();
  const dataRoot = await mkdtemp(join(tmpdir(), "koko-telemetry-auth-test-"));
  const bridge = spawn(process.execPath, ["--experimental-strip-types", "scripts/koko-telemetry-bridge.mjs"], {
    env: {
      ...process.env,
      KOKO_DATA_ROOT: dataRoot,
      KOKO_TELEMETRY_PORT: String(port),
      KOKO_TELEMETRY_TOKEN: telemetryToken,
      KOKO_ALLOWED_ORIGINS: "http://localhost:4000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error("Telemetry bridge did not become ready.")), 10_000);
      bridge.stdout.on("data", (chunk) => {
        output += chunk.toString("utf8");
        if (output.includes("Koko telemetry bridge:")) {
          clearTimeout(timer);
          resolve();
        }
      });
      bridge.once("error", (error) => { clearTimeout(timer); reject(error); });
      bridge.once("exit", (code) => { clearTimeout(timer); reject(new Error("Telemetry bridge exited before ready: " + code)); });
    });

    const url = "ws://127.0.0.1:" + port + "/telemetry";
    const noToken = await connect(url, [], "http://localhost:4000");
    assert.equal(noToken.open, false);
    assert.equal(noToken.status, 401);

    const hostileOrigin = await connect(url, ["koko-telemetry", "koko-auth." + telemetryToken], "https://attacker.example");
    assert.equal(hostileOrigin.open, false);
    assert.equal(hostileOrigin.status, 403);

    const browserClient = await connect(url, ["koko-telemetry", "koko-auth." + telemetryToken], "http://localhost:4000");
    assert.deepEqual(browserClient, { open: true, protocol: "koko-telemetry" });

    const nativeClient = await connect(url, ["koko-telemetry", "koko-auth." + telemetryToken]);
    assert.deepEqual(nativeClient, { open: true, protocol: "koko-telemetry" });
  } finally {
    bridge.kill("SIGTERM");
    await new Promise((resolve) => {
      if (bridge.exitCode !== null) resolve();
      else bridge.once("exit", resolve);
    });
    await rm(dataRoot, { recursive: true, force: true });
  }
});
