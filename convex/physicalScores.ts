import { v } from "convex/values";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { requireUserId } from "./lib/users";
import {
  normalizeDisplayOrder,
  normalizePhysicalScoreConfig,
  physicalCumulativeScores,
  physicalDealerForHand,
  physicalHandCount,
  physicalHandSizeForNumber,
  scorePhysicalHand,
  sortedPhysicalDisplayOrder,
} from "../src/lib/physicalScore";

const createSheetArgs = {
  playerNames: v.array(v.string()),
  decks: v.number(),
  startingTricksPerHand: v.optional(v.number()),
  tricksPerHand: v.number(),
  initialDealerIdx: v.optional(v.number()),
};

const recordHandArgs = {
  sheetId: v.id("physicalScoreSheets"),
  bids: v.array(v.number()),
  won: v.array(v.number()),
};

async function sheetForOwner(
  ctx: QueryCtx | MutationCtx,
  sheetId: Id<"physicalScoreSheets">,
  ownerUserId: Id<"users">,
) {
  const sheet = await ctx.db.get(sheetId);
  if (!sheet || sheet.ownerUserId !== ownerUserId) throw new Error("Score sheet not found");
  return sheet;
}

async function handsForSheet(ctx: QueryCtx | MutationCtx, sheet: Doc<"physicalScoreSheets">) {
  const maxHands = physicalHandCount(sheet);
  return await ctx.db
    .query("physicalScoreHands")
    .withIndex("by_sheetId_and_handNumber", (q) => q.eq("sheetId", sheet._id))
    .order("asc")
    .take(maxHands);
}

function sheetPayload(sheet: Doc<"physicalScoreSheets">, hands: Doc<"physicalScoreHands">[]) {
  const totals = physicalCumulativeScores(sheet.playerNames.length, hands);
  return {
    sheet,
    hands,
    totals,
    rankedOrder: sortedPhysicalDisplayOrder(sheet.displayOrder, totals),
    nextHandNumber: Math.min(hands.length + 1, physicalHandCount(sheet)),
    maxHands: physicalHandCount(sheet),
  };
}

export const createSheet = mutation({
  args: createSheetArgs,
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const now = Date.now();
    const config = normalizePhysicalScoreConfig(args);
    const sheetId = await ctx.db.insert("physicalScoreSheets", {
      ownerUserId,
      status: "active",
      ...config,
      createdAt: now,
      updatedAt: now,
    });
    return { sheetId };
  },
});

export const getActive = query({
  args: {},
  handler: async (ctx) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await ctx.db
      .query("physicalScoreSheets")
      .withIndex("by_ownerUserId_and_status", (q) => q.eq("ownerUserId", ownerUserId).eq("status", "active"))
      .order("desc")
      .first();
    if (!sheet) return null;
    return sheetPayload(sheet, await handsForSheet(ctx, sheet));
  },
});

export const getSheet = query({
  args: { sheetId: v.id("physicalScoreSheets") },
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await sheetForOwner(ctx, args.sheetId, ownerUserId);
    return sheetPayload(sheet, await handsForSheet(ctx, sheet));
  },
});

export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const ownerUserId = await requireUserId(ctx);
    return await ctx.db
      .query("physicalScoreSheets")
      .withIndex("by_ownerUserId", (q) => q.eq("ownerUserId", ownerUserId))
      .order("desc")
      .take(25);
  },
});

export const recordHand = mutation({
  args: recordHandArgs,
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await sheetForOwner(ctx, args.sheetId, ownerUserId);
    if (sheet.status !== "active") throw new Error("Score sheet is finished");

    const hands = await handsForSheet(ctx, sheet);
    const handNumber = hands.length + 1;
    const maxHands = physicalHandCount(sheet);
    if (handNumber > maxHands) throw new Error("All hands have already been recorded");

    const handSize = physicalHandSizeForNumber(handNumber, sheet);
    const dealerIdx = physicalDealerForHand(handNumber, sheet);
    const playerCount = sheet.playerNames.length;
    if (args.bids.reduce((total, bid) => total + Math.trunc(bid), 0) === handSize) {
      throw new Error("Total bids cannot equal total tricks");
    }
    const scores = scorePhysicalHand({
      bids: args.bids,
      won: args.won,
      handSize,
      playerCount,
    });
    const now = Date.now();
    const handId = await ctx.db.insert("physicalScoreHands", {
      sheetId: sheet._id,
      ownerUserId,
      handNumber,
      handSize,
      dealerIdx,
      bids: args.bids.map((bid) => Math.trunc(bid)),
      won: args.won.map((won) => Math.trunc(won)),
      scores,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.patch(sheet._id, { updatedAt: now });
    return { handId, handNumber, scores };
  },
});

export const undoLastHand = mutation({
  args: { sheetId: v.id("physicalScoreSheets") },
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await sheetForOwner(ctx, args.sheetId, ownerUserId);
    if (sheet.status !== "active") throw new Error("Score sheet is finished");
    const lastHand = await ctx.db
      .query("physicalScoreHands")
      .withIndex("by_sheetId_and_handNumber", (q) => q.eq("sheetId", sheet._id))
      .order("desc")
      .first();
    if (!lastHand) return { undone: false };
    await ctx.db.delete(lastHand._id);
    await ctx.db.patch(sheet._id, { updatedAt: Date.now() });
    return { undone: true, handNumber: lastHand.handNumber };
  },
});

export const updateDisplayOrder = mutation({
  args: {
    sheetId: v.id("physicalScoreSheets"),
    displayOrder: v.array(v.number()),
  },
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await sheetForOwner(ctx, args.sheetId, ownerUserId);
    const displayOrder = normalizeDisplayOrder(args.displayOrder, sheet.playerNames.length);
    await ctx.db.patch(sheet._id, { displayOrder, updatedAt: Date.now() });
    return { displayOrder };
  },
});

export const finishSheet = mutation({
  args: { sheetId: v.id("physicalScoreSheets") },
  handler: async (ctx, args) => {
    const ownerUserId = await requireUserId(ctx);
    const sheet = await sheetForOwner(ctx, args.sheetId, ownerUserId);
    const now = Date.now();
    await ctx.db.patch(sheet._id, {
      status: "finished",
      finishedAt: now,
      updatedAt: now,
    });
    return { finished: true };
  },
});
