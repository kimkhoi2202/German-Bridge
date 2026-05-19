import { describe, expect, it } from "vitest";
import type { Card } from "../cards";
import { createObservation } from "../botObservation";
import { initialState, type GameState, type Player } from "../game";
import { tableAwareBidContext, tableAwareBidScoreAdjustment } from "./biddingContext";

const C = (r: string, s: string, d = 0, suffix = "bid-context"): Card => ({
  r: r as Card["r"],
  s: s as Card["s"],
  d,
  key: `${r}${s}-${d}-${suffix}`,
});

function players(n: number): Player[] {
  return Array.from({ length: n }, (_, index) => ({
    id: `p${index}`,
    name: `P${index}`,
    isHuman: false,
    personality: "mixed",
  }));
}

function biddingState(bids: GameState["bids"]): GameState {
  return {
    ...initialState({
      players: players(6),
      decks: 2,
      tricksPerHand: 11,
      maxRounds: 11,
    }),
    phase: "bidding",
    round: 1,
    dealerIdx: 0,
    hands: [
      [],
      [],
      [],
      [
        C("A", "s"),
        C("K", "s"),
        C("A", "h"),
        C("K", "h"),
        C("Q", "h"),
        C("7", "d"),
        C("6", "d"),
        C("5", "c"),
        C("4", "c"),
        C("3", "c"),
        C("2", "c"),
      ],
      [],
      [],
    ],
    trumpCard: C("4", "s", 0, "trump"),
    tricksTotal: 11,
    bids,
    bidTurn: 3,
    won: [0, 0, 0, 0, 0, 0],
    trickIdx: 0,
    currentTrick: [],
    playLog: [],
    leadIdx: 0,
    turnIdx: 0,
    trickWinner: null,
  };
}

describe("table-aware bidding context", () => {
  it("lowers the preferred bid when earlier players have overclaimed the table", () => {
    const lowTable = createObservation(biddingState([0, 0, 0, null, null, null]), 3);
    const highTable = createObservation(biddingState([3, 3, 3, null, null, null]), 3);

    const lowContext = tableAwareBidContext(lowTable, 3);
    const highContext = tableAwareBidContext(highTable, 3);

    expect(highContext.tablePressure).toBeGreaterThan(0);
    expect(highContext.adjustedExpectedBid).toBeLessThan(lowContext.adjustedExpectedBid);
    expect(highContext.preferredBid).toBeLessThan(lowContext.preferredBid);
  });

  it("penalizes high candidate bids more under high table pressure", () => {
    const highTable = createObservation(biddingState([3, 3, 3, null, null, null]), 3);

    const lowBidPenalty = tableAwareBidScoreAdjustment(highTable, 1, 3);
    const highBidPenalty = tableAwareBidScoreAdjustment(highTable, 4, 3);

    expect(highBidPenalty).toBeLessThan(lowBidPenalty);
  });
});
