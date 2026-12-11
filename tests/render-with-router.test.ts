// tests/helpers/render-with-router.tsx is the only file that imports the App
// Router's contexts from next/dist, an internal path Next may move or reshape
// in any release. Seven test files used to import it and keep their own copy
// of the stub router, so one upgrade could break all of them at once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { usePathname, useRouter } from "next/navigation";
import { renderWithRouter } from "./helpers/render-with-router";

const HELPER = "tests/helpers/render-with-router.tsx";

/** What a page component asks Next for while it renders. */
function Probe() {
  const router = useRouter();
  return createElement("p", null, `push is a ${typeof router.push}; the path is ${usePathname() ?? "not set"}`);
}

test("a component that calls useRouter() and usePathname() renders under the helper", () => {
  assert.throws(() => renderToStaticMarkup(createElement(Probe)), /app router to be mounted/, "useRouter() needs the context the helper provides");
  assert.equal(renderWithRouter(createElement(Probe)), "<p>push is a function; the path is not set</p>");
  assert.equal(renderWithRouter(createElement(Probe), { pathname: "/compare" }), "<p>push is a function; the path is /compare</p>");
});

function testSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "node_modules" || name.startsWith(".") ? [] : testSources(path);
    const inTests = path.split(sep)[0] === "tests";
    return /\.(?:ts|tsx|mjs)$/.test(name) && (inTests || /\.test\./.test(name)) ? [path.split(sep).join("/")] : [];
  });
}

test("only the helper imports the App Router contexts from next/dist", () => {
  const files = ["tests", "lib", "scripts"].flatMap(testSources);
  assert.ok(files.includes(HELPER) && files.length > 100, "the scan is not reading the test files");
  const importers = files.filter((file) => /["']next\/dist\/shared\/lib\//.test(readFileSync(file, "utf8")));
  assert.deepEqual(importers, [HELPER]);
});
