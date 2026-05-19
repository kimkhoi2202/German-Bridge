// @vitest-environment edge-runtime

import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import schema from "../schema";
import type { Doc, Id } from "../_generated/dataModel";
import { applyRatingUpdates } from "./ratings";
import type { GameState } from "../../src/lib/game";

declare global {
  interface ImportMeta {
    glob(pattern: string | string[]): Record<string, () => Promise<unknown>>;
  }
}

const modules = import.meta.glob(["../**/*.ts", "!../**/*.test.ts", "!../_generated/ai/**"]);

// Minimal GameState shape sufficient for finalScores() = cumulativeScores() to work.
// finalScores iterates state.players and sums state.history[*].scores[seat].
function minimalState(playerCount: number, scoresAtFinish: number[]): GameState {
  return {
    players: Array.from({ length: playerCount }, (_, i) => ({
      id: `seat-${i}`,
      name: `Seat ${i}`,
      isHuman: false,
      personality: "mixed",
    })),
    history: [{ scores: scoresAtFinish }],
    phase: "match-end",
  } as unknown as GameState;
}

async function setupRankedGame(
  t: ReturnType<typeof convexTest>,
  args: {
    humanCount: number;
    playerCount: number;
    scoresAtFinish: number[];
    abandonedSeatIdx?: number;
  },
) {
  const now = Date.now();
  const userIds: Id<"users">[] = [];
  const gameId = await t.run(async (ctx) => {
    for (let i = 0; i < args.humanCount; i += 1) {
      const userId = await ctx.db.insert("users", {
        email: `p${i}@test.local`,
        name: `Player ${i}`,
      });
      userIds.push(userId);
    }
    const id = await ctx.db.insert("games", {
      inviteCode: `T${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`,
      creatorUserId: userIds[0]!,
      status: "completed",
      playerCount: args.playerCount,
      decks: 1,
      tricksPerHand: 2,
      maxRounds: 1,
      isRanked: true,
      sequence: 1,
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: now,
      abandonedByUserId:
        args.abandonedSeatIdx !== undefined ? userIds[args.abandonedSeatIdx] : undefined,
    });
    for (let seatIdx = 0; seatIdx < args.humanCount; seatIdx += 1) {
      await ctx.db.insert("gameParticipants", {
        gameId: id,
        seatIdx,
        kind: "human",
        userId: userIds[seatIdx],
        name: `Player ${seatIdx}`,
        username: `p${seatIdx}`,
        personality: "mixed",
        joinedAt: now,
      });
    }
    for (let seatIdx = args.humanCount; seatIdx < args.playerCount; seatIdx += 1) {
      await ctx.db.insert("gameParticipants", {
        gameId: id,
        seatIdx,
        kind: "bot",
        name: `Bot ${seatIdx}`,
        personality: "mixed",
        joinedAt: now,
      });
    }
    await ctx.db.insert("gameStates", {
      gameId: id,
      state: minimalState(args.playerCount, args.scoresAtFinish),
      updatedAt: now,
    });
    return id;
  });
  return { gameId, userIds };
}

function ratingFor(rows: Doc<"playerRatings">[], userId: Id<"users">) {
  return rows.find((row) => row.userId === userId);
}

describe("applyRatingUpdates", () => {
  it("updates ratings for both humans after a ranked completion", async () => {
    const t = convexTest({ schema, modules });
    const { gameId, userIds } = await setupRankedGame(t, {
      humanCount: 2,
      playerCount: 4,
      scoresAtFinish: [30, 10, 0, 0],
    });

    await t.run(async (ctx) => {
      const game = (await ctx.db.get(gameId))!;
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
        .unique();
      await applyRatingUpdates(ctx, game, stateDoc!.state as GameState, "completed");
    });

    const ratings = await t.run(async (ctx) =>
      ctx.db.query("playerRatings").collect(),
    );
    expect(ratings.length).toBe(2);
    const winner = ratingFor(ratings, userIds[0]!)!;
    const loser = ratingFor(ratings, userIds[1]!)!;
    expect(winner.rating).toBeGreaterThan(1000);
    expect(loser.rating).toBeLessThan(1000);
    expect(winner.rankedGamesPlayed).toBe(1);
    expect(loser.rankedGamesPlayed).toBe(1);

    const history = await t.run(async (ctx) => ctx.db.query("ratingHistory").collect());
    expect(history.length).toBe(2);
    expect(history.every((h) => h.reason === "completed")).toBe(true);
    expect(history.every((h) => h.abandonmentPenalty === 0)).toBe(true);
  });

  it("does not update ratings when isRanked is false", async () => {
    const t = convexTest({ schema, modules });
    const now = Date.now();
    let gameId!: Id<"games">;
    await t.run(async (ctx) => {
      const u = await ctx.db.insert("users", { email: "p@test", name: "P" });
      gameId = await ctx.db.insert("games", {
        inviteCode: "U99",
        creatorUserId: u,
        status: "completed",
        playerCount: 3,
        decks: 1,
        tricksPerHand: 2,
        maxRounds: 1,
        isRanked: false,
        sequence: 1,
        createdAt: now,
        updatedAt: now,
        startedAt: now,
        finishedAt: now,
      });
      await ctx.db.insert("gameParticipants", {
        gameId,
        seatIdx: 0,
        kind: "human",
        userId: u,
        name: "P",
        username: "p",
        personality: "mixed",
        joinedAt: now,
      });
      await ctx.db.insert("gameStates", {
        gameId,
        state: minimalState(3, [0, 0, 0]),
        updatedAt: now,
      });
    });

    await t.run(async (ctx) => {
      const game = (await ctx.db.get(gameId))!;
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
        .unique();
      await applyRatingUpdates(ctx, game, stateDoc!.state as GameState, "completed");
    });

    const ratings = await t.run(async (ctx) =>
      ctx.db.query("playerRatings").collect(),
    );
    expect(ratings.length).toBe(0);
  });

  it("is idempotent — re-running does not double-apply", async () => {
    const t = convexTest({ schema, modules });
    const { gameId, userIds } = await setupRankedGame(t, {
      humanCount: 2,
      playerCount: 4,
      scoresAtFinish: [30, 10, 0, 0],
    });

    const runOnce = async () => {
      await t.run(async (ctx) => {
        const game = (await ctx.db.get(gameId))!;
        const stateDoc = await ctx.db
          .query("gameStates")
          .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
          .unique();
        await applyRatingUpdates(ctx, game, stateDoc!.state as GameState, "completed");
      });
    };
    await runOnce();
    await runOnce();

    const ratings = await t.run(async (ctx) => ctx.db.query("playerRatings").collect());
    const history = await t.run(async (ctx) => ctx.db.query("ratingHistory").collect());
    expect(ratings.length).toBe(2);
    expect(history.length).toBe(2);
    const winner = ratingFor(ratings, userIds[0]!)!;
    expect(winner.rankedGamesPlayed).toBe(1);
  });

  it("applies an abandonment penalty when the abandoner finished last", async () => {
    const t = convexTest({ schema, modules });
    const { gameId, userIds } = await setupRankedGame(t, {
      humanCount: 2,
      playerCount: 4,
      scoresAtFinish: [20, 5, 0, 0],
      abandonedSeatIdx: 1,
    });

    await t.run(async (ctx) => {
      const game = (await ctx.db.get(gameId))!;
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
        .unique();
      await applyRatingUpdates(ctx, game, stateDoc!.state as GameState, "abandoned");
    });

    const ratings = await t.run(async (ctx) => ctx.db.query("playerRatings").collect());
    const history = await t.run(async (ctx) => ctx.db.query("ratingHistory").collect());
    const abandoner = ratingFor(ratings, userIds[1]!)!;
    const abandonerHist = history.find((h) => h.userId === userIds[1]!)!;
    expect(abandonerHist.reason).toBe("abandoned");
    expect(abandonerHist.abandonmentPenalty).toBe(25);
    expect(abandoner.rating).toBeLessThan(1000 - 25);
  });

  it("treats abandoner as last regardless of partial score", async () => {
    const t = convexTest({ schema, modules });
    const { gameId, userIds } = await setupRankedGame(t, {
      humanCount: 2,
      playerCount: 4,
      scoresAtFinish: [5, 50, 0, 0],
      abandonedSeatIdx: 1,
    });

    await t.run(async (ctx) => {
      const game = (await ctx.db.get(gameId))!;
      const stateDoc = await ctx.db
        .query("gameStates")
        .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
        .unique();
      await applyRatingUpdates(ctx, game, stateDoc!.state as GameState, "abandoned");
    });

    const ratings = await t.run(async (ctx) => ctx.db.query("playerRatings").collect());
    const nonAbandoner = ratingFor(ratings, userIds[0]!)!;
    const abandoner = ratingFor(ratings, userIds[1]!)!;
    expect(nonAbandoner.rating).toBeGreaterThan(1000);
    expect(abandoner.rating).toBeLessThan(1000);
  });
});
