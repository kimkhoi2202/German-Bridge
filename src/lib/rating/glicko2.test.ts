import { describe, expect, it } from "vitest";
import {
  DEFAULT_RD,
  DEFAULT_VOLATILITY,
  defaultPlayer,
  glicko2Update,
  type Glicko2Opponent,
} from "./glicko2";

describe("glicko2Update", () => {
  it("matches Glickman 2013 worked example (r=1500, RD=200)", () => {
    // From "Example of the Glicko-2 system" (Glickman 2013), Section 4.
    // Expected after one rating period: r'~=1464.06, RD'~=151.52, sigma'~=0.05999.
    const player = { rating: 1500, ratingDeviation: 200, volatility: 0.06 };
    const opponents: Glicko2Opponent[] = [
      { rating: 1400, ratingDeviation: 30, score: 1 },
      { rating: 1550, ratingDeviation: 100, score: 0 },
      { rating: 1700, ratingDeviation: 300, score: 0 },
    ];
    const result = glicko2Update(player, opponents, 0.5);
    expect(result.rating).toBeCloseTo(1464.06, 1);
    expect(result.ratingDeviation).toBeCloseTo(151.52, 1);
    expect(result.volatility).toBeCloseTo(0.05999, 4);
  });

  it("only inflates RD when no games are played", () => {
    const player = { rating: 1500, ratingDeviation: 200, volatility: 0.06 };
    const result = glicko2Update(player, []);
    expect(result.rating).toBe(1500);
    expect(result.volatility).toBe(0.06);
    // phi' = sqrt(phi^2 + sigma^2); converting back: RD' > RD by a small amount.
    expect(result.ratingDeviation).toBeGreaterThan(200);
    expect(result.ratingDeviation).toBeLessThan(201);
  });

  it("equal-rated win/loss is roughly symmetric in rating change", () => {
    const a = defaultPlayer();
    const b = defaultPlayer();
    const after = glicko2Update(a, [{ rating: b.rating, ratingDeviation: b.ratingDeviation, score: 1 }]);
    const afterLoser = glicko2Update(b, [{ rating: a.rating, ratingDeviation: a.ratingDeviation, score: 0 }]);
    expect(after.rating - a.rating).toBeGreaterThan(0);
    expect(afterLoser.rating - b.rating).toBeLessThan(0);
    // Both should move by approximately the same magnitude
    expect(Math.abs((after.rating - a.rating) + (afterLoser.rating - b.rating))).toBeLessThan(1);
  });

  it("new-player RD shrinks faster than established RD with games", () => {
    const fresh = defaultPlayer(); // RD=350
    const established = { rating: 1000, ratingDeviation: 80, volatility: 0.06 };
    const opp: Glicko2Opponent = { rating: 1000, ratingDeviation: 80, score: 0.5 };
    const freshAfter = glicko2Update(fresh, [opp, opp, opp]);
    const estAfter = glicko2Update(established, [opp, opp, opp]);
    expect(fresh.ratingDeviation - freshAfter.ratingDeviation).toBeGreaterThan(
      established.ratingDeviation - estAfter.ratingDeviation,
    );
  });

  it("beating a much higher-rated player gains more rating than beating a peer", () => {
    const player = defaultPlayer();
    const beatPeer = glicko2Update(player, [
      { rating: 1000, ratingDeviation: 80, score: 1 },
    ]);
    const beatStronger = glicko2Update(player, [
      { rating: 1400, ratingDeviation: 80, score: 1 },
    ]);
    expect(beatStronger.rating - player.rating).toBeGreaterThan(beatPeer.rating - player.rating);
  });

  it("an uncertain opponent (high RD) moves the player's rating less", () => {
    const player = defaultPlayer();
    const beatCertainPeer = glicko2Update(player, [
      { rating: 1000, ratingDeviation: 30, score: 1 },
    ]);
    const beatUncertainPeer = glicko2Update(player, [
      { rating: 1000, ratingDeviation: 300, score: 1 },
    ]);
    expect(beatCertainPeer.rating - player.rating).toBeGreaterThan(
      beatUncertainPeer.rating - player.rating,
    );
  });

  it("default constants are stable and within expected ranges", () => {
    expect(DEFAULT_RD).toBe(350);
    expect(DEFAULT_VOLATILITY).toBe(0.06);
  });
});
