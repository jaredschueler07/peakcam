import path from "node:path";
import fs from "node:fs";
import os from "node:os";

// Only trusted, locally provisioned images. No fallback to an unsandboxed binary.
export function mediaCommand(tool: string, args: readonly string[], image = process.env.PEAKCAM_MEDIA_IMAGE) {
  if (!image || !/^(?:[a-z0-9][a-z0-9./_-]*@)?sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error("Set PEAKCAM_MEDIA_IMAGE to the reviewed local image digest");
  }
  if (tool !== "ffmpeg" && tool !== "ffprobe") throw new Error("Invalid media tool");
  const uid = process.getuid?.();
  if (!uid) throw new Error("Media jobs require an unprivileged user");
  const command = [
    "run", "--rm", "--pull=never", "--network=none", "--read-only", "--cap-drop=ALL",
    "--security-opt=no-new-privileges", "--user", String(uid), "--memory=512m", "--memory-swap=512m",
    "--pids-limit=64", "--cpus=2", "--ulimit", "fsize=16777216:16777216",
    "--entrypoint=/usr/bin/timeout",
  ];
  const inside = [...args];
  const mount = (file: string, target: string, write: boolean) => {
    if (!path.isAbsolute(file) || file.includes(",") || !fs.realpathSync(file).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)) {
      throw new Error("Expected local temporary media");
    }
    command.push("--mount", `type=bind,source=${file},target=${target}${write ? "" : ",readonly"}`);
  };
  if (!args.includes("-version")) {
    const input = tool === "ffprobe" ? args.length - 1 : args.indexOf("-i") + 1;
    if (input <= 0 || !path.isAbsolute(args[input])) throw new Error("Local media required");
    if (args[input].endsWith("/f%05d.jpg")) {
      mount(path.dirname(args[input]), "/frames", false);
      inside[input] = "/frames/f%05d.jpg";
    } else {
      mount(args[input], "/source", false);
      inside[input] = "/source";
    }
    if (tool === "ffmpeg" && args.at(-1) !== "-") {
      const file = args.at(-1)!;
      if (!path.isAbsolute(file) || !/\.(jpg|mp4)$/.test(file) || !fs.realpathSync(path.dirname(file)).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)) throw new Error("Invalid output");
      // Mount a single regular file, never a writable directory or the checkout.
      fs.closeSync(fs.openSync(file, fs.constants.O_CREAT | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600));
      inside[inside.length - 1] = "/result" + path.extname(file);
      mount(file, inside.at(-1)!, true);
    }
    inside.unshift("-protocol_whitelist", tool === "ffprobe" ? "file" : "file,pipe", "-max_alloc", "134217728");
  }
  command.push(image, "-s", "KILL", args.includes("-framerate") ? "285" : "50", "/usr/bin/" + tool, ...inside);
  return {
    args: command,
    env: { NODE_ENV: "production" as const, PATH: "/Applications/Docker.app/Contents/Resources/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin", HOME: os.homedir() },
  };
}
