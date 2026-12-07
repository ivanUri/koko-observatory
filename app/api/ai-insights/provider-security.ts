import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type ClientRequest, type IncomingMessage, type RequestOptions } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";

export type ProviderAddress = { address: string; family: number };

export class ProviderRequestError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ProviderRequestError";
  }
}

const blockedIpv4Ranges: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

function ipv4Number(address: string) {
  return address.split(".").reduce((value, part) => ((value << 8) | Number(part)) >>> 0, 0);
}

function inIpv4Range(address: string, network: string, prefix: number) {
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4Number(address) & mask) === (ipv4Number(network) & mask);
}

export function isPublicAddress(address: string): boolean {
  const normalized = address.replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized);
  if (mapped) return isPublicAddress(mapped[1]);
  const family = isIP(normalized);
  if (family === 4) return !blockedIpv4Ranges.some(([network, prefix]) => inIpv4Range(normalized, network, prefix));
  if (family === 6) {
    const firstHextet = Number.parseInt(normalized.split(":")[0] || "0", 16);
    if (firstHextet < 0x2000 || firstHextet > 0x3fff) return false;
    if (["2001:0:", "2001:2:", "2001:10:", "2001:20:", "2001:db8:", "2002:"].some((prefix) => normalized.startsWith(prefix))) return false;
    return true;
  }
  return false;
}

export function isBlockedHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  return !host || !host.includes(".") || /(?:^|\.)(?:localhost|local|internal|test|example|invalid|onion|arpa)$/.test(host);
}

function lookupAll(hostname: string): Promise<ProviderAddress[]> {
  return new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
      if (error) {
        reject(new ProviderRequestError("DNS_LOOKUP_FAILED", "Provider hostname could not be resolved."));
        return;
      }
      resolve(addresses);
    });
  });
}

export async function resolveProviderAddresses(hostname: string, options: { allowPrivate?: boolean } = {}): Promise<ProviderAddress[]> {
  const allowPrivate = options.allowPrivate === true;
  const host = hostname.replace(/^\[|\]$/g, "").split("%")[0];
  const family = isIP(host);
  let addresses: ProviderAddress[];
  if (family) {
    addresses = [{ address: host, family }];
  } else {
    if (!allowPrivate && isBlockedHostname(host)) throw new ProviderRequestError("PRIVATE_NETWORK", "Private or local provider hosts are blocked.");
    addresses = await lookupAll(host);
  }
  if (!addresses.length) throw new ProviderRequestError("DNS_LOOKUP_FAILED", "Provider hostname returned no addresses.");
  if (!allowPrivate && addresses.some((item) => !isPublicAddress(item.address))) {
    throw new ProviderRequestError("PRIVATE_NETWORK", "Provider hostname resolves to a private or reserved address.");
  }
  return addresses;
}

function pinnedLookup(addresses: ProviderAddress[]) {
  return (_hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
    const settings = typeof options === "object" && options !== null ? options as { family?: number; all?: boolean } : {};
    const requestedFamily = typeof options === "number" ? options : settings.family ?? 0;
    const candidates = addresses.filter((item) => !requestedFamily || item.family === requestedFamily);
    if (!candidates.length) {
      callback(new Error("No validated address matches the requested address family."));
      return;
    }
    if (settings.all === true) callback(null, candidates);
    else callback(null, candidates[0].address, candidates[0].family);
  };
}

export async function postProvider(
  target: URL,
  body: string,
  apiKey: string,
  options: { allowPrivate?: boolean; timeoutMs?: number; maxResponseBytes?: number } = {},
): Promise<{ status: number; body: string }> {
  const allowPrivate = options.allowPrivate === true;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const maxResponseBytes = options.maxResponseBytes ?? 2 * 1024 * 1024;
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.hash) {
    throw new ProviderRequestError("INVALID_ENDPOINT", "Provider endpoint must be a valid HTTP(S) URL without credentials or fragments.");
  }
  if (target.protocol === "http:" && !allowPrivate) {
    throw new ProviderRequestError("HTTPS_REQUIRED", "HTTPS is required for remote AI providers.");
  }
  const deadline = Date.now() + timeoutMs;
  let dnsTimer: ReturnType<typeof setTimeout> | undefined;
  const addresses = await Promise.race([
    resolveProviderAddresses(target.hostname, { allowPrivate }),
    new Promise<ProviderAddress[]>((_, reject) => {
      dnsTimer = setTimeout(() => reject(new ProviderRequestError("TIMEOUT", "Provider DNS lookup timed out.")), timeoutMs);
    }),
  ]).finally(() => {
    if (dnsTimer !== undefined) clearTimeout(dnsTimer);
  });
  const remainingTimeoutMs = Math.max(1, deadline - Date.now());
  const requestOptions: RequestOptions = {
    method: "POST",
    agent: false,
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(body)),
      ...(apiKey ? { "authorization": "Bearer " + apiKey } : {}),
    },
    lookup: pinnedLookup(addresses) as unknown as NonNullable<RequestOptions["lookup"]>,
  };

  return new Promise((resolve, reject) => {
    let request: ClientRequest | undefined;
    let absoluteTimeout: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    const fail = (error: ProviderRequestError) => {
      if (settled) return;
      settled = true;
      if (absoluteTimeout !== undefined) clearTimeout(absoluteTimeout);
      request?.destroy();
      reject(error);
    };
    const onResponse = (response: IncomingMessage) => {
      const declaredLength = Number(response.headers["content-length"]);
      if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
        fail(new ProviderRequestError("RESPONSE_TOO_LARGE", "AI provider response exceeded the configured size limit."));
        response.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      response.on("data", (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > maxResponseBytes) {
          fail(new ProviderRequestError("RESPONSE_TOO_LARGE", "AI provider response exceeded the configured size limit."));
          response.destroy();
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        if (settled) return;
        settled = true;
        if (absoluteTimeout !== undefined) clearTimeout(absoluteTimeout);
        resolve({ status: response.statusCode ?? 502, body: Buffer.concat(chunks).toString("utf8") });
      });
      response.on("aborted", () => fail(new ProviderRequestError("NETWORK", "AI provider response was interrupted.")));
      response.on("error", () => fail(new ProviderRequestError("NETWORK", "AI provider response could not be read.")));
    };

    request = target.protocol === "https:"
      ? httpsRequest(target, requestOptions, onResponse)
      : httpRequest(target, requestOptions, onResponse);
    request.setTimeout(remainingTimeoutMs, () => fail(new ProviderRequestError("TIMEOUT", "AI provider request timed out.")));
    absoluteTimeout = setTimeout(() => fail(new ProviderRequestError("TIMEOUT", "AI provider request timed out.")), remainingTimeoutMs);
    request.on("error", () => fail(new ProviderRequestError("NETWORK", "Unable to reach the AI provider.")));
    request.end(body);
  });
}
