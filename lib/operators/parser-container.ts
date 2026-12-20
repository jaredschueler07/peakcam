import { execFile } from "node:child_process";
import os from "node:os";

const MAX_BODY = 4 * 1024 * 1024;

export function parserArgs(image = process.env.PEAKCAM_PARSER_IMAGE) {
  if (!image || !/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Set PEAKCAM_PARSER_IMAGE to a reviewed local parser image ID");
  return [
    "run", "--rm", "--pull=never", "--network=none", "--read-only",
    "--user=65534:65534", "--cap-drop=ALL", "--security-opt=no-new-privileges",
    "--pids-limit=32", "--memory=256m", "--memory-swap=256m", "--cpus=1",
    "-i", image,
  ];
}

// The downloader cannot run child processes. Accept only a body for a
// scheduled resort over IPC. No message data goes into argv, mounts or env.
export async function isolatedParse(message: unknown, ids: readonly string[]): Promise<unknown> {
  if (!message || typeof message !== "object") return null;
  const { id, kind, text } = message as Record<string, unknown>;
  if (typeof id !== "string" || !ids.includes(id) || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)
      || (kind !== "html" && kind !== "json") || typeof text !== "string" || Buffer.byteLength(text) > MAX_BODY) return null;
  const args = parserArgs();
  return new Promise((resolve) => {
    const child = execFile("docker", args, {
      env: { PATH: process.env.PATH, HOME: os.homedir(), NODE_ENV: "production" },
      timeout: 25_000, maxBuffer: 128 * 1024, encoding: "utf8",
    }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const result = JSON.parse(stdout);
        resolve(result?.lifts ?? null);
      } catch { resolve(null); }
    });
    child.stdin?.on("error", () => resolve(null));
    child.stdin?.end(JSON.stringify({ id, kind, text }));
  });
}
