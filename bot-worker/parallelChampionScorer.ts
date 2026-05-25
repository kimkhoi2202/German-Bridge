import { availableParallelism } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { pathToFileURL } from "node:url";
import type { Card } from "../src/lib/cards";
import type {
  FullStrengthBidScoreRequest,
  FullStrengthParallelPassStats,
  FullStrengthParallelScoreResult,
  FullStrengthParallelScorer,
  FullStrengthPlayScoreRequest,
} from "../src/lib/ai/fullStrengthChampion";
import type { ScoredAction } from "../src/lib/ai/policies";

type TaskPayload =
  | (FullStrengthBidScoreRequest & {
      id: number;
      kind: "bid";
      candidateBids: number[];
      rolloutStartIndex?: number;
    })
  | (FullStrengthPlayScoreRequest & {
      id: number;
      kind: "play";
      candidateCardKeys: string[];
      rolloutStartIndex?: number;
    });

type TaskResponse<TAction> =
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

const WORKER_MODE = "worker_threads";
const MAX_AUTO_WORKERS = 16;

let nextTaskId = 1;

export function resolveChampionParallelWorkers(value: string | undefined) {
  const raw = value?.trim().toLowerCase();
  if (!raw || raw === "0" || raw === "1" || raw === "false" || raw === "off") return 0;
  if (raw === "auto") {
    return Math.max(2, Math.min(MAX_AUTO_WORKERS, availableParallelism() - 1));
  }
  if (raw === "max" || raw === "all" || raw === "full") {
    return Math.max(2, availableParallelism());
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 1 ? parsed : 0;
}

export function createWorkerThreadChampionScorer(args: { workerCount: number }): FullStrengthParallelScorer & {
  close: () => Promise<void>;
  readonly workerCount: number;
} {
  return new WorkerThreadChampionScorer(args.workerCount);
}

class PooledChampionWorker {
  private readonly worker: Worker;
  private readonly pending = new Map<number, {
    resolve: (value: TaskResponse<number | Card>) => void;
    reject: (reason: Error) => void;
  }>();
  private closed = false;

  constructor(workerUrl: URL) {
    this.worker = new Worker(workerUrl, { execArgv: [] });
    this.worker.on("message", (message: TaskResponse<number | Card>) => {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      entry.resolve(message);
    });
    this.worker.on("error", (error) => this.rejectAll(error));
    this.worker.on("exit", (code) => {
      this.closed = true;
      if (code !== 0) this.rejectAll(new Error(`parallel champion worker exited with code ${code}`));
    });
  }

  run(payload: Omit<TaskPayload, "id">) {
    if (this.closed) {
      return Promise.reject(new Error("parallel champion worker is closed"));
    }
    const id = nextTaskId++;
    return new Promise<TaskResponse<number | Card>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ ...payload, id });
    });
  }

  async close() {
    this.closed = true;
    await this.worker.terminate();
  }

  private rejectAll(error: Error) {
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      entry.reject(error);
    }
  }
}

class WorkerThreadChampionScorer implements FullStrengthParallelScorer {
  readonly workerCount: number;
  private readonly workers: PooledChampionWorker[];
  private nextWorker = 0;

  constructor(workerCount: number) {
    this.workerCount = Math.max(2, Math.trunc(workerCount));
    const workerUrl = workerScriptUrl();
    this.workers = Array.from(
      { length: this.workerCount },
      () => new PooledChampionWorker(workerUrl),
    );
  }

  async scoreBidActions(
    request: FullStrengthBidScoreRequest,
  ): Promise<FullStrengthParallelScoreResult<number>> {
    const chunks = chunkRolloutWork([...request.candidateBids], request.bidRolloutsPerCandidate, this.workerCount);
    const result = await this.runChunks<number>(
      chunks.map((chunk) => ({
        ...request,
        kind: "bid" as const,
        candidateBids: chunk.items,
        bidRolloutsPerCandidate: chunk.rolloutCount,
        rolloutStartIndex: chunk.rolloutStartIndex,
      })),
      (action) => String(action),
    );
    return result;
  }

  async scorePlayActions(
    request: FullStrengthPlayScoreRequest,
  ): Promise<FullStrengthParallelScoreResult<Card>> {
    const chunks = chunkRolloutWork([...request.candidateCardKeys], request.rolloutsPerMove, this.workerCount);
    const result = await this.runChunks<Card>(
      chunks.map((chunk) => ({
        ...request,
        kind: "play" as const,
        candidateCardKeys: chunk.items,
        rolloutsPerMove: chunk.rolloutCount,
        rolloutStartIndex: chunk.rolloutStartIndex,
      })),
      (action) => action.key,
    );
    return result;
  }

  async close() {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }

  private async runChunks<TAction>(
    payloads: Omit<TaskPayload, "id">[],
    actionKey: (action: TAction) => string,
  ): Promise<FullStrengthParallelScoreResult<TAction>> {
    const startedAt = Date.now();
    const responses = await Promise.all(
      payloads.map(async (payload) => ({
        response: await this.runTask(payload),
        rolloutWeight: rolloutWeight(payload),
      })),
    );
    const scoreByAction = new Map<string, {
      action: TAction;
      weightedScore: number;
      weight: number;
    }>();
    let workerElapsedMs = 0;
    for (const { response, rolloutWeight } of responses) {
      workerElapsedMs += response.elapsedMs;
      if (!response.ok) throw new Error(response.error);
      for (const score of response.scores as ScoredAction<TAction>[]) {
        const key = actionKey(score.action);
        const current = scoreByAction.get(key);
        if (current) {
          current.weightedScore += score.score * rolloutWeight;
          current.weight += rolloutWeight;
        } else {
          scoreByAction.set(key, {
            action: score.action,
            weightedScore: score.score * rolloutWeight,
            weight: rolloutWeight,
          });
        }
      }
    }
    const scores = [...scoreByAction.values()]
      .map(({ action, weightedScore, weight }) => ({
        action,
        score: weight > 0 ? weightedScore / weight : 0,
      }))
      .sort((a, b) => b.score - a.score);
    return {
      scores,
      stats: {
        mode: WORKER_MODE,
        workers: this.workerCount,
        tasks: payloads.length,
        elapsedMs: Date.now() - startedAt,
        workerElapsedMs,
      } satisfies FullStrengthParallelPassStats,
    };
  }

  private runTask(payload: Omit<TaskPayload, "id">) {
    const worker = this.workers[this.nextWorker % this.workers.length];
    this.nextWorker += 1;
    return worker.run(payload);
  }
}

function chunkItems<T>(items: T[], maxChunks: number) {
  const chunkCount = Math.max(1, Math.min(maxChunks, items.length));
  const chunks = Array.from({ length: chunkCount }, () => [] as T[]);
  items.forEach((item, index) => {
    chunks[index % chunkCount].push(item);
  });
  return chunks.filter((chunk) => chunk.length > 0);
}

function chunkRolloutWork<T>(items: T[], rolloutCount: number, maxTasks: number) {
  const sanitizedRolloutCount = Math.max(1, Math.trunc(rolloutCount));
  if (items.length === 0) {
    return [] as Array<{ items: T[]; rolloutStartIndex: number; rolloutCount: number }>;
  }
  if (items.length >= maxTasks) {
    return chunkItems(items, maxTasks).map((chunk) => ({
      items: chunk,
      rolloutStartIndex: 0,
      rolloutCount: sanitizedRolloutCount,
    }));
  }

  const chunksPerItem = Math.max(1, Math.floor(maxTasks / items.length));
  return items.flatMap((item) =>
    splitRolloutRange(sanitizedRolloutCount, chunksPerItem).map((range) => ({
      items: [item],
      rolloutStartIndex: range.start,
      rolloutCount: range.count,
    })),
  );
}

function splitRolloutRange(rolloutCount: number, maxChunks: number) {
  const chunkCount = Math.max(1, Math.min(maxChunks, rolloutCount));
  const base = Math.floor(rolloutCount / chunkCount);
  const extra = rolloutCount % chunkCount;
  let start = 0;
  return Array.from({ length: chunkCount }, (_, index) => {
    const count = base + (index < extra ? 1 : 0);
    const range = { start, count };
    start += count;
    return range;
  });
}

function rolloutWeight(payload: Omit<TaskPayload, "id">) {
  if (payload.kind === "bid") {
    const bidPayload = payload as Omit<Extract<TaskPayload, { kind: "bid" }>, "id">;
    return Math.max(1, Math.trunc(bidPayload.bidRolloutsPerCandidate));
  }
  const playPayload = payload as Omit<Extract<TaskPayload, { kind: "play" }>, "id">;
  return Math.max(1, Math.trunc(playPayload.rolloutsPerMove));
}

function workerScriptUrl() {
  return pathToFileURL(path.resolve(process.cwd(), "bot-worker/parallelChampionWorker.cjs"));
}
