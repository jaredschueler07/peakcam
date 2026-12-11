// Loads a page or an image route for a render test with some of its modules
// replaced, most often lib/supabase.ts: that module throws without its env
// vars and reads the database. A page component then renders from rows the test
// writes, so its wiring is tested by what it puts on the page.
//
// `node --test` runs each test file in its own process, so a replacement never
// reaches another file. Replace before loading: a module keeps what it
// imported first.
import { createRequire } from "node:module";
import { join } from "node:path";

const load = createRequire(join(process.cwd(), "package.json"));

/** Makes every later import of `request` (a package, or "./path/from/the/repo/root.ts") get `exports`. */
export function replaceModule(request: string, exports: object): void {
  const id = load.resolve(request);
  load.cache[id] = { id, filename: id, loaded: true, exports } as unknown as NodeJS.Module;
}

/** The default export of a file under app/, with the replacements made so far in place. */
export function loadRoute<Props>(file: string): (props: Props) => Promise<unknown> {
  return (load(`./${file}`) as { default: (props: Props) => Promise<unknown> }).default;
}
