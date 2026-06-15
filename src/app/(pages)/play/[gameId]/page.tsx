"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { AuthGate } from "@/components/AuthGate";
import { botMoodForFrontend, getBotMoodOptions, type ActiveBotMood } from "@/lib/botOptions";
import { SUIT_NAME, type Card } from "@/lib/cards";
import type { BotActionTrace, BotDecisionTrace } from "@/lib/bot";
import { playCard as applyLocalPlayCard, type GameState } from "@/lib/game";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/base/buttons/button";
import { RatingBadge } from "@/components/RatingBadge";
import { formatHandLadder } from "@/lib/matchLabels";
import { TableView } from "../Table";
import { RoundSummary } from "../RoundSummary";
import { MatchEnd } from "../MatchEnd";
import { TrickBanner } from "../TrickBanner";
import { useGameViewportLock } from "../../../useGameViewportLock";
import { useSettings } from "@/store/settings";
import {
  canKeepPreMoveIntent,
  canQueuePreMoveIntent,
  canSendPlayCardIntent,
} from "./playCardIntent";
import type { AiDebugRecommendation, AiRecommendationPhase } from "../aiRecommendation";

const MOODS = getBotMoodOptions();

function optimisticHumanPlayState(state: GameState | null | undefined, card: Card): GameState | null {
  if (!state || state.phase !== "playing" || state.turnIdx !== 0 || state.trickWinner != null) {
    return null;
  }

  try {
    return applyLocalPlayCard(state, 0, card);
  } catch {
    return null;
  }
}

type RecommendationTelemetry = {
  elapsedMs?: number;
  maxDepthTried?: number;
  targetDepth?: number;
  completedFullDepth?: boolean;
  confidenceMargin?: number;
  stopReason?: string;
};

type HumanRecommendationResult =
  | {
      status: "ready";
      sequence: number;
      phase: "bidding";
      decision: {
        kind: "bid";
        bid: number;
        trace: BotDecisionTrace;
        telemetry: RecommendationTelemetry | null;
      };
    }
  | {
      status: "ready";
      sequence: number;
      phase: "playing";
      decision: {
        kind: "card";
        cardKey: string;
        equivalentCardKeys: string[];
        trace: BotDecisionTrace;
        telemetry: RecommendationTelemetry | null;
      };
    }
  | {
      status: "error" | "not_active" | "not_your_turn";
      reason: string;
      sequence?: number;
      phase?: AiRecommendationPhase;
    };

function useDesktopAiRecommendations() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;

    const query = window.matchMedia("(min-width: 981px) and (hover: hover) and (pointer: fine)");
    const update = () => setEnabled(query.matches);
    update();

    if (typeof query.addEventListener === "function") {
      query.addEventListener("change", update);
      return () => query.removeEventListener("change", update);
    }

    query.addListener(update);
    return () => query.removeListener(update);
  }, []);

  return enabled;
}

function activeHumanRecommendationPhase(
  state: GameState | null | undefined,
  pendingBid: boolean,
  pendingPlayCardKey: string | null,
): AiRecommendationPhase | null {
  if (!state || state.players[0]?.isHuman !== true) return null;
  if (state.phase === "bidding" && state.bidTurn === 0 && !pendingBid) return "bidding";
  if (
    state.phase === "playing" &&
    state.turnIdx === 0 &&
    state.trickWinner == null &&
    pendingPlayCardKey == null
  ) {
    return "playing";
  }
  return null;
}

function rankLabel(card: Card) {
  return card.r === "T" ? "10" : card.r;
}

function cardName(card: Card) {
  return `${rankLabel(card)} ${SUIT_NAME[card.s]}`;
}

function cardLabelFromKey(state: GameState, cardKey: string) {
  const card = state.hands[0]?.find((candidate) => candidate.key === cardKey);
  return card ? cardName(card) : cardKey;
}

function compactCardList(state: GameState, cardKeys: readonly string[]) {
  const labels = cardKeys.map((key) => cardLabelFromKey(state, key));
  if (labels.length <= 2) return labels.join(" / ");
  return `${labels.slice(0, 2).join(" / ")} +${labels.length - 2}`;
}

function finiteScore(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function scoreText(score: unknown) {
  const value = finiteScore(score);
  if (value == null) return "";
  return ` ${value >= 0 ? "+" : ""}${value.toFixed(1)}`;
}

function traceActionLabel(action: BotActionTrace) {
  return `${action.label}${scoreText(action.score)}`;
}

function topActionLabels(trace: BotDecisionTrace) {
  const actions = trace.topActions.length > 0 ? trace.topActions : trace.legalActions;
  return actions.slice(0, 3).map(traceActionLabel);
}

function marginFromTrace(trace: BotDecisionTrace) {
  const scores = trace.legalActions
    .map((action) => finiteScore(action.score))
    .filter((score): score is number => score != null)
    .sort((a, b) => b - a);
  if (scores.length < 2) return Number.POSITIVE_INFINITY;
  return scores[0] - scores[1];
}

function confidenceText(
  phase: AiRecommendationPhase,
  trace: BotDecisionTrace,
  telemetry: RecommendationTelemetry | null,
) {
  const margin = finiteScore(telemetry?.confidenceMargin) ?? marginFromTrace(trace);
  if (!Number.isFinite(margin)) return "Forced move";

  const highThreshold = phase === "bidding" ? 10 : 4.5;
  const level = margin >= highThreshold ? "High" : margin >= highThreshold / 3 ? "Medium" : "Low";
  const elapsed =
    typeof telemetry?.elapsedMs === "number" && Number.isFinite(telemetry.elapsedMs)
      ? ` · ${(telemetry.elapsedMs / 1000).toFixed(1)}s`
      : "";
  return `${level} confidence · margin ${margin >= 0 ? "+" : ""}${margin.toFixed(1)}${elapsed}`;
}

function summaryText(telemetry: RecommendationTelemetry | null) {
  const maxDepth = finiteScore(telemetry?.maxDepthTried);
  const targetDepth = finiteScore(telemetry?.targetDepth);
  const depth =
    maxDepth != null && targetDepth != null
      ? telemetry?.completedFullDepth
        ? `Full-depth ${maxDepth}/${targetDepth}`
        : `Depth ${maxDepth}/${targetDepth}`
      : "Full-depth search";
  const stopReason = telemetry?.stopReason ? `; ${telemetry.stopReason}` : "";
  return `${depth}${stopReason}.`;
}

function recommendationFromResult(
  result: HumanRecommendationResult,
  state: GameState,
  sequence: number,
): AiDebugRecommendation | null {
  if (result.sequence != null && result.sequence !== sequence) return null;
  if (result.status !== "ready") {
    if (result.status === "not_active" || result.status === "not_your_turn") return null;
    return {
      status: "error",
      phase: result.phase,
      message: result.reason || "Champion worker did not return a recommendation.",
    };
  }

  if (result.phase === "bidding") {
    return {
      status: "ready",
      phase: "bidding",
      bid: result.decision.bid,
      title: `Bid ${result.decision.bid}`,
      summary: summaryText(result.decision.telemetry),
      confidence: confidenceText("bidding", result.decision.trace, result.decision.telemetry),
      topActions: topActionLabels(result.decision.trace),
    };
  }

  const cardKeys = result.decision.equivalentCardKeys.length > 0
    ? result.decision.equivalentCardKeys
    : [result.decision.cardKey];
  const label = compactCardList(state, cardKeys);
  return {
    status: "ready",
    phase: "playing",
    cardKeys,
    title: cardKeys.length > 1 ? `Equivalent plays: ${label}` : `Play ${label}`,
    summary: summaryText(result.decision.telemetry),
    confidence: confidenceText("playing", result.decision.trace, result.decision.telemetry),
    topActions: topActionLabels(result.decision.trace),
  };
}

export default function LiveGamePage() {
  return (
    <AuthGate>
      <LiveGameContent />
    </AuthGate>
  );
}

function LiveGameContent() {
  const params = useParams<{ gameId: string }>();
  const gameId = params.gameId as Id<"games">;
  const router = useRouter();
  const joinStatus = useQuery(api.rooms.joinStatus, { gameId });
  const shouldWatchRoom = joinStatus?.participantSeatIdx != null;
  const data = useQuery(api.games.watch, shouldWatchRoom ? { gameId } : "skip");
  const ratings = useQuery(api.ratings.forGame, shouldWatchRoom ? { gameId } : "skip");
  const joinByGameId = useMutation(api.rooms.joinByGameId);
  const startRoom = useMutation(api.rooms.start);
  const claimSeat = useMutation(api.rooms.claimSeat);
  const randomizeSeats = useMutation(api.rooms.randomizeSeats);
  const endRoom = useMutation(api.rooms.end);
  const recommendHumanTurn = useAction(api.games.recommendHumanTurn);
  const playTimedOutHumanTurn = useAction(api.games.playTimedOutHumanTurn);
  const placeBid = useMutation(api.games.placeBid);
  const playCard = useMutation(api.games.playCard);
  const advanceRound = useMutation(api.games.advanceRound);
  const nudgeAutoTurn = useMutation(api.games.nudgeAutoTurn);
  const cardBack = useSettings((s) => s.cardBack);
  const layout = useSettings((s) => s.layout);
  const [botMood, setBotMood] = useState<ActiveBotMood>("champion");
  const [error, setError] = useState<string | null>(null);
  const [pendingBid, setPendingBid] = useState(false);
  const [pendingAdvance, setPendingAdvance] = useState(false);
  const [pendingRandomizeSeats, setPendingRandomizeSeats] = useState(false);
  const [pendingPlayCardKey, setPendingPlayCardKey] = useState<string | null>(null);
  const [timeoutAutoPlaySequence, setTimeoutAutoPlaySequence] = useState<number | null>(null);
  const [optimisticState, setOptimisticState] = useState<GameState | null>(null);
  const [preMoveCardKey, setPreMoveCardKey] = useState<string | null>(null);
  const [aiRecommendation, setAiRecommendation] = useState<AiDebugRecommendation | null>(null);
  const pendingBidSequenceRef = useRef<number | null>(null);
  const pendingAdvanceSequenceRef = useRef<number | null>(null);
  const pendingPlayRef = useRef(false);
  const pendingPlaySequenceRef = useRef<number | null>(null);
  const autoTurnNudgeRef = useRef<string | null>(null);
  const autoJoinRequestedRef = useRef(false);
  const desktopAiRecommendations = useDesktopAiRecommendations();
  useGameViewportLock();

  useEffect(() => {
    if (!joinStatus || joinStatus.participantSeatIdx != null) return;
    const canJoinSetup = joinStatus.status === "setup" && joinStatus.openSeatIdx != null;
    const canReclaimActiveSeat =
      joinStatus.status === "active" && joinStatus.reclaimSeatIdx != null;
    if (!canJoinSetup && !canReclaimActiveSeat) return;
    if (autoJoinRequestedRef.current) return;
    autoJoinRequestedRef.current = true;
    setError(null);
    void joinByGameId({ gameId }).catch((err) => {
      autoJoinRequestedRef.current = false;
      setError(err instanceof Error ? err.message : "Could not join room");
    });
  }, [gameId, joinByGameId, joinStatus]);

  useEffect(() => {
    if (data?.game.status === "setup" && data.game.defaultBotMood) {
      setBotMood(botMoodForFrontend(data.game.defaultBotMood));
    }
  }, [data?.game.defaultBotMood, data?.game.status]);

  useEffect(() => {
    if (!data || data.game.status !== "active" || !data.state) return;
    const state = data.state;
    const activePlayer =
      state.phase === "bidding"
        ? state.players[state.bidTurn]
        : state.phase === "playing" && state.trickWinner == null
          ? state.players[state.turnIdx]
          : null;
    const shouldNudge =
      state.phase === "dealing" ||
      state.phase === "trump" ||
      state.phase === "trick-end" ||
      (activePlayer?.isHuman === false && (state.phase === "bidding" || state.phase === "playing"));

    if (!shouldNudge) return;

    const nudgeKey = [
      data.game.sequence,
      state.phase,
      state.round,
      state.trickIdx,
      state.bidTurn,
      state.turnIdx,
      state.trickWinner ?? "none",
    ].join(":");
    if (autoTurnNudgeRef.current === nudgeKey) return;
    autoTurnNudgeRef.current = nudgeKey;

    const delay = state.phase === "bidding" || state.phase === "playing" ? 9000 : 6000;
    const timer = window.setTimeout(() => {
      void nudgeAutoTurn({ gameId }).catch(() => {});
    }, delay);
    return () => window.clearTimeout(timer);
  }, [
    data,
    gameId,
    nudgeAutoTurn,
  ]);

  useEffect(() => {
    if (!pendingBid) return;
    const sequenceAtClick = pendingBidSequenceRef.current;
    if (sequenceAtClick == null || data?.game.sequence !== sequenceAtClick) {
      pendingBidSequenceRef.current = null;
      setPendingBid(false);
    }
  }, [data?.game.sequence, pendingBid]);

  useEffect(() => {
    if (!pendingAdvance) return;
    const sequenceAtClick = pendingAdvanceSequenceRef.current;
    if (
      sequenceAtClick == null ||
      data?.game.sequence !== sequenceAtClick ||
      data?.state?.phase !== "round-end"
    ) {
      pendingAdvanceSequenceRef.current = null;
      setPendingAdvance(false);
    }
  }, [data?.game.sequence, data?.state?.phase, pendingAdvance]);

  useEffect(() => {
    if (!pendingPlayRef.current) return;
    const sequenceAtClick = pendingPlaySequenceRef.current;
    if (sequenceAtClick == null || data?.game.sequence !== sequenceAtClick) {
      pendingPlayRef.current = false;
      pendingPlaySequenceRef.current = null;
      setPendingPlayCardKey(null);
      setOptimisticState(null);
    }
  }, [data?.game.sequence]);

  useEffect(() => {
    if (timeoutAutoPlaySequence == null) return;
    if (data?.game.sequence !== timeoutAutoPlaySequence) {
      setTimeoutAutoPlaySequence(null);
    }
  }, [data?.game.sequence, timeoutAutoPlaySequence]);

  const seats = useMemo(() => {
    if (!data) return [];
    const bySeat = new Map(data.participants.map((participant) => [participant.seatIdx, participant]));
    return Array.from({ length: data.game.playerCount }, (_, seatIdx) => bySeat.get(seatIdx) ?? null);
  }, [data]);
  const viewerParticipant = useMemo(() => {
    if (!data) return null;
    return data.participants.find((participant) => participant.seatIdx === data.viewerSeatIdx) ?? null;
  }, [data]);

  // ratings query returns ratings keyed by CANONICAL seat index. TableView consumes
  // a redacted state where the viewer sits at LOCAL index 0, so remap by viewerSeatIdx.
  const tableRatingsBySeat = useMemo(() => {
    if (!ratings?.ratingsBySeat || data?.viewerSeatIdx == null) return null;
    const playerCount = data.game.playerCount;
    const viewerSeatIdx = data.viewerSeatIdx;
    const out: Record<string, { rating: number; provisional: boolean; rankedGamesPlayed: number }> = {};
    for (const [canonicalKey, snapshot] of Object.entries(ratings.ratingsBySeat)) {
      const canonical = Number(canonicalKey);
      const local = (canonical - viewerSeatIdx + playerCount) % playerCount;
      out[String(local)] = snapshot;
    }
    return out;
  }, [ratings, data?.viewerSeatIdx, data?.game.playerCount]);
  const recommendationPhase = activeHumanRecommendationPhase(
    data?.state,
    pendingBid,
    pendingPlayCardKey,
  );
  const recommendationSequence = data?.game.sequence ?? null;
  const recommendationState = data?.state ?? null;
  const recommendationRequestKey =
    recommendationPhase != null && recommendationSequence != null
      ? `${gameId}:${recommendationSequence}:${recommendationPhase}`
      : null;

  useEffect(() => {
    const stateAtRequest = recommendationState;
    if (
      !desktopAiRecommendations ||
      !stateAtRequest ||
      recommendationPhase == null ||
      recommendationSequence == null ||
      recommendationRequestKey == null
    ) {
      setAiRecommendation(null);
      return;
    }

    let cancelled = false;
    setAiRecommendation({ status: "thinking", phase: recommendationPhase });

    void recommendHumanTurn({ gameId })
      .then((result) => {
        if (cancelled) return;
        const next = recommendationFromResult(
          result as HumanRecommendationResult,
          stateAtRequest,
          recommendationSequence,
        );
        setAiRecommendation(next);
      })
      .catch((err) => {
        if (cancelled) return;
        setAiRecommendation({
          status: "error",
          phase: recommendationPhase,
          message: err instanceof Error ? err.message : "Champion worker did not return a recommendation.",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    desktopAiRecommendations,
    gameId,
    recommendHumanTurn,
    recommendationPhase,
    recommendationRequestKey,
    recommendationSequence,
    recommendationState,
  ]);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleBid(bid: number) {
    if (
      pendingBid ||
      data?.state?.phase !== "bidding" ||
      data.state.bidTurn !== 0 ||
      data.state.players[0]?.isHuman !== true
    ) {
      return;
    }
    pendingBidSequenceRef.current = data.game.sequence;
    setPendingBid(true);
    setError(null);

    try {
      await placeBid({ gameId, bid });
    } catch (err) {
      pendingBidSequenceRef.current = null;
      setPendingBid(false);
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  const handlePlayCard = useCallback(async (card: Card) => {
    if (
      !canSendPlayCardIntent({
        state: data?.state,
        legalCardKeys: data?.legalCardKeys,
        card,
        isPlayInFlight: pendingPlayRef.current,
      })
    ) {
      return;
    }

    pendingPlayRef.current = true;
    pendingPlaySequenceRef.current = data?.game.sequence ?? null;
    setPendingPlayCardKey(card.key);
    setOptimisticState(optimisticHumanPlayState(data?.state, card));
    setError(null);

    try {
      setPreMoveCardKey(null);
      await playCard({ gameId, cardKey: card.key });
    } catch (err) {
      pendingPlayRef.current = false;
      pendingPlaySequenceRef.current = null;
      setPendingPlayCardKey(null);
      setOptimisticState(null);
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }, [data?.game.sequence, data?.legalCardKeys, data?.state, gameId, playCard]);

  const handleHumanPlayTimeout = useCallback(async () => {
    const sequence = data?.game.sequence;
    const state = data?.state;
    if (
      sequence == null ||
      !state ||
      state.phase !== "playing" ||
      state.trickWinner != null ||
      state.players[state.turnIdx]?.isHuman !== true
    ) {
      return;
    }

    setTimeoutAutoPlaySequence(sequence);
    setError(null);
    try {
      const result = await playTimedOutHumanTurn({ gameId, expectedSequence: sequence });
      if (result.status !== "applied") {
        setTimeoutAutoPlaySequence((current) => (current === sequence ? null : current));
      }
    } catch (err) {
      setTimeoutAutoPlaySequence((current) => (current === sequence ? null : current));
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }, [data?.game.sequence, data?.state, gameId, playTimedOutHumanTurn]);

  function handlePreMoveCard(card: Card | null) {
    if (!card) {
      setPreMoveCardKey(null);
      return;
    }
    if (
      !canQueuePreMoveIntent({
        state: data?.state,
        card,
        isPlayInFlight: pendingPlayRef.current,
      })
    ) {
      return;
    }
    setError(null);
    setPreMoveCardKey((current) => (current === card.key ? null : card.key));
  }

  useEffect(() => {
    if (!preMoveCardKey) return;
    const card = data?.state?.hands[0]?.find((handCard) => handCard.key === preMoveCardKey);
    if (
      !card ||
      !canSendPlayCardIntent({
        state: data?.state,
        legalCardKeys: data?.legalCardKeys,
        card,
        isPlayInFlight: pendingPlayRef.current,
      })
    ) {
      return;
    }

    void handlePlayCard(card);
  }, [data?.game.sequence, data?.legalCardKeys, data?.state, handlePlayCard, preMoveCardKey]);

  useEffect(() => {
    if (!preMoveCardKey) return;
    if (canKeepPreMoveIntent({ state: data?.state, cardKey: preMoveCardKey })) return;
    setPreMoveCardKey(null);
  }, [data?.game.sequence, data?.state, preMoveCardKey]);

  async function handleAdvanceRound() {
    if (pendingAdvance || data?.state?.phase !== "round-end") return;
    if (!data.viewerIsHost) return;
    pendingAdvanceSequenceRef.current = data.game.sequence;
    setPendingAdvance(true);
    setError(null);

    try {
      await advanceRound({ gameId });
    } catch (err) {
      pendingAdvanceSequenceRef.current = null;
      setPendingAdvance(false);
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleRandomizeSeats() {
    if (pendingRandomizeSeats) return;
    setPendingRandomizeSeats(true);
    setError(null);
    try {
      await randomizeSeats({ gameId });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setPendingRandomizeSeats(false);
    }
  }

  if (!joinStatus) {
    return (
      <div className="gb-play-screen gb-route-fallback">
        <div className="eyebrow">Loading room</div>
      </div>
    );
  }

  if (joinStatus.participantSeatIdx == null) {
    const message =
      error ??
      (joinStatus.status !== "setup"
        ? joinStatus.status === "active" && joinStatus.reclaimSeatIdx != null
          ? "Reclaiming your seat"
          : joinStatus.status === "active"
          ? "Room has already started"
          : "Room is no longer joinable"
        : joinStatus.openSeatIdx == null
          ? "Room is full"
          : "Taking your seat");
    return (
      <div className="gb-play-screen gb-route-fallback">
        <div className="eyebrow">{message}</div>
        {(joinStatus.status !== "setup" || joinStatus.openSeatIdx == null || error) && (
          <Button size="md" onClick={() => router.push("/")}>
            Back to lobby
          </Button>
        )}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="gb-play-screen gb-route-fallback">
        <div className="eyebrow">Loading room</div>
      </div>
    );
  }

  if (data.game.status === "setup" || !data.state) {
    return (
      <div className="gb-lobby gb-lobby-screen">
        <div className="gb-lobby-card fade-in">
          <div className="gb-lobby-header">
            <div className="gb-wordmark-rule" aria-hidden="true" />
            <h1 className="gb-lobby-h1" aria-label="German Bridge">
              <span>Room</span>
              <span>{data.inviteCode}</span>
            </h1>
          </div>

          <div className="gb-resume-banner">
            <div>
              <div className="eyebrow gb-live-kicker">Invite code</div>
              <div className="gb-live-meta mono">{data.inviteCode}</div>
            </div>
            <Button
              color="tertiary"
              size="sm"
              type="button"
              onClick={() => navigator.clipboard?.writeText(data.inviteCode)}
            >
              Copy
            </Button>
          </div>

          <div className="gb-lobby-grid">
            <div className="gb-lobby-block gb-lobby-seating">
              <div className="gb-seat-heading">
                <div className="eyebrow">Seats</div>
                {data.viewerIsHost && (
                  <Button
                    color="tertiary"
                    size="sm"
                    type="button"
                    onClick={handleRandomizeSeats}
                    isLoading={pendingRandomizeSeats}
                    showTextWhileLoading
                  >
                    Randomize
                  </Button>
                )}
              </div>
              <div className="gb-seat-row">
                {seats.map((seat, seatIdx) => (
                  <button
                    type="button"
                    key={seatIdx}
                    className={"gb-seat-tile" + (seat?.userId === viewerParticipant?.userId ? " you" : "")}
                    onClick={() => run(() => claimSeat({ gameId, seatIdx }))}
                    disabled={!!seat && seat.userId !== viewerParticipant?.userId}
                  >
                    <Avatar name={seat?.name ?? `Seat ${seatIdx + 1}`} seed={seatIdx} size={36} />
                    <div className="gb-seat-copy">
                      <div className="gb-seat-name">
                        <span>{seat?.name ?? `Seat ${seatIdx + 1}`}</span>
                        {seat && ratings?.ratingsBySeat?.[String(seatIdx)] && (
                          <RatingBadge
                            rating={ratings.ratingsBySeat[String(seatIdx)]!.rating}
                            provisional={ratings.ratingsBySeat[String(seatIdx)]!.provisional}
                            rankedGamesPlayed={ratings.ratingsBySeat[String(seatIdx)]!.rankedGamesPlayed}
                          />
                        )}
                      </div>
                      <div className="gb-seat-meta">{seat ? "Human" : "Open"}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="gb-lobby-block gb-lobby-setup">
              <div className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <span>Start game</span>
                {(() => {
                  const humans = seats.filter((s) => s && s.userId).length;
                  const ranked = humans >= 2 && data.game.playerCount >= 4;
                  return ranked ? (
                    <span
                      className="gb-ranked-pill"
                      title="Ranked: rating updates for human players when the game finishes"
                    >
                      Ranked
                    </span>
                  ) : (
                    <span
                      className="gb-ranked-pill"
                      style={{ background: "transparent", color: "var(--text-subtle)" }}
                      title="Casual: at least 4 seats AND 2 humans are needed for a ranked game"
                    >
                      Casual
                    </span>
                  );
                })()}
              </div>
              <div className="gb-live-meta">
                {data.game.playerCount} players · {data.game.decks} deck
                {data.game.decks > 1 ? "s" : ""} ·{" "}
                {formatHandLadder(
                  data.game.tricksPerHand,
                  data.game.maxRounds,
                  data.game.startingTricksPerHand ?? 1,
                )}
              </div>
              <div className="gb-field">
                <div className="gb-field-label">Bot style for empty seats</div>
                <div className="gb-segmented gb-bot-style-segmented" role="radiogroup">
                  {MOODS.map((mood) => (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={botMood === mood.id}
                      className={botMood === mood.id ? "on" : ""}
                      key={mood.id}
                      onClick={() => setBotMood(mood.id)}
                      title={mood.label}
                    >
                      <span>{mood.label}</span>
                    </button>
                  ))}
                </div>
              </div>
              {error && <div className="gb-auth-error">{error}</div>}
              <div className="gb-lobby-actions">
                <Button
                  className="gb-deal-button"
                  size="md"
                  onClick={() => run(() => startRoom({ gameId, botMood: botMoodForFrontend(botMood) }))}
                >
                  Start game
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (data.game.status === "abandoned") {
    return (
      <div className="gb-play-screen gb-route-fallback">
        <div className="eyebrow">Room abandoned</div>
        <Button size="md" onClick={() => router.push("/")}>
          Back to lobby
        </Button>
      </div>
    );
  }

  const visibleState = optimisticState ?? data.state;
  const timeoutAutoPlayPending = timeoutAutoPlaySequence === data.game.sequence;

  return (
    <div className="gb-play-screen relative" data-cardback={cardBack} data-layout={layout}>
      <TableView
        state={visibleState}
        onBid={handleBid}
        onPlay={handlePlayCard}
        onPreMove={handlePreMoveCard}
        cardPlayDisabled={pendingPlayCardKey != null || timeoutAutoPlayPending}
        bidSubmitting={pendingBid}
        preMoveCardKey={preMoveCardKey}
        ratingsBySeat={tableRatingsBySeat}
        aiRecommendation={aiRecommendation}
        turnStartedAtMs={data.game.updatedAt}
        turnTimerKey={String(data.game.sequence)}
        turnTimeoutDisabled={pendingPlayCardKey != null}
        turnTimeoutPending={timeoutAutoPlayPending}
        onHumanPlayTimeout={handleHumanPlayTimeout}
        onAbandon={() => run(async () => {
          await endRoom({ gameId });
          router.push("/");
        })}
      />
      <TrickBanner state={visibleState} />
      {visibleState.phase === "round-end" && (
        <RoundSummary
          state={visibleState}
          canAdvance={data.viewerIsHost}
          isAdvancing={pendingAdvance}
          onAdvance={handleAdvanceRound}
        />
      )}
      {visibleState.phase === "match-end" && (
        <MatchEnd
          state={visibleState}
          onFinish={(destination) => router.push(destination === "history" ? "/history" : "/")}
        />
      )}
      {error && <div className="gb-live-error">{error}</div>}
    </div>
  );
}
