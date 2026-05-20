import { describe, expect, it } from "vitest";
import { pairwiseByRank } from "./pairwise";

describe("pairwiseByRank", () => {
  it("ranks higher score as the winner of each pair", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 30 },
      { id: "b", finalScore: 20 },
      { id: "c", finalScore: 10 },
    ]);
    expect(results).toEqual([
      { id: "a", opponents: [{ opponentId: "b", score: 1 }, { opponentId: "c", score: 1 }] },
      { id: "b", opponents: [{ opponentId: "a", score: 0 }, { opponentId: "c", score: 1 }] },
      { id: "c", opponents: [{ opponentId: "a", score: 0 }, { opponentId: "b", score: 0 }] },
    ]);
  });

  it("scores ties as 0.5 / 0.5", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 15 },
      { id: "b", finalScore: 15 },
    ]);
    expect(results[0]!.opponents).toEqual([{ opponentId: "b", score: 0.5 }]);
    expect(results[1]!.opponents).toEqual([{ opponentId: "a", score: 0.5 }]);
  });

  it("returns an entry per id even with one player (no opponents)", () => {
    const results = pairwiseByRank([{ id: "only", finalScore: 0 }]);
    expect(results).toEqual([{ id: "only", opponents: [] }]);
  });

  it("handles a 4-player game producing 3 opponents each", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 40 },
      { id: "b", finalScore: 30 },
      { id: "c", finalScore: 20 },
      { id: "d", finalScore: 10 },
    ]);
    expect(results.length).toBe(4);
    for (const r of results) expect(r.opponents.length).toBe(3);
    // Top player wins all three
    expect(results[0]!.opponents.every((o) => o.score === 1)).toBe(true);
    // Bottom player loses all three
    expect(results[3]!.opponents.every((o) => o.score === 0)).toBe(true);
  });
});
