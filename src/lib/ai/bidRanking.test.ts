import { describe, expect, it } from "vitest";
import { rankExpectedBidScores } from "./bidRanking";

describe("bid ranking", () => {
  it("does not promote a higher bid over a better expected score", () => {
    const ranked = rankExpectedBidScores([
      { action: 4, score: 3.428925 },
      { action: 1, score: 6 },
      { action: 0, score: 2.416667 },
    ]);

    expect(ranked.map((entry) => entry.action)).toEqual([1, 4, 0]);
  });

  it("prefers the lower bid only when expected scores are tied", () => {
    const ranked = rankExpectedBidScores([
      { action: 3, score: 5 },
      { action: 1, score: 5 },
    ]);

    expect(ranked.map((entry) => entry.action)).toEqual([1, 3]);
  });
});
