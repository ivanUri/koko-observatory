<div align="center">

# Koko Observatory

### See what your browser runtime is actually doing

**Real-time telemetry · Network timeline · Execution graphs · Runtime inspection**

[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-EA4AAA?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/ivanUri)
[![Core](https://img.shields.io/badge/Engine-Koko%20Core-F7A41D)](https://github.com/ivanUri/koko-core)
[![SDK](https://img.shields.io/badge/Automation-Koko%20SDK-3178C6)](https://github.com/ivanUri/koko-sdk)

</div>

---

**Koko Observatory** is the inspection and observability workspace for the [Koko browser runtime](https://github.com/ivanUri/koko-core). It helps developers understand what happens during navigation, network requests, JavaScript execution, and agent-driven browser workflows.

It is a standalone **Next.js 15** application, separate from the runtime engine.

> **Status:** Active development. Live visualizations require a compatible telemetry source; this repository is not a hosted monitoring service.

## What can you inspect?

| Surface | Purpose |
| --- | --- |
| **Runtime overview** | Incremental charts powered by Apache ECharts |
| **Event timeline** | Windowed browsing of runtime and request events |
| **Execution graph** | React Flow graph with custom nodes and layout controls |
| **Action Journal replay** | Inspect versioned, deterministic workflow traces |
| **Structured event inspector** | Monaco-powered event and payload inspection |
| **Runtime console** | xterm.js-based console interface |
| **Artifact export** | Captured HTML, Markdown, and JSON outputs |
| **Advanced URL inspection** | Wait conditions, selectors, scripts, headers, User-Agent, and cookies |

## Quick start

```bash
git clone https://github.com/ivanUri/koko-observatory.git
cd koko-observatory
npm install
npm run dev
```

Open the local URL printed by Next.js (typically `http://localhost:3000`).

## Connect live Koko telemetry

Observatory consumes Koko telemetry over WebSocket. Set the endpoint before starting the UI:

## Product surfaces

- Realtime runtime overview using incremental Apache ECharts updates.
- Windowed event timeline and request explorer.
- React Flow execution graph with custom nodes, minimap, animated edges, and
  layout selection.
- Deterministic replay surface for versioned Action Journal workflows.
- Monaco-based structured event inspector.
- xterm.js runtime console.
- Export workspace for captured site HTML, Markdown, and JSON artifacts.
- Global inspector advanced run options for wait strategy, deadlines, selectors,
  wait scripts, User-Agent, fixed headers, and cookie JSON import.

## Nuclei active scans

Install [Nuclei](https://docs.projectdiscovery.io/opensource/nuclei/install)
and its community templates on the host running the telemetry bridge. The
bridge locates `nuclei` in PATH, `./.tools/bin/nuclei`, or the executable named
by `KOKO_NUCLEI_BINARY`. Install or update templates with `nuclei -ut` before
starting Observatory; scans disable automatic template update checks. Set
`KOKO_NUCLEI_TEMPLATES_DIR` to the community templates root when using a
non-default template installation. `./.tools/nuclei-templates` is also
detected automatically when present.

Inspect a URL, open **Security Evidence**, select that execution and an HTTP
template profile, confirm authorization, and start the scan. Profiles cover
community technology, exposure, or CVE templates. These make new requests and
are not passive inspection; templates may have side effects or contact endpoints
outside the target. Redirects and Interactsh are disabled, and scans are bounded
to 5 requests per second, 2 concurrent templates, 120 seconds and 500 findings.
The UI retains the template ID, matcher metadata, target URL without query
parameters and reference links. Request/response excerpts are opt-in, capped
at 16 KB each and stored in local telemetry. Common credential headers and
request query strings are redacted; other sensitive body data may remain.
Extracted values are not retained. A template match is not automatically proof
of exploitation.

The bridge requires a per-launch authentication secret for every WebSocket
client. It validates exact browser Origins, rejects unauthenticated non-browser
clients, caps incoming command frames at 64 KiB, and rate-limits commands.
The dev launcher generates and shares the secret automatically. See the Local
telemetry security section for separate-process setup.

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

The telemetry bridge forwards completed runtime records over WebSocket. Set
`NEXT_PUBLIC_KOKO_TELEMETRY_URL` when the Observatory is started, for example:

```bash
NEXT_PUBLIC_KOKO_TELEMETRY_URL=ws://127.0.0.1:9223/telemetry npm run dev
```

Without an explicit endpoint, the UI uses `ws://127.0.0.1:9223/telemetry`. The endpoint must be available for live data.

### End-to-end local example

**1. Capture runtime events** from the Koko Core checkout:

```bash
mkdir -p .koko-observatory
KOKO_INTERNET_JOURNEY_FILE="$PWD/.koko-observatory/internet-journey.jsonl" \
  ./zig-out/bin/koko fetch https://example.com
```

**2. Start the forwarding bridge** from the Observatory checkout (adjust the relative path if your folders differ):

```bash
KOKO_INTERNET_JOURNEY_FILE="../koko-core/.koko-observatory/internet-journey.jsonl" \
  npm run telemetry:bridge
```

**3. Run the UI:**

```bash
NEXT_PUBLIC_KOKO_TELEMETRY_URL=ws://127.0.0.1:9223/telemetry npm run dev
```

The bridge forwards completed JSONL records; **Core owns timing calculations**. It does not infer or rewrite measurements.

## Telemetry model

Internet Journey can display network stages such as `dns`, `tcp`, `tls`, `request`, `routing`, `server`, and `response` when provided by Koko's `TelemetryEvent` envelope.

Optional payload fields include `url`, `responseStatus`, and `responseBodyBytes`. Available visualizations depend on the events actually emitted by the runtime.

The Advanced inspector can pass run options to the bridge. Fixed headers use `Name: value` lines, while cookies may be imported as JSON or supplied by file path. Avoid uploading or exposing sensitive session data in shared environments.

## Local telemetry security

The live bridge binds to loopback and requires a per-launch, 256-bit bearer
secret during the WebSocket handshake. The browser sends it as a WebSocket
subprotocol, never as a URL query parameter. The bridge also checks the exact
configured browser Origin, limits incoming command frames to 64 KiB, and
applies a per-connection command rate limit. The dev launcher generates a
fresh secret and passes it to both the bridge and the local UI automatically.

When running the bridge and UI as separate processes, set the same secret in
both environments and explicitly list the UI origins:

    export KOKO_TELEMETRY_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
    export NEXT_PUBLIC_KOKO_TELEMETRY_TOKEN="$KOKO_TELEMETRY_TOKEN"
    export KOKO_ALLOWED_ORIGINS="http://localhost:4000,http://127.0.0.1:4000"

Keep the secret private. Do not put it in source control, a public issue, or a
shared screenshot. Non-browser clients must also present the same token.

AI Insights accepts HTTPS provider endpoints that resolve exclusively to public
IP addresses. DNS results are validated and pinned for the outbound connection,
redirects are not followed, request bodies are capped at 96 KiB, and provider
responses are capped at 2 MiB. To use a trusted local/private model such as
Ollama, explicitly set KOKO_AI_ALLOW_PRIVATE_ENDPOINTS=true on the server.
Only enable that override in a trusted local environment because it disables
the private-network SSRF guard for AI provider endpoints.

## Development and validation

```bash
npx tsc --noEmit
npm run lint
npm test
```

For implementation details, see [Architecture](docs/ARCHITECTURE.md).

## Koko ecosystem

| Project | Role |
| --- | --- |
| [Koko Core](https://github.com/ivanUri/koko-core) | Zig + V8 browser runtime and automation infrastructure |
| [Koko SDK](https://github.com/ivanUri/koko-sdk) | TypeScript automation, extraction, and agent APIs |
| [Koko Observatory](https://github.com/ivanUri/koko-observatory) | Runtime telemetry, network inspection, and execution visualization |

## Contributing

Bug reports, reproducible telemetry traces with sensitive data removed, UX feedback, and focused pull requests are welcome.

---

<div align="center">

**Make browser execution observable.**

[Explore Koko Core](https://github.com/ivanUri/koko-core) · [Explore Koko SDK](https://github.com/ivanUri/koko-sdk) · [Sponsor development](https://github.com/sponsors/ivanUri)

</div>
