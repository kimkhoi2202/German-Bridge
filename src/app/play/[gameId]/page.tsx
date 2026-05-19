"use client";

import { useMutation, useQuery } from "convex/react";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { AuthGate } from "@/components/AuthGate";
import type { Personality } from "@/lib/bot";
import type { Card } from "@/lib/cards";
import { playCard as applyLocalPlayCard, type GameState } from "@/lib/game";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/base/buttons/button";
import { RatingBadge } from "@/components/RatingBadge";
import { formatHandLadder } from "@/lib/matchLabels";
import { TableView } from "../Table";
import { RoundSummary } from "../RoundSummary";
import { MatchEnd } from "../MatchEnd";
import { TrickBanner } from "../TrickBanner";
import { useGameViewportLock } from "../../useGameViewportLock";
import { useSettings } from "@/store/settings";
import {
  canKeepPreMoveIntent,
  canQueuePreMoveIntent,
  canSendPlayCardIntent,
} from "./playCardIntent";

const MOODS: { id: Personality; label: string }[] = [
  { id: "cautious", label: "Cautious" },
  { id: "mixed", label: "Mixed" },
  { id: "aggressive", label: "Aggressive" },
  { id: "champion", label: "Champion" },
  { id: "gpt", label: "GPT" },
  { id: "gemini", label: "Gemini" },
];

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
  const placeBid = useMutation(api.games.placeBid);
  const playCard = useMutation(api.games.playCard);
  const advanceRound = useMutation(api.games.advanceRound);
  const touchPresence = useMutation(api.games.touchPresence);
  const nudgeAutoTurn = useMutation(api.games.nudgeAutoTurn);
  const cardBack = useSettings((s) => s.cardBack);
  const layout = useSettings((s) => s.layout);
  const [botMood, setBotMood] = useState<Personality>("mixed");
  const [error, setError] = useState<string | null>(null);
  const [pendingBid, setPendingBid] = useState(false);
  const [pendingAdvance, setPendingAdvance] = useState(false);
  const [pendingRandomizeSeats, setPendingRandomizeSeats] = useState(false);
  const [pendingPlayCardKey, setPendingPlayCardKey] = useState<string | null>(null);
  const [optimisticState, setOptimisticState] = useState<GameState | null>(null);
  const [preMoveCardKey, setPreMoveCardKey] = useState<string | null>(null);
  const pendingBidSequenceRef = useRef<number | null>(null);
  const pendingAdvanceSequenceRef = useRef<number | null>(null);
  const pendingPlayRef = useRef(false);
  const pendingPlaySequenceRef = useRef<number | null>(null);
  const autoTurnNudgeRef = useRef<string | null>(null);
  const autoJoinRequestedRef = useRef(false);
  useGameViewportLock();

  useEffect(() => {
    if (!shouldWatchRoom) return;
    void touchPresence({ gameId, status: "online" }).catch(() => {});
    const interval = window.setInterval(() => {
      void touchPresence({ gameId, status: "online" }).catch(() => {});
    }, 20_000);
    return () => {
      window.clearInterval(interval);
      void touchPresence({ gameId, status: "offline" }).catch(() => {});
    };
  }, [gameId, shouldWatchRoom, touchPresence]);

  useEffect(() => {
    if (!joinStatus || joinStatus.participantSeatIdx != null) return;
    if (joinStatus.status !== "setup" || joinStatus.openSeatIdx == null) return;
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
      setBotMood(data.game.defaultBotMood);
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

    const delay = state.phase === "bidding" || state.phase === "playing" ? 1600 : 2200;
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

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    }
  }

  async function handleBid(bid: number) {
    if (pendingBid || data?.state?.phase !== "bidding") return;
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
        ? joinStatus.status === "active"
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
                      <div className="gb-seat-name">{seat?.name ?? `Seat ${seatIdx + 1}`}</div>
                      <div className="gb-seat-meta" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span>{seat ? "Human" : "Open"}</span>
                        {seat && ratings?.ratingsBySeat?.[String(seatIdx)] && (
                          <RatingBadge
                            rating={ratings.ratingsBySeat[String(seatIdx)]!.rating}
                            provisional={ratings.ratingsBySeat[String(seatIdx)]!.provisional}
                            rankedGamesPlayed={ratings.ratingsBySeat[String(seatIdx)]!.rankedGamesPlayed}
                          />
                        )}
                      </div>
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
                <div className="gb-segmented" role="radiogroup">
                  {MOODS.map((mood) => (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={botMood === mood.id}
                      className={botMood === mood.id ? "on" : ""}
                      key={mood.id}
                      onClick={() => setBotMood(mood.id)}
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
                  onClick={() => run(() => startRoom({ gameId, botMood }))}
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

  return (
    <div className="gb-play-screen relative" data-cardback={cardBack} data-layout={layout}>
      <TableView
        state={visibleState}
        onBid={handleBid}
        onPlay={handlePlayCard}
        onPreMove={handlePreMoveCard}
        cardPlayDisabled={pendingPlayCardKey != null}
        bidSubmitting={pendingBid}
        preMoveCardKey={preMoveCardKey}
        ratingsBySeat={tableRatingsBySeat}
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
