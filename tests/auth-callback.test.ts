import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET, POST } from "../app/auth/callback/route";
import { readFileSync } from "node:fs";

const origin = "https://test.invalid";
const request = (params: string, cookie = "") => new NextRequest(origin + "/auth/callback?" + params, {
  headers: { cookie },
});

const submit = (fields: Record<string, string>, cookie = "") => new NextRequest(origin + "/auth/callback", {
  method: "POST", headers: { cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString(),
});

/** Supabase stand-in: a hash works once, then answers as production does. */
function mockVerify(t: TestContext) {
  const env = { NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture" };
  const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const used = new Set<string>();
  return t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    const hash = JSON.parse(String(init?.body)).token_hash;
    if (used.has(hash)) return Response.json({ code: "otp_expired", msg: "One-time token not found" }, { status: 403 });
    used.add(hash);
    return Response.json({
      user: { id: "fixture", email_confirmed_at: new Date().toISOString() },
      access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer",
    });
  });
}

test("opening the signup link any number of times spends nothing; the first press still confirms", async (t) => {
  const verify = mockVerify(t);
  // Four opens, as one production signup got from mail scanners on Dec 23.
  for (let open = 0; open < 4; open++) {
    const res = await GET(request("token_hash=pkce_sample&type=signup&next=%2Ffavorites"));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /text\/html/);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("set-cookie"), null);
    const html = await res.text();
    assert.match(html, /<form method="post" action="\/auth\/callback">/);
    assert.match(html, /<meta name="referrer" content="no-referrer">/);
    assert.match(html, /name="token_hash" value="pkce_sample"/);
    assert.match(html, /name="next" value="\/favorites"/);
    assert.doesNotMatch(html, /\.submit\(|requestSubmit|\.click\(|http-equiv="refresh"| src=/i);
  }
  assert.equal(verify.mock.callCount(), 0);

  const done = new URL((await POST(submit({ token_hash: "pkce_sample", type: "signup", next: "/favorites" }))).headers.get("location")!);
  assert.equal(done.pathname, "/auth");
  assert.equal(done.searchParams.get("confirmed"), "1");
  assert.equal(done.searchParams.get("welcome"), "signup");

  // A repeat press is never counted as another signup, and keeps the destination.
  const again = new URL((await POST(submit({ token_hash: "pkce_sample", type: "signup", next: "/favorites" }))).headers.get("location")!);
  assert.equal(again.searchParams.get("reason"), "verify_failed");
  assert.equal(again.searchParams.get("next"), "/favorites");
  assert.equal(again.searchParams.has("welcome"), false);
  assert.equal(verify.mock.callCount(), 2);
});

test("signup confirmation never installs a session, even over an existing account", async (t) => {
  const verify = mockVerify(t);
  for (const [hash, cookie] of [["sample1", ""], ["sample2", "sb-fixture-auth-token=other"]]) {
    const res = await POST(submit({ token_hash: hash, type: "signup", next: "/favorites" }, cookie));
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("set-cookie"), null);
    const target = new URL(res.headers.get("location")!);
    assert.equal(target.pathname, "/auth");
    assert.equal(target.searchParams.get("confirmed"), "1");
    assert.equal(target.searchParams.get("next"), "/favorites");
    assert.doesNotMatch(target.href, /sample|fixture/);
  }
  assert.equal(verify.mock.callCount(), 2);
});

test("the confirm page escapes what it prints and drops off-origin destinations", async () => {
  const quoted = await (await GET(request("token_hash=x&type=signup&next=" + encodeURIComponent('/a?b="><script>c</script>')))).text();
  assert.doesNotMatch(quoted, /"><script>c/);
  const offsite = await (await GET(request("token_hash=x&type=signup&next=https%3A%2F%2Fevil.invalid%2F"))).text();
  assert.match(offsite, /name="next" value="\/"/);
  const badHash = await GET(request("token_hash=" + encodeURIComponent('"><b>') + "&type=signup"));
  assert.equal(new URL(badHash.headers.get("location")!).searchParams.get("reason"), "verify_failed");
});

test("a press with other token types, a bad hash or no form confirms nothing", async (t) => {
  const verify = mockVerify(t);
  const empty = new NextRequest(origin + "/auth/callback", { method: "POST" });
  for (const req of [submit({ token_hash: "x", type: "recovery" }), submit({ token_hash: "<x>", type: "signup" }), submit({}), empty]) {
    const res = await POST(req);
    assert.equal(res.headers.get("set-cookie"), null);
    assert.equal(new URL(res.headers.get("location")!).searchParams.get("error"), "auth_failed");
  }
  assert.equal(verify.mock.callCount(), 0);
});

test("unbound resets, other token types, mixed inputs and missing PKCE cookies fail closed", async () => {
  for (const params of ["token_hash=x&type=recovery", "token_hash=x&type=email", "token_hash=x&type=signup&code=y", "code=y"]) {
    const res = await GET(request(params));
    assert.equal(res.headers.get("set-cookie"), null);
    assert.equal(new URL(res.headers.get("location")!).searchParams.get("error"), "auth_failed");
  }
  const templates = JSON.parse(readFileSync("supabase/email-templates/templates.json", "utf8"));
  assert.match(templates.mailer_templates_recovery_content, /{{ .ConfirmationURL }}/);
  assert.doesNotMatch(templates.mailer_templates_recovery_content, /token_hash/);
});
