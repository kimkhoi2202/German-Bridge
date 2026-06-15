import { v } from "convex/values";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
} from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { placeBid as applyPlaceBid, playCard as applyPlayCard, settleTrick, type GameState } from "../src/lib/game";
import { isChampionPersonality, type Personality } from "../src/lib/bot";
import { createObservation } from "../src/lib/botObservation";
import {
  DEFAULT_GEMINI_BRIDGE_BIDDING_THINKING_LEVEL,
  DEFAULT_GEMINI_BRIDGE_MODEL,
  DEFAULT_GEMINI_BRIDGE_PLAY_THINKING_LEVEL,
  DEFAULT_GPT_BRIDGE_MODEL,
  DEFAULT_GPT_BRIDGE_REASONING_EFFORT,
  GEMINI_BRIDGE_POLICY_ID,
  buildGptBridgeInput,
  buildGptBridgeTextFormat,
  gptBridgeDecisionToTrace,
  parseGptBridgeDecision,
  validateGptBridgeDecision,
  type GptBridgeDecision,
} from "../src/lib/ai/gptBridgeBot";
import {
  nextGptBridgeMemory,
  type GptBridgeMemory,
} from "../src/lib/ai/gptBridgeMemory";
import {
  customLlmBridgeStrategyCard,
  getLlmBridgeStrategyCard,
} from "../src/lib/ai/llmStrategyCards";
import {
  appendAiDecisionTrace,
  appendEvent,
  getAiBotMemory,
  getGameOrThrow,
  getParticipantForUser,
  getParticipants,
  getStateOrThrow,
  requireParticipant,
  writeAiBotMemory,
  writeGameState,
} from "./lib/db";
import { applyRatingUpdates } from "./lib/ratings";
import {
  applyBotTurn,
  finalScores,
  findCardInSeatHand,
  finishRoundOrMatch,
  isBotTurn,
  isGeminiBotTurn,
  isGptBotTurn,
  legalBidValues,
  legalCardKeys,
  localSeatToCanonical,
  rngFromSeed,
  redactedStateForViewer,
  type BotTurnTrace,
} from "./lib/gameEngine";
import { requireUserId } from "./lib/users";
import { internal } from "./_generated/api";
import { HUMAN_PLAY_TIMEOUT_MS } from "../src/lib/turnTimeout";

const DEFAULT_GPT_BRIDGE_MAX_OUTPUT_TOKENS = 1024;
const DEFAULT_GPT_BRIDGE_MAX_ATTEMPTS = 3;
const DEFAULT_GPT_BRIDGE_RETRY_DELAY_MS = 1800;
const DEFAULT_GEMINI_BRIDGE_MAX_OUTPUT_TOKENS = 512;
const DEFAULT_GEMINI_BRIDGE_MAX_ATTEMPTS = 3;
const DEFAULT_GEMINI_BRIDGE_RETRY_DELAY_MS = 1800;
const GEMINI_API_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const NON_LLM_BOT_TURN_DELAY_MS = 650;
const STALE_AUTO_TURN_MS = 135_000;
const AUTO_TURN_WATCHDOG_SCAN_LIMIT = 16;
const CLIENT_AUTO_TURN_NUDGE_STALE_MS = 8_000;
const PRESENCE_TOUCH_MIN_INTERVAL_MS = 60_000;
const DEFAULT_CHAMPION_WORKER_THINK_MS = 30_000;
const DEFAULT_CHAMPION_WORKER_MAX_ATTEMPTS = 3;
const DEFAULT_CHAMPION_WORKER_RETRY_DELAY_MS = 2_500;
const DEFAULT_CHAMPION_WORKER_TIMEOUT_BUFFER_MS = 5_000;
const BOT_TURN_LOCK_BUFFER_MS = 10_000;
const RECOMMENDED_CARD_EQUIVALENCE_EPSILON = 0.35;

const gptDecisionValidator = v.union(
  v.object({
    kind: v.literal("bid"),
    bid: v.number(),
    confidence: v.number(),
    reasoning_summary: v.string(),
  }),
  v.object({
    kind: v.literal("card"),
    cardKey: v.string(),
    confidence: v.number(),
    reasoning_summary: v.string(),
  }),
);

const championWorkerDecisionValidator = v.union(
  v.object({
    kind: v.literal("bid"),
    bid: v.number(),
    trace: v.any(),
    telemetry: v.optional(v.any()),
  }),
  v.object({
    kind: v.literal("card"),
    cardKey: v.string(),
    trace: v.any(),
    telemetry: v.optional(v.any()),
  }),
);

type PendingBotTurnResult = { state: GameState } | null;
type ApplyBotTurnResult = { sequence: number } | null;
type ChampionWorkerDecision =
  | {
      kind: "bid";
      bid: number;
      trace: BotTurnTrace["decision"];
      telemetry?: unknown;
    }
  | {
      kind: "card";
      cardKey: string;
      trace: BotTurnTrace["decision"];
      telemetry?: unknown;
    };

type HumanRecommendationInput =
  | {
      status: "ready";
      gameId: Id<"games">;
      sequence: number;
      seatIdx: number;
      phase: "bidding" | "playing";
      state: GameState;
    }
  | {
      status: "not_active" | "not_your_turn";
      reason: string;
      sequence: number;
    };

type HumanRecommendationResult =
  | {
      status: "ready";
      sequence: number;
      seatIdx: number;
      phase: "bidding";
      decision: {
        kind: "bid";
        bid: number;
        trace: BotTurnTrace["decision"];
        telemetry: unknown | null;
      };
    }
  | {
      status: "ready";
      sequence: number;
      seatIdx: number;
      phase: "playing";
      decision: {
        kind: "card";
        cardKey: string;
        equivalentCardKeys: string[];
        trace: BotTurnTrace["decision"];
        telemetry: unknown | null;
      };
    }
  | {
      status: "not_active" | "not_your_turn";
      reason: string;
      sequence: number;
    }
  | {
      status: "error";
      reason: string;
      sequence: number;
      phase: "bidding" | "playing";
    };

type TimedOutHumanTurnClaim =
  | {
      status: "ready";
      gameId: Id<"games">;
      sequence: number;
      seatIdx: number;
      state: GameState;
    }
  | {
      status: "not_active" | "not_your_turn" | "not_stale" | "in_flight";
      reason: string;
      sequence: number;
    };

type TimedOutHumanTurnResult =
  | {
      status: "applied";
      sequence: number;
      seatIdx: number;
      cardKey: string;
    }
  | {
      status: "not_active" | "not_your_turn" | "not_stale" | "in_flight";
      reason: string;
      sequence: number;
    }
  | {
      status: "error";
      reason: string;
      sequence: number;
      phase: "playing";
    };

function winnerSeat(scores: number[]) {
  return scores.reduce((best, score, index, arr) => (score > arr[best] ? index : best), 0);
}

function envInteger(name: string, fallback: number) {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function envString(name: string) {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function championWorkerThinkMs() {
  return envInteger("CHAMPION_FULL_STRENGTH_THINK_MS", DEFAULT_CHAMPION_WORKER_THINK_MS);
}

function championWorkerRetryDelayMs() {
  return envInteger("CHAMPION_FULL_STRENGTH_RETRY_DELAY_MS", DEFAULT_CHAMPION_WORKER_RETRY_DELAY_MS);
}

function championWorkerMaxAttempts() {
  return envInteger("CHAMPION_FULL_STRENGTH_MAX_ATTEMPTS", DEFAULT_CHAMPION_WORKER_MAX_ATTEMPTS);
}

function botTurnLockTtlMs() {
  return championWorkerThinkMs() + DEFAULT_CHAMPION_WORKER_TIMEOUT_BUFFER_MS + BOT_TURN_LOCK_BUFFER_MS;
}

function championWorkerEndpoint() {
  const baseUrl = envString("CHAMPION_BOT_WORKER_URL");
  if (!baseUrl) return null;
  return baseUrl.endsWith("/decide") ? baseUrl : `${baseUrl.replace(/\/+$/, "")}/decide`;
}

function championWorkerHealthEndpoint() {
  const endpoint = championWorkerEndpoint();
  if (!endpoint) return null;
  return endpoint.replace(/\/decide$/, "/health");
}

function canUseLocalChampionFallback() {
  return (
    process.env.NODE_ENV === "test" ||
    process.env.CHAMPION_WORKER_LOCAL_FALLBACK === "1"
  );
}

function autoTurnSeatIdx(state: GameState) {
  if (state.phase === "bidding") return state.bidTurn;
  if (state.phase === "playing") return state.turnIdx;
  return null;
}

function isChampionBotTurn(state: GameState) {
  if (!isBotTurn(state)) return false;
  const seatIdx = autoTurnSeatIdx(state);
  return seatIdx != null && isChampionPersonality(state.players[seatIdx]?.personality);
}

type ChampionWorkerSearchProfile = "balanced" | "full-depth";

function championWorkerSearchProfileForPersonality(
  personality: Personality | null | undefined,
): ChampionWorkerSearchProfile {
  return personality === "champion_full" ? "full-depth" : "balanced";
}

function championWorkerSearchProfile(state: GameState): ChampionWorkerSearchProfile {
  const seatIdx = autoTurnSeatIdx(state);
  return championWorkerSearchProfileForPersonality(
    seatIdx == null ? null : state.players[seatIdx]?.personality,
  );
}

function stateForHumanChampionRecommendation(state: GameState, seatIdx: number): GameState {
  return {
    ...state,
    players: state.players.map((player, index) =>
      index === seatIdx
        ? { ...player, personality: "champion_full" as const }
        : player,
    ),
  };
}

function equivalentBestCardKeys(trace: BotTurnTrace["decision"], fallbackCardKey: string) {
  const scored = trace.legalActions.flatMap((action) => {
    if (action.kind !== "card" || typeof action.score !== "number") return [];
    const cardKey = action.cardKey || action.card?.key;
    return cardKey ? [{ cardKey, score: action.score }] : [];
  });
  if (scored.length === 0) return [fallbackCardKey];

  const bestScore = Math.max(...scored.map((action) => action.score));
  const equivalent = scored
    .filter((action) => bestScore - action.score <= RECOMMENDED_CARD_EQUIVALENCE_EPSILON)
    .map((action) => action.cardKey);
  return equivalent.length > 0 ? Array.from(new Set(equivalent)) : [fallbackCardKey];
}

function canAutoAdvanceState(state: GameState) {
  return (
    state.phase === "dealing" ||
    state.phase === "trump" ||
    state.phase === "trick-end" ||
    isBotTurn(state)
  );
}

async function deleteBotTurnLocks(
  ctx: MutationCtx,
  gameId: Id<"games">,
  sequence: number,
) {
  const locks = await ctx.db
    .query("botTurnLocks")
    .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", gameId).eq("sequence", sequence))
    .take(16);
  for (const lock of locks) {
    await ctx.db.delete(lock._id);
  }
  return locks.length;
}

function shortFailureReason(reason: unknown) {
  const raw = reason instanceof Error ? reason.message : String(reason);
  return raw.replace(/\s+/g, " ").trim().slice(0, 240) || "gpt_decision_failed";
}

function providerFailureReason(provider: "gpt" | "gemini", reason: unknown) {
  const short = shortFailureReason(reason);
  return provider === "gemini" ? short.replace(/\bgpt_/g, "gemini_") : short;
}

function shortDebugText(value: unknown, limit = 500) {
  if (typeof value !== "string") return null;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, limit) : null;
}

function cardDebugLabel(card: { key: string; r: string; s: string; d: number }) {
  return `${card.key}(${card.r}${card.s.toUpperCase()}d${card.d + 1})`;
}

function llmFailureDebug(
  observation: ReturnType<typeof createObservation>,
  args: { outputText: string; parsedDecision: unknown },
) {
  const debug: Record<string, unknown> = {
    phase: observation.phase,
    round: observation.round,
    trickIdx: observation.trickIdx,
    seatIdx: observation.playerIdx,
    playerCount: observation.playerCount,
    decks: observation.decks,
    bidTurn: observation.bidTurn,
    turnIdx: observation.turnIdx,
    bids: observation.bids,
    won: observation.won,
    currentTrick: observation.currentTrick.map((play) => ({
      seatIdx: play.playerIdx,
      card: cardDebugLabel(play.card),
    })),
    legalBids: observation.legalBids,
    legalCards: observation.legalCards.map(cardDebugLabel),
  };
  const outputText = shortDebugText(args.outputText);
  if (outputText) debug.outputText = outputText;
  if (args.parsedDecision !== null) debug.parsedDecision = args.parsedDecision;
  return debug;
}

function outputTextFromOpenAiResponse(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  const root = payload as { output_text?: unknown; output?: unknown };
  if (typeof root.output_text === "string" && root.output_text.trim()) {
    return root.output_text;
  }

  const parts: string[] = [];
  if (Array.isArray(root.output)) {
    for (const item of root.output) {
      if (!item || typeof item !== "object") continue;
      const content = (item as { content?: unknown }).content;
      if (!Array.isArray(content)) continue;
      for (const piece of content) {
        if (!piece || typeof piece !== "object") continue;
        const text = (piece as { text?: unknown }).text;
        if (typeof text === "string") parts.push(text);
      }
    }
  }
  return parts.join("");
}

function incompleteReasonFromOpenAiResponse(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const root = payload as { status?: unknown; incomplete_details?: unknown };
  if (root.status !== "incomplete") return null;
  const details = root.incomplete_details;
  if (details && typeof details === "object") {
    const reason = (details as { reason?: unknown }).reason;
    if (typeof reason === "string" && reason.trim()) return reason.trim();
  }
  return "unknown";
}

function requestIdFromOpenAiResponse(payload: unknown, headerRequestId: string | null) {
  if (headerRequestId) return headerRequestId;
  if (!payload || typeof payload !== "object") return null;
  const requestId = (payload as { request_id?: unknown; id?: unknown }).request_id;
  if (typeof requestId === "string") return requestId;
  const id = (payload as { id?: unknown }).id;
  return typeof id === "string" ? id : null;
}

function outputTextFromGeminiResponse(payload: unknown) {
  if (!payload || typeof payload !== "object") return "";
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return "";
  const parts: string[] = [];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== "object") continue;
    const content = (candidate as { content?: unknown }).content;
    if (!content || typeof content !== "object") continue;
    const contentParts = (content as { parts?: unknown }).parts;
    if (!Array.isArray(contentParts)) continue;
    for (const part of contentParts) {
      if (!part || typeof part !== "object") continue;
      const text = (part as { text?: unknown; thought?: unknown }).text;
      const thought = (part as { thought?: unknown }).thought;
      if (typeof text === "string" && thought !== true) parts.push(text);
    }
  }
  return parts.join("");
}

function geminiFinishReason(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  const first = candidates[0];
  if (!first || typeof first !== "object") return null;
  const reason = (first as { finishReason?: unknown }).finishReason;
  return typeof reason === "string" && reason ? reason : null;
}

function errorMessageFromGeminiResponse(payload: unknown) {
  if (!payload || typeof payload !== "object") return null;
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== "object") return null;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" ? message : null;
}

async function updateStatsForCompletedGame(
  ctx: MutationCtx,
  game: Doc<"games">,
  state: GameState,
) {
  const participants = await getParticipants(ctx, game._id);
  const scores = finalScores(state);
  const winnerIdx = winnerSeat(scores);
  for (const participant of participants) {
    const participantUserId = participant.userId;
    if (participant.kind !== "human" || participantUserId === undefined) continue;
    const existing = await ctx.db
      .query("userStats")
      .withIndex("by_userId", (q) => q.eq("userId", participantUserId))
      .unique();
    const score = scores[participant.seatIdx] ?? 0;
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        gamesPlayed: existing.gamesPlayed + 1,
        gamesWon: existing.gamesWon + (participant.seatIdx === winnerIdx ? 1 : 0),
        totalScore: existing.totalScore + score,
        bestScore: Math.max(existing.bestScore, score),
        lastCompletedAt: now,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userStats", {
        userId: participantUserId,
        gamesPlayed: 1,
        gamesWon: participant.seatIdx === winnerIdx ? 1 : 0,
        totalScore: score,
        bestScore: score,
        lastCompletedAt: now,
        updatedAt: now,
      });
    }
  }
  return winnerIdx;
}

async function completeIfNeeded(ctx: MutationCtx, game: Doc<"games">, state: GameState) {
  if (state.phase !== "match-end") return game.sequence;
  const winnerIdx = await updateStatsForCompletedGame(ctx, game, state);
  const sequence = await appendEvent(ctx, game, {
    type: "game_completed",
    payload: { scores: finalScores(state), winnerSeatIdx: winnerIdx },
    patch: {
      status: "completed",
      finishedAt: Date.now(),
      winnerSeatIdx: winnerIdx,
    },
  });
  const refreshed = await ctx.db.get(game._id);
  if (refreshed) {
    await applyRatingUpdates(ctx, refreshed, state, "completed");
  }
  return sequence;
}

async function scheduleNext(ctx: MutationCtx, gameId: Id<"games">, state: GameState, sequence: number) {
  if (state.phase === "dealing") {
    await ctx.scheduler.runAfter(900, internal.games.advancePhase, { gameId, expectedSequence: sequence });
    return;
  }
  if (state.phase === "trump" || state.phase === "trick-end") {
    await ctx.scheduler.runAfter(state.phase === "trump" ? 1000 : 3000, internal.games.advancePhase, {
      gameId,
      expectedSequence: sequence,
    });
    return;
  }
  if (isBotTurn(state)) {
    if (isGptBotTurn(state)) {
      await ctx.scheduler.runAfter(850, internal.games.gptBotTurn, {
        gameId,
        expectedSequence: sequence,
        attempt: 1,
      });
      return;
    }
    if (isGeminiBotTurn(state)) {
      await ctx.scheduler.runAfter(850, internal.games.geminiBotTurn, {
        gameId,
        expectedSequence: sequence,
        attempt: 1,
      });
      return;
    }
    await ctx.scheduler.runAfter(NON_LLM_BOT_TURN_DELAY_MS, internal.games.botTurn, {
      gameId,
      expectedSequence: sequence,
      attempt: 1,
    });
  }
}

export const watch = query({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participant = await requireParticipant(ctx, game._id, userId);
    const participants = await getParticipants(ctx, game._id);
    const stateDoc = await ctx.db
      .query("gameStates")
      .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
      .unique();

    const state = stateDoc?.state as GameState | undefined;
    return {
      game,
      viewerSeatIdx: participant.seatIdx,
      viewerIsHost: game.creatorUserId === userId,
      inviteCode: game.inviteCode,
      participants: participants.sort((a, b) => a.seatIdx - b.seatIdx),
      presence: [],
      state: state ? redactedStateForViewer(state, participant.seatIdx) : null,
      legalBids: state ? legalBidValues(state, participant.seatIdx) : [],
      legalCardKeys: state ? legalCardKeys(state, participant.seatIdx) : [],
    };
  },
});

export const touchPresence = mutation({
  args: { gameId: v.id("games"), status: v.union(v.literal("online"), v.literal("offline")) },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    await requireParticipant(ctx, args.gameId, userId);
    const existing = await ctx.db
      .query("gamePresence")
      .withIndex("by_gameId_and_userId", (q) => q.eq("gameId", args.gameId).eq("userId", userId))
      .unique();
    const now = Date.now();
    if (existing) {
      if (
        existing.status === args.status &&
        now - existing.lastSeenAt < PRESENCE_TOUCH_MIN_INTERVAL_MS
      ) {
        return existing._id;
      }
      await ctx.db.patch(existing._id, { status: args.status, lastSeenAt: now });
      return existing._id;
    }
    return await ctx.db.insert("gamePresence", {
      gameId: args.gameId,
      userId,
      status: args.status,
      lastSeenAt: now,
    });
  },
});

export const placeBid = mutation({
  args: { gameId: v.id("games"), bid: v.number() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active") throw new Error("Game is not active");
    const participant = await requireParticipant(ctx, game._id, userId);
    let state = await getStateOrThrow(ctx, game._id);
    if (state.phase !== "bidding") throw new Error("Game is not bidding");
    if (state.bidTurn !== participant.seatIdx) throw new Error("It is not your turn");
    if (!legalBidValues(state, participant.seatIdx).includes(Math.trunc(args.bid))) {
      throw new Error("Illegal bid");
    }
    state = applyPlaceBid(state, participant.seatIdx, Math.trunc(args.bid));
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, {
      type: "bid",
      actorUserId: userId,
      seatIdx: participant.seatIdx,
      payload: { bid: Math.trunc(args.bid) },
    });
    await scheduleNext(ctx, game._id, state, sequence);
    return { gameId: game._id, sequence };
  },
});

export const playCard = mutation({
  args: { gameId: v.id("games"), cardKey: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active") throw new Error("Game is not active");
    const participant = await requireParticipant(ctx, game._id, userId);
    let state = await getStateOrThrow(ctx, game._id);
    if (state.phase !== "playing") throw new Error("Game is not in play");
    if (state.turnIdx !== participant.seatIdx) throw new Error("It is not your turn");
    if (!legalCardKeys(state, participant.seatIdx).includes(args.cardKey)) {
      throw new Error("Illegal card");
    }
    const card = findCardInSeatHand(state, participant.seatIdx, args.cardKey);
    if (!card) throw new Error("Card not found");
    state = applyPlayCard(state, participant.seatIdx, card);
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, {
      type: "play",
      actorUserId: userId,
      seatIdx: participant.seatIdx,
      payload: { card },
    });
    await scheduleNext(ctx, game._id, state, sequence);
    return { gameId: game._id, sequence };
  },
});

export const advanceRound = mutation({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participant = await requireParticipant(ctx, game._id, userId);
    if (game.creatorUserId !== userId) throw new Error("Only the host can advance rounds");
    if (game.status !== "active") throw new Error("Game is not active");
    let state = await getStateOrThrow(ctx, game._id);
    if (state.phase !== "round-end") throw new Error("Round is not ready to advance");
    state = finishRoundOrMatch(
      state,
      rngFromSeed(`${game._id}:${game.sequence}:round:${state.round + 1}`),
    );
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, {
      type: "round_advanced",
      actorUserId: userId,
      seatIdx: participant.seatIdx,
      payload: { phase: state.phase },
    });
    const freshGame = (await ctx.db.get(game._id))!;
    await completeIfNeeded(ctx, freshGame, state);
    if (state.phase !== "match-end") {
      await scheduleNext(ctx, game._id, state, sequence);
    }
    return { gameId: game._id, sequence };
  },
});

export const nudgeAutoTurn = mutation({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    await requireParticipant(ctx, game._id, userId);
    if (game.status !== "active") return { scheduled: false, sequence: game.sequence };
    if (Date.now() - game.updatedAt < CLIENT_AUTO_TURN_NUDGE_STALE_MS) {
      return { scheduled: false, sequence: game.sequence, reason: "turn_not_stale" };
    }

    const state = await getStateOrThrow(ctx, game._id);
    if (!canAutoAdvanceState(state)) return { scheduled: false, sequence: game.sequence };

    if (isBotTurn(state)) {
      const lock = await ctx.db
        .query("botTurnLocks")
        .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", game._id).eq("sequence", game.sequence))
        .first();
      if (lock && lock.expiresAt > Date.now()) {
        return { scheduled: false, sequence: game.sequence, reason: "bot_turn_in_flight" };
      }
    }

    await scheduleNext(ctx, game._id, state, game.sequence);
    return { scheduled: true, sequence: game.sequence };
  },
});

export const recoverStaleAutoTurns = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    const staleBefore = now - STALE_AUTO_TURN_MS;
    const games = await ctx.db
      .query("games")
      .withIndex("by_status_and_updatedAt", (q) =>
        q.eq("status", "active").lte("updatedAt", staleBefore),
      )
      .order("asc")
      .take(AUTO_TURN_WATCHDOG_SCAN_LIMIT);
    const recovered: Array<{
      gameId: Id<"games">;
      sequence: number;
      phase: GameState["phase"];
    }> = [];

    for (const game of games) {
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
        .unique();
      const state = stateDoc?.state as GameState | undefined;
      if (!state) continue;
      if (!canAutoAdvanceState(state)) continue;

      if (isBotTurn(state)) {
        const lock = await ctx.db
          .query("botTurnLocks")
          .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", game._id).eq("sequence", game.sequence))
          .first();
        if (lock && lock.expiresAt > now) continue;
        if (lock) await deleteBotTurnLocks(ctx, game._id, game.sequence);
      }

      await scheduleNext(ctx, game._id, state, game.sequence);
      recovered.push({ gameId: game._id, sequence: game.sequence, phase: state.phase });
    }

    return { checked: games.length, recovered };
  },
});

export const warmChampionWorker = action({
  args: {
    reason: v.optional(v.union(v.literal("lobby_select"), v.literal("create_room"))),
  },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Authentication required");

    const endpoint = championWorkerHealthEndpoint();
    if (!endpoint) return { ok: false, status: null, elapsedMs: 0, reason: "missing_worker_url" };

    const controller = new AbortController();
    const startedAt = Date.now();
    const timeout = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetch(endpoint, { signal: controller.signal });
      return {
        ok: response.ok,
        status: response.status,
        elapsedMs: Date.now() - startedAt,
        reason: args.reason ?? null,
      };
    } catch (error) {
      return {
        ok: false,
        status: null,
        elapsedMs: Date.now() - startedAt,
        reason: shortFailureReason(error),
      };
    } finally {
      clearTimeout(timeout);
    }
  },
});

export const humanRecommendationInput = internalQuery({
  args: { gameId: v.id("games") },
  handler: async (ctx, args): Promise<HumanRecommendationInput> => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participant = await requireParticipant(ctx, game._id, userId);

    if (game.status !== "active") {
      return {
        status: "not_active" as const,
        reason: "Game is not active",
        sequence: game.sequence,
      };
    }

    const state = await getStateOrThrow(ctx, game._id);
    const seatIdx = autoTurnSeatIdx(state);
    const phase =
      state.phase === "bidding" || (state.phase === "playing" && state.trickWinner == null)
        ? state.phase
        : null;

    if (phase == null || seatIdx == null || seatIdx !== participant.seatIdx) {
      return {
        status: "not_your_turn" as const,
        reason: "It is not your turn",
        sequence: game.sequence,
      };
    }

    return {
      status: "ready" as const,
      gameId: game._id,
      sequence: game.sequence,
      seatIdx,
      phase,
      state,
    };
  },
});

export const recommendHumanTurn = action({
  args: { gameId: v.id("games") },
  handler: async (ctx, args): Promise<HumanRecommendationResult> => {
    const input: HumanRecommendationInput = await ctx.runQuery(internal.games.humanRecommendationInput, {
      gameId: args.gameId,
    });

    if (input.status !== "ready") return input;

    const recommendationState = stateForHumanChampionRecommendation(input.state, input.seatIdx);
    let decision: ChampionWorkerDecision;
    try {
      decision = await requestChampionWorkerTurn({
        gameId: input.gameId,
        expectedSequence: input.sequence,
        state: recommendationState,
      });
    } catch (error) {
      return {
        status: "error" as const,
        reason: shortFailureReason(error),
        sequence: input.sequence,
        phase: input.phase,
      };
    }

    if (input.phase === "bidding" && decision.kind === "bid") {
      const bid = Math.trunc(decision.bid);
      if (!legalBidValues(input.state, input.seatIdx).includes(bid)) {
        return {
          status: "error" as const,
          reason: "Worker returned an illegal bid",
          sequence: input.sequence,
          phase: input.phase,
        };
      }
      return {
        status: "ready" as const,
        sequence: input.sequence,
        seatIdx: input.seatIdx,
        phase: "bidding" as const,
        decision: {
          kind: "bid" as const,
          bid,
          trace: decision.trace,
          telemetry: decision.telemetry ?? null,
        },
      };
    }

    if (input.phase === "playing" && decision.kind === "card") {
      if (!legalCardKeys(input.state, input.seatIdx).includes(decision.cardKey)) {
        return {
          status: "error" as const,
          reason: "Worker returned an illegal card",
          sequence: input.sequence,
          phase: input.phase,
        };
      }
      return {
        status: "ready" as const,
        sequence: input.sequence,
        seatIdx: input.seatIdx,
        phase: "playing" as const,
        decision: {
          kind: "card" as const,
          cardKey: decision.cardKey,
          equivalentCardKeys: equivalentBestCardKeys(decision.trace, decision.cardKey),
          trace: decision.trace,
          telemetry: decision.telemetry ?? null,
        },
      };
    }

    return {
      status: "error" as const,
      reason: "Worker returned the wrong recommendation phase",
      sequence: input.sequence,
      phase: input.phase,
    };
  },
});

export const claimTimedOutHumanTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
  },
  handler: async (ctx, args): Promise<TimedOutHumanTurnClaim> => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    await requireParticipant(ctx, game._id, userId);

    if (game.status !== "active" || game.sequence !== args.expectedSequence) {
      return {
        status: "not_active" as const,
        reason: "Turn changed",
        sequence: game.sequence,
      };
    }

    const state = await getStateOrThrow(ctx, game._id);
    if (
      state.phase !== "playing" ||
      state.trickWinner != null ||
      state.players[state.turnIdx]?.isHuman !== true
    ) {
      return {
        status: "not_your_turn" as const,
        reason: "No human card turn is waiting",
        sequence: game.sequence,
      };
    }

    const now = Date.now();
    if (now - game.updatedAt < HUMAN_PLAY_TIMEOUT_MS) {
      return {
        status: "not_stale" as const,
        reason: "Human turn has not timed out",
        sequence: game.sequence,
      };
    }

    const existingLock = await ctx.db
      .query("botTurnLocks")
      .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", game._id).eq("sequence", game.sequence))
      .first();
    if (existingLock && existingLock.expiresAt > now) {
      return {
        status: "in_flight" as const,
        reason: "Timed out turn is already being played",
        sequence: game.sequence,
      };
    }

    const staleLocks = await ctx.db
      .query("botTurnLocks")
      .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
      .take(16);
    for (const lock of staleLocks) {
      if (lock._id !== existingLock?._id && lock.expiresAt <= now) {
        await ctx.db.delete(lock._id);
      }
    }

    const lockFields = {
      gameId: game._id,
      sequence: game.sequence,
      seatIdx: state.turnIdx,
      phase: "playing" as const,
      lockedAt: now,
      expiresAt: now + botTurnLockTtlMs(),
      attempt: 1,
    };
    if (existingLock) {
      await ctx.db.patch(existingLock._id, lockFields);
    } else {
      await ctx.db.insert("botTurnLocks", lockFields);
    }

    return {
      status: "ready" as const,
      gameId: game._id,
      sequence: game.sequence,
      seatIdx: state.turnIdx,
      state,
    };
  },
});

export const applyTimedOutHumanTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    decision: championWorkerDecisionValidator,
  },
  handler: async (ctx, args): Promise<TimedOutHumanTurnResult | null> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;

    let state = await getStateOrThrow(ctx, game._id);
    if (
      state.phase !== "playing" ||
      state.trickWinner != null ||
      state.players[state.turnIdx]?.isHuman !== true
    ) {
      return null;
    }
    if (Date.now() - game.updatedAt < HUMAN_PLAY_TIMEOUT_MS) {
      return {
        status: "not_stale" as const,
        reason: "Human turn has not timed out",
        sequence: game.sequence,
      };
    }

    const decision = args.decision as ChampionWorkerDecision;
    if (decision.kind !== "card") {
      throw new Error("champion_worker_decision_phase_mismatch");
    }

    const seatIdx = state.turnIdx;
    if (!legalCardKeys(state, seatIdx).includes(decision.cardKey)) {
      throw new Error(`champion_worker_illegal_card:${decision.cardKey}`);
    }
    const card = findCardInSeatHand(state, seatIdx, decision.cardKey);
    if (!card) throw new Error(`champion_worker_card_not_in_hand:${decision.cardKey}`);

    const observation = createObservation(state, seatIdx);
    state = applyPlayCard(state, seatIdx, card);
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, {
      type: "play",
      seatIdx,
      payload: {
        card,
        bot: true,
        humanTimeout: true,
        fullStrengthChampion: true,
        telemetry: decision.telemetry ?? null,
      },
    });
    await appendAiDecisionTrace(ctx, {
      gameId: game._id,
      sequence,
      seatIdx,
      phase: "playing",
      round: observation.round,
      trickIdx: observation.trickIdx,
      decision: decision.trace,
      observation,
    });
    await deleteBotTurnLocks(ctx, game._id, args.expectedSequence);
    await scheduleNext(ctx, game._id, state, sequence);
    return {
      status: "applied" as const,
      sequence,
      seatIdx,
      cardKey: card.key,
    };
  },
});

export const playTimedOutHumanTurn = action({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
  },
  handler: async (ctx, args): Promise<TimedOutHumanTurnResult> => {
    const claim: TimedOutHumanTurnClaim = await ctx.runMutation(
      internal.games.claimTimedOutHumanTurn,
      args,
    );

    if (claim.status !== "ready") return claim;

    let decision: ChampionWorkerDecision;
    try {
      decision = await requestChampionWorkerTurn({
        gameId: claim.gameId,
        expectedSequence: claim.sequence,
        state: stateForHumanChampionRecommendation(claim.state, claim.seatIdx),
      });
    } catch (error) {
      await ctx.runMutation(internal.games.releaseBotTurnLock, {
        gameId: claim.gameId,
        expectedSequence: claim.sequence,
      });
      return {
        status: "error" as const,
        reason: shortFailureReason(error),
        sequence: claim.sequence,
        phase: "playing" as const,
      };
    }

    try {
      const applied: TimedOutHumanTurnResult | null = await ctx.runMutation(
        internal.games.applyTimedOutHumanTurn,
        {
          gameId: claim.gameId,
          expectedSequence: claim.sequence,
          decision,
        },
      );
      if (applied) return applied;
    } finally {
      await ctx.runMutation(internal.games.releaseBotTurnLock, {
        gameId: claim.gameId,
        expectedSequence: claim.sequence,
      });
    }

    return {
      status: "not_active" as const,
      reason: "Turn changed",
      sequence: claim.sequence,
    };
  },
});

export const advancePhase = internalMutation({
  args: { gameId: v.id("games"), expectedSequence: v.number() },
  handler: async (ctx, args) => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    let state = await getStateOrThrow(ctx, game._id);
    let type = "";
    if (state.phase === "dealing") {
      state = { ...state, phase: "trump" };
      type = "trump_revealed";
    } else if (state.phase === "trump") {
      state = { ...state, phase: "bidding" };
      type = "bidding_started";
    } else if (state.phase === "trick-end") {
      state = settleTrick(state);
      type = state.phase === "round-end" ? "round_settled" : "trick_settled";
    } else {
      return null;
    }
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, { type, payload: { phase: state.phase } });
    await scheduleNext(ctx, game._id, state, sequence);
    return { sequence };
  },
});

async function requestChampionWorkerTurn(args: {
  gameId: Id<"games">;
  expectedSequence: number;
  state: GameState;
}): Promise<ChampionWorkerDecision> {
  const endpoint = championWorkerEndpoint();
  if (!endpoint) throw new Error("champion_worker_url_missing");

  const secret = envString("CHAMPION_BOT_WORKER_SECRET");
  const thinkMs = championWorkerThinkMs();
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    thinkMs + DEFAULT_CHAMPION_WORKER_TIMEOUT_BUFFER_MS,
  );

  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (secret) headers["x-bot-worker-secret"] = secret;
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({
        gameId: args.gameId,
        sequence: args.expectedSequence,
        state: args.state,
        thinkMs,
        searchProfile: championWorkerSearchProfile(args.state),
      }),
      signal: controller.signal,
    });
    const payload = (await response.json()) as {
      decision?: ChampionWorkerDecision;
      error?: unknown;
    };
    if (!response.ok || !payload.decision) {
      throw new Error(
        `champion_worker_${response.status}:${shortFailureReason(
          payload.error ?? response.statusText,
        )}`,
      );
    }
    return payload.decision;
  } finally {
    clearTimeout(timeout);
  }
}

export const claimBotTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<PendingBotTurnResult> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    const state = await getStateOrThrow(ctx, game._id);
    if (!isBotTurn(state) || isGptBotTurn(state) || isGeminiBotTurn(state)) return null;

    const seatIdx = autoTurnSeatIdx(state);
    if (seatIdx == null) return null;

    const now = Date.now();
    const existingLock = await ctx.db
      .query("botTurnLocks")
      .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", game._id).eq("sequence", game.sequence))
      .first();
    if (existingLock && existingLock.expiresAt > now) return null;

    const staleLocks = await ctx.db
      .query("botTurnLocks")
      .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
      .take(16);
    for (const lock of staleLocks) {
      if (lock._id !== existingLock?._id && lock.expiresAt <= now) {
        await ctx.db.delete(lock._id);
      }
    }

    const lockFields = {
      gameId: game._id,
      sequence: game.sequence,
      seatIdx,
      phase: state.phase as "bidding" | "playing",
      lockedAt: now,
      expiresAt: now + botTurnLockTtlMs(),
      attempt: args.attempt ?? 1,
    };
    if (existingLock) {
      await ctx.db.patch(existingLock._id, lockFields);
    } else {
      await ctx.db.insert("botTurnLocks", lockFields);
    }
    return { state };
  },
});

export const releaseBotTurnLock = internalMutation({
  args: { gameId: v.id("games"), expectedSequence: v.number() },
  handler: async (ctx, args) => {
    return { released: await deleteBotTurnLocks(ctx, args.gameId, args.expectedSequence) };
  },
});

export const applyBotTurnResult = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    state: v.any(),
    event: v.any(),
    aiTrace: v.any(),
    allowChampion: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<ApplyBotTurnResult> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    const currentState = await getStateOrThrow(ctx, game._id);
    if (!isBotTurn(currentState) || (isChampionBotTurn(currentState) && args.allowChampion !== true)) {
      return null;
    }

    const state = args.state as GameState;
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(
      ctx,
      game,
      args.event as { type: string; seatIdx?: number; payload: unknown },
    );
    await appendAiDecisionTrace(ctx, {
      gameId: game._id,
      sequence,
      ...(args.aiTrace as BotTurnTrace),
    });
    await deleteBotTurnLocks(ctx, game._id, args.expectedSequence);
    await scheduleNext(ctx, game._id, state, sequence);
    return { sequence };
  },
});

export const applyChampionWorkerTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    decision: championWorkerDecisionValidator,
  },
  handler: async (ctx, args): Promise<ApplyBotTurnResult> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    let state = await getStateOrThrow(ctx, game._id);
    if (!isChampionBotTurn(state)) return null;

    const seatIdx = autoTurnSeatIdx(state);
    if (seatIdx == null) return null;
    const decision = args.decision as ChampionWorkerDecision;
    const observation = createObservation(state, seatIdx);
    let event: { type: string; seatIdx: number; payload: unknown };
    let aiTrace: BotTurnTrace;

    if (state.phase === "bidding" && decision.kind === "bid") {
      const bid = Math.trunc(decision.bid);
      if (!legalBidValues(state, seatIdx).includes(bid)) {
        throw new Error(`champion_worker_illegal_bid:${bid}`);
      }
      state = applyPlaceBid(state, seatIdx, bid);
      event = {
        type: "bid",
        seatIdx,
        payload: {
          bid,
          bot: true,
          fullStrengthChampion: true,
          telemetry: decision.telemetry ?? null,
        },
      };
      aiTrace = {
        seatIdx,
        phase: "bidding",
        round: observation.round,
        trickIdx: observation.trickIdx,
        decision: decision.trace,
        observation,
      };
    } else if (state.phase === "playing" && decision.kind === "card") {
      if (!legalCardKeys(state, seatIdx).includes(decision.cardKey)) {
        throw new Error(`champion_worker_illegal_card:${decision.cardKey}`);
      }
      const card = findCardInSeatHand(state, seatIdx, decision.cardKey);
      if (!card) throw new Error(`champion_worker_card_not_in_hand:${decision.cardKey}`);
      state = applyPlayCard(state, seatIdx, card);
      event = {
        type: "play",
        seatIdx,
        payload: {
          card,
          bot: true,
          fullStrengthChampion: true,
          telemetry: decision.telemetry ?? null,
        },
      };
      aiTrace = {
        seatIdx,
        phase: "playing",
        round: observation.round,
        trickIdx: observation.trickIdx,
        decision: decision.trace,
        observation,
      };
    } else {
      throw new Error("champion_worker_decision_phase_mismatch");
    }

    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, event);
    await appendAiDecisionTrace(ctx, {
      gameId: game._id,
      sequence,
      ...aiTrace,
    });
    await deleteBotTurnLocks(ctx, game._id, args.expectedSequence);
    await scheduleNext(ctx, game._id, state, sequence);
    return { sequence };
  },
});

export const recordChampionWorkerFailure = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    attempt: v.number(),
    maxAttempts: v.number(),
    retryDelayMs: v.number(),
    failureReason: v.string(),
  },
  handler: async (ctx, args) => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    const state = await getStateOrThrow(ctx, game._id);
    if (!isChampionBotTurn(state)) return null;

    await deleteBotTurnLocks(ctx, game._id, args.expectedSequence);

    const seatIdx = autoTurnSeatIdx(state);
    const shouldRetry = args.attempt < args.maxAttempts;
    const sequence = await appendEvent(ctx, game, {
      type: shouldRetry ? "champion_worker_retry" : "champion_worker_blocked",
      seatIdx: seatIdx ?? undefined,
      payload: {
        fullStrengthChampion: true,
        attempt: args.attempt,
        maxAttempts: args.maxAttempts,
        reason: args.failureReason,
      },
    });

    if (shouldRetry) {
      await ctx.scheduler.runAfter(args.retryDelayMs, internal.games.botTurn, {
        gameId: game._id,
        expectedSequence: sequence,
        attempt: args.attempt + 1,
      });
    }

    return { sequence, retry: shouldRetry };
  },
});

export const botTurn = internalAction({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ApplyBotTurnResult> => {
    const pending: PendingBotTurnResult = await ctx.runMutation(internal.games.claimBotTurn, {
      gameId: args.gameId,
      expectedSequence: args.expectedSequence,
      attempt: args.attempt ?? 1,
    });
    if (!pending) return null;

    if (isChampionBotTurn(pending.state)) {
      try {
        const decision = await requestChampionWorkerTurn({
          gameId: args.gameId,
          expectedSequence: args.expectedSequence,
          state: pending.state,
        });
        const result: ApplyBotTurnResult = await ctx.runMutation(internal.games.applyChampionWorkerTurn, {
          gameId: args.gameId,
          expectedSequence: args.expectedSequence,
          decision,
        });
        return result;
      } catch (error) {
        if (
          canUseLocalChampionFallback() &&
          shortFailureReason(error) === "champion_worker_url_missing"
        ) {
          const fallback = applyBotTurn(pending.state);
          const applied: ApplyBotTurnResult = await ctx.runMutation(internal.games.applyBotTurnResult, {
            gameId: args.gameId,
            expectedSequence: args.expectedSequence,
            state: fallback.state,
            event: fallback.event,
            aiTrace: fallback.aiTrace,
            allowChampion: true,
          });
          return applied;
        }

        const attempt = args.attempt ?? 1;
        await ctx.runMutation(internal.games.recordChampionWorkerFailure, {
          gameId: args.gameId,
          expectedSequence: args.expectedSequence,
          attempt,
          maxAttempts: championWorkerMaxAttempts(),
          retryDelayMs: championWorkerRetryDelayMs(),
          failureReason: shortFailureReason(error),
        });
        return null;
      }
    }

    const result = applyBotTurn(pending.state);
    const applied: ApplyBotTurnResult = await ctx.runMutation(internal.games.applyBotTurnResult, {
      gameId: args.gameId,
      expectedSequence: args.expectedSequence,
      state: result.state,
      event: result.event,
      aiTrace: result.aiTrace,
    });
    return applied;
  },
});

type PendingGptBotTurnResult = { state: GameState; memory: GptBridgeMemory | null } | null;
type ApplyGptBotTurnResult = { sequence: number } | null;
type PendingGeminiBotTurnResult = PendingGptBotTurnResult;
type ApplyGeminiBotTurnResult = ApplyGptBotTurnResult;

function geminiThinkingLevelForObservation(observation: ReturnType<typeof createObservation>) {
  const phaseDefault =
    observation.phase === "bidding"
      ? DEFAULT_GEMINI_BRIDGE_BIDDING_THINKING_LEVEL
      : DEFAULT_GEMINI_BRIDGE_PLAY_THINKING_LEVEL;
  const phaseEnv =
    observation.phase === "bidding"
      ? process.env.GEMINI_GERMAN_BRIDGE_BIDDING_THINKING_LEVEL
      : process.env.GEMINI_GERMAN_BRIDGE_PLAY_THINKING_LEVEL;
  return (
    phaseEnv?.trim() ||
    process.env.GEMINI_GERMAN_BRIDGE_THINKING_LEVEL?.trim() ||
    phaseDefault
  );
}

function geminiRequestFromBridgeInput(
  input: ReturnType<typeof buildGptBridgeInput>,
  args: { thinkingLevel: string; maxOutputTokens: number },
) {
  const systemText = input
    .filter((message) => message.role === "system")
    .map((message) => message.content)
    .join("\n");
  const userText = input
    .filter((message) => message.role !== "system")
    .map((message) => message.content)
    .join("\n\n");
  return {
    ...(systemText
      ? {
          systemInstruction: {
            parts: [{ text: systemText }],
          },
        }
      : {}),
    contents: [
      {
        role: "user",
        parts: [{ text: userText || systemText }],
      },
    ],
    generationConfig: {
      temperature: 1.0,
      maxOutputTokens: args.maxOutputTokens,
      thinkingConfig: {
        thinkingLevel: args.thinkingLevel,
      },
    },
  };
}

function geminiModelPath(model: string) {
  return model.startsWith("models/") ? model : `models/${model}`;
}

export const pendingGptBotTurn = internalQuery({
  args: { gameId: v.id("games"), expectedSequence: v.number() },
  handler: async (ctx, args): Promise<PendingGptBotTurnResult> => {
    const game = await ctx.db.get(args.gameId);
    if (!game || game.status !== "active" || game.sequence !== args.expectedSequence) {
      return null;
    }
    const stateDoc = await ctx.db
      .query("gameStates")
      .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
      .unique();
    const state = stateDoc?.state as GameState | undefined;
    if (!state || !isGptBotTurn(state)) return null;
    const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
    const memoryDoc = await getAiBotMemory(ctx, game._id, seatIdx);
    const memory = memoryDoc ? (memoryDoc.memory as GptBridgeMemory) : null;
    return { state, memory };
  },
});

export const applyGptBotTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    model: v.string(),
    reasoningEffort: v.string(),
    strategyId: v.optional(v.string()),
    decision: gptDecisionValidator,
    requestId: v.optional(v.string()),
    latencyMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ApplyGptBotTurnResult> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    let state = await getStateOrThrow(ctx, game._id);
    if (!isGptBotTurn(state)) return null;

    let nextState: GameState | null = null;
    let event: { type: string; seatIdx: number; payload: unknown } | null = null;
    let aiTrace: BotTurnTrace | null = null;
    let nextMemory: GptBridgeMemory | null = null;

    try {
      const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
      const observation = createObservation(state, seatIdx);
      const decision = validateGptBridgeDecision(observation, args.decision as GptBridgeDecision);
      const memoryDoc = await getAiBotMemory(ctx, game._id, seatIdx);
      const previousMemory = memoryDoc ? (memoryDoc.memory as GptBridgeMemory) : null;
      nextMemory = nextGptBridgeMemory(previousMemory, observation, decision);
      const trace = gptBridgeDecisionToTrace(observation, decision, {
        model: args.model,
        reasoningEffort: args.reasoningEffort,
        strategyId: args.strategyId,
        requestId: args.requestId,
        latencyMs: args.latencyMs,
      });

      if (decision.kind === "bid" && state.phase === "bidding") {
        nextState = applyPlaceBid(state, seatIdx, decision.bid);
        event = {
          type: "bid",
          seatIdx,
          payload: { bid: decision.bid, bot: true, gpt: true },
        };
        aiTrace = {
          seatIdx,
          phase: "bidding",
          round: state.round,
          trickIdx: state.trickIdx,
          decision: trace,
          observation,
        };
      } else if (decision.kind === "card" && state.phase === "playing") {
        const card = findCardInSeatHand(state, seatIdx, decision.cardKey);
        if (!card) throw new Error("gpt_card_not_in_hand");
        nextState = applyPlayCard(state, seatIdx, card);
        event = {
          type: "play",
          seatIdx,
          payload: { card, bot: true, gpt: true },
        };
        aiTrace = {
          seatIdx,
          phase: "playing",
          round: state.round,
          trickIdx: state.trickIdx,
          decision: trace,
          observation,
        };
      } else {
        throw new Error("gpt_decision_phase_mismatch");
      }
    } catch (error) {
      throw new Error(`gpt_validation_failed:${providerFailureReason("gpt", error)}`);
    }

    if (!nextState || !event || !aiTrace) {
      throw new Error("gpt_decision_missing");
    }

    state = nextState;
    await writeGameState(ctx, game._id, state);
    if (nextMemory && aiTrace) {
      await writeAiBotMemory(ctx, game._id, aiTrace.seatIdx, nextMemory);
    }
    const sequence = await appendEvent(ctx, game, event);
    await appendAiDecisionTrace(ctx, {
      gameId: game._id,
      sequence,
      ...aiTrace,
    });
    await scheduleNext(ctx, game._id, state, sequence);
    return { sequence };
  },
});

export const recordGptBotTurnFailure = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    model: v.string(),
    reasoningEffort: v.string(),
    strategyId: v.optional(v.string()),
    attempt: v.number(),
    maxAttempts: v.number(),
    retryDelayMs: v.number(),
    failureReason: v.string(),
    requestId: v.optional(v.string()),
    latencyMs: v.optional(v.number()),
    debug: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    const state = await getStateOrThrow(ctx, game._id);
    if (!isGptBotTurn(state)) return null;

    const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
    const shouldRetry = args.attempt < args.maxAttempts;
    const sequence = await appendEvent(ctx, game, {
      type: shouldRetry ? "gpt_turn_retry" : "gpt_turn_blocked",
      seatIdx,
      payload: {
        gpt: true,
        model: args.model,
        reasoningEffort: args.reasoningEffort,
        strategyId: args.strategyId ?? null,
        attempt: args.attempt,
        maxAttempts: args.maxAttempts,
        reason: args.failureReason,
        requestId: args.requestId ?? null,
        latencyMs: args.latencyMs ?? null,
        ...(args.debug !== undefined ? { debug: args.debug } : {}),
      },
    });

    if (shouldRetry) {
      await ctx.scheduler.runAfter(args.retryDelayMs, internal.games.gptBotTurn, {
        gameId: game._id,
        expectedSequence: sequence,
        attempt: args.attempt + 1,
      });
    }

    return { sequence, retry: shouldRetry };
  },
});

export const gptBotTurn = internalAction({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ApplyGptBotTurnResult> => {
    const pending: PendingGptBotTurnResult = await ctx.runQuery(
      internal.games.pendingGptBotTurn,
      { gameId: args.gameId, expectedSequence: args.expectedSequence },
    );
    if (!pending) return null;

    const model = process.env.OPENAI_GERMAN_BRIDGE_MODEL ?? DEFAULT_GPT_BRIDGE_MODEL;
    const reasoningEffort =
      process.env.OPENAI_GERMAN_BRIDGE_REASONING_EFFORT ?? DEFAULT_GPT_BRIDGE_REASONING_EFFORT;
    const maxOutputTokens = envInteger(
      "OPENAI_GERMAN_BRIDGE_MAX_OUTPUT_TOKENS",
      DEFAULT_GPT_BRIDGE_MAX_OUTPUT_TOKENS,
    );
    const maxAttempts = envInteger("OPENAI_GERMAN_BRIDGE_MAX_ATTEMPTS", DEFAULT_GPT_BRIDGE_MAX_ATTEMPTS);
    const retryDelayMs = envInteger("OPENAI_GERMAN_BRIDGE_RETRY_DELAY_MS", DEFAULT_GPT_BRIDGE_RETRY_DELAY_MS);
    const customStrategy = process.env.OPENAI_GERMAN_BRIDGE_STRATEGY_CARD;
    const strategy = customStrategy?.trim()
      ? customLlmBridgeStrategyCard(customStrategy)
      : getLlmBridgeStrategyCard(process.env.OPENAI_GERMAN_BRIDGE_STRATEGY_ID);
    const apiKey = process.env.OPENAI_API_KEY;
    const seatIdx =
      pending.state.phase === "bidding" ? pending.state.bidTurn : pending.state.turnIdx;
    const observation = createObservation(pending.state, seatIdx);
    const startedAt = Date.now();
    let requestId: string | undefined;
    let outputText = "";
    let parsedDecision: unknown = null;

    try {
      if (!apiKey) throw new Error("openai_api_key_missing");

      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      };
      if (process.env.OPENAI_ORG_ID) headers["OpenAI-Organization"] = process.env.OPENAI_ORG_ID;
      if (process.env.OPENAI_PROJECT_ID) headers["OpenAI-Project"] = process.env.OPENAI_PROJECT_ID;

      const response = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          input: buildGptBridgeInput(observation, { strategy, memory: pending.memory }),
          reasoning: { effort: reasoningEffort },
          text: { format: buildGptBridgeTextFormat(observation), verbosity: "low" },
          max_output_tokens: maxOutputTokens,
          store: false,
        }),
      });
      const payload: unknown = await response.json();
      requestId = requestIdFromOpenAiResponse(payload, response.headers.get("x-request-id")) ?? undefined;
      if (!response.ok) {
        const errorMessage =
          payload && typeof payload === "object"
            ? (payload as { error?: { message?: unknown } }).error?.message
            : null;
        throw new Error(`openai_${response.status}:${shortFailureReason(errorMessage ?? response.statusText)}`);
      }

      const incompleteReason = incompleteReasonFromOpenAiResponse(payload);
      if (incompleteReason) throw new Error(`openai_incomplete:${incompleteReason}`);
      outputText = outputTextFromOpenAiResponse(payload);
      if (!outputText.trim()) throw new Error("openai_empty_output");
      const parsed = parseGptBridgeDecision(outputText);
      parsedDecision = parsed;
      const decision = validateGptBridgeDecision(observation, parsed);
      const result: ApplyGptBotTurnResult = await ctx.runMutation(internal.games.applyGptBotTurn, {
        gameId: args.gameId,
        expectedSequence: args.expectedSequence,
        model,
        reasoningEffort,
        strategyId: strategy.id,
        decision,
        requestId,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (error) {
      const failureReason = providerFailureReason("gpt", error);
      const attempt = args.attempt ?? 1;
      await ctx.runMutation(internal.games.recordGptBotTurnFailure, {
        gameId: args.gameId,
        expectedSequence: args.expectedSequence,
        model,
        reasoningEffort,
        strategyId: strategy.id,
        attempt,
        maxAttempts,
        retryDelayMs,
        failureReason,
        requestId,
        latencyMs: Date.now() - startedAt,
        debug: llmFailureDebug(observation, { outputText, parsedDecision }),
      });
      return null;
    }
  },
});

export const pendingGeminiBotTurn = internalQuery({
  args: { gameId: v.id("games"), expectedSequence: v.number() },
  handler: async (ctx, args): Promise<PendingGeminiBotTurnResult> => {
    const game = await ctx.db.get(args.gameId);
    if (!game || game.status !== "active" || game.sequence !== args.expectedSequence) {
      return null;
    }
    const stateDoc = await ctx.db
      .query("gameStates")
      .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
      .unique();
    const state = stateDoc?.state as GameState | undefined;
    if (!state || !isGeminiBotTurn(state)) return null;
    const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
    const memoryDoc = await getAiBotMemory(ctx, game._id, seatIdx);
    const memory = memoryDoc ? (memoryDoc.memory as GptBridgeMemory) : null;
    return { state, memory };
  },
});

export const applyGeminiBotTurn = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    model: v.string(),
    thinkingLevel: v.string(),
    strategyId: v.optional(v.string()),
    decision: gptDecisionValidator,
    requestId: v.optional(v.string()),
    latencyMs: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ApplyGeminiBotTurnResult> => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    let state = await getStateOrThrow(ctx, game._id);
    if (!isGeminiBotTurn(state)) return null;

    let nextState: GameState | null = null;
    let event: { type: string; seatIdx: number; payload: unknown } | null = null;
    let aiTrace: BotTurnTrace | null = null;
    let nextMemory: GptBridgeMemory | null = null;

    try {
      const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
      const observation = createObservation(state, seatIdx);
      const decision = validateGptBridgeDecision(observation, args.decision as GptBridgeDecision);
      const memoryDoc = await getAiBotMemory(ctx, game._id, seatIdx);
      const previousMemory = memoryDoc ? (memoryDoc.memory as GptBridgeMemory) : null;
      nextMemory = nextGptBridgeMemory(previousMemory, observation, decision);
      const trace = gptBridgeDecisionToTrace(observation, decision, {
        model: args.model,
        reasoningEffort: args.thinkingLevel,
        strategyId: args.strategyId,
        requestId: args.requestId,
        latencyMs: args.latencyMs,
        provider: "google",
        personality: "gemini",
        policyId: GEMINI_BRIDGE_POLICY_ID,
      });

      if (decision.kind === "bid" && state.phase === "bidding") {
        nextState = applyPlaceBid(state, seatIdx, decision.bid);
        event = {
          type: "bid",
          seatIdx,
          payload: { bid: decision.bid, bot: true, gemini: true },
        };
        aiTrace = {
          seatIdx,
          phase: "bidding",
          round: state.round,
          trickIdx: state.trickIdx,
          decision: trace,
          observation,
        };
      } else if (decision.kind === "card" && state.phase === "playing") {
        const card = findCardInSeatHand(state, seatIdx, decision.cardKey);
        if (!card) throw new Error("gemini_card_not_in_hand");
        nextState = applyPlayCard(state, seatIdx, card);
        event = {
          type: "play",
          seatIdx,
          payload: { card, bot: true, gemini: true },
        };
        aiTrace = {
          seatIdx,
          phase: "playing",
          round: state.round,
          trickIdx: state.trickIdx,
          decision: trace,
          observation,
        };
      } else {
        throw new Error("gemini_decision_phase_mismatch");
      }
    } catch (error) {
      throw new Error(`gemini_validation_failed:${providerFailureReason("gemini", error)}`);
    }

    if (!nextState || !event || !aiTrace) {
      throw new Error("gemini_decision_missing");
    }

    state = nextState;
    await writeGameState(ctx, game._id, state);
    if (nextMemory && aiTrace) {
      await writeAiBotMemory(ctx, game._id, aiTrace.seatIdx, nextMemory);
    }
    const sequence = await appendEvent(ctx, game, event);
    await appendAiDecisionTrace(ctx, {
      gameId: game._id,
      sequence,
      ...aiTrace,
    });
    await scheduleNext(ctx, game._id, state, sequence);
    return { sequence };
  },
});

export const recordGeminiBotTurnFailure = internalMutation({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    model: v.string(),
    thinkingLevel: v.string(),
    strategyId: v.optional(v.string()),
    attempt: v.number(),
    maxAttempts: v.number(),
    retryDelayMs: v.number(),
    failureReason: v.string(),
    requestId: v.optional(v.string()),
    latencyMs: v.optional(v.number()),
    debug: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "active" || game.sequence !== args.expectedSequence) return null;
    const state = await getStateOrThrow(ctx, game._id);
    if (!isGeminiBotTurn(state)) return null;

    const seatIdx = state.phase === "bidding" ? state.bidTurn : state.turnIdx;
    const shouldRetry = args.attempt < args.maxAttempts;
    const sequence = await appendEvent(ctx, game, {
      type: shouldRetry ? "gemini_turn_retry" : "gemini_turn_blocked",
      seatIdx,
      payload: {
        gemini: true,
        model: args.model,
        thinkingLevel: args.thinkingLevel,
        strategyId: args.strategyId ?? null,
        attempt: args.attempt,
        maxAttempts: args.maxAttempts,
        reason: args.failureReason,
        requestId: args.requestId ?? null,
        latencyMs: args.latencyMs ?? null,
        ...(args.debug !== undefined ? { debug: args.debug } : {}),
      },
    });

    if (shouldRetry) {
      await ctx.scheduler.runAfter(args.retryDelayMs, internal.games.geminiBotTurn, {
        gameId: game._id,
        expectedSequence: sequence,
        attempt: args.attempt + 1,
      });
    }

    return { sequence, retry: shouldRetry };
  },
});

export const geminiBotTurn = internalAction({
  args: {
    gameId: v.id("games"),
    expectedSequence: v.number(),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<ApplyGeminiBotTurnResult> => {
    const pending: PendingGeminiBotTurnResult = await ctx.runQuery(
      internal.games.pendingGeminiBotTurn,
      { gameId: args.gameId, expectedSequence: args.expectedSequence },
    );
    if (!pending) return null;

    const model = process.env.GEMINI_GERMAN_BRIDGE_MODEL ?? DEFAULT_GEMINI_BRIDGE_MODEL;
    const maxOutputTokens = envInteger(
      "GEMINI_GERMAN_BRIDGE_MAX_OUTPUT_TOKENS",
      DEFAULT_GEMINI_BRIDGE_MAX_OUTPUT_TOKENS,
    );
    const maxAttempts = envInteger("GEMINI_GERMAN_BRIDGE_MAX_ATTEMPTS", DEFAULT_GEMINI_BRIDGE_MAX_ATTEMPTS);
    const retryDelayMs = envInteger("GEMINI_GERMAN_BRIDGE_RETRY_DELAY_MS", DEFAULT_GEMINI_BRIDGE_RETRY_DELAY_MS);
    const customStrategy = process.env.GEMINI_GERMAN_BRIDGE_STRATEGY_CARD;
    const strategy = customStrategy?.trim()
      ? customLlmBridgeStrategyCard(customStrategy)
      : getLlmBridgeStrategyCard(process.env.GEMINI_GERMAN_BRIDGE_STRATEGY_ID);
    const apiKey = process.env.GEMINI_API_KEY;
    const seatIdx =
      pending.state.phase === "bidding" ? pending.state.bidTurn : pending.state.turnIdx;
    const observation = createObservation(pending.state, seatIdx);
    const thinkingLevel = geminiThinkingLevelForObservation(observation);
    const startedAt = Date.now();
    let requestId: string | undefined;
    let outputText = "";
    let parsedDecision: unknown = null;

    try {
      if (!apiKey) throw new Error("gemini_api_key_missing");

      const response = await fetch(
        `${GEMINI_API_BASE_URL}/${geminiModelPath(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify(
            geminiRequestFromBridgeInput(
              buildGptBridgeInput(observation, { strategy, memory: pending.memory }),
              { thinkingLevel, maxOutputTokens },
            ),
          ),
        },
      );
      const payload: unknown = await response.json();
      requestId =
        response.headers.get("x-request-id") ??
        response.headers.get("x-goog-request-id") ??
        undefined;
      if (!response.ok) {
        throw new Error(
          `gemini_${response.status}:${shortFailureReason(
            errorMessageFromGeminiResponse(payload) ?? response.statusText,
          )}`,
        );
      }

      const finishReason = geminiFinishReason(payload);
      if (finishReason && finishReason !== "STOP") throw new Error(`gemini_finish:${finishReason}`);
      outputText = outputTextFromGeminiResponse(payload);
      if (!outputText.trim()) throw new Error("gemini_empty_output");
      const parsed = parseGptBridgeDecision(outputText);
      parsedDecision = parsed;
      const decision = validateGptBridgeDecision(observation, parsed);
      const result: ApplyGeminiBotTurnResult = await ctx.runMutation(internal.games.applyGeminiBotTurn, {
        gameId: args.gameId,
        expectedSequence: args.expectedSequence,
        model,
        thinkingLevel,
        strategyId: strategy.id,
        decision,
        requestId,
        latencyMs: Date.now() - startedAt,
      });
      return result;
    } catch (error) {
      const failureReason = providerFailureReason("gemini", error);
      const attempt = args.attempt ?? 1;
      await ctx.runMutation(internal.games.recordGeminiBotTurnFailure, {
        gameId: args.gameId,
        expectedSequence: args.expectedSequence,
        model,
        thinkingLevel,
        strategyId: strategy.id,
        attempt,
        maxAttempts,
        retryDelayMs,
        failureReason,
        requestId,
        latencyMs: Date.now() - startedAt,
        debug: llmFailureDebug(observation, { outputText, parsedDecision }),
      });
      return null;
    }
  },
});

export const history = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("gameParticipants")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .order("desc")
      .take(50);
    const out = [];
    for (const row of rows) {
      const game = await ctx.db.get(row.gameId);
      if (!game || (game.status !== "completed" && game.status !== "abandoned")) continue;
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
        .unique();
      const participants = await getParticipants(ctx, game._id);
      out.push({ game, state: stateDoc?.state ?? null, participants });
    }
    return out.slice(0, 25);
  },
});

export const replay = query({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    await requireParticipant(ctx, args.gameId, userId);
    const game = await getGameOrThrow(ctx, args.gameId);
    const events = await ctx.db
      .query("gameEvents")
      .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", args.gameId))
      .order("asc")
      .take(1000);
    const participants = await getParticipants(ctx, args.gameId);
    return { game, participants, events };
  },
});

export const aiDebug = query({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    await requireParticipant(ctx, args.gameId, userId);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participants = (await getParticipants(ctx, args.gameId)).sort(
      (a, b) => a.seatIdx - b.seatIdx,
    );

    if (game.status !== "completed" && game.status !== "abandoned") {
      return {
        locked: true,
        reason: "AI decision traces unlock after the game ends.",
        game,
        participants,
        traces: [],
        summary: {
          traceCount: 0,
          championTraceCount: 0,
          gptTraceCount: 0,
          geminiTraceCount: 0,
          fallbackCount: 0,
          bySeat: [],
        },
      };
    }

    const traces = await ctx.db
      .query("aiDecisionTraces")
      .withIndex("by_gameId_and_sequence", (q) => q.eq("gameId", args.gameId))
      .order("asc")
      .take(1000);
    const bySeat = participants.map((participant) => {
      const seatTraces = traces.filter((trace) => trace.seatIdx === participant.seatIdx);
      return {
        seatIdx: participant.seatIdx,
        name: participant.name,
        personality: participant.personality,
        traceCount: seatTraces.length,
        fallbackCount: seatTraces.filter((trace) => trace.fallback).length,
      };
    });

    return {
      locked: false,
      reason: null,
      game,
      participants,
      traces,
      summary: {
        traceCount: traces.length,
        championTraceCount: traces.filter(
          (trace) =>
            isChampionPersonality(trace.personality) ||
            trace.policyId.startsWith("champion:") ||
            trace.requestedPolicyId.startsWith("champion:"),
        ).length,
        gptTraceCount: traces.filter(
          (trace) =>
            trace.personality === "gpt" ||
            trace.policyId.startsWith("openai:") ||
            trace.requestedPolicyId.startsWith("openai:"),
        ).length,
        geminiTraceCount: traces.filter(
          (trace) =>
            trace.personality === "gemini" ||
            trace.policyId.startsWith("google:") ||
            trace.requestedPolicyId.startsWith("google:"),
        ).length,
        fallbackCount: traces.filter((trace) => trace.fallback).length,
        bySeat,
      },
    };
  },
});
