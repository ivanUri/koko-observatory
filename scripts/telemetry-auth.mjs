import { timingSafeEqual } from "node:crypto";

const AUTH_PROTOCOL = "koko-telemetry";
const AUTH_PREFIX = "koko-auth.";

export function createTelemetryAuth(options = {}) {
  const token = typeof options.token === "string" ? options.token : "";
  if (!/^[A-Za-z0-9_-]{32,}$/.test(token)) {
    throw new Error("KOKO_TELEMETRY_TOKEN must be at least 32 URL-safe characters. Start the app with npm run dev to generate one automatically.");
  }
  const configuredOrigins = Array.isArray(options.allowedOrigins) ? options.allowedOrigins : [];
  const allowedOrigins = new Set(configuredOrigins.map((value) => {
    const parsed = new URL(value);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== value) {
      throw new Error("KOKO_ALLOWED_ORIGINS must contain exact HTTP(S) origins without paths.");
    }
    return parsed.origin;
  }));
  if (!allowedOrigins.size) throw new Error("At least one local Observatory origin must be allowed.");

  const expected = Buffer.from(AUTH_PREFIX + token);
  const verifyClient = (info, callback) => {
    const origin = info?.origin || info?.req?.headers?.origin;
    if (origin) {
      let parsed;
      try { parsed = new URL(origin); } catch {
        callback(false, 403, "Forbidden origin");
        return;
      }
      if (parsed.origin !== origin || !allowedOrigins.has(parsed.origin)) {
        callback(false, 403, "Forbidden origin");
        return;
      }
    }

    const offered = String(info?.req?.headers?.["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const hasBaseProtocol = offered.includes(AUTH_PROTOCOL);
    const candidates = offered.filter((value) => value.startsWith(AUTH_PREFIX));
    const validToken = candidates.some((candidate) => {
      const actual = Buffer.from(candidate);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    });
    if (!hasBaseProtocol || !validToken) {
      callback(false, 401, "Unauthorized");
      return;
    }
    callback(true);
  };

  return {
    verifyClient,
    handleProtocols(protocols) {
      return protocols.has(AUTH_PROTOCOL) ? AUTH_PROTOCOL : false;
    },
  };
}
