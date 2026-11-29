import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import { projectRoot } from "./sites-env.mjs";

process.env.XDG_CONFIG_HOME ??= path.join(projectRoot, ".wrangler/xdg-config");
mkdirSync(process.env.XDG_CONFIG_HOME, { recursive: true });

const extraArgs = process.argv.slice(2);
const args = [
  "./node_modules/wrangler/bin/wrangler.js",
  "dev",
  "--config", "dist/server/wrangler.json",
  "--local",
  "--persist-to", ".wrangler/state",
  "--ip", "127.0.0.1",
  "--inspector-port", "0",
];
const envFile = path.join(projectRoot, ".dev.vars");
if (!extraArgs.some((arg) => arg === "--env-file" || arg.startsWith("--env-file=")) && existsSync(envFile)) {
  args.push("--env-file", envFile);
}

const child = spawn(process.execPath, [...args, ...extraArgs], { stdio: "inherit" });
process.on("SIGINT", () => {
  // Windows sends console Ctrl+C to the child too. Calling kill would terminate it abruptly.
  if (process.platform !== "win32") child.kill("SIGINT");
});
process.on("SIGTERM", () => child.kill("SIGTERM"));

child.once("error", (error) => {
  console.error(`Could not start Wrangler: ${error.message}`);
  process.exitCode = 1;
});
child.once("exit", (code, signal) => {
  process.exitCode = code ?? (128 + constants.signals[signal]);
});
