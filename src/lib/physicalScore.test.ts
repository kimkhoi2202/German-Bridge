import { describe, expect, it } from "vitest";
import {
  normalizeDisplayOrder,
  physicalCumulativeScores,
  physicalLastBidderRestriction,
  scorePhysicalHand,
  sortedPhysicalDisplayOrder,
  type PhysicalScoreHand,
} from "./physicalScore";

describe("physical score helpers", () => {
  it("scores exact bids with the squared German Bridge rule", () => {
    expect(scorePhysicalHand({
      bids: [0, 1, 2],
      won: [0, 1, 2],
      handSize: 3,
      playerCount: 3,
    })).toEqual([10, 11, 14]);
  });

  it("scores missed bids by squared miss distance", () => {
    expect(scorePhysicalHand({
      bids: [0, 1, 3],
      won: [2, 1, 1],
      handSize: 4,
      playerCount: 3,
    })).toEqual([-4, 11, -4]);
  });

  it("rejects hand records where won tricks do not total the hand size", () => {
    expect(() =>
      scorePhysicalHand({
        bids: [0, 1, 2],
        won: [0, 1, 1],
        handSize: 3,
        playerCount: 3,
      }),
    ).toThrow("Tricks won must total 3");
  });

  it("computes cumulative totals", () => {
    const hands: PhysicalScoreHand[] = [
      { handNumber: 1, handSize: 1, dealerIdx: 0, bids: [0, 1, 1], won: [0, 1, 0], scores: [10, 11, -1] },
      { handNumber: 2, handSize: 2, dealerIdx: 1, bids: [2, 0, 1], won: [2, 0, 0], scores: [14, 10, -1] },
    ];
    expect(physicalCumulativeScores(3, hands)).toEqual([24, 21, -2]);
  });

  it("detects the restricted last bidder value", () => {
    expect(physicalLastBidderRestriction([1, 1, null], 3)).toBe(1);
    expect(physicalLastBidderRestriction([1, null, null], 3)).toBeNull();
  });

  it("sorts display order only when explicitly requested", () => {
    const displayOrder = normalizeDisplayOrder([1, 0, 2], 3);
    expect(displayOrder).toEqual([1, 0, 2]);
    expect(sortedPhysicalDisplayOrder(displayOrder, [8, 12, 12])).toEqual([1, 2, 0]);
  });
});
