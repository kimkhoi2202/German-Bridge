// Pairwise-by-rank scoring: converts a free-for-all final standing into a set
// of mini head-to-head results (1 / 0.5 / 0) per pair. Each player's resulting
// opponent list feeds straight into glicko2Update.
//
// Higher finalScore = better placement. Ties produce 0.5 for both players in
// the pair. Abandonment is treated as the worst possible finish: an abandoner
// scores 0 against every non-abandoner regardless of partial scores.

export type PairwiseEntry<TId extends string> = {
  id: TId;
  finalScore: number;
  abandoned: boolean;
};

export type PairwiseResult<TId extends string> = {
  id: TId;
  opponents: Array<{ opponentId: TId; score: number }>;
};

export function pairwiseByRank<TId extends string>(
  entries: ReadonlyArray<PairwiseEntry<TId>>,
): PairwiseResult<TId>[] {
  const results: PairwiseResult<TId>[] = entries.map((entry) => ({
    id: entry.id,
    opponents: [],
  }));

  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!;
      const b = entries[j]!;
      const { aScore, bScore } = scorePair(a, b);
      results[i]!.opponents.push({ opponentId: b.id, score: aScore });
      results[j]!.opponents.push({ opponentId: a.id, score: bScore });
    }
  }

  return results;
}

function scorePair<TId extends string>(
  a: PairwiseEntry<TId>,
  b: PairwiseEntry<TId>,
): { aScore: number; bScore: number } {
  if (a.abandoned && b.abandoned) return { aScore: 0.5, bScore: 0.5 };
  if (a.abandoned) return { aScore: 0, bScore: 1 };
  if (b.abandoned) return { aScore: 1, bScore: 0 };
  if (a.finalScore > b.finalScore) return { aScore: 1, bScore: 0 };
  if (a.finalScore < b.finalScore) return { aScore: 0, bScore: 1 };
  return { aScore: 0.5, bScore: 0.5 };
}
