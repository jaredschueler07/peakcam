// One input per short-lived container. Never include operator content or
// parser diagnostics in the reply to the sync job.
import { loadLiftie, parseOperatorBody } from "./parse.mjs";
import { isSafeResortId, cleanLifts } from "./core.mjs";

console.log = () => {};
try {
  process.stdin.setEncoding("utf8");
  let input = "";
  for await (const part of process.stdin) {
    input += part;
    if (input.length > 24 * 1024 * 1024) throw new Error();
  }
  const { id, kind, text } = JSON.parse(input);
  if (!isSafeResortId(id) || !["html", "json"].includes(kind) || typeof text !== "string") throw new Error();
  const liftie = await loadLiftie();
  const lifts = cleanLifts(await parseOperatorBody(liftie, id, kind, text));
  process.stdout.write(JSON.stringify({ lifts }));
} catch {
  process.exitCode = 1;
}
