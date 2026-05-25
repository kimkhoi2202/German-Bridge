import { describe, expect, it } from "vitest";
import { initialState, startRound, type Player } from "../game";
import {
  DEFAULT_FULL_STRENGTH_SEARCH_PROFILE,
  createFullStrengthChampionPolicy,
  normalizeFullStrengthSearchProfile,
} from "./fullStrengthChampion";
import { createSeededRng } from "./rng";

function players(n: number): Player[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    isHuman: false,
    personality: "champion_full",
  }));
}

describe("full-strength champion search profile", () => {
  it("keeps full-depth explicit and defaults unknown values to balanced", () => {
    expect(normalizeFullStrengthSearchProfile("full-depth")).toBe("full-depth");
    expect(normalizeFullStrengthSearchProfile("balanced")).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
    expect(normalizeFullStrengthSearchProfile("surprise")).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
    expect(normalizeFullStrengthSearchProfile(undefined)).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
  });

  it("exposes full-depth decisions and action values as a training policy", () => {
    const dealt = startRound(
      initialState({
        players: players(4),
        decks: 2,
        tricksPerHand: 1,
        maxRounds: 1,
      }),
      createSeededRng("full-strength-policy-test").next,
    );
    const state = {
      ...dealt,
      phase: "bidding" as const,
      bids: [null, null, null, null],
      bidTurn: 0,
    };
    const policy = createFullStrengthChampionPolicy({ thinkMs: 500 });
    const scored = policy.scoreBidActions?.({
      state,
      playerIdx: 0,
      rng: createSeededRng("full-strength-policy-score"),
    });

    expect(policy.id).toContain("full-depth");
    expect(scored?.length).toBeGreaterThan(0);
    expect(scored?.[0]?.action).toBe(policy.bid({
      state,
      playerIdx: 0,
      rng: createSeededRng("full-strength-policy-bid"),
    }));
  });
});
