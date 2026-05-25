import { describe, expect, it } from "vitest";
import { initialState, startRound, type Player } from "../../lib/game";
import { createChampionSnapshotPolicy, scoreRolloutBidActions } from "./policies";
import { createSeededRng } from "./rng";
import {
  createWorkerThreadChampionScorer,
  resolveChampionParallelWorkers,
} from "../../../bot-worker/parallelChampionScorer";

function players(n: number): Player[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    isHuman: i === 0,
    personality: i === 1 ? "champion" : "mixed",
  }));
}

describe("parallel champion scorer", () => {
  it("resolves worker counts conservatively", () => {
    expect(resolveChampionParallelWorkers(undefined)).toBe(0);
    expect(resolveChampionParallelWorkers("1")).toBe(0);
    expect(resolveChampionParallelWorkers("off")).toBe(0);
    expect(resolveChampionParallelWorkers("2")).toBe(2);
    expect(resolveChampionParallelWorkers("auto")).toBeGreaterThanOrEqual(2);
    expect(resolveChampionParallelWorkers("max")).toBeGreaterThanOrEqual(
      resolveChampionParallelWorkers("auto"),
    );
    expect(resolveChampionParallelWorkers("all")).toBe(resolveChampionParallelWorkers("max"));
    expect(resolveChampionParallelWorkers("full")).toBe(resolveChampionParallelWorkers("max"));
  });

  it("matches single-thread bid scores while using worker threads", async () => {
    const dealt = startRound(
      {
        ...initialState({
          players: players(4),
          decks: 2,
          tricksPerHand: 4,
          maxRounds: 4,
        }),
        round: 3,
      },
      createSeededRng("parallel-scorer-test").next,
    );
    const state = {
      ...dealt,
      phase: "bidding" as const,
      bids: [null, null, null, null],
      bidTurn: 1,
    };
    const seed = "parallel-score-equivalence";
    const candidateBids = [0, 1, 2];
    const scorer = createWorkerThreadChampionScorer({ workerCount: 2 });

    try {
      const parallel = await scorer.scoreBidActions({
        state,
        playerIdx: 1,
        seed,
        depth: 1,
        bidRolloutsPerCandidate: 2,
        candidateBids,
      });
      const single = scoreRolloutBidActions(
        { state, playerIdx: 1, rng: createSeededRng(seed) },
        {
          rolloutsPerMove: 24,
          depthTricks: 1,
          bidRolloutsPerCandidate: 2,
          bidDepthTricks: 1,
          candidateBids,
          sharedBeliefSamples: true,
          useChampionLeafValue: true,
          leafValueWeight: 0.35,
          useEndgameSolver: true,
          endgameMaxCardsPerPlayer: 2,
          endgameMaxNodes: 25_000,
          utilityMode: "scored",
          fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
        },
      );
      const parallelByBid = new Map(parallel.scores.map((score) => [score.action, score.score]));

      expect(parallel.stats.workers).toBe(2);
      expect(parallel.stats.tasks).toBe(2);
      expect(parallel.scores).toHaveLength(single.length);
      for (const score of single) {
        expect(parallelByBid.get(score.action)).toBeCloseTo(score.score, 8);
      }
    } finally {
      await scorer.close();
    }
  });

  it("matches single-thread bid scores when rollout samples are split across workers", async () => {
    const dealt = startRound(
      {
        ...initialState({
          players: players(4),
          decks: 2,
          tricksPerHand: 4,
          maxRounds: 4,
        }),
        round: 3,
      },
      createSeededRng("parallel-rollout-split-test").next,
    );
    const state = {
      ...dealt,
      phase: "bidding" as const,
      bids: [null, null, null, null],
      bidTurn: 1,
    };
    const seed = "parallel-rollout-split-equivalence";
    const candidateBids = [0, 1];
    const scorer = createWorkerThreadChampionScorer({ workerCount: 8 });

    try {
      const parallel = await scorer.scoreBidActions({
        state,
        playerIdx: 1,
        seed,
        depth: 1,
        bidRolloutsPerCandidate: 6,
        candidateBids,
      });
      const single = scoreRolloutBidActions(
        { state, playerIdx: 1, rng: createSeededRng(seed) },
        {
          rolloutsPerMove: 24,
          depthTricks: 1,
          bidRolloutsPerCandidate: 6,
          bidDepthTricks: 1,
          candidateBids,
          sharedBeliefSamples: true,
          useChampionLeafValue: true,
          leafValueWeight: 0.35,
          useEndgameSolver: true,
          endgameMaxCardsPerPlayer: 2,
          endgameMaxNodes: 25_000,
          utilityMode: "scored",
          fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
        },
      );
      const parallelByBid = new Map(parallel.scores.map((score) => [score.action, score.score]));

      expect(parallel.stats.workers).toBe(8);
      expect(parallel.stats.tasks).toBe(8);
      expect(parallel.scores).toHaveLength(single.length);
      for (const score of single) {
        expect(parallelByBid.get(score.action)).toBeCloseTo(score.score, 8);
      }
    } finally {
      await scorer.close();
    }
  });
});
