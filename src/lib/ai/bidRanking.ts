import type { ScoredAction } from "./policies";

export function rankExpectedBidScores(scores: ScoredAction<number>[]) {
  return [...scores].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.action - b.action;
  });
}
