import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const profileFields = {
  userId: v.id("users"),
  username: v.string(),
  displayName: v.string(),
  avatarSeed: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
};

const settingsFields = {
  userId: v.id("users"),
  theme: v.union(v.literal("emerald"), v.literal("midnight"), v.literal("graphite")),
  cardBack: v.union(v.literal("classic"), v.literal("lattice"), v.literal("monogram")),
  layout: v.union(v.literal("salon"), v.literal("pad")),
  showTrumpHints: v.boolean(),
  animations: v.boolean(),
  defaultPlayers: v.number(),
  defaultDecks: v.number(),
  defaultStartingTricksPerHand: v.optional(v.number()),
  defaultTricksPerHand: v.number(),
  defaultBotMood: v.union(
    v.literal("cautious"),
    v.literal("mixed"),
    v.literal("aggressive"),
    v.literal("champion"),
    v.literal("champion_full"),
    v.literal("gpt"),
    v.literal("gemini"),
  ),
  updatedAt: v.number(),
};

export default defineSchema({
  ...authTables,

  profiles: defineTable(profileFields)
    .index("by_userId", ["userId"])
    .index("by_username", ["username"]),

  userSettings: defineTable(settingsFields).index("by_userId", ["userId"]),

  games: defineTable({
    inviteCode: v.string(),
    creatorUserId: v.id("users"),
    status: v.union(
      v.literal("setup"),
      v.literal("active"),
      v.literal("completed"),
      v.literal("abandoned"),
    ),
    playerCount: v.number(),
    decks: v.number(),
    startingTricksPerHand: v.optional(v.number()),
    tricksPerHand: v.number(),
    maxRounds: v.number(),
    defaultBotMood: v.optional(
      v.union(
        v.literal("cautious"),
        v.literal("mixed"),
        v.literal("aggressive"),
        v.literal("champion"),
        v.literal("champion_full"),
        v.literal("gpt"),
        v.literal("gemini"),
      ),
    ),
    isRanked: v.optional(v.boolean()),
    sequence: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    winnerSeatIdx: v.optional(v.number()),
    abandonedByUserId: v.optional(v.id("users")),
  })
    .index("by_inviteCode", ["inviteCode"])
    .index("by_creatorUserId_and_status", ["creatorUserId", "status"])
    .index("by_status", ["status"])
    .index("by_status_and_updatedAt", ["status", "updatedAt"]),

  gameParticipants: defineTable({
    gameId: v.id("games"),
    seatIdx: v.number(),
    kind: v.union(v.literal("human"), v.literal("bot")),
    userId: v.optional(v.id("users")),
    username: v.optional(v.string()),
    name: v.string(),
    personality: v.union(
      v.literal("cautious"),
      v.literal("mixed"),
      v.literal("aggressive"),
      v.literal("champion"),
      v.literal("champion_full"),
      v.literal("gpt"),
      v.literal("gemini"),
    ),
    joinedAt: v.number(),
    replacedUserId: v.optional(v.id("users")),
    replacedUsername: v.optional(v.string()),
    replacedName: v.optional(v.string()),
    replacedAt: v.optional(v.number()),
  })
    .index("by_gameId_and_seatIdx", ["gameId", "seatIdx"])
    .index("by_gameId", ["gameId"])
    .index("by_userId", ["userId"])
    .index("by_userId_and_gameId", ["userId", "gameId"]),

  gameStates: defineTable({
    gameId: v.id("games"),
    state: v.any(),
    updatedAt: v.number(),
  }).index("by_gameId", ["gameId"]),

  gameEvents: defineTable({
    gameId: v.id("games"),
    sequence: v.number(),
    type: v.string(),
    actorUserId: v.optional(v.id("users")),
    seatIdx: v.optional(v.number()),
    payload: v.any(),
    createdAt: v.number(),
  })
    .index("by_gameId_and_sequence", ["gameId", "sequence"])
    .index("by_gameId", ["gameId"]),

  aiDecisionTraces: defineTable({
    gameId: v.id("games"),
    sequence: v.number(),
    seatIdx: v.number(),
    phase: v.union(v.literal("bidding"), v.literal("playing")),
    round: v.number(),
    trickIdx: v.number(),
    policyId: v.string(),
    requestedPolicyId: v.string(),
    personality: v.union(
      v.literal("cautious"),
      v.literal("mixed"),
      v.literal("aggressive"),
      v.literal("champion"),
      v.literal("champion_full"),
      v.literal("gpt"),
      v.literal("gemini"),
    ),
    checkpointId: v.optional(v.string()),
    fallback: v.boolean(),
    fallbackReason: v.optional(v.string()),
    chosenAction: v.any(),
    legalActionCount: v.number(),
    legalActions: v.any(),
    topActions: v.any(),
    heuristic: v.optional(v.any()),
    observation: v.any(),
    createdAt: v.number(),
  })
    .index("by_gameId_and_sequence", ["gameId", "sequence"])
    .index("by_gameId", ["gameId"]),

  aiBotMemories: defineTable({
    gameId: v.id("games"),
    seatIdx: v.number(),
    round: v.number(),
    memory: v.any(),
    updatedAt: v.number(),
  })
    .index("by_gameId_and_seatIdx", ["gameId", "seatIdx"])
    .index("by_gameId", ["gameId"]),

  botTurnLocks: defineTable({
    gameId: v.id("games"),
    sequence: v.number(),
    seatIdx: v.number(),
    phase: v.union(v.literal("bidding"), v.literal("playing")),
    lockedAt: v.number(),
    expiresAt: v.number(),
    attempt: v.number(),
  })
    .index("by_gameId", ["gameId"])
    .index("by_gameId_and_sequence", ["gameId", "sequence"]),

  gamePresence: defineTable({
    gameId: v.id("games"),
    userId: v.id("users"),
    status: v.union(v.literal("online"), v.literal("offline")),
    lastSeenAt: v.number(),
  })
    .index("by_gameId_and_userId", ["gameId", "userId"])
    .index("by_gameId", ["gameId"])
    .index("by_userId", ["userId"]),

  physicalScoreSheets: defineTable({
    ownerUserId: v.id("users"),
    status: v.union(v.literal("active"), v.literal("finished")),
    playerNames: v.array(v.string()),
    decks: v.number(),
    startingTricksPerHand: v.number(),
    tricksPerHand: v.number(),
    initialDealerIdx: v.number(),
    displayOrder: v.array(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    finishedAt: v.optional(v.number()),
  })
    .index("by_ownerUserId_and_status", ["ownerUserId", "status"])
    .index("by_ownerUserId", ["ownerUserId"]),

  physicalScoreHands: defineTable({
    sheetId: v.id("physicalScoreSheets"),
    ownerUserId: v.id("users"),
    handNumber: v.number(),
    handSize: v.number(),
    dealerIdx: v.number(),
    bids: v.array(v.number()),
    won: v.array(v.number()),
    scores: v.array(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_sheetId_and_handNumber", ["sheetId", "handNumber"])
    .index("by_sheetId", ["sheetId"])
    .index("by_ownerUserId", ["ownerUserId"]),

  userStats: defineTable({
    userId: v.id("users"),
    gamesPlayed: v.number(),
    gamesWon: v.number(),
    totalScore: v.number(),
    bestScore: v.number(),
    lastCompletedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index("by_userId", ["userId"]),

  playerRatings: defineTable({
    userId: v.id("users"),
    pool: v.string(),
    rating: v.number(),
    ratingDeviation: v.number(),
    volatility: v.number(),
    rankedGamesPlayed: v.number(),
    lastUpdatedAt: v.number(),
    createdAt: v.number(),
  })
    .index("by_userId_and_pool", ["userId", "pool"])
    .index("by_pool_and_rating", ["pool", "rating"]),

  ratingHistory: defineTable({
    userId: v.id("users"),
    gameId: v.id("games"),
    pool: v.string(),
    ratingBefore: v.number(),
    ratingAfter: v.number(),
    ratingDeviationBefore: v.number(),
    ratingDeviationAfter: v.number(),
    volatilityBefore: v.number(),
    volatilityAfter: v.number(),
    opponents: v.array(
      v.object({
        userId: v.id("users"),
        rating: v.number(),
        ratingDeviation: v.number(),
        score: v.number(),
      }),
    ),
    abandonmentPenalty: v.number(),
    reason: v.union(v.literal("completed"), v.literal("abandoned")),
    createdAt: v.number(),
  })
    .index("by_userId_and_gameId", ["userId", "gameId"])
    .index("by_userId", ["userId"])
    .index("by_gameId", ["gameId"]),
});
