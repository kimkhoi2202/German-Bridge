import type { BotObservation } from "../botObservation";

export interface TableAwareBidContext {
  rawExpectedBid: number;
  adjustedExpectedBid: number;
  preferredBid: number;
  placedBidCount: number;
  placedBidTotal: number;
  expectedPlacedBidTotal: number;
  remainingBidSlots: number;
  remainingTrickShare: number;
  tablePressure: number;
  pressurePerRemainingSeat: number;
  pressureSeverity: number;
}

export function tableAwareBidContext(
  observation: BotObservation,
  rawExpectedBid: number,
): TableAwareBidContext {
  const placedBids = observation.bids.flatMap((bid, playerIdx) =>
    playerIdx !== observation.playerIdx && bid != null ? [bid] : [],
  );
  const placedBidCount = placedBids.length;
  const placedBidTotal = placedBids.reduce((sum, bid) => sum + bid, 0);
  const fairBidShare = observation.tricksTotal / Math.max(1, observation.playerCount);
  const expectedPlacedBidTotal = placedBidCount * fairBidShare;
  const remainingBidSlots = Math.max(1, observation.playerCount - placedBidCount);
  const remainingTrickShare = (observation.tricksTotal - placedBidTotal) / remainingBidSlots;
  const tablePressure = placedBidTotal - expectedPlacedBidTotal;
  const pressurePerRemainingSeat = tablePressure / remainingBidSlots;
  const normalizedPressure = fairBidShare > 0 ? tablePressure / fairBidShare : 0;
  const pressureSeverity = Math.max(0, normalizedPressure);

  let adjustedExpectedBid = rawExpectedBid - pressurePerRemainingSeat * 0.75;
  if (tablePressure > 0) {
    adjustedExpectedBid = Math.min(
      adjustedExpectedBid,
      rawExpectedBid * 0.7 + Math.max(0, remainingTrickShare) * 0.3 + 0.25,
    );
  } else if (tablePressure < 0) {
    adjustedExpectedBid = Math.max(
      adjustedExpectedBid,
      rawExpectedBid * 0.75 + Math.max(0, remainingTrickShare) * 0.25 - 0.25,
    );
  }

  adjustedExpectedBid = clamp(adjustedExpectedBid, 0, observation.tricksTotal);

  return {
    rawExpectedBid,
    adjustedExpectedBid,
    preferredBid: Math.max(0, Math.min(observation.tricksTotal, Math.round(adjustedExpectedBid))),
    placedBidCount,
    placedBidTotal,
    expectedPlacedBidTotal,
    remainingBidSlots,
    remainingTrickShare,
    tablePressure,
    pressurePerRemainingSeat,
    pressureSeverity,
  };
}

export function tableAwareBidScoreAdjustment(
  observation: BotObservation,
  bid: number,
  rawExpectedBid: number,
): number {
  const context = tableAwareBidContext(observation, rawExpectedBid);
  if (context.placedBidCount === 0) return 0;

  const overTarget = Math.max(0, bid - context.adjustedExpectedBid);
  const underTarget = Math.max(0, context.adjustedExpectedBid - bid);
  const overPenalty = overTarget * overTarget * (2.5 + context.pressureSeverity * 1.2);
  const underPenalty = underTarget * underTarget * 0.7;
  return -(overPenalty + underPenalty);
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}
