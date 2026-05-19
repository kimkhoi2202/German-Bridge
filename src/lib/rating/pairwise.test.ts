import { describe, expect, it } from "vitest";
import { pairwiseByRank } from "./pairwise";

describe("pairwiseByRank", () => {
  it("ranks higher score as the winner of each pair", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 30, abandoned: false },
      { id: "b", finalScore: 20, abandoned: false },
      { id: "c", finalScore: 10, abandoned: false },
    ]);
    expect(results).toEqual([
      { id: "a", opponents: [{ opponentId: "b", score: 1 }, { opponentId: "c", score: 1 }] },
      { id: "b", opponents: [{ opponentId: "a", score: 0 }, { opponentId: "c", score: 1 }] },
      { id: "c", opponents: [{ opponentId: "a", score: 0 }, { opponentId: "b", score: 0 }] },
    ]);
  });

  it("scores ties as 0.5 / 0.5", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 15, abandoned: false },
      { id: "b", finalScore: 15, abandoned: false },
    ]);
    expect(results[0]!.opponents).toEqual([{ opponentId: "b", score: 0.5 }]);
    expect(results[1]!.opponents).toEqual([{ opponentId: "a", score: 0.5 }]);
  });

  it("scores an abandoner as last place regardless of their partial score", () => {
    const results = pairwiseByRank([
      { id: "winner", finalScore: 10, abandoned: false },
      { id: "abandoner", finalScore: 99, abandoned: true },
    ]);
    expect(results[0]!.opponents).toEqual([{ opponentId: "abandoner", score: 1 }]);
    expect(results[1]!.opponents).toEqual([{ opponentId: "winner", score: 0 }]);
  });

  it("scores mutual abandonment as a tie", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 0, abandoned: true },
      { id: "b", finalScore: 0, abandoned: true },
    ]);
    expect(results[0]!.opponents).toEqual([{ opponentId: "b", score: 0.5 }]);
    expect(results[1]!.opponents).toEqual([{ opponentId: "a", score: 0.5 }]);
  });

  it("returns an entry per id even with one player (no opponents)", () => {
    const results = pairwiseByRank([{ id: "only", finalScore: 0, abandoned: false }]);
    expect(results).toEqual([{ id: "only", opponents: [] }]);
  });

  it("handles a 4-player game producing 3 opponents each", () => {
    const results = pairwiseByRank([
      { id: "a", finalScore: 40, abandoned: false },
      { id: "b", finalScore: 30, abandoned: false },
      { id: "c", finalScore: 20, abandoned: false },
      { id: "d", finalScore: 10, abandoned: false },
    ]);
    expect(results.length).toBe(4);
    for (const r of results) expect(r.opponents.length).toBe(3);
    // Top player wins all three
    expect(results[0]!.opponents.every((o) => o.score === 1)).toBe(true);
    // Bottom player loses all three
    expect(results[3]!.opponents.every((o) => o.score === 0)).toBe(true);
  });
});
