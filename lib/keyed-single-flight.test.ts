import { test } from "node:test";
import assert from "node:assert/strict";
import { keyedSingleFlight } from "./keyed-single-flight";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("callers that overlap on one key share a single load", async () => {
  const gate = deferred<number>();
  let calls = 0;
  const load = keyedSingleFlight(
    async (a: string, b: string) => {
      calls += 1;
      return (await gate.promise) + a.length + b.length;
    },
    (a, b) => `${a}|${b}`,
  );

  // Three pages rendered in the same tick (the three season leaderboards).
  const all = [load("2026-10-01", "2026-12-02"), load("2026-10-01", "2026-12-02"), load("2026-10-01", "2026-12-02")];
  gate.resolve(1);
  assert.deepEqual(await Promise.all(all), [21, 21, 21]);
  assert.equal(calls, 1);
});

test("different keys load separately", async () => {
  let calls = 0;
  const load = keyedSingleFlight(
    async (key: string) => {
      calls += 1;
      return key.toUpperCase();
    },
    (key) => key,
  );
  assert.deepEqual(await Promise.all([load("a"), load("b"), load("a")]), ["A", "B", "A"]);
  assert.equal(calls, 2);
});

test("a finished load is not kept: the next caller loads again", async () => {
  let calls = 0;
  const load = keyedSingleFlight(
    async (key: string) => {
      calls += 1;
      return `${key}:${calls}`;
    },
    (key) => key,
  );
  assert.equal(await load("k"), "k:1");
  assert.equal(await load("k"), "k:2");
});

test("a failed load reaches every waiting caller and is not kept", async () => {
  let calls = 0;
  const load = keyedSingleFlight(
    async (key: string) => {
      calls += 1;
      if (calls === 1) throw new Error("statement timeout");
      return key;
    },
    (key) => key,
  );
  const first = load("k");
  const second = load("k");
  await assert.rejects(first, /statement timeout/);
  await assert.rejects(second, /statement timeout/);
  assert.equal(calls, 1);
  assert.equal(await load("k"), "k");
  assert.equal(calls, 2);
});
