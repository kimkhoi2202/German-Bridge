#!/usr/bin/env node
import { spawnSync } from "node:child_process";

const FLY_WORKER_URL = "https://german-bridge-bot-worker.fly.dev/decide";
const DEFAULT_THINK_MS = "30000";

function usage() {
  console.log(`Usage:
  pnpm champion:worker:status
  pnpm champion:worker:fly [--think-ms=30000]
  pnpm champion:worker:use local <https-worker-url> [--think-ms=30000]

Examples:
  pnpm champion:worker:use fly --think-ms=30000
  pnpm champion:worker:use local https://example.trycloudflare.com --think-ms=30000`);
}

function argValue(name, fallback) {
  const prefix = `${name}=`;
  const inline = process.argv.find((arg) => arg.startsWith(prefix));
  if (inline) return inline.slice(prefix.length);
  const index = process.argv.indexOf(name);
  if (index >= 0 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

function runConvexEnv(args) {
  const result = spawnSync("pnpm", ["convex", "env", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    const stderr = result.stderr.trim();
    throw new Error(stderr || `convex env ${args.join(" ")} failed`);
  }
  return result.stdout.trim();
}

function setProdEnv(name, value) {
  runConvexEnv(["set", "--prod", name, value]);
  console.log(`Set Convex prod ${name}.`);
}

function getProdEnv(name) {
  return runConvexEnv(["get", "--prod", name]);
}

function normalizedDecideUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Use an https URL for production Convex to call your worker.");
  }
  if (["localhost", "127.0.0.1", "::1"].includes(parsed.hostname)) {
    throw new Error("Convex production cannot call localhost. Expose it with a tunnel first.");
  }
  parsed.hash = "";
  parsed.search = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "");
  if (!parsed.pathname.endsWith("/decide")) {
    parsed.pathname = `${parsed.pathname}/decide`.replace(/\/+/g, "/");
  }
  return parsed.toString();
}

function healthUrl(decideUrl) {
  const parsed = new URL(decideUrl);
  parsed.pathname = parsed.pathname.replace(/\/decide$/, "/health");
  return parsed.toString();
}

async function printStatus() {
  const url = getProdEnv("CHAMPION_BOT_WORKER_URL");
  const thinkMs = getProdEnv("CHAMPION_FULL_STRENGTH_THINK_MS");
  const secret = getProdEnv("CHAMPION_BOT_WORKER_SECRET");
  console.log(`Convex prod worker URL: ${url}`);
  console.log(`Convex prod think budget: ${thinkMs || "(unset)"}`);
  console.log(`Convex prod worker secret: ${secret ? "set" : "missing"}`);
  if (url) {
    try {
      const response = await fetch(healthUrl(normalizedDecideUrl(url)), { signal: AbortSignal.timeout(5000) });
      console.log(`Worker health: ${response.status} ${response.ok ? "ok" : "not ok"}`);
    } catch (error) {
      console.log(`Worker health: unreachable (${error instanceof Error ? error.message : String(error)})`);
    }
  }
}

async function main() {
  const command = process.argv[2];
  if (!command || command === "--help" || command === "-h") {
    usage();
    return;
  }

  if (command === "status") {
    await printStatus();
    return;
  }

  const thinkMs = argValue("--think-ms", DEFAULT_THINK_MS);
  if (!/^\d+$/.test(thinkMs) || Number(thinkMs) <= 0) {
    throw new Error(`Invalid --think-ms value: ${thinkMs}`);
  }

  if (command === "fly") {
    setProdEnv("CHAMPION_BOT_WORKER_URL", FLY_WORKER_URL);
    setProdEnv("CHAMPION_FULL_STRENGTH_THINK_MS", thinkMs);
    await printStatus();
    return;
  }

  if (command === "local") {
    const rawUrl = process.argv[3];
    if (!rawUrl || rawUrl.startsWith("--")) {
      throw new Error("Missing local worker tunnel URL.");
    }
    const decideUrl = normalizedDecideUrl(rawUrl);
    setProdEnv("CHAMPION_BOT_WORKER_URL", decideUrl);
    setProdEnv("CHAMPION_FULL_STRENGTH_THINK_MS", thinkMs);
    await printStatus();
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  console.error("");
  usage();
  process.exit(1);
});
