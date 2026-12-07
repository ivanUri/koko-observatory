import { postProvider, ProviderRequestError } from "./provider-security";

type ProviderMode = "responses" | "chat-completions";
type AIRequest = {
  endpoint?: unknown;
  apiKey?: unknown;
  model?: unknown;
  mode?: unknown;
  system?: unknown;
  prompt?: unknown;
};

export const runtime = "nodejs";

const noStoreHeaders = { "cache-control": "no-store" };
const MAX_REQUEST_BYTES = 96 * 1024;
const MAX_ANSWER_CHARS = 256 * 1024;

class RequestBodyError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) {
    return Response.json({ error: "Cross-origin requests are not allowed." }, { status: 403, headers: noStoreHeaders });
  }
  if ((request.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Content-Type must be application/json." }, { status: 415, headers: noStoreHeaders });
  }

  let input: AIRequest;
  try {
    const decoded = await readJsonLimited(request);
    if (!isRecord(decoded)) throw new RequestBodyError(400, "Request body must be a JSON object.");
    input = decoded as AIRequest;
  } catch (error) {
    const status = error instanceof RequestBodyError ? error.status : 400;
    const message = error instanceof RequestBodyError ? error.message : "Request body must be valid JSON.";
    return Response.json({ error: message }, { status, headers: noStoreHeaders });
  }

  const endpoint = readText(input.endpoint, 2_048);
  const apiKey = readText(input.apiKey, 4_096);
  const model = readText(input.model, 256);
  const system = readText(input.system, 12_000);
  const prompt = readText(input.prompt, 60_000);
  if (endpoint === null || apiKey === null || model === null || system === null || prompt === null) {
    return Response.json({ error: "One or more fields exceed their allowed size or have an invalid type." }, { status: 400, headers: noStoreHeaders });
  }

  const modeValue = input.mode ?? "responses";
  const mode: ProviderMode | undefined = modeValue === "responses" || modeValue === "chat-completions" ? modeValue : undefined;
  if (!mode) {
    return Response.json({ error: "Unsupported AI provider mode." }, { status: 400, headers: noStoreHeaders });
  }
  if (!endpoint || !model || !prompt) {
    return Response.json({ error: "Endpoint, model and prompt are required." }, { status: 400, headers: noStoreHeaders });
  }

  let target: URL;
  try {
    target = new URL(endpoint);
    if (!["https:", "http:"].includes(target.protocol) || target.username || target.password || target.hash) {
      throw new Error("invalid endpoint");
    }
  } catch {
    return Response.json({ error: "Endpoint must be a valid HTTP(S) URL without embedded credentials or fragments." }, { status: 400, headers: noStoreHeaders });
  }

  const allowPrivate = process.env.KOKO_AI_ALLOW_PRIVATE_ENDPOINTS === "true";
  try {
    const upstream = await postProvider(
      target,
      JSON.stringify(mode === "responses"
        ? { model, instructions: system, input: prompt, max_output_tokens: 1_200 }
        : { model, messages: [{ role: "system", content: system }, { role: "user", content: prompt }], max_tokens: 1_200 }),
      apiKey,
      { allowPrivate, timeoutMs: 60_000, maxResponseBytes: 2 * 1024 * 1024 },
    );

    if (upstream.status >= 300 && upstream.status < 400) {
      return Response.json({ error: "The AI endpoint attempted a redirect. Enter the final HTTPS endpoint directly." }, { status: 502, headers: noStoreHeaders });
    }
    let data: unknown;
    try { data = JSON.parse(upstream.body); } catch { data = undefined; }
    if (upstream.status < 200 || upstream.status >= 300) {
      return Response.json({ error: "The AI provider returned HTTP " + upstream.status + "." }, { status: 502, headers: noStoreHeaders });
    }
    const answer = extractAnswer(data, mode);
    if (!answer) return Response.json({ error: "The provider returned no text output." }, { status: 502, headers: noStoreHeaders });
    if (answer.length > MAX_ANSWER_CHARS) {
      return Response.json({ error: "The AI provider response exceeded the answer size limit." }, { status: 502, headers: noStoreHeaders });
    }
    return Response.json({ answer }, { headers: noStoreHeaders });
  } catch (error) {
    if (error instanceof ProviderRequestError) {
      if (error.code === "PRIVATE_NETWORK" || error.code === "HTTPS_REQUIRED") {
        return Response.json({
          error: "Remote AI providers must use HTTPS and resolve only to public IP addresses. For a trusted local/private model, explicitly set KOKO_AI_ALLOW_PRIVATE_ENDPOINTS=true on the server.",
        }, { status: 400, headers: noStoreHeaders });
      }
      if (error.code === "RESPONSE_TOO_LARGE") {
        return Response.json({ error: "The AI provider response exceeded the 2 MiB limit." }, { status: 502, headers: noStoreHeaders });
      }
      if (error.code === "TIMEOUT") {
        return Response.json({ error: "The AI provider request timed out after 60 seconds." }, { status: 504, headers: noStoreHeaders });
      }
    }
    return Response.json({ error: "Unable to reach the AI provider. Check the endpoint and server configuration." }, { status: 502, headers: noStoreHeaders });
  }
}

async function readJsonLimited(request: Request): Promise<unknown> {
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
    throw new RequestBodyError(413, "Request body exceeds the 96 KiB limit.");
  }
  if (!request.body) throw new RequestBodyError(400, "Request body is empty.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_REQUEST_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new RequestBodyError(413, "Request body exceeds the 96 KiB limit.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new RequestBodyError(400, "Request body must be valid JSON.");
  }
}

function isSameOriginRequest(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function readText(value: unknown, maxLength: number): string | null {
  if (value === undefined) return "";
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length <= maxLength ? normalized : null;
}

function extractAnswer(value: unknown, mode: ProviderMode) {
  const data = record(value);
  if (mode === "chat-completions") {
    const choice = Array.isArray(data?.choices) ? record(data.choices[0]) : undefined;
    const message = record(choice?.message);
    if (typeof message?.content === "string") return message.content.trim();
    if (Array.isArray(message?.content)) {
      return message.content.map((item) => record(item)?.text)
        .filter((item): item is string => typeof item === "string").join("\n").trim();
    }
    return "";
  }
  if (typeof data?.output_text === "string") return data.output_text.trim();
  if (!Array.isArray(data?.output)) return "";
  return data.output.flatMap((item) => {
    const content = record(item)?.content;
    return Array.isArray(content)
      ? content.flatMap((part) => typeof record(part)?.text === "string" ? [String(record(part)?.text)] : [])
      : [];
  }).join("\n").trim();
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
