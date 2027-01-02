import { gunzipSync } from "node:zlib";

// For tests that drive the real posthog-js SDK in jsdom.

/** Replay payloads are gzip bytes in a latin1 string; open every one, however deep. */
export function open(value: unknown): unknown {
  if (typeof value === "string") {
    return value.startsWith("\u001f\u008b") ? open(JSON.parse(gunzipSync(Buffer.from(value, "latin1")).toString("utf8"))) : value;
  }
  if (Array.isArray(value)) return value.map(open);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, open(item)]));
  }
  return value;
}

/** Answers every request locally and keeps what would have been sent. */
export function blockNetwork(requests: { url: string; body: unknown }[]) {
  // Plain functions, not vi.fn: the global mock reset must not give them their behaviour back.
  window.fetch = globalThis.fetch = (async (url: unknown, init?: { body?: unknown }) => {
    requests.push({ url: String(url), body: init?.body });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  class SilentRequest {
    readyState = 4;
    status = 200;
    responseText = "{}";
    onreadystatechange: null | (() => void) = null;
    withCredentials = false;
    timeout = 0;
    private url = "";
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    send(body?: unknown) {
      requests.push({ url: this.url, body });
      this.onreadystatechange?.();
    }
  }
  window.XMLHttpRequest = globalThis.XMLHttpRequest = SilentRequest as unknown as typeof XMLHttpRequest;
  Object.defineProperty(window.navigator, "sendBeacon", {
    configurable: true,
    value: (url: string, body: unknown) => requests.push({ url, body }) > 0,
  });
}
