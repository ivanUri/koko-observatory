export interface Transport {
  readonly state: "idle" | "connecting" | "open" | "closed";
  connect(): Promise<void>;
  close(): void;
  send?(payload: string): void;
  subscribe(handler: (payload: string | ArrayBuffer) => void): () => void;
}

const TELEMETRY_PROTOCOL = "koko-telemetry";

export class WebSocketTransport implements Transport {
  private socket?: WebSocket;
  private listeners = new Set<(payload: string | ArrayBuffer) => void>();
  state: Transport["state"] = "idle";

  constructor(
    private readonly url: string,
    private readonly token: string = process.env.NEXT_PUBLIC_KOKO_TELEMETRY_TOKEN ?? "",
  ) {}

  async connect() {
    if (!/^[A-Za-z0-9_-]{43,}$/.test(this.token)) {
      this.state = "closed";
      throw new Error("Telemetry authentication is not configured. Start Observatory with npm run dev or set NEXT_PUBLIC_KOKO_TELEMETRY_TOKEN.");
    }
    let endpoint: URL;
    try {
      endpoint = new URL(this.url);
      if (!["ws:", "wss:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error("Invalid telemetry endpoint");
    } catch {
      this.state = "closed";
      throw new Error("Telemetry endpoint must be a valid WebSocket URL.");
    }

    this.state = "connecting";
    await new Promise<void>((resolve, reject) => {
      const socket = new WebSocket(endpoint.toString(), [TELEMETRY_PROTOCOL, "koko-auth." + this.token]);
      this.socket = socket;
      socket.binaryType = "arraybuffer";
      let settled = false;
      let timeout: number | undefined;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        if (timeout !== undefined) window.clearTimeout(timeout);
        this.state = "closed";
        reject(new Error(message));
      };
      timeout = window.setTimeout(() => {
        fail("Telemetry authentication or connection timed out.");
        socket.close();
      }, 5_000);
      socket.onopen = () => {
        if (settled) {
          socket.close();
          return;
        }
        settled = true;
        if (timeout !== undefined) window.clearTimeout(timeout);
        this.state = "open";
        resolve();
      };
      socket.onerror = () => fail("Telemetry authentication failed or the bridge is unavailable.");
      socket.onmessage = ({ data }) => {
        for (const listener of this.listeners) listener(data);
      };
      socket.onclose = () => {
        if (timeout !== undefined) window.clearTimeout(timeout);
        this.state = "closed";
        fail("Telemetry bridge closed before the connection was established.");
      };
    });
  }

  close() {
    this.socket?.close();
    this.state = "closed";
  }

  send(payload: string) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(payload);
  }

  subscribe(handler: (payload: string | ArrayBuffer) => void) {
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }
}
