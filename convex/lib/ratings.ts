import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  defaultPlayer,
  glicko2Update,
  type Glicko2Opponent,
  type Glicko2Player,
} from "../../src/lib/rating/glicko2";
import { pairwiseByRank } from "../../src/lib/rating/pairwise";
import type { GameState } from "../../src/lib/game";
import { finalScores } from "./gameEngine";

export const RATING_POOL = "default";
const ABANDONMENT_PENALTY = 25;

type RatingSnapshot = Glicko2Player & {
  docId: Id<"playerRatings"> | null;
  rankedGamesPlayed: number;
};

export async function applyRatingUpdates(
  ctx: MutationCtx,
  game: Doc<"games">,
  state: GameState,
  reason: "completed" | "abandoned",
): Promise<void> {
  if (game.isRanked !== true) return;

  const allParticipants = await ctx.db
    .query("gameParticipants")
    .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
    .collect();

  const humans = allParticipants
    .filter((p) => p.kind === "human" && p.userId !== undefined)
    .map((p) => ({ ...p, userId: p.userId as Id<"users"> }));

  if (humans.length < 2) return;

  const existingHistory = await ctx.db
    .query("ratingHistory")
    .withIndex("by_gameId", (q) => q.eq("gameId", game._id))
    .first();
  if (existingHistory) return;

  const scores = finalScores(state);
  const snapshots = new Map<string, RatingSnapshot>();
  for (const human of humans) {
    const existing = await ctx.db
      .query("playerRatings")
      .withIndex("by_userId_and_pool", (q) =>
        q.eq("userId", human.userId).eq("pool", RATING_POOL),
      )
      .first();
    if (existing) {
      snapshots.set(human.userId, {
        rating: existing.rating,
        ratingDeviation: existing.ratingDeviation,
        volatility: existing.volatility,
        docId: existing._id,
        rankedGamesPlayed: existing.rankedGamesPlayed,
      });
    } else {
      snapshots.set(human.userId, {
        ...defaultPlayer(),
        docId: null,
        rankedGamesPlayed: 0,
      });
    }
  }

  const abandonerUserId =
    reason === "abandoned" && game.abandonedByUserId ? game.abandonedByUserId : null;

  const entries = humans.map((human) => ({
    id: human.userId as string,
    finalScore: scores[human.seatIdx] ?? 0,
    abandoned: abandonerUserId !== null && human.userId === abandonerUserId,
  }));

  const pairwise = pairwiseByRank(entries);
  const now = Date.now();

  for (const row of pairwise) {
    const snapshot = snapshots.get(row.id);
    if (!snapshot) continue;
    const opponents: Glicko2Opponent[] = row.opponents.map((o) => {
      const opp = snapshots.get(o.opponentId);
      if (!opp) {
        return {
          rating: defaultPlayer().rating,
          ratingDeviation: defaultPlayer().ratingDeviation,
          score: o.score,
        };
      }
      return { rating: opp.rating, ratingDeviation: opp.ratingDeviation, score: o.score };
    });

    const updated = glicko2Update(snapshot, opponents);
    const wasAbandoner = abandonerUserId !== null && row.id === abandonerUserId;
    const penaltyApplied = wasAbandoner ? ABANDONMENT_PENALTY : 0;
    const finalRating = updated.rating - penaltyApplied;

    const opponentHistory = row.opponents.map((o) => {
      const opp = snapshots.get(o.opponentId);
      return {
        userId: o.opponentId as Id<"users">,
        rating: opp?.rating ?? defaultPlayer().rating,
        ratingDeviation: opp?.ratingDeviation ?? defaultPlayer().ratingDeviation,
        score: o.score,
      };
    });

    if (snapshot.docId) {
      await ctx.db.patch(snapshot.docId, {
        rating: finalRating,
        ratingDeviation: updated.ratingDeviation,
        volatility: updated.volatility,
        rankedGamesPlayed: snapshot.rankedGamesPlayed + 1,
        lastUpdatedAt: now,
      });
    } else {
      await ctx.db.insert("playerRatings", {
        userId: row.id as Id<"users">,
        pool: RATING_POOL,
        rating: finalRating,
        ratingDeviation: updated.ratingDeviation,
        volatility: updated.volatility,
        rankedGamesPlayed: 1,
        lastUpdatedAt: now,
        createdAt: now,
      });
    }

    await ctx.db.insert("ratingHistory", {
      userId: row.id as Id<"users">,
      gameId: game._id,
      pool: RATING_POOL,
      ratingBefore: snapshot.rating,
      ratingAfter: finalRating,
      ratingDeviationBefore: snapshot.ratingDeviation,
      ratingDeviationAfter: updated.ratingDeviation,
      volatilityBefore: snapshot.volatility,
      volatilityAfter: updated.volatility,
      opponents: opponentHistory,
      abandonmentPenalty: penaltyApplied,
      reason,
      createdAt: now,
    });
  }
}
