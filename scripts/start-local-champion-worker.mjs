#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";

const DEFAULT_PORT = "8080";
const DEFAULT_THINK_MS = "30000";
const DEFAULT_PARALLEL_WORKERS = "1";
const DEFAULT_SEARCH_PROFILE = "balanced";

function argValue(name, fallback) {
  const prefix = `${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

function convexEnvGet(name) {
  const result = spawnSync("pnpm", ["convex", "env", "get", "--prod", name], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    throw new Error(stderr || `Unable to read Convex production env var ${name}`);
  }
  const value = result.stdout.trim();
  if (!value) throw new Error(`Convex production env var ${name} is empty`);
  return value;
}

const port = argValue("--port", process.env.PORT ?? DEFAULT_PORT);
const thinkMs = argValue("--think-ms", process.env.CHAMPION_FULL_STRENGTH_THINK_MS ?? DEFAULT_THINK_MS);
const parallelWorkers = argValue(
  "--parallel-workers",
  process.env.CHAMPION_PARALLEL_WORKERS ?? DEFAULT_PARALLEL_WORKERS,
);
const searchProfile = argValue(
  "--search-profile",
  process.env.CHAMPION_SEARCH_PROFILE ?? DEFAULT_SEARCH_PROFILE,
);

let secret;
try {
  secret = convexEnvGet("CHAMPION_BOT_WORKER_SECRET");
} catch (error) {
  console.error("Could not start local champion worker.");
  console.error(error instanceof Error ? error.message : String(error));
  console.error("Try `pnpm convex login`, then rerun this command.");
  process.exit(1);
}

console.log(`Starting local champion worker on http://localhost:${port}`);
console.log(`Health check: http://localhost:${port}/health`);
console.log(`Think budget: ${thinkMs}ms`);
console.log(`Parallel workers: ${parallelWorkers}`);
console.log(`Default search profile: ${searchProfile}`);
console.log("Using the existing Convex production worker secret without printing it.");

const child = spawn("pnpm", ["tsx", "bot-worker/server.ts"], {
  stdio: "inherit",
  env: {
    ...process.env,
    PORT: port,
    BOT_WORKER_SECRET: secret,
    CHAMPION_FULL_STRENGTH_THINK_MS: thinkMs,
    CHAMPION_PARALLEL_WORKERS: parallelWorkers,
    CHAMPION_SEARCH_PROFILE: searchProfile,
  },
});

function forward(signal) {
  process.on(signal, () => {
    child.kill(signal);
  });
}

forward("SIGINT");
forward("SIGTERM");

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
