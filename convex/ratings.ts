import { v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internalMutation, query, type QueryCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import {
  DEFAULT_RATING,
  DEFAULT_RD,
  DEFAULT_VOLATILITY,
} from "../src/lib/rating/glicko2";
import { RATING_POOL } from "./lib/ratings";
import { requireUserId } from "./lib/users";
import { getGameOrThrow, getParticipants } from "./lib/db";

const PROVISIONAL_RD_THRESHOLD = 100;

function fallbackUsername(value: string | undefined) {
  return (
    (value ?? "player")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, "_")
      .slice(0, 20) || "player"
  );
}

function seedFromUserId(userId: Id<"users">) {
  return Array.from(userId).reduce((acc, char) => (acc * 31 + char.charCodeAt(0)) % 1_000_000, 7);
}

function snapshotForUser(args: {
  rating: number;
  ratingDeviation: number;
  rankedGamesPlayed: number;
}) {
  return {
    rating: Math.round(args.rating),
    ratingDeviation: Math.round(args.ratingDeviation),
    provisional: args.ratingDeviation > PROVISIONAL_RD_THRESHOLD,
    rankedGamesPlayed: args.rankedGamesPlayed,
  };
}

async function loadRating(ctx: QueryCtx, userId: Id<"users">) {
  const row = await ctx.db
    .query("playerRatings")
    .withIndex("by_userId_and_pool", (q) =>
      q.eq("userId", userId).eq("pool", RATING_POOL),
    )
    .first();
  if (row) {
    return snapshotForUser({
      rating: row.rating,
      ratingDeviation: row.ratingDeviation,
      rankedGamesPlayed: row.rankedGamesPlayed,
    });
  }
  return snapshotForUser({
    rating: DEFAULT_RATING,
    ratingDeviation: DEFAULT_RD,
    rankedGamesPlayed: 0,
  });
}

export const getMine = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    return await loadRating(ctx, userId);
  },
});

export const forGame = query({
  args: { gameId: v.id("games") },
  handler: async (ctx, args) => {
    await requireUserId(ctx); // gate behind auth; viewer doesn't matter beyond that
    const game = await getGameOrThrow(ctx, args.gameId);
    const participants = await getParticipants(ctx, game._id);
    const ratings: Record<string, ReturnType<typeof snapshotForUser>> = {};
    for (const p of participants) {
      if (p.kind !== "human" || !p.userId) continue;
      ratings[String(p.seatIdx)] = await loadRating(ctx, p.userId);
    }
    return {
      isRanked: game.isRanked === true,
      ratingsBySeat: ratings,
    };
  },
});

export const leaderboard = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const page = await ctx.db
      .query("playerRatings")
      .withIndex("by_pool_and_rating", (q) => q.eq("pool", RATING_POOL))
      .order("desc")
      .paginate(args.paginationOpts);

    const rows = await Promise.all(
      page.page.map(async (row, index) => {
        const profile = await ctx.db
          .query("profiles")
          .withIndex("by_userId", (q) => q.eq("userId", row.userId))
          .first();
        const user = profile ? null : await ctx.db.get(row.userId);
        const username = profile?.username ?? fallbackUsername(user?.email ?? user?.name);
        const displayName = profile?.displayName ?? user?.name ?? username;
        const ratingDeviation = row.ratingDeviation ?? DEFAULT_RD;
        return {
          rank: index + 1,
          userId: row.userId,
          displayName,
          username,
          avatarSeed: profile?.avatarSeed ?? seedFromUserId(row.userId),
          rating: Math.round(row.rating ?? DEFAULT_RATING),
          provisional: ratingDeviation > PROVISIONAL_RD_THRESHOLD,
          rankedGamesPlayed: row.rankedGamesPlayed ?? 0,
          lastUpdatedAt: row.lastUpdatedAt ?? row._creationTime,
        };
      }),
    );

    return {
      ...page,
      page: rows,
    };
  },
});

// Keep the constants in sync — exposed for tests / callers that want raw numbers.
export const DEFAULTS = {
  rating: DEFAULT_RATING,
  ratingDeviation: DEFAULT_RD,
  volatility: DEFAULT_VOLATILITY,
  provisionalRdThreshold: PROVISIONAL_RD_THRESHOLD,
};

// One-off backfill: gives every existing user a default rating row in the
// "default" pool so leaderboard-style queries can rely on rows existing.
// Idempotent — users with a row already are skipped. Safe to re-run.
//
// Trigger from the CLI:   npx convex run ratings:backfillExistingPlayers
export const backfillExistingPlayers = internalMutation({
  args: { batchSize: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const batchSize = args.batchSize ?? 200;
    const users = await ctx.db.query("users").take(batchSize);
    const now = Date.now();
    let created = 0;
    let skipped = 0;
    for (const user of users) {
      const existing = await ctx.db
        .query("playerRatings")
        .withIndex("by_userId_and_pool", (q) =>
          q.eq("userId", user._id).eq("pool", RATING_POOL),
        )
        .first();
      if (existing) {
        skipped += 1;
        continue;
      }
      await ctx.db.insert("playerRatings", {
        userId: user._id,
        pool: RATING_POOL,
        rating: DEFAULT_RATING,
        ratingDeviation: DEFAULT_RD,
        volatility: DEFAULT_VOLATILITY,
        rankedGamesPlayed: 0,
        lastUpdatedAt: now,
        createdAt: now,
      });
      created += 1;
    }
    return { checked: users.length, created, skipped };
  },
});
