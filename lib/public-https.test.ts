import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { EventEmitter } from "node:events";
import dns from "node:dns/promises";
import https from "node:https";
import type { LookupFunction } from "node:net";
import { boundedText, isPublicAddress, publicLookup, publicHttps } from "./public-https";
import { deliverWebhook, generateWebhookSecret, validateWebhookUrl } from "./alerts/webhooks";

test("public addresses only, including IPv6 and canonicalized URL literals", () => {
  for (const address of ["0.0.0.0", "10.1.2.3", "100.100.100.200", "127.0.0.1",
    "169.254.169.254", "168.63.129.16", "172.16.0.1", "192.0.0.1", "192.168.1.1",
    "198.18.1.2", "198.51.100.1", "203.0.113.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:8.8.8.8", "::ffff:127.0.0.1", "fd00::1", "fe80::1", "ff02::1",
    "64:ff9b::1", "2001:db8::1", "2002::1", "3fff::1"]) {
    assert.equal(isPublicAddress(address), false, address);
    const literal = address.includes(":") ? "[" + address + "]" : address;
    assert.equal(validateWebhookUrl("https://" + literal).ok, false, address);
  }
  for (const host of ["localhost.", "example.local.", "localhost.localhost", "127.1", "single-label"]) {
    assert.equal(validateWebhookUrl("https://" + host).ok, false, host);
  }
  for (const address of ["8.8.8.8", "2606:4700:4700::1111"]) assert.ok(isPublicAddress(address));
});

test("delivery checks all DNS answers on a fresh pinned connection per retry", async (t) => {
  let lookups = 0;
  const allowed = { address: "8.8.8.8", family: 4 };
  t.mock.method(dns, "lookup", async () => ++lookups === 1
    ? [allowed] : [allowed, { address: "fd00::1", family: 6 }]);
  const pinned: unknown[] = [];
  // Mock both network layers. Exercise the actual lookup supplied to Node.
  t.mock.method(https, "request", (url: URL, init: { lookup: LookupFunction; agent: boolean }, done: (res: IncomingMessage) => void) => {
    assert.equal(url.hostname, "webhook.example");
    assert.equal(init.agent, false);
    const req = Object.assign(new EventEmitter(), {
      end() {
        init.lookup(url.hostname, { all: true }, (err, addresses) => {
          if (err) return req.emit("error", err);
          pinned.push(addresses);
          done({ statusCode: 503, headers: {}, destroy() {} } as IncomingMessage);
        });
      },
    });
    return req;
  });
  const result = await deliverWebhook({
    url: "https://webhook.example", body: "{}", secret: generateWebhookSecret(), sleep: async () => {},
  });
  assert.equal(lookups, 3);
  assert.deepEqual(pinned, [[allowed]]);
  assert.equal(result.status, null);
  assert.equal(result.ok, false);
});

test("admission rejects bad literals before HTTPS, and empty DNS answers fail closed", async (t) => {
  const requests = t.mock.method(https, "request", () => { throw new Error("unexpected transport"); });
  for (const url of ["https://[::1]/", "http://example.org", "https://user@example.org/"]) {
    await assert.rejects(publicHttps.request(new URL(url), {
      signal: AbortSignal.timeout(100), headers: {},
    }), /Invalid HTTPS/);
  }
  assert.equal(requests.mock.callCount(), 0);
  t.mock.method(dns, "lookup", async () => []);
  const result = await new Promise((resolve) => publicLookup("test.example", {}, resolve));
  assert.ok(result instanceof Error);
});

test("response body is bounded while streaming even without content-length", async () => {
  function response(...chunks: string[]) {
    return Object.assign(Readable.from(chunks.map((chunk) => Buffer.from(chunk))), { headers: {} }) as IncomingMessage;
  }
  assert.equal(await boundedText(response("ab", "c"), 3), "abc");
  const stream = response("ab", "cd", "ef");
  await assert.rejects(boundedText(stream, 3), /too large/);
  assert.ok(stream.destroyed);
  const large = response();
  large.headers["content-length"] = "101";
  await assert.rejects(boundedText(large, 100), /too large/);
  assert.ok(large.destroyed);
});
