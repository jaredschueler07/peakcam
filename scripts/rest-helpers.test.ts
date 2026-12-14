import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnv, sleep, supabaseHeaders } from "./rest-helpers.mjs";

function envFile(text: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "peakcam-env-"));
  const file = path.join(dir, ".env.local");
  fs.writeFileSync(file, text);
  return file;
}

test("loadEnv reads pairs, strips one pair of quotes and skips comments and junk", () => {
  const env: Record<string, string | undefined> = {};
  loadEnv(envFile(`# comment\n\nA=1\n B = two words \nC="quoted"\nD='single'\nE=a=b\nnot a pair\n=novalue\n`), env);
  assert.deepEqual(env, { A: "1", B: "two words", C: "quoted", D: "single", E: "a=b" });
});

test("loadEnv never overwrites a key that is already set, so the first file wins", () => {
  const env: Record<string, string | undefined> = { A: "shell", EMPTY: "" };
  loadEnv(envFile("A=file\nEMPTY=file\nB=first\n"), env);
  loadEnv(envFile("B=second\nC=second\n"), env);
  assert.deepEqual(env, { A: "shell", EMPTY: "", B: "first", C: "second" });
});

test("loadEnv treats a missing file as nothing to load", () => {
  const env: Record<string, string | undefined> = {};
  loadEnv(path.join(os.tmpdir(), "peakcam-no-such-env-file"), env);
  assert.deepEqual(env, {});
});

test("supabaseHeaders carries the key twice and the JSON type only for writes", () => {
  assert.deepEqual(supabaseHeaders("k"), { apikey: "k", Authorization: "Bearer k" });
  assert.deepEqual(supabaseHeaders("k", { json: true }), {
    apikey: "k",
    Authorization: "Bearer k",
    "Content-Type": "application/json",
  });
});

test("sleep resolves after the delay", async () => {
  const started = Date.now();
  await sleep(20);
  assert.ok(Date.now() - started >= 15);
});
