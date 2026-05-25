import {
  chooseBidWithTrace,
  chooseCardWithTrace,
  type BotActionTrace,
  type BotDecisionAction,
  type BotDecisionResult,
  type BotDecisionTrace,
  isChampionPersonality,
  type ChampionPersonality,
} from "../bot";
import { rankVal, type Card } from "../cards";
import type { GameState } from "../game";
import { createObservation } from "../botObservation";
import { championSnapshotId } from "./championSnapshot";
import { createChampionSnapshotPolicy, createRolloutSearchPolicy } from "./policies";
import type { BotPolicy, ScoredAction } from "./policies";
import { rankExpectedBidScores } from "./bidRanking";
import { createSeededRng } from "./rng";
import type { SeededRng } from "./rng";

export const fullStrengthChampionPolicyId =
  "full-strength-champion-tableaware-expectedscore-neuralleaf-endgame-rollout-scored";
export const DEFAULT_FULL_STRENGTH_THINK_MS = 30_000;
export const DEFAULT_FULL_STRENGTH_SEARCH_PROFILE = "balanced" as const;
export type FullStrengthSearchProfile = "balanced" | "full-depth";

const TRACE_TOP_ACTIONS = 5;
const MAX_PLAY_ROLLOUTS_PER_MOVE = 24;
const MAX_BID_ROLLOUTS_PER_CANDIDATE = 12;
const PLAY_ROLLOUT_STEPS = [4, 8, 16, MAX_PLAY_ROLLOUTS_PER_MOVE] as const;
const BID_ROLLOUT_STEPS = [2, 4, 8, MAX_BID_ROLLOUTS_PER_CANDIDATE] as const;
const BID_PROGRESSIVE_CANDIDATES = 4;
const PLAY_PROGRESSIVE_CANDIDATES = 5;
const BID_CONFIDENCE_MARGIN = 10;
const PLAY_CONFIDENCE_MARGIN = 4.5;
const PLAY_EQUIVALENT_TOP_EPSILON = 0.35;
const PLAY_EQUIVALENT_FIELD_MARGIN = 4.5;
const CONFIDENCE_DEPTH_FRACTION = 0.55;
const MIN_CONFIDENT_BID_ROLLOUTS_PER_CANDIDATE = 4;
const MIN_CONFIDENT_PLAY_ROLLOUTS_PER_MOVE = 8;
const MIN_DEPTH_TRICKS = 1;
const CHAMPION_LEAF_VALUE_WEIGHT = 0.35;
const ENDGAME_SOLVER_MAX_CARDS_PER_PLAYER = 2;
const ENDGAME_SOLVER_MAX_NODES = 25_000;

export interface FullStrengthTelemetry {
  elapsedMs: number;
  searchProfile: FullStrengthSearchProfile;
  maxDepthTried: number;
  targetDepth: number;
  completedFullDepth: boolean;
  rolloutsPerMove: number;
  bidRolloutsPerCandidate: number;
  confidenceMargin: number;
  stopReason: "single" | "completed" | "confidence" | "equivalent" | "timeout" | "budget";
  timedOut: boolean;
  parallelMode?: string;
  parallelWorkers?: number;
  parallelPasses?: number;
  parallelTasks?: number;
  parallelElapsedMs?: number;
  workerElapsedMs?: number;
  speedupEstimate?: number;
  parallelFallbacks?: number;
}

export interface FullStrengthParallelPassStats {
  mode: string;
  workers: number;
  tasks: number;
  elapsedMs: number;
  workerElapsedMs: number;
}

export interface FullStrengthParallelScoreResult<TAction> {
  scores: ScoredAction<TAction>[];
  stats: FullStrengthParallelPassStats;
}

export interface FullStrengthBidScoreRequest {
  state: GameState;
  playerIdx: number;
  seed: string;
  depth: number;
  bidRolloutsPerCandidate: number;
  candidateBids: readonly number[];
}

export interface FullStrengthPlayScoreRequest {
  state: GameState;
  playerIdx: number;
  seed: string;
  depth: number;
  rolloutsPerMove: number;
  candidateCardKeys: readonly string[];
}

export interface FullStrengthParallelScorer {
  scoreBidActions: (
    request: FullStrengthBidScoreRequest,
  ) => Promise<FullStrengthParallelScoreResult<number>>;
  scorePlayActions: (
    request: FullStrengthPlayScoreRequest,
  ) => Promise<FullStrengthParallelScoreResult<Card>>;
}

interface FullStrengthOptions {
  thinkMs?: number;
  searchProfile?: FullStrengthSearchProfile;
  now?: () => number;
}

interface FullStrengthAsyncOptions extends FullStrengthOptions {
  parallelScorer?: FullStrengthParallelScorer;
}

interface MutableParallelStats {
  mode: string | null;
  workers: number;
  passes: number;
  tasks: number;
  elapsedMs: number;
  workerElapsedMs: number;
  fallbacks: number;
}

interface FullStrengthParallelSummary {
  mode: string;
  workers: number;
  passes: number;
  tasks: number;
  elapsedMs: number;
  workerElapsedMs: number;
  speedupEstimate: number;
  fallbacks: number;
}

export function normalizeFullStrengthSearchProfile(value: unknown): FullStrengthSearchProfile {
  return value === "full-depth" ? "full-depth" : DEFAULT_FULL_STRENGTH_SEARCH_PROFILE;
}

export function createFullStrengthChampionPolicy(
  options: FullStrengthOptions = {},
): BotPolicy {
  const searchProfile = normalizeFullStrengthSearchProfile(options.searchProfile ?? "full-depth");
  const thinkMs = options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS;

  return {
    id: `${fullStrengthChampionPolicyId}-${searchProfile}`,
    bid({ state, playerIdx }) {
      return chooseFullStrengthChampionBidWithTrace(state, playerIdx, {
        ...options,
        thinkMs,
        searchProfile,
      }).action;
    },
    play({ state, playerIdx }) {
      return chooseFullStrengthChampionCardWithTrace(state, playerIdx, {
        ...options,
        thinkMs,
        searchProfile,
      }).action;
    },
    scoreBidActions({ state, playerIdx }) {
      const decision = chooseFullStrengthChampionBidWithTrace(state, playerIdx, {
        ...options,
        thinkMs,
        searchProfile,
      });
      return decision.trace.legalActions.flatMap((action) =>
        action.kind === "bid" && typeof action.score === "number"
          ? [{ action: action.bid, score: action.score }]
          : [],
      );
    },
    scorePlayActions({ state, playerIdx }) {
      const decision = chooseFullStrengthChampionCardWithTrace(state, playerIdx, {
        ...options,
        thinkMs,
        searchProfile,
      });
      return decision.trace.legalActions.flatMap((action) =>
        action.kind === "card" && typeof action.score === "number"
          ? [{ action: action.card, score: action.score }]
          : [],
      );
    },
  };
}

export function chooseFullStrengthChampionBidWithTrace(
  state: GameState,
  playerIdx: number,
  options: FullStrengthOptions = {},
): BotDecisionResult<number> & { telemetry: FullStrengthTelemetry } {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
  const searchProfile = normalizeFullStrengthSearchProfile(options.searchProfile);
  const canStopEarly = searchProfile !== "full-depth";
  const personality = championPersonalityFor(state, playerIdx);
  const observation = createObservation(state, playerIdx);
  const targetDepth = Math.max(1, state.tricksTotal);
  const rng = createSeededRng(fullStrengthDecisionSeed(state, playerIdx, "bid"));
  let bestScores: ScoredAction<number>[] = [];
  let maxDepthTried = 0;
  let bestBidRolloutsPerCandidate = 0;
  let lastPassElapsedMs = 0;
  let activeBids: number[] | undefined;
  const scoreByBid = new Map<number, ScoredAction<number>>();
  let stopReason: FullStrengthTelemetry["stopReason"] = "budget";
  let confidenceMargin = 0;

  if (observation.legalBids.length === 1) {
    const action = observation.legalBids[0];
    const chosenAction = bidAction(action);
    const singleTelemetry = telemetry(startedAt, now(), 0, targetDepth, true, {
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 0,
    }, { confidenceMargin: 0, searchProfile, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "bid",
        personality,
        chosenAction,
        legalActionCount: 1,
        legalActions: [{ ...chosenAction, score: 0, isChosen: true }],
        telemetry: singleTelemetry,
      }),
      telemetry: singleTelemetry,
    };
  }

  bidSearch:
  for (const bidRolloutsPerCandidate of BID_ROLLOUT_STEPS) {
    for (let depth = Math.min(MIN_DEPTH_TRICKS, targetDepth); depth <= targetDepth; depth += 1) {
      if (now() >= deadlineAt && bestScores.length > 0) break;
      if (bestScores.length > 0 && lastPassElapsedMs > 0 && now() + lastPassElapsedMs > deadlineAt) {
        break;
      }
      const passStartedAt = now();
      const scores = scoreBidPassSync({
        state,
        playerIdx,
        rng: rng.fork(`depth:${depth}:r${bidRolloutsPerCandidate}`),
        depth,
        bidRolloutsPerCandidate,
        candidateBids: activeBids,
      });
      if (scores.length > 0) {
        for (const score of scores) scoreByBid.set(score.action, score);
        const rankedPass = rankExpectedBidScores(scores);
        activeBids = topBidCandidates(
          rankedPass,
          activeBids ?? observation.legalBids,
          BID_PROGRESSIVE_CANDIDATES,
        );
        bestScores = rankExpectedBidScores(
          observation.legalBids.flatMap((bid) => {
            const score = scoreByBid.get(bid);
            return score ? [score] : [];
          }),
        );
        maxDepthTried = depth;
        bestBidRolloutsPerCandidate = bidRolloutsPerCandidate;
        const confidence = bidConfidence(
          bestScores,
          maxDepthTried,
          targetDepth,
          bidRolloutsPerCandidate,
        );
        confidenceMargin = Math.max(confidenceMargin, confidence.margin);
        if (canStopEarly && confidence.canStop) {
          stopReason = "confidence";
          break bidSearch;
        }
      }
      lastPassElapsedMs = Math.max(1, now() - passStartedAt);
    }
    if (now() >= deadlineAt && bestScores.length > 0) break;
  }

  const best = bestScores[0];
  const completedFullDepth = maxDepthTried >= targetDepth;
  if (completedFullDepth) {
    stopReason = "completed";
  } else if (now() >= deadlineAt) {
    stopReason = "timeout";
  }
  const finalTelemetry = telemetry(
    startedAt,
    now(),
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    {
      rolloutsPerMove: MAX_PLAY_ROLLOUTS_PER_MOVE,
      bidRolloutsPerCandidate: bestBidRolloutsPerCandidate,
    },
    { confidenceMargin, searchProfile, stopReason },
  );
  if (!best) {
    const fallback = chooseBidWithTrace(observation);
    return {
      ...fallback,
      telemetry: finalTelemetry,
    };
  }

  const chosenAction = bidAction(best.action);
  return {
    action: best.action,
    trace: fullStrengthTrace({
      decisionKind: "bid",
      personality,
      chosenAction,
      legalActionCount: observation.legalBids.length,
      legalActions: bestScores.map((score) => bidTrace(score, chosenAction)),
      telemetry: finalTelemetry,
    }),
    telemetry: finalTelemetry,
  };
}

export function chooseFullStrengthChampionCardWithTrace(
  state: GameState,
  playerIdx: number,
  options: FullStrengthOptions = {},
): BotDecisionResult<Card> & { telemetry: FullStrengthTelemetry } {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
  const searchProfile = normalizeFullStrengthSearchProfile(options.searchProfile);
  const canStopEarly = searchProfile !== "full-depth";
  const personality = championPersonalityFor(state, playerIdx);
  const observation = createObservation(state, playerIdx);
  const targetDepth = Math.max(1, state.tricksTotal - state.trickIdx);
  const rng = createSeededRng(fullStrengthDecisionSeed(state, playerIdx, "play"));
  let bestScores: ScoredAction<Card>[] = [];
  let maxDepthTried = 0;
  let bestRolloutsPerMove = 0;
  let lastPassElapsedMs = 0;
  let activeCardKeys: string[] | undefined;
  const scoreByCardKey = new Map<string, ScoredAction<Card>>();
  let stopReason: FullStrengthTelemetry["stopReason"] = "budget";
  let confidenceMargin = 0;

  if (observation.legalCards.length === 1) {
    const action = observation.legalCards[0];
    const chosenAction = cardAction(action);
    const singleTelemetry = telemetry(startedAt, now(), 0, targetDepth, true, {
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 0,
    }, { confidenceMargin: 0, searchProfile, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "card",
        personality,
        chosenAction,
        legalActionCount: 1,
        legalActions: [{ ...chosenAction, score: 0, isChosen: true }],
        telemetry: singleTelemetry,
      }),
      telemetry: singleTelemetry,
    };
  }

  playSearch:
  for (const rolloutsPerMove of PLAY_ROLLOUT_STEPS) {
    for (let depth = Math.min(MIN_DEPTH_TRICKS, targetDepth); depth <= targetDepth; depth += 1) {
      if (now() >= deadlineAt && bestScores.length > 0) break;
      if (bestScores.length > 0 && lastPassElapsedMs > 0 && now() + lastPassElapsedMs > deadlineAt) {
        break;
      }
      const passStartedAt = now();
      const scores = scorePlayPassSync({
        state,
        playerIdx,
        rng: rng.fork(`depth:${depth}:r${rolloutsPerMove}`),
        depth,
        rolloutsPerMove,
        candidateCardKeys: activeCardKeys,
      });
      if (scores.length > 0) {
        for (const score of scores) scoreByCardKey.set(score.action.key, score);
        activeCardKeys = topCardCandidates(
          scores,
          activeCardKeys ?? observation.legalCards.map((card) => card.key),
          PLAY_PROGRESSIVE_CANDIDATES,
        );
        bestScores = observation.legalCards.flatMap((card) => {
          const score = scoreByCardKey.get(card.key);
          return score ? [score] : [];
        }).sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return cardStrength(a.action) - cardStrength(b.action);
        });
        maxDepthTried = depth;
        bestRolloutsPerMove = rolloutsPerMove;
        const confidence = playConfidence(
          bestScores,
          maxDepthTried,
          targetDepth,
          rolloutsPerMove,
        );
        confidenceMargin = Math.max(confidenceMargin, confidence.margin);
        if (canStopEarly && confidence.canStop) {
          stopReason = confidence.reason;
          break playSearch;
        }
      }
      lastPassElapsedMs = Math.max(1, now() - passStartedAt);
    }
    if (now() >= deadlineAt && bestScores.length > 0) break;
  }

  const best = bestScores[0];
  const completedFullDepth = maxDepthTried >= targetDepth;
  if (completedFullDepth) {
    stopReason = "completed";
  } else if (now() >= deadlineAt) {
    stopReason = "timeout";
  }
  const finalTelemetry = telemetry(
    startedAt,
    now(),
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    {
      rolloutsPerMove: bestRolloutsPerMove,
      bidRolloutsPerCandidate: MAX_BID_ROLLOUTS_PER_CANDIDATE,
    },
    { confidenceMargin, searchProfile, stopReason },
  );
  if (!best) {
    const fallback = chooseCardWithTrace(observation);
    return {
      ...fallback,
      telemetry: finalTelemetry,
    };
  }

  const chosenAction = cardAction(best.action);
  return {
    action: best.action,
    trace: fullStrengthTrace({
      decisionKind: "card",
      personality,
      chosenAction,
      legalActionCount: observation.legalCards.length,
      legalActions: bestScores.map((score) => cardTrace(score, chosenAction)),
      telemetry: finalTelemetry,
    }),
    telemetry: finalTelemetry,
  };
}

export async function chooseFullStrengthChampionBidWithTraceAsync(
  state: GameState,
  playerIdx: number,
  options: FullStrengthAsyncOptions = {},
): Promise<BotDecisionResult<number> & { telemetry: FullStrengthTelemetry }> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
  const searchProfile = normalizeFullStrengthSearchProfile(options.searchProfile);
  const canStopEarly = searchProfile !== "full-depth";
  const personality = championPersonalityFor(state, playerIdx);
  const observation = createObservation(state, playerIdx);
  const targetDepth = Math.max(1, state.tricksTotal);
  const rng = createSeededRng(fullStrengthDecisionSeed(state, playerIdx, "bid"));
  const parallelStats = createParallelStats();
  let bestScores: ScoredAction<number>[] = [];
  let maxDepthTried = 0;
  let bestBidRolloutsPerCandidate = 0;
  let lastPassElapsedMs = 0;
  let activeBids: number[] | undefined;
  const scoreByBid = new Map<number, ScoredAction<number>>();
  let stopReason: FullStrengthTelemetry["stopReason"] = "budget";
  let confidenceMargin = 0;

  if (observation.legalBids.length === 1) {
    const action = observation.legalBids[0];
    const chosenAction = bidAction(action);
    const singleTelemetry = telemetry(startedAt, now(), 0, targetDepth, true, {
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 0,
    }, { confidenceMargin: 0, searchProfile, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "bid",
        personality,
        chosenAction,
        legalActionCount: 1,
        legalActions: [{ ...chosenAction, score: 0, isChosen: true }],
        telemetry: singleTelemetry,
      }),
      telemetry: singleTelemetry,
    };
  }

  bidSearch:
  for (const bidRolloutsPerCandidate of BID_ROLLOUT_STEPS) {
    for (let depth = Math.min(MIN_DEPTH_TRICKS, targetDepth); depth <= targetDepth; depth += 1) {
      if (now() >= deadlineAt && bestScores.length > 0) break;
      if (bestScores.length > 0 && lastPassElapsedMs > 0 && now() + lastPassElapsedMs > deadlineAt) {
        break;
      }
      const passStartedAt = now();
      const scores = await scoreBidPassAsync({
        state,
        playerIdx,
        rng: rng.fork(`depth:${depth}:r${bidRolloutsPerCandidate}`),
        depth,
        bidRolloutsPerCandidate,
        candidateBids: activeBids,
        legalBids: observation.legalBids,
        parallelScorer: options.parallelScorer,
        parallelStats,
      });
      if (scores.length > 0) {
        for (const score of scores) scoreByBid.set(score.action, score);
        const rankedPass = rankExpectedBidScores(scores);
        activeBids = topBidCandidates(
          rankedPass,
          activeBids ?? observation.legalBids,
          BID_PROGRESSIVE_CANDIDATES,
        );
        bestScores = rankExpectedBidScores(
          observation.legalBids.flatMap((bid) => {
            const score = scoreByBid.get(bid);
            return score ? [score] : [];
          }),
        );
        maxDepthTried = depth;
        bestBidRolloutsPerCandidate = bidRolloutsPerCandidate;
        const confidence = bidConfidence(
          bestScores,
          maxDepthTried,
          targetDepth,
          bidRolloutsPerCandidate,
        );
        confidenceMargin = Math.max(confidenceMargin, confidence.margin);
        if (canStopEarly && confidence.canStop) {
          stopReason = "confidence";
          break bidSearch;
        }
      }
      lastPassElapsedMs = Math.max(1, now() - passStartedAt);
    }
    if (now() >= deadlineAt && bestScores.length > 0) break;
  }

  const best = bestScores[0];
  const completedFullDepth = maxDepthTried >= targetDepth;
  if (completedFullDepth) {
    stopReason = "completed";
  } else if (now() >= deadlineAt) {
    stopReason = "timeout";
  }
  const finalTelemetry = telemetry(
    startedAt,
    now(),
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    {
      rolloutsPerMove: MAX_PLAY_ROLLOUTS_PER_MOVE,
      bidRolloutsPerCandidate: bestBidRolloutsPerCandidate,
    },
    { confidenceMargin, searchProfile, stopReason },
    parallelSummary(parallelStats),
  );
  if (!best) {
    const fallback = chooseBidWithTrace(observation);
    return {
      ...fallback,
      telemetry: finalTelemetry,
    };
  }

  const chosenAction = bidAction(best.action);
  return {
    action: best.action,
    trace: fullStrengthTrace({
      decisionKind: "bid",
      personality,
      chosenAction,
      legalActionCount: observation.legalBids.length,
      legalActions: bestScores.map((score) => bidTrace(score, chosenAction)),
      telemetry: finalTelemetry,
    }),
    telemetry: finalTelemetry,
  };
}

export async function chooseFullStrengthChampionCardWithTraceAsync(
  state: GameState,
  playerIdx: number,
  options: FullStrengthAsyncOptions = {},
): Promise<BotDecisionResult<Card> & { telemetry: FullStrengthTelemetry }> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
  const searchProfile = normalizeFullStrengthSearchProfile(options.searchProfile);
  const canStopEarly = searchProfile !== "full-depth";
  const personality = championPersonalityFor(state, playerIdx);
  const observation = createObservation(state, playerIdx);
  const targetDepth = Math.max(1, state.tricksTotal - state.trickIdx);
  const rng = createSeededRng(fullStrengthDecisionSeed(state, playerIdx, "play"));
  const parallelStats = createParallelStats();
  let bestScores: ScoredAction<Card>[] = [];
  let maxDepthTried = 0;
  let bestRolloutsPerMove = 0;
  let lastPassElapsedMs = 0;
  let activeCardKeys: string[] | undefined;
  const scoreByCardKey = new Map<string, ScoredAction<Card>>();
  let stopReason: FullStrengthTelemetry["stopReason"] = "budget";
  let confidenceMargin = 0;

  if (observation.legalCards.length === 1) {
    const action = observation.legalCards[0];
    const chosenAction = cardAction(action);
    const singleTelemetry = telemetry(startedAt, now(), 0, targetDepth, true, {
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 0,
    }, { confidenceMargin: 0, searchProfile, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "card",
        personality,
        chosenAction,
        legalActionCount: 1,
        legalActions: [{ ...chosenAction, score: 0, isChosen: true }],
        telemetry: singleTelemetry,
      }),
      telemetry: singleTelemetry,
    };
  }

  playSearch:
  for (const rolloutsPerMove of PLAY_ROLLOUT_STEPS) {
    for (let depth = Math.min(MIN_DEPTH_TRICKS, targetDepth); depth <= targetDepth; depth += 1) {
      if (now() >= deadlineAt && bestScores.length > 0) break;
      if (bestScores.length > 0 && lastPassElapsedMs > 0 && now() + lastPassElapsedMs > deadlineAt) {
        break;
      }
      const passStartedAt = now();
      const scores = await scorePlayPassAsync({
        state,
        playerIdx,
        rng: rng.fork(`depth:${depth}:r${rolloutsPerMove}`),
        depth,
        rolloutsPerMove,
        candidateCardKeys: activeCardKeys,
        legalCardKeys: observation.legalCards.map((card) => card.key),
        parallelScorer: options.parallelScorer,
        parallelStats,
      });
      if (scores.length > 0) {
        for (const score of scores) scoreByCardKey.set(score.action.key, score);
        activeCardKeys = topCardCandidates(
          scores,
          activeCardKeys ?? observation.legalCards.map((card) => card.key),
          PLAY_PROGRESSIVE_CANDIDATES,
        );
        bestScores = observation.legalCards.flatMap((card) => {
          const score = scoreByCardKey.get(card.key);
          return score ? [score] : [];
        }).sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return cardStrength(a.action) - cardStrength(b.action);
        });
        maxDepthTried = depth;
        bestRolloutsPerMove = rolloutsPerMove;
        const confidence = playConfidence(
          bestScores,
          maxDepthTried,
          targetDepth,
          rolloutsPerMove,
        );
        confidenceMargin = Math.max(confidenceMargin, confidence.margin);
        if (canStopEarly && confidence.canStop) {
          stopReason = confidence.reason;
          break playSearch;
        }
      }
      lastPassElapsedMs = Math.max(1, now() - passStartedAt);
    }
    if (now() >= deadlineAt && bestScores.length > 0) break;
  }

  const best = bestScores[0];
  const completedFullDepth = maxDepthTried >= targetDepth;
  if (completedFullDepth) {
    stopReason = "completed";
  } else if (now() >= deadlineAt) {
    stopReason = "timeout";
  }
  const finalTelemetry = telemetry(
    startedAt,
    now(),
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    {
      rolloutsPerMove: bestRolloutsPerMove,
      bidRolloutsPerCandidate: MAX_BID_ROLLOUTS_PER_CANDIDATE,
    },
    { confidenceMargin, searchProfile, stopReason },
    parallelSummary(parallelStats),
  );
  if (!best) {
    const fallback = chooseCardWithTrace(observation);
    return {
      ...fallback,
      telemetry: finalTelemetry,
    };
  }

  const chosenAction = cardAction(best.action);
  return {
    action: best.action,
    trace: fullStrengthTrace({
      decisionKind: "card",
      personality,
      chosenAction,
      legalActionCount: observation.legalCards.length,
      legalActions: bestScores.map((score) => cardTrace(score, chosenAction)),
      telemetry: finalTelemetry,
    }),
    telemetry: finalTelemetry,
  };
}

function telemetry(
  startedAt: number,
  finishedAt: number,
  maxDepthTried: number,
  targetDepth: number,
  completedFullDepth: boolean,
  rollouts: { rolloutsPerMove: number; bidRolloutsPerCandidate: number },
  result: {
    confidenceMargin: number;
    searchProfile: FullStrengthSearchProfile;
    stopReason: FullStrengthTelemetry["stopReason"];
  },
  parallel?: FullStrengthParallelSummary | null,
): FullStrengthTelemetry {
  return {
    elapsedMs: Math.max(0, finishedAt - startedAt),
    searchProfile: result.searchProfile,
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    rolloutsPerMove: rollouts.rolloutsPerMove,
    bidRolloutsPerCandidate: rollouts.bidRolloutsPerCandidate,
    confidenceMargin: finiteScore(result.confidenceMargin),
    stopReason: result.stopReason,
    timedOut: result.stopReason === "timeout" || result.stopReason === "budget",
    ...(parallel
      ? {
          parallelMode: parallel.mode,
          parallelWorkers: parallel.workers,
          parallelPasses: parallel.passes,
          parallelTasks: parallel.tasks,
          parallelElapsedMs: parallel.elapsedMs,
          workerElapsedMs: parallel.workerElapsedMs,
          speedupEstimate: parallel.speedupEstimate,
          parallelFallbacks: parallel.fallbacks,
        }
      : {}),
  };
}

function scoreBidPassSync(args: {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
  depth: number;
  bidRolloutsPerCandidate: number;
  candidateBids?: readonly number[];
}): ScoredAction<number>[] {
  const policy = createRolloutSearchPolicy({
    id: `${fullStrengthChampionPolicyId}-bid-depth${args.depth}-r${args.bidRolloutsPerCandidate}`,
    rolloutsPerMove: MAX_PLAY_ROLLOUTS_PER_MOVE,
    depthTricks: args.depth,
    bidRolloutsPerCandidate: args.bidRolloutsPerCandidate,
    bidDepthTricks: args.depth,
    candidateBids: args.candidateBids,
    sharedBeliefSamples: true,
    useChampionLeafValue: true,
    leafValueWeight: CHAMPION_LEAF_VALUE_WEIGHT,
    useEndgameSolver: true,
    endgameMaxCardsPerPlayer: ENDGAME_SOLVER_MAX_CARDS_PER_PLAYER,
    endgameMaxNodes: ENDGAME_SOLVER_MAX_NODES,
    utilityMode: "scored",
    fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
  });
  return policy.scoreBidActions?.({
    state: args.state,
    playerIdx: args.playerIdx,
    rng: args.rng,
  }) ?? [];
}

function scorePlayPassSync(args: {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
  depth: number;
  rolloutsPerMove: number;
  candidateCardKeys?: readonly string[];
}): ScoredAction<Card>[] {
  const policy = createRolloutSearchPolicy({
    id: `${fullStrengthChampionPolicyId}-play-depth${args.depth}-r${args.rolloutsPerMove}`,
    rolloutsPerMove: args.rolloutsPerMove,
    depthTricks: args.depth,
    bidRolloutsPerCandidate: MAX_BID_ROLLOUTS_PER_CANDIDATE,
    bidDepthTricks: args.depth,
    candidateCardKeys: args.candidateCardKeys,
    sharedBeliefSamples: true,
    useChampionLeafValue: true,
    leafValueWeight: CHAMPION_LEAF_VALUE_WEIGHT,
    useEndgameSolver: true,
    endgameMaxCardsPerPlayer: ENDGAME_SOLVER_MAX_CARDS_PER_PLAYER,
    endgameMaxNodes: ENDGAME_SOLVER_MAX_NODES,
    utilityMode: "scored",
    fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
  });
  return policy.scorePlayActions?.({
    state: args.state,
    playerIdx: args.playerIdx,
    rng: args.rng,
  }) ?? [];
}

async function scoreBidPassAsync(args: {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
  depth: number;
  bidRolloutsPerCandidate: number;
  candidateBids?: readonly number[];
  legalBids: readonly number[];
  parallelScorer?: FullStrengthParallelScorer;
  parallelStats: MutableParallelStats;
}): Promise<ScoredAction<number>[]> {
  const candidateBids = args.candidateBids ?? args.legalBids;
  if (args.parallelScorer && candidateBids.length > 1) {
    try {
      const result = await args.parallelScorer.scoreBidActions({
        state: args.state,
        playerIdx: args.playerIdx,
        seed: args.rng.seed,
        depth: args.depth,
        bidRolloutsPerCandidate: args.bidRolloutsPerCandidate,
        candidateBids,
      });
      recordParallelPass(args.parallelStats, result.stats);
      return rankExpectedBidScores(result.scores);
    } catch {
      args.parallelStats.fallbacks += 1;
    }
  }
  return scoreBidPassSync(args);
}

async function scorePlayPassAsync(args: {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
  depth: number;
  rolloutsPerMove: number;
  candidateCardKeys?: readonly string[];
  legalCardKeys: readonly string[];
  parallelScorer?: FullStrengthParallelScorer;
  parallelStats: MutableParallelStats;
}): Promise<ScoredAction<Card>[]> {
  const candidateCardKeys = args.candidateCardKeys ?? args.legalCardKeys;
  if (args.parallelScorer && candidateCardKeys.length > 1) {
    try {
      const result = await args.parallelScorer.scorePlayActions({
        state: args.state,
        playerIdx: args.playerIdx,
        seed: args.rng.seed,
        depth: args.depth,
        rolloutsPerMove: args.rolloutsPerMove,
        candidateCardKeys,
      });
      recordParallelPass(args.parallelStats, result.stats);
      return sortPlayScores(result.scores);
    } catch {
      args.parallelStats.fallbacks += 1;
    }
  }
  return scorePlayPassSync(args);
}

function sortPlayScores(scores: ScoredAction<Card>[]) {
  return [...scores].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return cardStrength(a.action) - cardStrength(b.action);
  });
}

function createParallelStats(): MutableParallelStats {
  return {
    mode: null,
    workers: 0,
    passes: 0,
    tasks: 0,
    elapsedMs: 0,
    workerElapsedMs: 0,
    fallbacks: 0,
  };
}

function recordParallelPass(stats: MutableParallelStats, pass: FullStrengthParallelPassStats) {
  stats.mode = pass.mode;
  stats.workers = Math.max(stats.workers, pass.workers);
  stats.passes += 1;
  stats.tasks += pass.tasks;
  stats.elapsedMs += Math.max(0, pass.elapsedMs);
  stats.workerElapsedMs += Math.max(0, pass.workerElapsedMs);
}

function parallelSummary(stats: MutableParallelStats): FullStrengthParallelSummary | null {
  if (stats.passes === 0 && stats.fallbacks === 0) return null;
  const elapsedMs = Math.max(0, Math.round(stats.elapsedMs));
  const workerElapsedMs = Math.max(0, Math.round(stats.workerElapsedMs));
  return {
    mode: stats.mode ?? "worker_threads",
    workers: stats.workers,
    passes: stats.passes,
    tasks: stats.tasks,
    elapsedMs,
    workerElapsedMs,
    speedupEstimate: elapsedMs > 0 ? finiteScore(workerElapsedMs / elapsedMs) : 0,
    fallbacks: stats.fallbacks,
  };
}

function fullStrengthDecisionSeed(state: GameState, playerIdx: number, kind: "bid" | "play") {
  const publicTrick = state.currentTrick
    .map((play) => `${play.playerIdx}:${play.card.key}`)
    .join(",");
  const bidCount = state.bids.filter((bid) => bid != null).length;
  return [
    "full-strength-champion",
    kind,
    `round:${state.round}`,
    `trick:${state.trickIdx}`,
    `player:${playerIdx}`,
    `bidTurn:${state.bidTurn}`,
    `turn:${state.turnIdx}`,
    `bids:${bidCount}`,
    `current:${publicTrick}`,
    `played:${state.playLog.length}`,
  ].join("|");
}

function championPersonalityFor(state: GameState, playerIdx: number): ChampionPersonality {
  const personality = state.players[playerIdx]?.personality;
  return isChampionPersonality(personality) ? personality : "champion";
}

function bidAction(bid: number): BotDecisionAction {
  return { kind: "bid", bid, label: `Bid ${bid}` };
}

function cardLabel(card: Card): string {
  return `${card.r}${card.s.toUpperCase()} deck ${card.d + 1}`;
}

function cardAction(card: Card): BotDecisionAction {
  return { kind: "card", card, cardKey: card.key, label: cardLabel(card) };
}

function finiteScore(score: number) {
  return Number.isFinite(score) ? Number(score.toFixed(6)) : 0;
}

function bidTrace(score: ScoredAction<number>, chosenAction: BotDecisionAction): BotActionTrace {
  return {
    ...bidAction(score.action),
    score: finiteScore(score.score),
    isChosen: chosenAction.kind === "bid" && score.action === chosenAction.bid,
  };
}

function cardTrace(score: ScoredAction<Card>, chosenAction: BotDecisionAction): BotActionTrace {
  return {
    ...cardAction(score.action),
    score: finiteScore(score.score),
    isChosen: chosenAction.kind === "card" && score.action.key === chosenAction.cardKey,
  };
}

function cardStrength(card: Card): number {
  return rankVal(card.r) + card.d * 0.01;
}

function scoreMargin<TAction>(scores: readonly ScoredAction<TAction>[]) {
  if (scores.length < 2) return Number.POSITIVE_INFINITY;
  const ranked = [...scores].sort((a, b) => b.score - a.score);
  return ranked[0].score - ranked[1].score;
}

function confidenceMinDepth(targetDepth: number) {
  return Math.max(2, Math.min(targetDepth, Math.ceil(targetDepth * CONFIDENCE_DEPTH_FRACTION)));
}

function bidConfidence(
  scores: readonly ScoredAction<number>[],
  depth: number,
  targetDepth: number,
  bidRolloutsPerCandidate: number,
) {
  const margin = scoreMargin(scores);
  const enoughSamples = bidRolloutsPerCandidate >= MIN_CONFIDENT_BID_ROLLOUTS_PER_CANDIDATE;
  return {
    margin,
    canStop:
      scores.length >= 2 &&
      enoughSamples &&
      depth >= confidenceMinDepth(targetDepth) &&
      margin >= BID_CONFIDENCE_MARGIN,
  };
}

function playConfidence(
  scores: readonly ScoredAction<Card>[],
  depth: number,
  targetDepth: number,
  rolloutsPerMove: number,
) {
  const margin = scoreMargin(scores);
  const ranked = [...scores].sort((a, b) => b.score - a.score);
  const topGap = ranked.length >= 2 ? ranked[0].score - ranked[1].score : Number.POSITIVE_INFINITY;
  const fieldGap = ranked.length >= 3 ? ranked[1].score - ranked[2].score : Number.POSITIVE_INFINITY;
  const enoughDepth = depth >= confidenceMinDepth(targetDepth);
  const enoughSamples = rolloutsPerMove >= MIN_CONFIDENT_PLAY_ROLLOUTS_PER_MOVE;
  const clearBest = scores.length >= 2 && enoughDepth && enoughSamples && margin >= PLAY_CONFIDENCE_MARGIN;
  const equivalentTop =
    scores.length >= 3 &&
    enoughDepth &&
    enoughSamples &&
    Math.abs(topGap) <= PLAY_EQUIVALENT_TOP_EPSILON &&
    fieldGap >= PLAY_EQUIVALENT_FIELD_MARGIN;
  return {
    margin,
    reason: equivalentTop ? "equivalent" as const : "confidence" as const,
    canStop: clearBest || equivalentTop,
  };
}

function topBidCandidates(
  rankedScores: readonly ScoredAction<number>[],
  fallbackCandidates: readonly number[],
  limit: number,
) {
  const minimum = Math.min(Math.max(2, limit), Math.max(2, fallbackCandidates.length));
  const top = rankedScores.slice(0, minimum).map((score) => score.action);
  return top.length >= 2 ? top : [...fallbackCandidates].slice(0, minimum);
}

function topCardCandidates(
  rankedScores: readonly ScoredAction<Card>[],
  fallbackCandidateKeys: readonly string[],
  limit: number,
) {
  const minimum = Math.min(Math.max(2, limit), Math.max(2, fallbackCandidateKeys.length));
  const top = rankedScores.slice(0, minimum).map((score) => score.action.key);
  return top.length >= 2 ? top : [...fallbackCandidateKeys].slice(0, minimum);
}

function fullStrengthTrace(args: {
  decisionKind: "bid" | "card";
  personality: ChampionPersonality;
  chosenAction: BotDecisionAction;
  legalActionCount: number;
  legalActions: BotActionTrace[];
  telemetry: FullStrengthTelemetry;
}): BotDecisionTrace {
  return {
    version: 1,
    decisionKind: args.decisionKind,
    personality: args.personality,
    policyId: fullStrengthChampionPolicyId,
    requestedPolicyId: `champion:${championSnapshotId}`,
    checkpointId: championSnapshotId,
    fallback: false,
    chosenAction: args.chosenAction,
    legalActionCount: args.legalActionCount,
    legalActions: args.legalActions,
    topActions: args.legalActions.slice(0, TRACE_TOP_ACTIONS),
    heuristic: {
      rolloutPolicy: fullStrengthChampionPolicyId,
      searchProfile: args.telemetry.searchProfile,
      rolloutsPerMove: args.telemetry.rolloutsPerMove,
      bidRolloutsPerCandidate: args.telemetry.bidRolloutsPerCandidate,
      maxDepthTried: args.telemetry.maxDepthTried,
      targetDepth: args.telemetry.targetDepth,
      completedFullDepth: args.telemetry.completedFullDepth,
      confidenceMargin: args.telemetry.confidenceMargin,
      confidenceDepthFraction: CONFIDENCE_DEPTH_FRACTION,
      minConfidentBidRolloutsPerCandidate: MIN_CONFIDENT_BID_ROLLOUTS_PER_CANDIDATE,
      minConfidentPlayRolloutsPerMove: MIN_CONFIDENT_PLAY_ROLLOUTS_PER_MOVE,
      parallelMode: args.telemetry.parallelMode ?? null,
      parallelWorkers: args.telemetry.parallelWorkers ?? 0,
      parallelPasses: args.telemetry.parallelPasses ?? 0,
      parallelTasks: args.telemetry.parallelTasks ?? 0,
      parallelElapsedMs: args.telemetry.parallelElapsedMs ?? 0,
      workerElapsedMs: args.telemetry.workerElapsedMs ?? 0,
      speedupEstimate: args.telemetry.speedupEstimate ?? 0,
      parallelFallbacks: args.telemetry.parallelFallbacks ?? 0,
      stopReason: args.telemetry.stopReason,
      elapsedMs: args.telemetry.elapsedMs,
      bidSelection: "expected_score",
      utilityMode: "scored",
    },
  };
}
