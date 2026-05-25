"use client";

import { useEffect, useId, useState } from "react";
import { motion } from "motion/react";
import { ArrowUp, Minus, Plus } from "@untitledui/icons";
import { useMatch } from "@/store/match";
import { lastBidderRestriction, type GameState } from "@/lib/game";
import { stateTransition } from "@/lib/uiMotion";
import { CardMark } from "@/components/CardMark";
import { Button } from "@/components/base/buttons/button";
import { SUIT_NAME } from "@/lib/cards";
import { useBoundedNumberInput } from "@/components/useBoundedNumberInput";

interface BiddingDialProps {
  variant?: "overlay" | "panel";
  state?: GameState | null;
  onBid?: (value: number) => void;
  viewerIdx?: number;
  isSubmitting?: boolean;
}

export function BiddingDial({
  variant = "overlay",
  state: stateProp,
  onBid,
  viewerIdx = 0,
  isSubmitting = false,
}: BiddingDialProps) {
  const localState = useMatch((s) => s.state);
  const localPlaceBid = useMatch((s) => s.bid);
  const state = stateProp ?? localState;
  const titleId = useId();

  const isBidding = !!state && state.phase === "bidding";
  const viewerIsHuman = isBidding && state.players[viewerIdx]?.isHuman === true;
  const yourTurn =
    isBidding &&
    state.bidTurn === viewerIdx &&
    viewerIsHuman;
  const canPrepareBid = viewerIsHuman && !isSubmitting;
  const isPanel = variant === "panel";

  const placedBids = state ? state.bids.filter((b): b is number => b != null) : [];
  const placedCount = placedBids.length;
  const placedBidTotal = state ? placedBids.reduce((acc, bid) => acc + bid, 0) : 0;
  const isLastBidder = isBidding && state ? placedCount === state.players.length - 1 : false;
  const restricted =
    isLastBidder && state ? lastBidderRestriction(state.bids, state.tricksTotal) : null;
  const bidOptions = state ? Array.from({ length: state.tricksTotal + 1 }, (_, i) => i) : [];
  const firstLegalBid = bidOptions.find((bid) => restricted !== bid) ?? null;
  const bidKey = state ? `${state.round}:${state.trickIdx}:${viewerIdx}` : "";
  const viewerHasBid = state?.bids[viewerIdx] != null;
  const activeBidderName = state?.players[state.bidTurn]?.name ?? "another player";

  const [v, setV] = useState<number | null>(null);
  const [queuedBid, setQueuedBid] = useState<number | null>(null);
  const [submittedBidKey, setSubmittedBidKey] = useState<string | null>(null);
  const [initializedBidKey, setInitializedBidKey] = useState<string | null>(null);

  useEffect(() => {
    setV(null);
    setQueuedBid(null);
    setSubmittedBidKey(null);
    setInitializedBidKey(null);
  }, [bidKey, isBidding]);

  useEffect(() => {
    if (
      !state ||
      !isBidding ||
      !yourTurn ||
      queuedBid == null ||
      isSubmitting ||
      submittedBidKey === bidKey ||
      viewerHasBid
    ) {
      return;
    }

    if (queuedBid < 0 || queuedBid > state.tricksTotal) {
      setQueuedBid(null);
      return;
    }
    if (restricted === queuedBid) {
      setQueuedBid(null);
      return;
    }

    setSubmittedBidKey(bidKey);
    if (onBid) onBid(queuedBid);
    else localPlaceBid(viewerIdx, queuedBid);
  }, [
    bidKey,
    isBidding,
    isSubmitting,
    localPlaceBid,
    onBid,
    queuedBid,
    restricted,
    state,
    submittedBidKey,
    viewerHasBid,
    viewerIdx,
    yourTurn,
  ]);

  useEffect(() => {
    if (
      !state ||
      !isBidding ||
      !viewerIsHuman ||
      viewerHasBid ||
      isSubmitting ||
      initializedBidKey === bidKey ||
      firstLegalBid == null
    ) {
      return;
    }

    setV((current) => current ?? queuedBid ?? firstLegalBid);
    setInitializedBidKey(bidKey);
  }, [
    bidKey,
    firstLegalBid,
    initializedBidKey,
    isBidding,
    isSubmitting,
    queuedBid,
    state,
    viewerHasBid,
    viewerIsHuman,
  ]);

  const selectBid = (bid: number) => {
    if (!canPrepareBid) return;
    setV(bid);
  };
  const activeBid = v ?? firstLegalBid;
  const selectedBid = activeBid ?? 0;
  const bidInput = useBoundedNumberInput({
    value: selectedBid,
    min: 0,
    max: state?.tricksTotal ?? 0,
    onChange: selectBid,
  });

  if (!state || !isBidding || viewerHasBid || submittedBidKey === bidKey) return null;

  const displayedBid = activeBid ?? queuedBid;
  const currentBidForStep = displayedBid ?? firstLegalBid ?? 0;
  const submitDisabled = activeBid == null || isSubmitting || (yourTurn && restricted === activeBid);
  const selectedQueuedBid = !yourTurn && queuedBid != null && activeBid === queuedBid;
  const actionDisabled = submitDisabled;
  const submitTitle =
    yourTurn && restricted === activeBid
      ? "Total bids can't equal total cards"
      : selectedQueuedBid
        ? "Clear queued bid"
      : activeBid == null
        ? "Choose a bid first"
        : "";
  const submitLabel = yourTurn
    ? "Place bid"
    : selectedQueuedBid
      ? "Clear queue"
      : queuedBid == null
        ? "Queue bid"
        : "Update queue";
  const mobilePhaseLabel = yourTurn ? `Total bid so far: ${placedBidTotal}` : "Bidding Phase";
  const restrictionHint =
    restricted != null
      ? yourTurn
        ? `Last bidder: ${restricted} locked. Total cannot equal ${state.tricksTotal}.`
        : `Last bidder cannot choose ${restricted}. Total cannot equal ${state.tricksTotal}.`
      : null;
  const handleSubmitBid = () => {
    if (actionDisabled || activeBid == null) return;
    if (!yourTurn) {
      if (selectedQueuedBid) {
        setQueuedBid(null);
        setV(firstLegalBid);
        return;
      }
      setQueuedBid(activeBid);
      return;
    }
    setSubmittedBidKey(bidKey);
    if (onBid) onBid(activeBid);
    else localPlaceBid(viewerIdx, activeBid);
  };
  const stepBid = (delta: -1 | 1) => {
    const start = displayedBid ?? (delta > 0 ? -1 : state.tricksTotal + 1);
    let next = start + delta;
    while (next >= 0 && next <= state.tricksTotal && yourTurn && restricted === next) {
      next += delta;
    }
    if (next < 0 || next > state.tricksTotal) return;
    selectBid(next);
  };
  const hasStep = (delta: -1 | 1) => {
    let next = currentBidForStep + delta;
    while (next >= 0 && next <= state.tricksTotal) {
      if (!yourTurn || restricted !== next) return true;
      next += delta;
    }
    return false;
  };
  const canStepDown = canPrepareBid && hasStep(-1);
  const canStepUp = canPrepareBid && hasStep(1);

  return (
    <div
      className={"gb-bid-overlay" + (isPanel ? " gb-bid-panel" : "")}
      role="region"
      aria-label="Bidding controls"
      aria-live="polite"
      aria-labelledby={titleId}
    >
      <div className="gb-bid-mobile-phase-label mono" aria-hidden="true">
        {mobilePhaseLabel}
      </div>
      <motion.div
        className={[
          "gb-bid-card",
          yourTurn ? "is-active-turn" : viewerIsHuman ? "is-prebid" : "is-observing",
          queuedBid != null ? "has-queued-bid" : "",
        ].join(" ")}
        initial={{ opacity: 0, transform: "translateY(18px) scale(0.98)" }}
        animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
        transition={stateTransition}
      >
        <div className="gb-bid-head">
          <div className="gb-bid-titleblock">
            <h2 id={titleId} className="gb-bid-title">
              {yourTurn ? "Your bid" : "Pre-bid"}
            </h2>
          </div>
          {viewerIsHuman && (
            <div className="gb-bid-stepper" aria-label="Bid selector">
              <Button
                type="button"
                size="sm"
                color="secondary"
                className="gb-bid-step"
                iconLeading={Minus}
                aria-label="Decrease bid"
                isDisabled={!canStepDown}
                onClick={() => stepBid(-1)}
              />
              <input
                className="gb-bid-input mono"
                type="text"
                value={bidInput.value}
                disabled={!canPrepareBid}
                inputMode="numeric"
                pattern="[0-9]*"
                aria-label="Selected bid"
                aria-invalid={yourTurn && restricted === activeBid ? true : undefined}
                aria-describedby={restrictionHint ? `${titleId}-rule` : undefined}
                onFocus={bidInput.onFocus}
                onChange={bidInput.onChange}
                onBlur={bidInput.onBlur}
                onKeyDown={bidInput.onKeyDown}
              />
              <Button
                type="button"
                size="sm"
                color="secondary"
                className="gb-bid-step"
                iconLeading={Plus}
                aria-label="Increase bid"
                isDisabled={!canStepUp}
                onClick={() => stepBid(1)}
              />
            </div>
          )}
          {state.trumpCard && (
            <div className="gb-bid-trump-inline" aria-label={`Trump is ${SUIT_NAME[state.trumpCard.s]}`}>
              <span>Trump</span>
              <CardMark card={state.trumpCard} size="xs" />
            </div>
          )}
          <div className="gb-bid-context">
            <span className="gb-bid-meta-chip mono">
              Total bids so far: {placedBidTotal}
            </span>
          </div>
        </div>
        {restrictionHint && (
          <div id={`${titleId}-rule`} className="gb-bid-rule-note mono">
            {restrictionHint}
          </div>
        )}

        {viewerIsHuman ? (
          <>
            {!yourTurn && (
              <div className="gb-bid-waiting gb-bid-preselect mono">
                <span>{activeBidderName} choosing</span>
                <span>
                  {queuedBid == null ? "Pre-bid optional" : `Queued ${queuedBid}`}
                </span>
              </div>
            )}

            <div className="gb-bid-foot">
              <Button
                type="button"
                className="gb-bid-submit"
                size="lg"
                iconLeading={ArrowUp}
                isDisabled={actionDisabled || !canPrepareBid}
                isLoading={isSubmitting}
                showTextWhileLoading
                title={submitTitle}
                onClick={handleSubmitBid}
              >
                <span className="gb-bid-submit-label">{submitLabel}</span>
              </Button>
            </div>
          </>
        ) : (
          <div className="gb-bid-waiting mono">
            <span>{activeBidderName} is choosing a bid.</span>
            <span>Your bid is coming up.</span>
          </div>
        )}
      </motion.div>
    </div>
  );
}
