import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const rootDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const children = [
  spawn(process.execPath, ["--watch", "server/index.js"], {
    cwd: rootDirectory,
    stdio: "inherit",
  }),
  spawn(process.execPath, [path.join(rootDirectory, "node_modules", "vite", "bin", "vite.js")], {
    cwd: rootDirectory,
    stdio: "inherit",
  }),
];

let stopping = false;
function stopChildren(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.killed) child.kill();
  }
  process.exitCode = exitCode;
}

for (const child of children) {
  child.on("error", (error) => {
    console.error("Could not start a development process:", error);
    stopChildren(1);
  });
  child.on("exit", (code) => {
    if (!stopping) stopChildren(code ?? 1);
  });
}

process.on("SIGINT", () => stopChildren(0));
process.on("SIGTERM", () => stopChildren(0));
