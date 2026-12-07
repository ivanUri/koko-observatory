import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

function readOption(name, fallback) {
  const args = process.argv.slice(2);
  const inline = args.find((value) => value.startsWith(name + "="));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

const webPort = Number(process.env.PORT ?? readOption("--port", "4000"));
const telemetryToken = process.env.KOKO_TELEMETRY_TOKEN ?? randomBytes(32).toString("base64url");
const allowedOrigins = process.env.KOKO_ALLOWED_ORIGINS
  ?? ["http://localhost:" + webPort, "http://127.0.0.1:" + webPort, "http://[::1]:" + webPort].join(",");

const env = {
  ...process.env,
  KOKO_TELEMETRY_TOKEN: telemetryToken,
  KOKO_ALLOWED_ORIGINS: allowedOrigins,
  NEXT_PUBLIC_KOKO_TELEMETRY_TOKEN: telemetryToken,
  NEXT_PUBLIC_KOKO_TELEMETRY_URL: process.env.NEXT_PUBLIC_KOKO_TELEMETRY_URL ?? "ws://127.0.0.1:9223/telemetry",
};

const bridge = spawn(process.execPath, ["--experimental-strip-types", resolve("scripts/koko-telemetry-bridge.mjs")], { env, stdio: "inherit" });
const vinext = resolve("node_modules/.bin/vinext");
const web = spawn(vinext, ["dev", ...process.argv.slice(2)], { env, stdio: "inherit" });

let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  bridge.kill("SIGTERM");
  web.kill("SIGTERM");
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
bridge.on("exit", (code) => {
  if (!shuttingDown && code !== 0) {
    console.error("Koko telemetry bridge exited unexpectedly.");
    web.kill("SIGTERM");
    process.exitCode = code ?? 1;
  }
});
web.on("exit", (code) => {
  bridge.kill("SIGTERM");
  process.exit(code ?? 0);
});
