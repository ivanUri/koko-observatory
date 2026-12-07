import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { isPublicAddress, isBlockedHostname, resolveProviderAddresses, postProvider, ProviderRequestError } from "../app/api/ai-insights/provider-security.ts";

test("accepts globally routable IPv4 and IPv6 addresses", () => {
  assert.equal(isPublicAddress("8.8.8.8"), true);
  assert.equal(isPublicAddress("1.1.1.1"), true);
  assert.equal(isPublicAddress("2606:4700:4700::1111"), true);
});

test("blocks private, loopback, link-local, documentation and reserved IP ranges", () => {
  for (const address of [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.16.0.1", "192.168.1.1", "198.18.0.1", "203.0.113.10", "224.0.0.1",
    "::", "::1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1", "::ffff:127.0.0.1",
  ]) assert.equal(isPublicAddress(address), false, address);
});

test("blocks local and single-label hostnames by default", () => {
  for (const hostname of ["localhost", "service", "printer.local", "metadata.internal", "example.test", "host.onion"]) {
    assert.equal(isBlockedHostname(hostname), true, hostname);
  }
  assert.equal(isBlockedHostname("api.openai.com"), false);
});

test("rejects literal loopback and local hostnames by default", async () => {
  await assert.rejects(
    resolveProviderAddresses("127.0.0.1"),
    (error) => error instanceof ProviderRequestError && error.code === "PRIVATE_NETWORK",
  );
  await assert.rejects(
    resolveProviderAddresses("localhost"),
    (error) => error instanceof ProviderRequestError && error.code === "PRIVATE_NETWORK",
  );
});

test("bounds provider response bytes even when Content-Length is absent", async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.write('{"answer":"');
    response.end("x".repeat(128) + '"}');
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  try {
    const target = new URL("http://127.0.0.1:" + server.address().port + "/v1/responses");
    await assert.rejects(
      postProvider(target, "{}", "", { allowPrivate: true, maxResponseBytes: 32 }),
      (error) => error instanceof ProviderRequestError && error.code === "RESPONSE_TOO_LARGE",
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
