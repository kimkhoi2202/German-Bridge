import {
  chooseBidWithTrace,
  chooseCardWithTrace,
  type BotActionTrace,
  type BotDecisionAction,
  type BotDecisionResult,
  type BotDecisionTrace,
  isChampionPersonality,
  type Personality,
} from "../bot";
import type { Card } from "../cards";
import type { GameState } from "../game";
import { createObservation } from "../botObservation";
import type { ScoredAction } from "./policies";
import { createChampionSnapshotPolicy, createRolloutSearchPolicy } from "./policies";
import { createSeededRng } from "./rng";
import { championSnapshotId } from "./championSnapshot";
import { rankExpectedBidScores } from "./bidRanking";

export const runtimeChampionPolicyId =
  "human-playstyle-champion-tableaware-expectedscore-rollout-6x2-bid4-neuralleaf-endgame-scored";
const TRACE_TOP_ACTIONS = 5;
const RUNTIME_LEAF_VALUE_WEIGHT = 0.35;
const RUNTIME_ENDGAME_MAX_CARDS_PER_PLAYER = 2;
const RUNTIME_ENDGAME_MAX_NODES = 10_000;

const runtimeChampionPolicy = createRolloutSearchPolicy({
  id: runtimeChampionPolicyId,
  rolloutsPerMove: 6,
  depthTricks: 2,
  bidRolloutsPerCandidate: 4,
  bidDepthTricks: 2,
  utilityMode: "scored",
  useChampionLeafValue: true,
  leafValueWeight: RUNTIME_LEAF_VALUE_WEIGHT,
  useEndgameSolver: true,
  endgameMaxCardsPerPlayer: RUNTIME_ENDGAME_MAX_CARDS_PER_PLAYER,
  endgameMaxNodes: RUNTIME_ENDGAME_MAX_NODES,
  fallback: createChampionSnapshotPolicy("playable-champion-fallback"),
});

const MAX_RUNTIME_BID_CANDIDATES = 6;
const MAX_RUNTIME_CARD_CANDIDATES = 4;

export function chooseRuntimeBotBid(state: GameState, playerIdx: number): number {
  return chooseRuntimeBotBidWithTrace(state, playerIdx).action;
}

export function chooseRuntimeBotCard(state: GameState, playerIdx: number): Card {
  return chooseRuntimeBotCardWithTrace(state, playerIdx).action;
}

export function chooseRuntimeBotBidWithTrace(state: GameState, playerIdx: number): BotDecisionResult<number> {
  const observation = createObservation(state, playerIdx);
  const personality = personalityFor(state, playerIdx);
  if (!isChampionPersonality(personality)) {
    return chooseBidWithTrace(observation);
  }
  if (observation.legalBids.length > MAX_RUNTIME_BID_CANDIDATES) {
    return chooseBidWithTrace(observation);
  }

  const rng = createSeededRng(runtimeDecisionSeed(state, playerIdx, "bid"));
  const scores = rankExpectedBidScores(runtimeChampionPolicy.scoreBidActions?.({ state, playerIdx, rng }) ?? []);
  const best = scores[0];
  if (best) {
    const chosenAction = bidAction(best.action);
    return {
      action: best.action,
      trace: runtimeTrace({
        decisionKind: "bid",
        personality,
        chosenAction,
        legalActionCount: observation.legalBids.length,
        legalActions: scores.map((score) => bidTrace(score, chosenAction)),
      }),
    };
  }

  return chooseBidWithTrace(observation);
}

export function chooseRuntimeBotCardWithTrace(state: GameState, playerIdx: number): BotDecisionResult<Card> {
  const observation = createObservation(state, playerIdx);
  const personality = personalityFor(state, playerIdx);
  if (!isChampionPersonality(personality)) {
    return chooseCardWithTrace(observation);
  }
  if (observation.legalCards.length > MAX_RUNTIME_CARD_CANDIDATES) {
    return chooseCardWithTrace(observation);
  }

  const rng = createSeededRng(runtimeDecisionSeed(state, playerIdx, "play"));
  const scores = runtimeChampionPolicy.scorePlayActions?.({ state, playerIdx, rng }) ?? [];
  const best = scores[0];
  if (best) {
    const chosenAction = cardAction(best.action);
    return {
      action: best.action,
      trace: runtimeTrace({
        decisionKind: "card",
        personality,
        chosenAction,
        legalActionCount: observation.legalCards.length,
        legalActions: scores.map((score) => cardTrace(score, chosenAction)),
      }),
    };
  }

  return chooseCardWithTrace(observation);
}

function runtimeDecisionSeed(state: GameState, playerIdx: number, kind: "bid" | "play"): string {
  const publicTrick = state.currentTrick
    .map((play) => `${play.playerIdx}:${play.card.key}`)
    .join(",");
  const bidCount = state.bids.filter((bid) => bid != null).length;
  return [
    "runtime-champion",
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

function personalityFor(state: GameState, playerIdx: number): Personality {
  return state.players[playerIdx]?.personality ?? "mixed";
}

function bidAction(bid: number): BotDecisionAction {
  return { kind: "bid", bid, label: `Bid ${bid}` };
}

function cardLabel(card: Card): string {
  return `${card.r}${card.s.toUpperCase()} deck ${card.d + 1}`;
}

function cardAction(card: Card): BotDecisionAction {
  return {
    kind: "card",
    card,
    cardKey: card.key,
    label: cardLabel(card),
  };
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

function runtimeTrace(args: {
  decisionKind: "bid" | "card";
  personality: Personality;
  chosenAction: BotDecisionAction;
  legalActionCount: number;
  legalActions: BotActionTrace[];
}): BotDecisionTrace {
  return {
    version: 1,
    decisionKind: args.decisionKind,
    personality: args.personality,
    policyId: runtimeChampionPolicyId,
    requestedPolicyId: `champion:${championSnapshotId}`,
    checkpointId: championSnapshotId,
    fallback: false,
    chosenAction: args.chosenAction,
    legalActionCount: args.legalActionCount,
    legalActions: args.legalActions,
    topActions: args.legalActions.slice(0, TRACE_TOP_ACTIONS),
    heuristic: {
      rolloutPolicy: runtimeChampionPolicyId,
      bidRolloutsPerCandidate: 4,
      bidSelection: "table_aware_expected_score",
      maxRuntimeBidCandidates: MAX_RUNTIME_BID_CANDIDATES,
      maxRuntimeCardCandidates: MAX_RUNTIME_CARD_CANDIDATES,
      rolloutsPerMove: 6,
      depthTricks: 2,
      leafValueWeight: RUNTIME_LEAF_VALUE_WEIGHT,
      endgameMaxCardsPerPlayer: RUNTIME_ENDGAME_MAX_CARDS_PER_PLAYER,
      utilityMode: "scored",
    },
  };
}
