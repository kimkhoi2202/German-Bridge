import { createServer } from "node:http";
import type { IncomingMessage } from "node:http";
import type { GameState } from "../src/lib/game";
import {
  DEFAULT_FULL_STRENGTH_THINK_MS,
  chooseFullStrengthChampionBidWithTraceAsync,
  chooseFullStrengthChampionCardWithTraceAsync,
  chooseFullStrengthChampionBidWithTrace,
  chooseFullStrengthChampionCardWithTrace,
  normalizeFullStrengthSearchProfile,
  type FullStrengthSearchProfile,
} from "../src/lib/ai/fullStrengthChampion";
import { isChampionPersonality } from "../src/lib/bot";
import { createWorkerThreadChampionScorer, resolveChampionParallelWorkers } from "./parallelChampionScorer";

const port = Number.parseInt(process.env.PORT ?? "8080", 10);
const secret = process.env.BOT_WORKER_SECRET;
const maxThinkMs = Number.parseInt(
  process.env.CHAMPION_FULL_STRENGTH_THINK_MS ?? String(DEFAULT_FULL_STRENGTH_THINK_MS),
  10,
);
const parallelWorkerCount = resolveChampionParallelWorkers(process.env.CHAMPION_PARALLEL_WORKERS);
const defaultSearchProfile = normalizeFullStrengthSearchProfile(process.env.CHAMPION_SEARCH_PROFILE);
const forcedSearchProfile = process.env.CHAMPION_FORCE_SEARCH_PROFILE
  ? normalizeFullStrengthSearchProfile(process.env.CHAMPION_FORCE_SEARCH_PROFILE)
  : null;
const parallelScorer = parallelWorkerCount > 1
  ? createWorkerThreadChampionScorer({ workerCount: parallelWorkerCount })
  : null;

type DecideBody = {
  gameId: string;
  sequence: number;
  state: GameState;
  thinkMs?: number;
  searchProfile?: FullStrengthSearchProfile;
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  return text ? JSON.parse(text) : null;
}

function readIncomingBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function handleRequest(req: Request) {
  const url = new URL(req.url);
  if (url.pathname === "/health") {
    return jsonResponse(200, { ok: true });
  }
  if (url.pathname !== "/decide" || req.method !== "POST") {
    return jsonResponse(404, { error: "not_found" });
  }
  if (secret && req.headers.get("x-bot-worker-secret") !== secret) {
    return jsonResponse(401, { error: "unauthorized" });
  }

  const body = (await readJson(req)) as DecideBody;
  const state = body?.state;
  if (!state || typeof body.sequence !== "number") {
    return jsonResponse(400, { error: "invalid_request" });
  }

  const seatIdx = state.phase === "bidding" ? state.bidTurn : state.phase === "playing" ? state.turnIdx : null;
  const playerPersonality = seatIdx == null ? null : state.players[seatIdx]?.personality;
  if (seatIdx == null || !isChampionPersonality(playerPersonality)) {
    return jsonResponse(400, { error: "not_champion_turn" });
  }

  const thinkMs = Math.min(Math.max(1, body.thinkMs ?? maxThinkMs), maxThinkMs);
  const requestedSearchProfile = normalizeFullStrengthSearchProfile(body.searchProfile ?? defaultSearchProfile);
  const searchProfile = playerPersonality === "champion_full"
    ? "full-depth"
    : forcedSearchProfile ?? requestedSearchProfile;
  const startedAt = Date.now();
  console.log(
    JSON.stringify({
      event: "champion_decision_started",
      gameId: body.gameId,
      sequence: body.sequence,
      phase: state.phase,
      seatIdx,
      player: state.players[seatIdx]?.name ?? null,
      thinkMs,
      searchProfile,
    }),
  );
  if (state.phase === "bidding") {
    const decision = parallelScorer
      ? await chooseFullStrengthChampionBidWithTraceAsync(state, seatIdx, {
          thinkMs,
          searchProfile,
          parallelScorer,
        })
      : chooseFullStrengthChampionBidWithTrace(state, seatIdx, { thinkMs, searchProfile });
    console.log(
      JSON.stringify({
        event: "champion_decision_completed",
        gameId: body.gameId,
        sequence: body.sequence,
        phase: state.phase,
        seatIdx,
        player: state.players[seatIdx]?.name ?? null,
        elapsedMs: Date.now() - startedAt,
        telemetry: decision.telemetry,
      }),
    );
    return jsonResponse(200, {
      gameId: body.gameId,
      sequence: body.sequence,
      elapsedMs: Date.now() - startedAt,
      decision: {
        kind: "bid",
        bid: decision.action,
        trace: decision.trace,
        telemetry: decision.telemetry,
      },
    });
  }

  if (state.phase === "playing") {
    const decision = parallelScorer
      ? await chooseFullStrengthChampionCardWithTraceAsync(state, seatIdx, {
          thinkMs,
          searchProfile,
          parallelScorer,
        })
      : chooseFullStrengthChampionCardWithTrace(state, seatIdx, { thinkMs, searchProfile });
    console.log(
      JSON.stringify({
        event: "champion_decision_completed",
        gameId: body.gameId,
        sequence: body.sequence,
        phase: state.phase,
        seatIdx,
        player: state.players[seatIdx]?.name ?? null,
        elapsedMs: Date.now() - startedAt,
        telemetry: decision.telemetry,
      }),
    );
    return jsonResponse(200, {
      gameId: body.gameId,
      sequence: body.sequence,
      elapsedMs: Date.now() - startedAt,
      decision: {
        kind: "card",
        cardKey: decision.action.key,
        trace: decision.trace,
        telemetry: decision.telemetry,
      },
    });
  }

  return jsonResponse(400, { error: "unsupported_phase" });
}

createServer(async (req, res) => {
  const bodyText =
    req.method === "GET" || req.method === "HEAD" ? "" : await readIncomingBody(req);
  const request = new Request(`http://localhost${req.url ?? "/"}`, {
    method: req.method,
    headers: req.headers as HeadersInit,
    body: bodyText || null,
  });

  try {
    const response = await handleRequest(request);
    const headers: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      headers[key] = value;
    });
    res.writeHead(response.status, headers);
    res.end(await response.text());
  } catch (error) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  }
}).listen(port, "0.0.0.0", () => {
  console.log(`Full-strength champion worker listening on :${port}`);
  console.log(`Default champion search profile: ${defaultSearchProfile}`);
  if (forcedSearchProfile) {
    console.log(`Forced champion search profile: ${forcedSearchProfile}`);
  }
  if (parallelScorer) {
    console.log(`Parallel champion search enabled with ${parallelScorer.workerCount} worker threads`);
  }
});

async function shutdown() {
  if (parallelScorer) await parallelScorer.close();
  process.exit(0);
}

process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
