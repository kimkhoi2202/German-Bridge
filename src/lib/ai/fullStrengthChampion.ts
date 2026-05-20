import {
  chooseBidWithTrace,
  chooseCardWithTrace,
  type BotActionTrace,
  type BotDecisionAction,
  type BotDecisionResult,
  type BotDecisionTrace,
} from "../bot";
import { rankVal, type Card } from "../cards";
import type { GameState } from "../game";
import { createObservation } from "../botObservation";
import { championSnapshotId } from "./championSnapshot";
import { createChampionSnapshotPolicy, createRolloutSearchPolicy } from "./policies";
import type { ScoredAction } from "./policies";
import { rankExpectedBidScores } from "./bidRanking";
import { createSeededRng } from "./rng";

export const fullStrengthChampionPolicyId =
  "full-strength-champion-tableaware-expectedscore-neuralleaf-endgame-rollout-scored";
export const DEFAULT_FULL_STRENGTH_THINK_MS = 30_000;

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
  maxDepthTried: number;
  targetDepth: number;
  completedFullDepth: boolean;
  rolloutsPerMove: number;
  bidRolloutsPerCandidate: number;
  confidenceMargin: number;
  stopReason: "single" | "completed" | "confidence" | "equivalent" | "timeout" | "budget";
  timedOut: boolean;
}

export function chooseFullStrengthChampionBidWithTrace(
  state: GameState,
  playerIdx: number,
  options: { thinkMs?: number; now?: () => number } = {},
): BotDecisionResult<number> & { telemetry: FullStrengthTelemetry } {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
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
    }, { confidenceMargin: 0, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "bid",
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
      const policy = createRolloutSearchPolicy({
        id: `${fullStrengthChampionPolicyId}-bid-depth${depth}-r${bidRolloutsPerCandidate}`,
        rolloutsPerMove: MAX_PLAY_ROLLOUTS_PER_MOVE,
        depthTricks: depth,
        bidRolloutsPerCandidate,
        bidDepthTricks: depth,
        candidateBids: activeBids,
        sharedBeliefSamples: true,
        useChampionLeafValue: true,
        leafValueWeight: CHAMPION_LEAF_VALUE_WEIGHT,
        useEndgameSolver: true,
        endgameMaxCardsPerPlayer: ENDGAME_SOLVER_MAX_CARDS_PER_PLAYER,
        endgameMaxNodes: ENDGAME_SOLVER_MAX_NODES,
        utilityMode: "scored",
        fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
      });
      const scores =
        policy.scoreBidActions?.({
          state,
          playerIdx,
          rng: rng.fork(`depth:${depth}:r${bidRolloutsPerCandidate}`),
        }) ?? [];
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
        if (confidence.canStop) {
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
    { confidenceMargin, stopReason },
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
  options: { thinkMs?: number; now?: () => number } = {},
): BotDecisionResult<Card> & { telemetry: FullStrengthTelemetry } {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const deadlineAt = startedAt + Math.max(1, options.thinkMs ?? DEFAULT_FULL_STRENGTH_THINK_MS);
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
    }, { confidenceMargin: 0, stopReason: "single" });
    return {
      action,
      trace: fullStrengthTrace({
        decisionKind: "card",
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
      const policy = createRolloutSearchPolicy({
        id: `${fullStrengthChampionPolicyId}-play-depth${depth}-r${rolloutsPerMove}`,
        rolloutsPerMove,
        depthTricks: depth,
        bidRolloutsPerCandidate: MAX_BID_ROLLOUTS_PER_CANDIDATE,
        bidDepthTricks: depth,
        candidateCardKeys: activeCardKeys,
        sharedBeliefSamples: true,
        useChampionLeafValue: true,
        leafValueWeight: CHAMPION_LEAF_VALUE_WEIGHT,
        useEndgameSolver: true,
        endgameMaxCardsPerPlayer: ENDGAME_SOLVER_MAX_CARDS_PER_PLAYER,
        endgameMaxNodes: ENDGAME_SOLVER_MAX_NODES,
        utilityMode: "scored",
        fallback: createChampionSnapshotPolicy("full-strength-playout-champion"),
      });
      const scores =
        policy.scorePlayActions?.({
          state,
          playerIdx,
          rng: rng.fork(`depth:${depth}:r${rolloutsPerMove}`),
        }) ?? [];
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
        if (confidence.canStop) {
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
    { confidenceMargin, stopReason },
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
  result: { confidenceMargin: number; stopReason: FullStrengthTelemetry["stopReason"] },
): FullStrengthTelemetry {
  return {
    elapsedMs: Math.max(0, finishedAt - startedAt),
    maxDepthTried,
    targetDepth,
    completedFullDepth,
    rolloutsPerMove: rollouts.rolloutsPerMove,
    bidRolloutsPerCandidate: rollouts.bidRolloutsPerCandidate,
    confidenceMargin: finiteScore(result.confidenceMargin),
    stopReason: result.stopReason,
    timedOut: result.stopReason === "timeout" || result.stopReason === "budget",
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
  chosenAction: BotDecisionAction;
  legalActionCount: number;
  legalActions: BotActionTrace[];
  telemetry: FullStrengthTelemetry;
}): BotDecisionTrace {
  return {
    version: 1,
    decisionKind: args.decisionKind,
    personality: "champion",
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
      rolloutsPerMove: args.telemetry.rolloutsPerMove,
      bidRolloutsPerCandidate: args.telemetry.bidRolloutsPerCandidate,
      maxDepthTried: args.telemetry.maxDepthTried,
      targetDepth: args.telemetry.targetDepth,
      completedFullDepth: args.telemetry.completedFullDepth,
      confidenceMargin: args.telemetry.confidenceMargin,
      confidenceDepthFraction: CONFIDENCE_DEPTH_FRACTION,
      minConfidentBidRolloutsPerCandidate: MIN_CONFIDENT_BID_ROLLOUTS_PER_CANDIDATE,
      minConfidentPlayRolloutsPerMove: MIN_CONFIDENT_PLAY_ROLLOUTS_PER_MOVE,
      stopReason: args.telemetry.stopReason,
      elapsedMs: args.telemetry.elapsedMs,
      bidSelection: "expected_score",
      utilityMode: "scored",
    },
  };
}
