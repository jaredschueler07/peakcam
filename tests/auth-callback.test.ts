import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET } from "../app/auth/callback/route";
import { readFileSync } from "node:fs";

const origin = "https://test.invalid";
const request = (params: string, cookie = "") => new NextRequest(origin + "/auth/callback?" + params, {
  headers: { cookie },
});

test("signup confirmation never installs a session, even over an existing account", async (t) => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  t.after(() => {
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = oldKey;
  });
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "fixture";
  const calls = t.mock.method(globalThis, "fetch", async () => Response.json({
    user: { id: "fixture", email_confirmed_at: new Date().toISOString() },
    access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer",
  }));
  for (const cookie of ["", "sb-fixture-auth-token=other"]) {
    const res = await GET(request("token_hash=sample&type=signup&next=%2Ffavorites", cookie));
    assert.equal(res.headers.get("set-cookie"), null);
    const target = new URL(res.headers.get("location")!);
    assert.equal(target.pathname, "/auth");
    assert.equal(target.searchParams.get("confirmed"), "1");
    assert.equal(target.searchParams.get("next"), "/favorites");
    assert.doesNotMatch(target.href, /sample|fixture/);
  }
  assert.equal(calls.mock.callCount(), 2);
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
