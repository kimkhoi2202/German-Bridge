import { parentPort } from "node:worker_threads";
import type { Card } from "../src/lib/cards";
import type { GameState } from "../src/lib/game";
import { createChampionSnapshotPolicy, scoreRolloutBidActions, scoreRolloutCardActions } from "../src/lib/ai/policies";
import type { ScoredAction } from "../src/lib/ai/policies";
import { createSeededRng } from "../src/lib/ai/rng";

type BidTask = {
  id: number;
  kind: "bid";
  state: GameState;
  playerIdx: number;
  seed: string;
  depth: number;
  bidRolloutsPerCandidate: number;
  rolloutStartIndex?: number;
  candidateBids: number[];
};

type PlayTask = {
  id: number;
  kind: "play";
  state: GameState;
  playerIdx: number;
  seed: string;
  depth: number;
  rolloutsPerMove: number;
  rolloutStartIndex?: number;
  candidateCardKeys: string[];
};

type Task = BidTask | PlayTask;

type WorkerResponse<TAction> =
  | {
      id: number;
      ok: true;
      elapsedMs: number;
      scores: ScoredAction<TAction>[];
    }
  | {
      id: number;
      ok: false;
      elapsedMs: number;
      error: string;
    };

const fallback = createChampionSnapshotPolicy("full-strength-playout-champion");

function commonOptions(depth: number) {
  return {
    depthTricks: depth,
    bidDepthTricks: depth,
    sharedBeliefSamples: true,
    useChampionLeafValue: true,
    leafValueWeight: 0.35,
    useEndgameSolver: true,
    endgameMaxCardsPerPlayer: 2,
    endgameMaxNodes: 25_000,
    utilityMode: "scored" as const,
    fallback,
  };
}

function scoreBidTask(task: BidTask) {
  return scoreRolloutBidActions(
    {
      state: task.state,
      playerIdx: task.playerIdx,
      rng: createSeededRng(task.seed),
    },
    {
      ...commonOptions(task.depth),
      id: `parallel-bid-depth${task.depth}-r${task.bidRolloutsPerCandidate}`,
      rolloutsPerMove: 24,
      bidRolloutsPerCandidate: task.bidRolloutsPerCandidate,
      rolloutStartIndex: task.rolloutStartIndex,
      candidateBids: task.candidateBids,
    },
  );
}

function scorePlayTask(task: PlayTask) {
  return scoreRolloutCardActions(
    {
      state: task.state,
      playerIdx: task.playerIdx,
      rng: createSeededRng(task.seed),
    },
    {
      ...commonOptions(task.depth),
      id: `parallel-play-depth${task.depth}-r${task.rolloutsPerMove}`,
      rolloutsPerMove: task.rolloutsPerMove,
      bidRolloutsPerCandidate: 12,
      rolloutStartIndex: task.rolloutStartIndex,
      candidateCardKeys: task.candidateCardKeys,
    },
  );
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

if (!parentPort) {
  throw new Error("parallelChampionWorker must run inside a worker thread");
}

parentPort.on("message", (task: Task) => {
  const startedAt = Date.now();
  try {
    const scores = task.kind === "bid" ? scoreBidTask(task) : scorePlayTask(task);
    parentPort?.postMessage({
      id: task.id,
      ok: true,
      elapsedMs: Date.now() - startedAt,
      scores,
    } satisfies WorkerResponse<number | Card>);
  } catch (error) {
    parentPort?.postMessage({
      id: task.id,
      ok: false,
      elapsedMs: Date.now() - startedAt,
      error: errorMessage(error),
    } satisfies WorkerResponse<number | Card>);
  }
});
