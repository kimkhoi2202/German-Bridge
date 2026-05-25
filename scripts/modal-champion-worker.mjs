#!/usr/bin/env node
import fs from "node:fs";
import { spawnSync } from "node:child_process";

const MODAL_ENV = process.env.MODAL_ENVIRONMENT ?? "main";
const MODAL_PROFILE = process.env.MODAL_PROFILE ?? "kimkhoi2202";
const PYTHON = process.env.MODAL_PYTHON ?? ".venv-modal/bin/python";
const FALLBACK_PYTHON = process.env.PYTHON ?? "python3.12";
const MODAL_APP_FILE = "modal_champion_worker.py";
const SECRET_NAME = "german-bridge-champion-worker";
const SECRET_DOTENV = ".env.modal.local";
const RAW_SECRET_FILE = ".bot-worker-secret.local";

function usage() {
  console.log(`Usage:
  pnpm champion:worker:modal:setup
  pnpm champion:worker:modal:secret
  pnpm champion:worker:modal:serve
  pnpm champion:worker:modal:deploy

Environment:
  MODAL_ENVIRONMENT=${MODAL_ENV}
  MODAL_PROFILE=${MODAL_PROFILE}
  MODAL_PYTHON=${PYTHON}

After deploy, copy the Modal web URL and run:
  pnpm champion:worker:use local https://YOUR-MODAL-URL.modal.run --think-ms=30000`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, MODAL_ENVIRONMENT: MODAL_ENV, MODAL_PROFILE },
    ...options,
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function ensureModalClient() {
  if (!fs.existsSync(PYTHON)) {
    run(FALLBACK_PYTHON, ["-m", "venv", ".venv-modal"]);
  }
  run(PYTHON, ["-m", "pip", "install", "--upgrade", "pip", "modal", "python-dotenv"]);
}

function modal(args) {
  ensureModalClient();
  run(PYTHON, ["-m", "modal", ...args]);
}

function ensureSecretDotenv() {
  if (fs.existsSync(SECRET_DOTENV)) return;
  if (!fs.existsSync(RAW_SECRET_FILE)) {
    console.error(`Missing ${SECRET_DOTENV} or ${RAW_SECRET_FILE}.`);
    console.error(`Create ${SECRET_DOTENV} with: BOT_WORKER_SECRET=...`);
    process.exit(1);
  }
  const secret = fs.readFileSync(RAW_SECRET_FILE, "utf8").trim();
  if (!secret) {
    console.error(`${RAW_SECRET_FILE} is empty.`);
    process.exit(1);
  }
  fs.writeFileSync(SECRET_DOTENV, `BOT_WORKER_SECRET=${secret}\n`, { mode: 0o600 });
  console.log(`Created ignored ${SECRET_DOTENV} from ${RAW_SECRET_FILE}.`);
}

const command = process.argv[2];

if (!command || command === "--help" || command === "-h") {
  usage();
  process.exit(0);
}

if (command === "setup") {
  ensureModalClient();
  run(PYTHON, ["-m", "modal", "setup", "--profile", MODAL_PROFILE], {
    env: { ...process.env, MODAL_ENVIRONMENT: MODAL_ENV, MODAL_PROFILE },
  });
} else if (command === "secret") {
  ensureSecretDotenv();
  modal(["secret", "create", "--env", MODAL_ENV, SECRET_NAME, "--from-dotenv", SECRET_DOTENV, "--force"]);
} else if (command === "serve") {
  modal(["serve", "--env", MODAL_ENV, MODAL_APP_FILE]);
} else if (command === "deploy") {
  modal(["deploy", "--env", MODAL_ENV, MODAL_APP_FILE]);
} else {
  console.error(`Unknown command: ${command}`);
  usage();
  process.exit(1);
}
