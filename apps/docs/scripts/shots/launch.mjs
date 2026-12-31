#!/usr/bin/env node
// Starts a throwaway Volt dev instance for docs screenshots: a fresh profile, its own extensions folder,
// a demo project, and a CDP port. It runs detached, so it outlives this command; stop it with
// `node launch.mjs --stop`. Usage (from the repo root, after the dev build is compiled):
//   node apps/docs/scripts/shots/launch.mjs [--port 9555] [--root /tmp/vd] [--project <dir>]
// The window is a real window on your desktop: say which one is the test window, and never type into it
// while a script drives it.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const repo = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));
const root = opt("root", "/tmp/vd");
const port = Number(opt("port", "9555"));
const ud = join(root, "ud");
const pidFile = join(root, "volt.pid");

if (args.includes("--stop")) {
  if (existsSync(pidFile)) {
    const pid = Number(readFileSync(pidFile, "utf8"));
    try {
      process.kill(-pid, "SIGTERM");
    } catch {
      try {
        process.kill(pid, "SIGTERM");
      } catch {}
    }
  }
  // the agent server a profile starts keeps running after its window closes
  try {
    execFileSync("pkill", ["-f", `volt-agent-server-main.js.*${ud}`]);
  } catch {}
  console.log("stopped");
  process.exit(0);
}

const project = resolve(opt("project", join(root, "shopfront")));
if (!existsSync(project)) {
  execFileSync(
    "node",
    [fileURLToPath(new URL("demoProject.mjs", import.meta.url)), project],
    { stdio: "inherit" },
  );
}

mkdirSync(join(ud, "User"), { recursive: true });
const settingsFile = join(ud, "User", "settings.json");
if (!existsSync(settingsFile)) {
  writeFileSync(
    settingsFile,
    `${JSON.stringify(
      {
        // native confirm sheets don't show in CDP screenshots
        "window.dialogStyle": "custom",
        "workbench.startupEditor": "none",
        "telemetry.telemetryLevel": "off",
        "update.mode": "none",
        "security.workspace.trust.enabled": false,
      },
      null,
      2,
    )}\n`,
  );
}

const env = {
  ...process.env,
  NODE_ENV: "development",
  VSCODE_DEV: "1",
  VSCODE_CLI: "1",
  VSCODE_SKIP_PRELAUNCH: "1",
  VOLT_AGENT_SERVER_LAUNCHD: "0",
};
delete env.ELECTRON_RUN_AS_NODE;
// Electron 45 builds name the binary after the product; older ones kept "Electron".
const binary = [".build/electron/VOLT.app/Contents/MacOS/VOLT", ".build/electron/VOLT.app/Contents/MacOS/Electron"]
  .map((path) => join(repo, path))
  .find((path) => existsSync(path));
const child = spawn(
  binary ?? join(repo, ".build/electron/VOLT.app/Contents/MacOS/VOLT"),
  [
    ".",
    "--disable-extension=vscode.vscode-api-tests",
    `--user-data-dir=${ud}`,
    `--extensions-dir=${join(root, "ext")}`,
    `--remote-debugging-port=${port}`,
    // a test window behind other windows is throttled and skips idle work
    "--disable-renderer-backgrounding",
    "--disable-backgrounding-occluded-windows",
    "--disable-background-timer-throttling",
    "--disable-features=CalculateNativeWinOcclusion",
    project,
  ],
  { cwd: repo, env, detached: true, stdio: ["ignore", "ignore", "ignore"] },
);
child.unref();
writeFileSync(pidFile, String(child.pid));
console.log(
  `Volt test instance pid ${child.pid}, CDP port ${port}, profile ${ud}, project ${project}`,
);
