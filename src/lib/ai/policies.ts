import { chooseBid, chooseCard, handEquity } from "../bot";
import { createObservation } from "../botObservation";
import { buildShoe, rankVal, type Card, type Suit } from "../cards";
import {
  championSnapshotId,
  estimateChampionScoreValue,
  scoreChampionBidActions,
  scoreChampionCardActions,
} from "./championSnapshot";
import {
  placeBid,
  playCard,
  settleTrick,
  type GameState,
} from "../game";
import { score as scoreRound } from "../scoring";
import { tableAwareBidScoreAdjustment } from "./biddingContext";
import type { SeededRng } from "./rng";

export interface BidContext {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
}

export interface PlayContext {
  state: GameState;
  playerIdx: number;
  rng: SeededRng;
}

export interface BotPolicy {
  readonly id: string;
  bid: (context: BidContext) => number;
  play: (context: PlayContext) => Card;
  scoreBidActions?: (context: BidContext) => ScoredAction<number>[];
  scorePlayActions?: (context: PlayContext) => ScoredAction<Card>[];
}

export interface ScoredAction<TAction> {
  action: TAction;
  score: number;
}

export function createBaselinePolicy(id = "baseline"): BotPolicy {
  return {
    id,
    bid({ state, playerIdx }) {
      return chooseBid(createObservation(state, playerIdx));
    },
    play({ state, playerIdx }) {
      return chooseCard(createObservation(state, playerIdx));
    },
  };
}

export function createRandomLegalPolicy(id = "random-legal"): BotPolicy {
  return {
    id,
    bid({ state, playerIdx, rng }) {
      return rng.pick(createObservation(state, playerIdx).legalBids);
    },
    play({ state, playerIdx, rng }) {
      return rng.pick(createObservation(state, playerIdx).legalCards);
    },
  };
}

export function createChampionSnapshotPolicy(id = `champion:${championSnapshotId}`): BotPolicy {
  const fallback = createBaselinePolicy("champion-fallback");
  return {
    id,
    bid({ state, playerIdx, rng }) {
      const observation = createObservation(state, playerIdx);
      const best = scoreChampionBidActions(observation)[0];
      return best?.bid ?? fallback.bid({ state, playerIdx, rng });
    },
    play({ state, playerIdx, rng }) {
      const observation = createObservation(state, playerIdx);
      const best = scoreChampionCardActions(observation)[0];
      return best?.card ?? fallback.play({ state, playerIdx, rng });
    },
  };
}

export interface RolloutSearchOptions {
  id?: string;
  rolloutsPerMove?: number;
  depthTricks?: number;
  bidRolloutsPerCandidate?: number;
  bidDepthTricks?: number;
  candidateBids?: readonly number[];
  candidateCardKeys?: readonly string[];
  sharedBeliefSamples?: boolean;
  rolloutStartIndex?: number;
  useChampionLeafValue?: boolean;
  leafValueWeight?: number;
  useEndgameSolver?: boolean;
  endgameMaxCardsPerPlayer?: number;
  endgameMaxNodes?: number;
  fallback?: BotPolicy;
  utilityMode?: "legacy" | "scored";
}

export function createRolloutSearchPolicy(options: RolloutSearchOptions = {}): BotPolicy {
  const config = normalizeRolloutSearchOptions(options);

  return {
    id: options.id ?? `rollout-${config.rolloutsPerMove}x${config.depthTricks}`,
    bid(context) {
      return scoreRolloutBidActions(context, config)[0]?.action ?? config.fallback.bid(context);
    },
    play(context) {
      return scoreRolloutCardActions(context, config)[0]?.action ?? config.fallback.play(context);
    },
    scoreBidActions(context) {
      return scoreRolloutBidActions(context, config);
    },
    scorePlayActions(context) {
      return scoreRolloutCardActions(context, config);
    },
  };
}

interface NormalizedRolloutSearchOptions {
  rolloutsPerMove: number;
  depthTricks: number;
  bidRolloutsPerCandidate: number;
  bidDepthTricks: number;
  candidateBids?: readonly number[];
  candidateCardKeys?: readonly string[];
  sharedBeliefSamples: boolean;
  rolloutStartIndex: number;
  useChampionLeafValue: boolean;
  leafValueWeight: number;
  useEndgameSolver: boolean;
  endgameMaxCardsPerPlayer: number;
  endgameMaxNodes: number;
  fallback: BotPolicy;
  utilityMode: "legacy" | "scored";
}

interface EndgameSearchContext {
  nodes: number;
  memo: Map<string, number>;
}

function normalizeRolloutSearchOptions(options: RolloutSearchOptions): NormalizedRolloutSearchOptions {
  return {
    rolloutsPerMove: options.rolloutsPerMove ?? 16,
    depthTricks: options.depthTricks ?? 2,
    bidRolloutsPerCandidate: options.bidRolloutsPerCandidate ?? 0,
    bidDepthTricks: options.bidDepthTricks ?? Number.POSITIVE_INFINITY,
    candidateBids: options.candidateBids,
    candidateCardKeys: options.candidateCardKeys,
    sharedBeliefSamples: options.sharedBeliefSamples ?? true,
    rolloutStartIndex: Math.max(0, Math.trunc(options.rolloutStartIndex ?? 0)),
    useChampionLeafValue: options.useChampionLeafValue ?? false,
    leafValueWeight: clamp01(options.leafValueWeight ?? 0),
    useEndgameSolver: options.useEndgameSolver ?? false,
    endgameMaxCardsPerPlayer: Math.max(0, Math.trunc(options.endgameMaxCardsPerPlayer ?? 0)),
    endgameMaxNodes: Math.max(1, Math.trunc(options.endgameMaxNodes ?? 20_000)),
    fallback: options.fallback ?? createBaselinePolicy("rollout-fallback"),
    utilityMode: options.utilityMode ?? "legacy",
  };
}

export function scoreRolloutBidActions(
  { state, playerIdx, rng }: BidContext,
  options: RolloutSearchOptions = {},
): ScoredAction<number>[] {
  const config = normalizeRolloutSearchOptions(options);
  const observation = createObservation(state, playerIdx);
  const candidates = filterCandidateBids(observation.legalBids, config.candidateBids);
  const endgameMemo = new Map<string, number>();
  if (candidates.length === 0 || config.bidRolloutsPerCandidate <= 0) {
    return [];
  }

  const fallbackBid = config.fallback.bid({
    state,
    playerIdx,
    rng: rng.fork(`bid-fallback:${state.round}:${playerIdx}`),
  });
  const sharedSamples = config.sharedBeliefSamples
    ? Array.from({ length: config.bidRolloutsPerCandidate }, (_, i) => ({
        seedLabel: `bid-world:${state.round}:${playerIdx}:${config.rolloutStartIndex + i}`,
        state: sampleBeliefState(
          state,
          playerIdx,
          rng.fork(`bid-world:${state.round}:${playerIdx}:${config.rolloutStartIndex + i}`),
        ),
      }))
    : [];
  const scored = candidates.map((bid) => {
    let total = 0;
    for (let i = 0; i < config.bidRolloutsPerCandidate; i++) {
      const rolloutIndex = config.rolloutStartIndex + i;
      const rolloutRng = rng.fork(`bid:${state.round}:${playerIdx}:${bid}:${rolloutIndex}`);
      const sampled = sharedSamples[i]?.state ?? sampleBeliefState(state, playerIdx, rolloutRng);
      const afterBid = placeBid(sampled, playerIdx, bid);
      const finished = rolloutBiddingAndPlay(
        afterBid,
        playerIdx,
        rng.fork(sharedSamples[i]?.seedLabel ?? `bid-playout:${state.round}:${playerIdx}:${i}`),
        config.bidDepthTricks,
        config.fallback,
      );
      total += utilityForPlayer(finished, playerIdx, config, endgameMemo);
    }
    const rawExpectedBid = handEquity(observation.ownHand, observation.trumpSuit);
    return {
      action: bid,
      score:
        total / config.bidRolloutsPerCandidate +
        tableAwareBidScoreAdjustment(observation, bid, rawExpectedBid),
    };
  });

  return scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (bidTieBreaksBetter(a.action, b.action, fallbackBid)) return -1;
    if (bidTieBreaksBetter(b.action, a.action, fallbackBid)) return 1;
    return a.action - b.action;
  });
}

export function scoreRolloutCardActions(
  { state, playerIdx, rng }: PlayContext,
  options: RolloutSearchOptions = {},
): ScoredAction<Card>[] {
  const config = normalizeRolloutSearchOptions(options);
  const observation = createObservation(state, playerIdx);
  const candidates = filterCandidateCards(observation.legalCards, config.candidateCardKeys);
  const endgameMemo = new Map<string, number>();
  if (candidates.length === 0 || config.rolloutsPerMove <= 0 || config.depthTricks <= 0) {
    return [];
  }

  const sharedSamples = config.sharedBeliefSamples
    ? Array.from({ length: config.rolloutsPerMove }, (_, i) => ({
        seedLabel: `play-world:${state.round}:${state.trickIdx}:${playerIdx}:${config.rolloutStartIndex + i}`,
        state: sampleBeliefState(
          state,
          playerIdx,
          rng.fork(`play-world:${state.round}:${state.trickIdx}:${playerIdx}:${config.rolloutStartIndex + i}`),
        ),
      }))
    : [];
  const scored = candidates.map((card) => {
    let total = 0;
    for (let i = 0; i < config.rolloutsPerMove; i++) {
      const rolloutIndex = config.rolloutStartIndex + i;
      const rolloutRng = rng.fork(`${state.round}:${state.trickIdx}:${playerIdx}:${card.key}:${rolloutIndex}`);
      const sampled = sharedSamples[i]?.state ?? sampleBeliefState(state, playerIdx, rolloutRng);
      const after = playCard(sampled, playerIdx, card);
      const finished = rolloutForward(
        after,
        playerIdx,
        rng.fork(sharedSamples[i]?.seedLabel ?? `play-playout:${state.round}:${state.trickIdx}:${playerIdx}:${i}`),
        config.depthTricks,
        config.fallback,
      );
      total += utilityForPlayer(finished, playerIdx, config, endgameMemo);
    }
    return { action: card, score: total / config.rolloutsPerMove };
  });

  return scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return cardStrength(a.action) - cardStrength(b.action);
  });
}

function filterCandidateBids(
  legalBids: readonly number[],
  candidateBids: readonly number[] | undefined,
): number[] {
  if (!candidateBids) return [...legalBids];
  const allowed = new Set(candidateBids);
  return legalBids.filter((bid) => allowed.has(bid));
}

function filterCandidateCards(
  legalCards: readonly Card[],
  candidateCardKeys: readonly string[] | undefined,
): Card[] {
  if (!candidateCardKeys) return [...legalCards];
  const allowed = new Set(candidateCardKeys);
  return legalCards.filter((card) => allowed.has(card.key));
}

function sampleBeliefState(state: GameState, playerIdx: number, rng: SeededRng): GameState {
  const observation = createObservation(state, playerIdx);
  const knownKeys = new Set([
    ...observation.ownHand.map((card) => card.key),
    ...observation.currentTrick.map((play) => play.card.key),
    ...(observation.trumpCard ? [observation.trumpCard.key] : []),
    ...observation.playLog.map((entry) => entry.card.key),
  ]);
  const unknownCards = buildShoe(state.decks).filter((card) => !knownKeys.has(card.key));
  const voidSuits = inferVoidSuits(observation.playLog);

  const shuffled = [...unknownCards];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const pool = shuffled;
  const hands = state.hands.map((hand, idx) => (idx === playerIdx ? [...hand] : []));
  const dealOrder = state.hands
    .map((_, idx) => idx)
    .filter((idx) => idx !== playerIdx)
    .sort((a, b) => bidCardStrengthBias(state, b) - bidCardStrengthBias(state, a) || a - b);

  for (const idx of dealOrder) {
    const hand = state.hands[idx] ?? [];
    const hiddenCount = hand.length;
    const hidden: Card[] = [];
    while (hidden.length < hiddenCount && pool.length > 0) {
      const voided = voidSuits[idx];
      const pickIndex = pickBeliefCardIndex(
        pool,
        voided,
        bidCardStrengthBias(state, idx),
        state.trumpCard?.s ?? null,
        rng.fork(`belief-deal:${idx}:${hidden.length}`),
      );
      const [card] = pool.splice(pickIndex, 1);
      if (card) hidden.push(card);
    }
    hands[idx] = hidden;
  }

  return { ...state, hands };
}

function bidCardStrengthBias(state: GameState, playerIdx: number): number {
  const bid = state.bids[playerIdx];
  if (bid == null || state.tricksTotal <= 0) return 0;
  const fairBidShare = state.tricksTotal / Math.max(1, state.players.length);
  return clamp((bid - fairBidShare) / Math.max(1, fairBidShare), -1, 1.5);
}

function pickBeliefCardIndex(
  pool: readonly Card[],
  voided: Set<Suit> | undefined,
  strengthBias: number,
  trumpSuit: Suit | null,
  rng: SeededRng,
): number {
  const compatible = pool
    .map((card, index) => ({ card, index }))
    .filter(({ card }) => !voided || !voided.has(card.s));
  const candidates = compatible.length ? compatible : pool.map((card, index) => ({ card, index }));
  if (Math.abs(strengthBias) < 0.05) return candidates[0]?.index ?? 0;

  const ranked = candidates
    .map((candidate) => ({
      ...candidate,
      strength: cardSamplingStrength(candidate.card, trumpSuit) + rng.next() * 0.08,
    }))
    .sort((a, b) => a.strength - b.strength);
  const quantile = clamp(0.5 + strengthBias * 0.28, 0.12, 0.9);
  return ranked[Math.round((ranked.length - 1) * quantile)]?.index ?? candidates[0]?.index ?? 0;
}

function cardSamplingStrength(card: Card, trumpSuit: Suit | null): number {
  return rankVal(card.r) + (trumpSuit && card.s === trumpSuit ? 5 : 0);
}

function inferVoidSuits(playLog: readonly { trick: number; order: number; playerIdx: number; card: Card }[]) {
  const voidSuits: Record<number, Set<Suit>> = {};
  const leadByTrick = new Map<number, Suit>();

  for (const entry of playLog) {
    if (entry.order === 1) {
      leadByTrick.set(entry.trick, entry.card.s);
      continue;
    }
    const leadSuit = leadByTrick.get(entry.trick);
    if (leadSuit && entry.card.s !== leadSuit) {
      voidSuits[entry.playerIdx] ??= new Set<Suit>();
      voidSuits[entry.playerIdx].add(leadSuit);
    }
  }
  return voidSuits;
}

function rolloutForward(
  state: GameState,
  targetIdx: number,
  rng: SeededRng,
  depthTricks: number,
  policy: BotPolicy,
): GameState {
  let current = state;
  const stopAfterTrick = state.trickIdx + depthTricks;

  while (current.phase !== "round-end" && current.trickIdx < stopAfterTrick) {
    if (current.phase === "trick-end") {
      current = settleTrick(current);
      continue;
    }
    if (current.phase !== "playing") break;
    const turn = current.turnIdx;
    const card = policy.play({
      state: current,
      playerIdx: turn,
      rng: rng.fork(`p${turn}:${current.trickIdx}:${current.currentTrick.length}:${current.hands[turn].length}`),
    });
    current = playCard(current, turn, card);
  }
  return current;
}

function rolloutBiddingAndPlay(
  state: GameState,
  targetIdx: number,
  rng: SeededRng,
  depthTricks: number,
  policy: BotPolicy,
): GameState {
  let current = state;

  while (current.phase === "bidding") {
    const turn = current.bidTurn;
    const bid = policy.bid({
      state: current,
      playerIdx: turn,
      rng: rng.fork(`b${turn}:${current.round}:${current.bids.filter((b) => b != null).length}`),
    });
    current = placeBid(current, turn, bid);
  }

  if (current.phase !== "playing") return current;
  return rolloutForward(current, targetIdx, rng, depthTricks, policy);
}

function utilityForPlayer(
  state: GameState,
  playerIdx: number,
  config: NormalizedRolloutSearchOptions,
  endgameMemo?: Map<string, number>,
): number {
  if (config.useEndgameSolver) {
    const exact = exactEndgameUtility(state, playerIdx, config, {
      nodes: 0,
      memo: endgameMemo ?? new Map(),
    });
    if (exact != null) return exact;
  }

  const bid = state.bids[playerIdx] ?? 0;
  const won = state.won[playerIdx];
  const remaining = Math.max(0, state.tricksTotal - state.trickIdx);
  if (config.utilityMode === "legacy") {
    const need = bid - won;
    const made = need === 0 ? 12 : -Math.abs(need) * 2;
    const possible = need > 0 && need <= remaining ? 2 : need <= 0 ? 1 : -3;
    return made + possible;
  }

  if (state.phase === "round-end" || state.phase === "match-end" || remaining === 0) {
    return scoreRound(bid, won);
  }

  const trumpSuit = state.trumpCard?.s ?? null;
  const projectedWon = Math.max(
    won,
    Math.min(won + remaining, won + handEquity(state.hands[playerIdx] ?? [], trumpSuit)),
  );
  const roundedProjection = Math.max(won, Math.min(won + remaining, Math.round(projectedWon)));
  const exactStillPossible = bid >= won && bid <= won + remaining;
  const distance = Math.abs(bid - projectedWon);
  const currentMissDistance =
    bid < won ? won - bid : bid > won + remaining ? bid - (won + remaining) : 0;

  const heuristic = (
    scoreRound(bid, roundedProjection) -
    distance * 0.75 -
    currentMissDistance * currentMissDistance * 2 +
    (exactStillPossible ? 2 : -4)
  );

  if (!config.useChampionLeafValue || config.leafValueWeight <= 0) {
    return heuristic;
  }

  const neuralValue = estimateChampionScoreValue(createObservation(state, playerIdx));
  if (neuralValue == null) return heuristic;

  return heuristic * (1 - config.leafValueWeight) + neuralValue * config.leafValueWeight;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function exactEndgameUtility(
  state: GameState,
  playerIdx: number,
  config: NormalizedRolloutSearchOptions,
  context: EndgameSearchContext,
): number | null {
  if (
    config.utilityMode !== "scored" ||
    config.endgameMaxCardsPerPlayer <= 0 ||
    Math.max(...state.hands.map((hand) => hand.length), 0) > config.endgameMaxCardsPerPlayer
  ) {
    return null;
  }

  if (context.nodes++ > config.endgameMaxNodes) return null;

  const key = `${playerIdx}|${endgameStateKey(state)}`;
  const cached = context.memo.get(key);
  if (cached != null) return cached;

  if (state.phase === "round-end" || state.phase === "match-end") {
    const value = scoreRound(state.bids[playerIdx] ?? 0, state.won[playerIdx] ?? 0);
    context.memo.set(key, value);
    return value;
  }

  if (state.phase === "trick-end") {
    const value = exactEndgameUtility(settleTrick(state), playerIdx, config, context);
    if (value != null) context.memo.set(key, value);
    return value;
  }

  if (state.phase !== "playing") return null;

  const actorIdx = state.turnIdx;
  const legal = createObservation(state, actorIdx).legalCards;
  if (legal.length === 0) return null;

  let bestTargetValue: number | null = null;
  let bestActorValue = Number.NEGATIVE_INFINITY;
  for (const card of legal) {
    const after = playCard(state, actorIdx, card);
    const targetValue = exactEndgameUtility(after, playerIdx, config, context);
    if (targetValue == null) return null;

    if (actorIdx === playerIdx) {
      if (bestTargetValue == null || targetValue > bestTargetValue) {
        bestTargetValue = targetValue;
      }
      continue;
    }

    const actorValue = exactEndgameUtility(after, actorIdx, config, context);
    if (actorValue == null) return null;
    if (
      bestTargetValue == null ||
      actorValue > bestActorValue ||
      (actorValue === bestActorValue && targetValue < bestTargetValue)
    ) {
      bestActorValue = actorValue;
      bestTargetValue = targetValue;
    }
  }

  if (bestTargetValue != null) context.memo.set(key, bestTargetValue);
  return bestTargetValue;
}

function endgameStateKey(state: GameState): string {
  return [
    state.phase,
    state.turnIdx,
    state.leadIdx,
    state.trickIdx,
    state.trickWinner ?? "-",
    state.won.join(","),
    state.bids.map((bid) => bid ?? "-").join(","),
    state.currentTrick.map((play) => `${play.playerIdx}:${play.card.key}`).join(","),
    state.hands.map((hand) => hand.map((card) => card.key).sort().join(".")).join("|"),
  ].join(";");
}

function cardStrength(card: Card): number {
  return rankVal(card.r) + card.d * 0.01;
}

function bidTieBreaksBetter(candidate: number, current: number, fallbackBid: number): boolean {
  const candidateDistance = Math.abs(candidate - fallbackBid);
  const currentDistance = Math.abs(current - fallbackBid);
  if (candidateDistance !== currentDistance) return candidateDistance < currentDistance;
  return candidate < current;
}

export function bidInTurn(state: GameState, policy: BotPolicy, rng: SeededRng): GameState {
  const playerIdx = state.bidTurn;
  return placeBid(state, playerIdx, policy.bid({ state, playerIdx, rng }));
}

export function playInTurn(state: GameState, policy: BotPolicy, rng: SeededRng): GameState {
  const playerIdx = state.turnIdx;
  return playCard(state, playerIdx, policy.play({ state, playerIdx, rng }));
}
