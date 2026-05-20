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
    })
  | (FullStrengthPlayScoreRequest & {
      id: number;
      kind: "play";
      candidateCardKeys: string[];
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
const MAX_AUTO_WORKERS = 8;

let nextTaskId = 1;

export function resolveChampionParallelWorkers(value: string | undefined) {
  const raw = value?.trim().toLowerCase();
  if (!raw || raw === "0" || raw === "1" || raw === "false" || raw === "off") return 0;
  if (raw === "auto") {
    return Math.max(2, Math.min(MAX_AUTO_WORKERS, availableParallelism() - 1));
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
    const chunks = chunkItems([...request.candidateBids], this.workerCount);
    const result = await this.runChunks<number>(
      chunks.map((candidateBids) => ({
        ...request,
        kind: "bid" as const,
        candidateBids,
      })),
    );
    return result;
  }

  async scorePlayActions(
    request: FullStrengthPlayScoreRequest,
  ): Promise<FullStrengthParallelScoreResult<Card>> {
    const chunks = chunkItems([...request.candidateCardKeys], this.workerCount);
    const result = await this.runChunks<Card>(
      chunks.map((candidateCardKeys) => ({
        ...request,
        kind: "play" as const,
        candidateCardKeys,
      })),
    );
    return result;
  }

  async close() {
    await Promise.all(this.workers.map((worker) => worker.close()));
  }

  private async runChunks<TAction>(
    payloads: Omit<TaskPayload, "id">[],
  ): Promise<FullStrengthParallelScoreResult<TAction>> {
    const startedAt = Date.now();
    const responses = await Promise.all(payloads.map((payload) => this.runTask(payload)));
    const scores: ScoredAction<TAction>[] = [];
    let workerElapsedMs = 0;
    for (const response of responses) {
      workerElapsedMs += response.elapsedMs;
      if (!response.ok) throw new Error(response.error);
      scores.push(...response.scores as ScoredAction<TAction>[]);
    }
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

function workerScriptUrl() {
  return pathToFileURL(path.resolve(process.cwd(), "bot-worker/parallelChampionWorker.cjs"));
}
