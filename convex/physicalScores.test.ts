// @vitest-environment edge-runtime

import { convexTest, type TestConvexForDataModel, type TestConvexForDataModelAndIdentity } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import schema from "./schema";

declare global {
  interface ImportMeta {
    glob(pattern: string | string[]): Record<string, () => Promise<unknown>>;
  }
}

const modules = import.meta.glob(["./**/*.ts", "!./**/*.test.ts", "!./_generated/ai/**"]);

type TestHarness = TestConvexForDataModelAndIdentity<DataModel>;
type TestClient = TestConvexForDataModel<DataModel>;

async function authedClient(t: TestHarness, username: string): Promise<TestClient> {
  const userId = await t.run(async (ctx) => {
    return await ctx.db.insert("users", { email: username, name: username });
  });
  return t.withIdentity({
    issuer: "https://german-bridge.test",
    subject: `${userId}|test-session`,
    tokenIdentifier: `https://german-bridge.test|${userId}`,
  });
}

describe("physical score sheets", () => {
  it("creates an account-scoped score sheet and records a valid hand", async () => {
    const t = convexTest({ schema, modules }) as TestHarness;
    const player = await authedClient(t, "scorekeeper_host");

    const { sheetId } = await player.mutation(api.physicalScores.createSheet, {
      playerNames: ["Ava", "Ben", "Cam"],
      decks: 1,
      startingTricksPerHand: 1,
      tricksPerHand: 2,
      initialDealerIdx: 1,
    });

    await player.mutation(api.physicalScores.recordHand, {
      sheetId,
      bids: [0, 0, 0],
      won: [1, 0, 0],
    });

    const sheet = await player.query(api.physicalScores.getSheet, { sheetId });
    expect(sheet.sheet.playerNames).toEqual(["Ava", "Ben", "Cam"]);
    expect(sheet.hands).toHaveLength(1);
    expect(sheet.hands[0].handSize).toBe(1);
    expect(sheet.hands[0].dealerIdx).toBe(1);
    expect(sheet.totals).toEqual([-1, 10, 10]);
  });

  it("rejects invalid totals and bid totals that equal the hand size", async () => {
    const t = convexTest({ schema, modules }) as TestHarness;
    const player = await authedClient(t, "scorekeeper_invalid");
    const { sheetId } = await player.mutation(api.physicalScores.createSheet, {
      playerNames: ["Ava", "Ben", "Cam"],
      decks: 1,
      startingTricksPerHand: 1,
      tricksPerHand: 2,
      initialDealerIdx: 0,
    });

    await expect(
      player.mutation(api.physicalScores.recordHand, {
        sheetId,
        bids: [0, 0, 0],
        won: [0, 0, 0],
      }),
    ).rejects.toThrow("Tricks won must total 1");

    await expect(
      player.mutation(api.physicalScores.recordHand, {
        sheetId,
        bids: [1, 0, 0],
        won: [1, 0, 0],
      }),
    ).rejects.toThrow("Total bids cannot equal total tricks");
  });

  it("supports manual sorting, undo, and finish", async () => {
    const t = convexTest({ schema, modules }) as TestHarness;
    const player = await authedClient(t, "scorekeeper_flow");
    const { sheetId } = await player.mutation(api.physicalScores.createSheet, {
      playerNames: ["Ava", "Ben", "Cam"],
      decks: 1,
      startingTricksPerHand: 1,
      tricksPerHand: 2,
      initialDealerIdx: 0,
    });

    await player.mutation(api.physicalScores.recordHand, {
      sheetId,
      bids: [0, 0, 0],
      won: [1, 0, 0],
    });
    await player.mutation(api.physicalScores.updateDisplayOrder, {
      sheetId,
      displayOrder: [1, 2, 0],
    });
    expect((await player.query(api.physicalScores.getSheet, { sheetId })).sheet.displayOrder).toEqual([1, 2, 0]);

    await player.mutation(api.physicalScores.undoLastHand, { sheetId });
    expect((await player.query(api.physicalScores.getSheet, { sheetId })).hands).toHaveLength(0);

    await player.mutation(api.physicalScores.finishSheet, { sheetId });
    await expect(
      player.mutation(api.physicalScores.recordHand, {
        sheetId,
        bids: [0, 0, 0],
        won: [1, 0, 0],
      }),
    ).rejects.toThrow("Score sheet is finished");
  });

  it("does not expose another account's sheet", async () => {
    const t = convexTest({ schema, modules }) as TestHarness;
    const host = await authedClient(t, "scorekeeper_owner");
    const other = await authedClient(t, "scorekeeper_other");
    const { sheetId } = await host.mutation(api.physicalScores.createSheet, {
      playerNames: ["Ava", "Ben", "Cam"],
      decks: 1,
      startingTricksPerHand: 1,
      tricksPerHand: 2,
      initialDealerIdx: 0,
    });

    await expect(other.query(api.physicalScores.getSheet, { sheetId })).rejects.toThrow("Score sheet not found");
  });
});
