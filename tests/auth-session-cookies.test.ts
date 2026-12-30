import { test } from "node:test";
import assert from "node:assert/strict";
import { createChunks, stringToBase64URL } from "@supabase/ssr";
import { unreadableSessionCookies } from "../lib/auth-session-cookies";

const base = "https://sample.supabase.co";
const key = "sb-sample-auth-token";
const encoded = "base64-" + stringToBase64URL(JSON.stringify({ test: "snow 🌨".repeat(800) }));
const chunks = createChunks(key, encoded);

test("an invalid session does not prevent sign-in or discard PKCE state", async () => {
  const damaged = { name: key, value: "base64-invalid" };
  const other = [
    { name: key + "-code-verifier", value: "preserve" },
    { name: "sb-else-auth-token", value: "base64-invalid" },
    { name: "locale", value: "en" },
  ];
  assert.deepEqual(await unreadableSessionCookies(base, [damaged, ...other]), [key]);
  assert.deepEqual(await unreadableSessionCookies(base, other), []);
});

test("a truncated native cookie clears only the damaged session chunks", async () => {
  assert.ok(chunks.length > 2);
  const partial = [chunks[0], chunks[2]];
  assert.deepEqual(await unreadableSessionCookies(base, partial), partial.map(({ name }) => name));
  assert.deepEqual(await unreadableSessionCookies(base, chunks.slice(1)), chunks.slice(1).map(c => c.name));
});

test("normal, chunked and legacy sessions reach Supabase for authentication", async () => {
  for (const jar of [
    [{ name: key, value: "base64-" + stringToBase64URL("{}") }],
    [{ name: key, value: "{}" }],
    chunks.slice().reverse(),
    [],
  ]) {
    assert.deepEqual(await unreadableSessionCookies(base, jar), []);
  }
});
