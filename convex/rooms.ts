import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { MAX_DECKS, maxTricks } from "../src/lib/cards";
import { isChampionPersonality, type Personality } from "../src/lib/bot";
import type { GameState, Player } from "../src/lib/game";
import {
  appendEvent,
  getGameOrThrow,
  getParticipantForUser,
  getParticipants,
  getStateDoc,
  writeGameState,
} from "./lib/db";
import { botMoodForSeat, botNameForSeat, createStartedState } from "./lib/gameEngine";
import { ensureProfile, requireUserId } from "./lib/users";

const moodValidator = v.union(
  v.literal("cautious"),
  v.literal("mixed"),
  v.literal("aggressive"),
  v.literal("champion"),
  v.literal("champion_full"),
  v.literal("gpt"),
  v.literal("gemini"),
);

const INVITE_CODE_DIGITS = 3;
const INVITE_CODE_MIN = 1;
const INVITE_CODE_MAX = 999;
const REPLACEMENT_BOT_TURN_DELAY_MS = 650;

function clampInt(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function setupConfig(args: {
  playerCount: number;
  decks: number;
  startingTricksPerHand?: number;
  tricksPerHand: number;
}) {
  const playerCount = clampInt(args.playerCount, 3, 12);
  const decks = clampInt(args.decks, 1, MAX_DECKS);
  const tricksPerHand = clampInt(args.tricksPerHand, 1, Math.max(1, maxTricks(playerCount, decks)));
  const startingTricksPerHand = clampInt(args.startingTricksPerHand ?? 1, 1, tricksPerHand);
  return {
    playerCount,
    decks,
    startingTricksPerHand,
    tricksPerHand,
    maxRounds: tricksPerHand - startingTricksPerHand + 1,
  };
}

function hashToUint(input: string) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function inviteCodeFrom(seed: string, salt: number) {
  const space = INVITE_CODE_MAX - INVITE_CODE_MIN + 1;
  const numericCode = ((hashToUint(seed) + salt) % space) + INVITE_CODE_MIN;
  return String(numericCode).padStart(INVITE_CODE_DIGITS, "0");
}

function seededRng(seed: string) {
  let state = hashToUint(seed);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffledSeatIndexes(playerCount: number, seed: string) {
  const rng = seededRng(seed);
  const seats = Array.from({ length: playerCount }, (_, index) => index);
  for (let index = seats.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(rng() * (index + 1));
    [seats[index], seats[swapIndex]] = [seats[swapIndex]!, seats[index]!];
  }
  return seats;
}

function isJoinableRoom(game: Doc<"games">) {
  return game.status === "setup" || game.status === "active";
}

async function joinableRoomForInviteCode(ctx: MutationCtx, inviteCode: string) {
  const matches = await ctx.db
    .query("games")
    .withIndex("by_inviteCode", (q) => q.eq("inviteCode", inviteCode))
    .collect();
  return matches.find(isJoinableRoom) ?? null;
}

async function uniqueInviteCode(ctx: MutationCtx, seed: string) {
  const capacity = INVITE_CODE_MAX - INVITE_CODE_MIN + 1;
  const setupRooms = await ctx.db
    .query("games")
    .withIndex("by_status", (q) => q.eq("status", "setup"))
    .collect();
  const activeRooms = await ctx.db
    .query("games")
    .withIndex("by_status", (q) => q.eq("status", "active"))
    .collect();
  const usedCodes = new Set(
    [...setupRooms, ...activeRooms]
      .map((game) => game.inviteCode)
      .filter((code) => /^\d{3}$/.test(code))
      .filter((code) => {
        const numericCode = Number(code);
        return numericCode >= INVITE_CODE_MIN && numericCode <= INVITE_CODE_MAX;
      }),
  );
  if (usedCodes.size >= capacity) {
    throw new Error("All invite codes are in use. Try again after another room finishes.");
  }

  for (let salt = 0; salt < capacity; salt += 1) {
    const code = inviteCodeFrom(seed, salt);
    if (!usedCodes.has(code)) return code;
  }
  throw new Error("All invite codes are in use. Try again after another room finishes.");
}

function championPlayerForSeat(seatIdx: number): Player {
  return {
    id: `bot-${seatIdx}`,
    name: botNameForSeat(seatIdx),
    isHuman: false,
    personality: "champion",
  };
}

function humanPlayerForProfile(userId: Id<"users">, profile: Doc<"profiles">): Player {
  return {
    id: String(userId),
    name: profile.displayName,
    isHuman: true,
    personality: "mixed",
  };
}

function replaceStatePlayer(state: GameState, seatIdx: number, player: Player): GameState {
  if (!state.players[seatIdx]) return state;
  const players = [...state.players];
  players[seatIdx] = player;
  return { ...state, players };
}

function isSeatCurrentTurn(state: GameState, seatIdx: number) {
  if (state.phase === "bidding") return state.bidTurn === seatIdx;
  if (state.phase === "playing") return state.turnIdx === seatIdx && state.trickWinner == null;
  return false;
}

async function deleteCurrentBotTurnLocks(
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
}

async function joinSetupGame(
  ctx: MutationCtx,
  game: Doc<"games">,
  userId: Id<"users">,
  profile: Doc<"profiles">,
) {
  const existing = await getParticipantForUser(ctx, game._id, userId);
  if (existing) return { gameId: game._id, inviteCode: game.inviteCode, seatIdx: existing.seatIdx };
  if (game.status !== "setup") throw new Error("Room has already started");

  const participants = await getParticipants(ctx, game._id);
  const occupied = new Set(participants.map((p) => p.seatIdx));
  const seatIdx = Array.from({ length: game.playerCount }, (_, index) => index).find(
    (index) => !occupied.has(index),
  );
  if (seatIdx == null) throw new Error("Room is full");

  await ctx.db.insert("gameParticipants", {
    gameId: game._id,
    seatIdx,
    kind: "human",
    userId,
    username: profile.username,
    name: profile.displayName,
    personality: "mixed",
    joinedAt: Date.now(),
  });
  await appendEvent(ctx, game, {
    type: "seat_claimed",
    actorUserId: userId,
    seatIdx,
    payload: { name: profile.displayName },
  });
  return { gameId: game._id, inviteCode: game.inviteCode, seatIdx };
}

async function rejoinActiveReplacementGame(
  ctx: MutationCtx,
  game: Doc<"games">,
  userId: Id<"users">,
  profile: Doc<"profiles">,
) {
  const existing = await getParticipantForUser(ctx, game._id, userId);
  if (existing) return { gameId: game._id, inviteCode: game.inviteCode, seatIdx: existing.seatIdx };
  if (game.status !== "active") throw new Error("Room has already started");

  const participants = await getParticipants(ctx, game._id);
  const replacement = participants.find(
    (participant) =>
      participant.kind === "bot" &&
      isChampionPersonality(participant.personality) &&
      participant.replacedUserId === userId,
  );
  if (!replacement) throw new Error("Room has already started");

  const stateDoc = await getStateDoc(ctx, game._id);
  if (!stateDoc) throw new Error("Game has not started");
  const now = Date.now();
  const state = replaceStatePlayer(
    stateDoc.state as GameState,
    replacement.seatIdx,
    humanPlayerForProfile(userId, profile),
  );

  await ctx.db.delete(replacement._id);
  await ctx.db.insert("gameParticipants", {
    gameId: game._id,
    seatIdx: replacement.seatIdx,
    kind: "human",
    userId,
    username: profile.username,
    name: profile.displayName,
    personality: "mixed",
    joinedAt: now,
  });
  await writeGameState(ctx, game._id, state);
  await deleteCurrentBotTurnLocks(ctx, game._id, game.sequence);
  await appendEvent(ctx, game, {
    type: "seat_reclaimed",
    actorUserId: userId,
    seatIdx: replacement.seatIdx,
    payload: {
      name: profile.displayName,
      replacedBotName: replacement.name,
    },
  });

  return {
    gameId: game._id,
    inviteCode: game.inviteCode,
    seatIdx: replacement.seatIdx,
    reclaimed: true,
  };
}

export const create = mutation({
  args: {
    playerCount: v.number(),
    decks: v.number(),
    startingTricksPerHand: v.optional(v.number()),
    tricksPerHand: v.number(),
    botMood: moodValidator,
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const profile = await ensureProfile(ctx, userId);
    const now = Date.now();
    const config = setupConfig(args);
    const inviteCode = await uniqueInviteCode(ctx, `${userId}:${now}`);
    const gameId = await ctx.db.insert("games", {
      inviteCode,
      creatorUserId: userId,
      status: "setup",
      ...config,
      defaultBotMood: args.botMood,
      sequence: 0,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("gameParticipants", {
      gameId,
      seatIdx: 0,
      kind: "human",
      userId,
      username: profile.username,
      name: profile.displayName,
      personality: "mixed",
      joinedAt: now,
    });
    const game = (await ctx.db.get(gameId))!;
    await appendEvent(ctx, game, {
      type: "room_created",
      actorUserId: userId,
      seatIdx: 0,
      payload: { inviteCode, config, botMood: args.botMood },
    });
    return { gameId, inviteCode };
  },
});

export const joinByCode = mutation({
  args: { inviteCode: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const profile = await ensureProfile(ctx, userId);
    const inviteCode = args.inviteCode.trim();
    if (!/^\d{3}$/.test(inviteCode)) throw new Error("Enter a 3-digit invite code");
    const game = await joinableRoomForInviteCode(ctx, inviteCode);
    if (!game) {
      const matchingRoom = await ctx.db
        .query("games")
        .withIndex("by_inviteCode", (q) => q.eq("inviteCode", inviteCode))
        .first();
      if (matchingRoom) throw new Error("Room has already started");
      throw new Error("Room not found");
    }
    if (game.status === "active") {
      return await rejoinActiveReplacementGame(ctx, game, userId, profile);
    }
    return await joinSetupGame(ctx, game, userId, profile);
  },
});

export const joinByGameId = mutation({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const profile = await ensureProfile(ctx, userId);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status === "active") {
      return await rejoinActiveReplacementGame(ctx, game, userId, profile);
    }
    return await joinSetupGame(ctx, game, userId, profile);
  },
});

export const joinStatus = query({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participant = await getParticipantForUser(ctx, game._id, userId);
    const participants = await getParticipants(ctx, game._id);
    const occupied = new Set(participants.map((p) => p.seatIdx));
    const reclaimSeatIdx =
      participant == null && game.status === "active"
        ? participants.find(
            (p) =>
              p.kind === "bot" &&
              isChampionPersonality(p.personality) &&
              p.replacedUserId === userId,
          )?.seatIdx ?? null
        : null;
    const openSeatIdx =
      game.status === "setup"
        ? Array.from({ length: game.playerCount }, (_, index) => index).find(
            (index) => !occupied.has(index),
          ) ?? null
        : null;

    return {
      gameId: game._id,
      inviteCode: game.inviteCode,
      status: game.status,
      playerCount: game.playerCount,
      participantSeatIdx: participant?.seatIdx ?? null,
      reclaimSeatIdx,
      viewerIsHost: game.creatorUserId === userId,
      openSeatIdx,
      participantCount: participants.length,
    };
  },
});

export const claimSeat = mutation({
  args: { gameId: v.id("games"), seatIdx: v.number() },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const profile = await ensureProfile(ctx, userId);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.status !== "setup") throw new Error("Room has already started");
    const seatIdx = clampInt(args.seatIdx, 0, game.playerCount - 1);
    const current = await ctx.db
      .query("gameParticipants")
      .withIndex("by_gameId_and_seatIdx", (q) => q.eq("gameId", game._id).eq("seatIdx", seatIdx))
      .unique();
    if (current && current.userId !== userId) throw new Error("Seat is already taken");
    const existing = await getParticipantForUser(ctx, game._id, userId);
    if (existing && existing.seatIdx !== seatIdx) {
      await ctx.db.patch(existing._id, { seatIdx });
    } else if (!existing) {
      await ctx.db.insert("gameParticipants", {
        gameId: game._id,
        seatIdx,
        kind: "human",
        userId,
        username: profile.username,
        name: profile.displayName,
        personality: "mixed",
        joinedAt: Date.now(),
      });
    }
    await appendEvent(ctx, game, {
      type: "seat_claimed",
      actorUserId: userId,
      seatIdx,
      payload: { name: profile.displayName },
    });
    return { gameId: game._id, seatIdx };
  },
});

export const randomizeSeats = mutation({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.creatorUserId !== userId) throw new Error("Only the room creator can randomize seats");
    if (game.status !== "setup") throw new Error("Room has already started");

    const participants = (await getParticipants(ctx, game._id)).sort((a, b) => a.seatIdx - b.seatIdx);
    if (participants.length === 0) return { gameId: game._id, seats: [] };

    const now = Date.now();
    let nextSeats = shuffledSeatIndexes(
      game.playerCount,
      `${game._id}:${game.sequence}:${now}:${userId}`,
    ).slice(0, participants.length);
    const unchanged = participants.every((participant, index) => participant.seatIdx === nextSeats[index]);
    if (unchanged && game.playerCount > 1) {
      if (participants.length === 1) {
        nextSeats = [(participants[0]!.seatIdx + 1) % game.playerCount];
      } else {
        nextSeats = [...nextSeats.slice(1), nextSeats[0]!];
      }
    }

    const assignments = participants.map((participant, index) => ({
      participantId: participant._id,
      previousSeatIdx: participant.seatIdx,
      seatIdx: nextSeats[index]!,
      name: participant.name,
    }));

    for (const assignment of assignments) {
      await ctx.db.patch(assignment.participantId, { seatIdx: assignment.seatIdx });
    }

    await appendEvent(ctx, game, {
      type: "seats_randomized",
      actorUserId: userId,
      payload: {
        assignments: assignments.map(({ name, previousSeatIdx, seatIdx }) => ({
          name,
          previousSeatIdx,
          seatIdx,
        })),
      },
    });

    return {
      gameId: game._id,
      seats: assignments.map(({ previousSeatIdx, seatIdx, name }) => ({
        previousSeatIdx,
        seatIdx,
        name,
      })),
    };
  },
});

export const start = mutation({
  args: { gameId: v.id("games"), botMood: moodValidator },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    if (game.creatorUserId !== userId) throw new Error("Only the room creator can start");
    if (game.status !== "setup") {
      const stateDoc = game.status === "active" ? await getStateDoc(ctx, game._id) : null;
      if (stateDoc) return { gameId: game._id, alreadyStarted: true };
      throw new Error("Room has already started");
    }
    const participants = await getParticipants(ctx, game._id);
    const occupied = new Set(participants.map((p) => p.seatIdx));
    const now = Date.now();
    for (let seatIdx = 0; seatIdx < game.playerCount; seatIdx += 1) {
      if (occupied.has(seatIdx)) continue;
      const personality: Personality =
        args.botMood === "mixed" ? botMoodForSeat(seatIdx) : args.botMood;
      await ctx.db.insert("gameParticipants", {
        gameId: game._id,
        seatIdx,
        kind: "bot",
        name: botNameForSeat(seatIdx),
        personality,
        joinedAt: now,
      });
    }
    const fullParticipants = await getParticipants(ctx, game._id);
    const humanCount = fullParticipants.filter(
      (p) => p.kind === "human" && p.userId !== undefined,
    ).length;
    const isRanked = humanCount >= 2 && game.playerCount >= 4;
    const state = createStartedState({
      game,
      participants: fullParticipants,
      seed: `${game._id}:${game.sequence}:${now}`,
    });
    await writeGameState(ctx, game._id, state);
    const sequence = await appendEvent(ctx, game, {
      type: "room_started",
      actorUserId: userId,
      payload: { state, isRanked },
      patch: { status: "active", startedAt: now, isRanked },
    });
    await ctx.scheduler.runAfter(900, internal.games.advancePhase, {
      gameId: game._id,
      expectedSequence: sequence,
    });
    return { gameId: game._id };
  },
});

export const end = mutation({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const game = await getGameOrThrow(ctx, args.gameId);
    const participant = await getParticipantForUser(ctx, game._id, userId);
    if (!participant) throw new Error("You are not in this game");
    if (game.status === "completed" || game.status === "abandoned") return { gameId: game._id };

    const participants = await getParticipants(ctx, game._id);
    const remainingHumans = participants.filter(
      (p): p is typeof p & { userId: Id<"users"> } =>
        p.kind === "human" && p.userId !== undefined && p.userId !== userId,
    );
    const stateDoc = game.status === "active" ? await getStateDoc(ctx, game._id) : null;
    if (
      game.status === "active" &&
      participant.kind === "human" &&
      participant.userId === userId &&
      remainingHumans.length > 0 &&
      stateDoc
    ) {
      const now = Date.now();
      const replacement = championPlayerForSeat(participant.seatIdx);
      const state = replaceStatePlayer(stateDoc.state as GameState, participant.seatIdx, replacement);
      const nextHostUserId =
        game.creatorUserId === userId ? remainingHumans[0]!.userId : game.creatorUserId;

      await ctx.db.delete(participant._id);
      await ctx.db.insert("gameParticipants", {
        gameId: game._id,
        seatIdx: participant.seatIdx,
        kind: "bot",
        name: replacement.name,
        personality: "champion",
        joinedAt: now,
        replacedUserId: userId,
        ...(participant.username !== undefined ? { replacedUsername: participant.username } : {}),
        replacedName: participant.name,
        replacedAt: now,
      });
      await writeGameState(ctx, game._id, state);
      await deleteCurrentBotTurnLocks(ctx, game._id, game.sequence);
      const sequence = await appendEvent(ctx, game, {
        type: "human_replaced_by_champion",
        actorUserId: userId,
        seatIdx: participant.seatIdx,
        payload: {
          name: participant.name,
          replacementName: replacement.name,
          rankedDowngraded: game.isRanked === true,
          hostTransferred: nextHostUserId !== game.creatorUserId,
        },
        patch: {
          isRanked: false,
          creatorUserId: nextHostUserId,
        },
      });
      if (isSeatCurrentTurn(state, participant.seatIdx)) {
        await ctx.scheduler.runAfter(REPLACEMENT_BOT_TURN_DELAY_MS, internal.games.botTurn, {
          gameId: game._id,
          expectedSequence: sequence,
          attempt: 1,
        });
      }
      return { gameId: game._id, replacedByBot: true, seatIdx: participant.seatIdx };
    }

    await appendEvent(ctx, game, {
      type: "game_abandoned",
      actorUserId: userId,
      seatIdx: participant.seatIdx,
      payload: {},
      patch: { status: "abandoned", finishedAt: Date.now(), abandonedByUserId: userId },
    });
    return { gameId: game._id };
  },
});

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("gameParticipants")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .order("desc")
      .take(25);
    const games = await Promise.all(rows.map((row) => ctx.db.get(row.gameId)));
    return games
      .flatMap((game) => (game ? [game] : []))
      .filter((game) => game.status === "setup" || game.status === "active");
  },
});

export const activeMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const rows = await ctx.db
      .query("gameParticipants")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .order("desc")
      .take(25);

    let latest:
      | {
          _id: Id<"games">;
          status: "active";
          createdAt: number;
          updatedAt: number;
          startedAt?: number;
        }
      | null = null;

    for (const row of rows) {
      const game = await ctx.db.get(row.gameId);
      if (!game || game.status !== "active") continue;
      const summary = {
        _id: game._id,
        status: game.status,
        createdAt: game.createdAt,
        updatedAt: game.updatedAt,
        ...(game.startedAt !== undefined ? { startedAt: game.startedAt } : {}),
      };
      const summaryTime = summary.startedAt ?? summary.updatedAt ?? summary.createdAt;
      const latestTime = latest
        ? latest.startedAt ?? latest.updatedAt ?? latest.createdAt
        : -Infinity;
      if (!latest || summaryTime > latestTime) latest = summary;
    }

    return latest;
  },
});
