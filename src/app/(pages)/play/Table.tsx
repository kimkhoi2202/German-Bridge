"use client";

import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { motion, AnimatePresence, useReducedMotion } from "motion/react";
import { useMatch } from "@/store/match";
import { useSettings } from "@/store/settings";
import { PlayingCard } from "@/components/PlayingCard";
import { CardMark } from "@/components/CardMark";
import { Icon } from "@/components/Icon";
import { RatingBadge } from "@/components/RatingBadge";
import { useRouter } from "next/navigation";
import { SUIT_CHAR, SUIT_NAME, isRed, rankVal, sortHand, legalCards } from "@/lib/cards";
import type { Card, Suit } from "@/lib/cards";
import { cumulativeScores, type GameState, type PlayLogEntry } from "@/lib/game";
import { resolveTrick } from "@/lib/trick";
import { formatCurrentHand } from "@/lib/matchLabels";
import { easeOutQuart, exitTransition, stateTransition } from "@/lib/uiMotion";
import { HUMAN_PLAY_TIMEOUT_MS } from "@/lib/turnTimeout";
import { BiddingDial } from "./BiddingDial";
import { humanSeatPos, seatDensity, seatPos } from "./tableLayout";
import type { AiDebugRecommendation } from "./aiRecommendation";

type RectSnapshot = {
  left: number;
  top: number;
  width: number;
  height: number;
};

type CardFlight = {
  id: string;
  playKey: string;
  card: Card;
  rect: RectSnapshot;
  fromX: number;
  fromY: number;
  trailX: number;
  trailY: number;
  startRotate: number;
  duration: number;
  landingImpact: boolean;
};

type TrickCollectCard = {
  id: string;
  playKey: string;
  card: Card;
  rect: RectSnapshot;
  liftX: number;
  liftY: number;
  toX: number;
  toY: number;
  startRotate: number;
  liftRotate: number;
  endRotate: number;
  delay: number;
};

type TrickCollectFlight = {
  id: string;
  trickKey: string;
  cards: TrickCollectCard[];
  duration: number;
};

const RAD_TO_DEG = 180 / Math.PI;
const LANDING_IMPACT_MIN_RANK = rankVal("K");
export const LANDING_IMPACT_TOTAL_MS = 760;
export const TRICK_COLLECT_SETTLE_DELAY_MS = 500;
export const CARD_PLAY_SETTLE_PAUSE_MS = 140;
const CARD_PLAY_MIN_FLIGHT_SECONDS = 0.62;
const CARD_PLAY_MAX_FLIGHT_SECONDS = 0.86;
const TURN_TIMER_TICK_MS = 100;

type CurrentTrickPlay = {
  playerIdx: number;
  card: Card;
  order: number;
  playKey: string;
};

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function snapshotRect(rect: DOMRectReadOnly | RectSnapshot): RectSnapshot {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function centerOf(rect: RectSnapshot) {
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
}

function targetCardRect(node: HTMLElement) {
  const cardNode = node.querySelector<HTMLElement>(".card");
  return snapshotRect((cardNode ?? node).getBoundingClientRect());
}

function fallbackOriginRect(playerIdx: number, playerCount: number, target: RectSnapshot): RectSnapshot {
  const width = Math.max(42, Math.min(78, target.width * 0.72));
  const height = width * 1.4;
  let x = window.innerWidth / 2;
  let y = window.innerHeight - Math.max(92, height * 0.7);

  if (playerIdx > 0) {
    const pos = seatPos(playerIdx, playerCount);
    x = (window.innerWidth * pos.x) / 100;
    y = (window.innerHeight * pos.y) / 100;
  }

  return {
    left: x - width / 2,
    top: y - height / 2,
    width,
    height,
  };
}

function playKey(play: { playerIdx: number; card: Card }, round: number, trickIdx: number, order: number) {
  return `${round}:${trickIdx}:${order}:${play.playerIdx}:${play.card.key}`;
}

function normalizeRotation(degrees: number) {
  return ((((degrees + 180) % 360) + 360) % 360) - 180;
}

function cardStartRotation(fromX: number, fromY: number, order: number) {
  if (Math.abs(fromX) < 0.1 && Math.abs(fromY) < 0.1) return 0;
  const tableFacing = -Math.atan2(fromX, fromY) * RAD_TO_DEG;
  const wristAngle = clamp(fromX * 0.003 + (order - 1.5) * 0.35, -3.5, 3.5);
  return normalizeRotation(tableFacing + wristAngle);
}

function trickCollectKey(state: GameState, playKeys: readonly string[]) {
  return `${state.round}:${state.trickIdx}:${state.trickWinner ?? "none"}:${playKeys.join("|")}`;
}

function usePrimaryTapPreMove() {
  const [isPrimaryTapPreMove, setIsPrimaryTapPreMove] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;

    const mediaQuery = window.matchMedia("(hover: none), (pointer: coarse)");
    const update = () => setIsPrimaryTapPreMove(mediaQuery.matches);
    update();

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", update);
      return () => mediaQuery.removeEventListener("change", update);
    }

    mediaQuery.addListener(update);
    return () => mediaQuery.removeListener(update);
  }, []);

  return isPrimaryTapPreMove;
}

function useHumanPlayTurnTimer({
  active,
  disabled,
  startedAtMs,
  timeoutMs,
  turnKey,
  onTimeout,
}: {
  active: boolean;
  disabled: boolean;
  startedAtMs: number | null;
  timeoutMs: number;
  turnKey: string | null;
  onTimeout?: () => void | Promise<void>;
}) {
  const [remainingMs, setRemainingMs] = useState(timeoutMs);
  const [timedOutTurnKey, setTimedOutTurnKey] = useState<string | null>(null);
  const firedTurnKeyRef = useRef<string | null>(null);
  const localStartedAtRef = useRef<{ key: string; startedAt: number } | null>(null);
  const onTimeoutRef = useRef(onTimeout);

  useEffect(() => {
    onTimeoutRef.current = onTimeout;
  }, [onTimeout]);

  useEffect(() => {
    if (!active || disabled || !turnKey) {
      setRemainingMs(timeoutMs);
      setTimedOutTurnKey(null);
      return;
    }

    const fallbackStartedAt =
      localStartedAtRef.current?.key === turnKey
        ? localStartedAtRef.current.startedAt
        : Date.now();
    if (localStartedAtRef.current?.key !== turnKey) {
      localStartedAtRef.current = { key: turnKey, startedAt: fallbackStartedAt };
    }

    const startedAt = startedAtMs ?? fallbackStartedAt;
    const update = () => {
      const nextRemainingMs = Math.max(0, timeoutMs - (Date.now() - startedAt));
      setRemainingMs(nextRemainingMs);

      if (nextRemainingMs > 0 || firedTurnKeyRef.current === turnKey) return;
      firedTurnKeyRef.current = turnKey;
      setTimedOutTurnKey(turnKey);
      void Promise.resolve(onTimeoutRef.current?.()).catch(() => {
        // Timeout actions are best-effort; the caller owns user-facing errors.
      });
    };

    update();
    const interval = window.setInterval(update, TURN_TIMER_TICK_MS);
    return () => window.clearInterval(interval);
  }, [active, disabled, startedAtMs, timeoutMs, turnKey]);

  const safeTimeoutMs = Math.max(1, timeoutMs);
  return {
    active: active && !disabled && turnKey != null,
    hasTimedOut: turnKey != null && timedOutTurnKey === turnKey,
    progress: clamp(remainingMs / safeTimeoutMs, 0, 1),
    remainingMs,
  };
}

export function cardFlightCompletionHoldMs(flightDurationSeconds: number, landingImpact: boolean) {
  void flightDurationSeconds;
  if (!landingImpact) return 0;
  return LANDING_IMPACT_TOTAL_MS;
}

export function shouldTriggerLandingImpactShake(landingImpact: boolean) {
  return landingImpact;
}

export function initialVisibleCardsForNewTrick(args: {
  hasExistingVisualTrick: boolean;
  incomingPlayCount: number;
  showAllImmediately: boolean;
}) {
  if (args.showAllImmediately || !args.hasExistingVisualTrick) return args.incomingPlayCount;
  return 0;
}

function trickDominanceTier(card: Card, leadSuit: Suit, trumpSuit: Suit | null) {
  if (trumpSuit != null && card.s === trumpSuit) return 2;
  if (card.s === leadSuit) return 1;
  return 0;
}

export function shouldShowLandingImpact(
  previousPlays: readonly CurrentTrickPlay[],
  currentPlays: readonly CurrentTrickPlay[],
  candidatePlayKey: string,
  trumpSuit: Suit | null,
) {
  if (previousPlays.length === 0 || currentPlays.length <= previousPlays.length) return false;

  const leadSuit = currentPlays[0]?.card.s;
  if (!leadSuit) return false;

  const previousWinner = resolveTrick(previousPlays, leadSuit, trumpSuit) as CurrentTrickPlay;
  if (rankVal(previousWinner.card.r) < LANDING_IMPACT_MIN_RANK) return false;

  const currentWinner = resolveTrick(currentPlays, leadSuit, trumpSuit) as CurrentTrickPlay;
  if (currentWinner.playKey !== candidatePlayKey || previousWinner.playKey === candidatePlayKey) {
    return false;
  }

  const candidatePlay = currentPlays.find((play) => play.playKey === candidatePlayKey);
  if (!candidatePlay) return false;

  return (
    trickDominanceTier(candidatePlay.card, leadSuit, trumpSuit) ===
    trickDominanceTier(previousWinner.card, leadSuit, trumpSuit)
  );
}

export function Table() {
  return <TableView />;
}

type SeatRating = {
  rating: number;
  provisional: boolean;
  rankedGamesPlayed: number;
};

export function TableView({
  state: stateProp,
  onPlay,
  onAbandon,
  onBid,
  onPreMove,
  cardPlayDisabled = false,
  bidSubmitting = false,
  preMoveCardKey = null,
  ratingsBySeat = null,
  aiRecommendation = null,
  turnStartedAtMs = null,
  turnTimerKey = null,
  turnTimeoutMs = HUMAN_PLAY_TIMEOUT_MS,
  turnTimeoutDisabled = false,
  turnTimeoutPending = false,
  onHumanPlayTimeout,
}: {
  state?: GameState | null;
  onPlay?: (card: Card) => void;
  onAbandon?: () => void;
  onBid?: (value: number) => void;
  onPreMove?: (card: Card | null) => void;
  cardPlayDisabled?: boolean;
  bidSubmitting?: boolean;
  preMoveCardKey?: string | null;
  ratingsBySeat?: Record<string, SeatRating> | null;
  aiRecommendation?: AiDebugRecommendation | null;
  turnStartedAtMs?: number | null;
  turnTimerKey?: string | null;
  turnTimeoutMs?: number;
  turnTimeoutDisabled?: boolean;
  turnTimeoutPending?: boolean;
  onHumanPlayTimeout?: () => void | Promise<void>;
}) {
  const router = useRouter();
  const localState = useMatch((s) => s.state);
  const localPlay = useMatch((s) => s.play);
  const localAbandon = useMatch((s) => s.abandonMatch);
  const layout = useSettings((s) => s.layout);
  const showTrumpHints = useSettings((s) => s.showTrumpHints);
  const animationsEnabled = useSettings((s) => s.animations);
  const state = stateProp ?? localState;
  const canPrimaryTapPreMove = usePrimaryTapPreMove();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [tableMenuOpen, setTableMenuOpen] = useState(false);
  const [tableFanMaxWidth, setTableFanMaxWidth] = useState(780);
  const [flights, setFlights] = useState<CardFlight[]>([]);
  const [collectFlights, setCollectFlights] = useState<TrickCollectFlight[]>([]);
  const [hiddenPlayKeys, setHiddenPlayKeys] = useState<Set<string>>(() => new Set());
  const [collectingPlayKeys, setCollectingPlayKeys] = useState<Set<string>>(() => new Set());
  const [visualTrick, setVisualTrick] = useState<{ key: string; visibleCount: number } | null>(null);
  const [impactShakeActive, setImpactShakeActive] = useState(false);
  const prefersReducedMotion = useReducedMotion();
  const shouldReduceMotion = prefersReducedMotion || !animationsEnabled;
  const historyTitleId = useId();
  const leaderboardTitleId = useId();
  const abandonTitleId = useId();
  const abandonBodyId = useId();
  const tableMenuId = useId();
  const originRefs = useRef(new Map<number, HTMLElement>());
  const winnerRefs = useRef(new Map<number, HTMLElement>());
  const targetRefs = useRef(new Map<string, HTMLElement>());
  const clickOriginsRef = useRef(new Map<string, RectSnapshot>());
  const lastPrimaryPointerTypeRef = useRef<string | null>(null);
  const prevPlayKeysRef = useRef<string[]>([]);
  const pendingPlayAnimationKeysRef = useRef(new Set<string>());
  const windowInactiveRef = useRef(false);
  const suppressCatchUpAnimationsRef = useRef(false);
  const latestFullPlaySignatureRef = useRef("");
  const inactiveStartFullPlaySignatureRef = useRef("");
  const collectedTricksRef = useRef(new Set<string>());
  const collectTimerRef = useRef<number | null>(null);
  const impactShakeTimerRef = useRef<number | null>(null);
  const impactShakeFrameRef = useRef<number | null>(null);

  const clearCollectTimer = useCallback(() => {
    if (collectTimerRef.current == null) return;
    window.clearTimeout(collectTimerRef.current);
    collectTimerRef.current = null;
  }, []);

  const triggerImpactShake = useCallback(() => {
    if (impactShakeTimerRef.current != null) {
      window.clearTimeout(impactShakeTimerRef.current);
    }
    if (impactShakeFrameRef.current != null) {
      window.cancelAnimationFrame(impactShakeFrameRef.current);
    }
    setImpactShakeActive(false);
    impactShakeFrameRef.current = window.requestAnimationFrame(() => {
      impactShakeFrameRef.current = null;
      setImpactShakeActive(true);
    });
    impactShakeTimerRef.current = window.setTimeout(() => {
      impactShakeTimerRef.current = null;
      setImpactShakeActive(false);
    }, LANDING_IMPACT_TOTAL_MS);
  }, []);

  useEffect(
    () => () => {
      if (impactShakeTimerRef.current != null) {
        window.clearTimeout(impactShakeTimerRef.current);
      }
      if (impactShakeFrameRef.current != null) {
        window.cancelAnimationFrame(impactShakeFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const markInactive = () => {
      if (!windowInactiveRef.current) {
        inactiveStartFullPlaySignatureRef.current = latestFullPlaySignatureRef.current;
      }
      windowInactiveRef.current = true;
      suppressCatchUpAnimationsRef.current = true;
      pendingPlayAnimationKeysRef.current.clear();
      clearCollectTimer();
      setImpactShakeActive(false);
      setFlights((current) => (current.length ? [] : current));
      setCollectFlights((current) => (current.length ? [] : current));
      setHiddenPlayKeys((current) => (current.size ? new Set() : current));
      setCollectingPlayKeys((current) => (current.size ? new Set() : current));
    };
    const markActive = () => {
      windowInactiveRef.current = false;
      if (inactiveStartFullPlaySignatureRef.current === latestFullPlaySignatureRef.current) {
        suppressCatchUpAnimationsRef.current = false;
      }
    };
    const handleVisibilityChange = () => {
      if (document.hidden) markInactive();
      else markActive();
    };

    windowInactiveRef.current =
      typeof document !== "undefined" ? document.hidden || !document.hasFocus() : false;
    if (windowInactiveRef.current) suppressCatchUpAnimationsRef.current = true;

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", markInactive);
    window.addEventListener("focus", markActive);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", markInactive);
      window.removeEventListener("focus", markActive);
    };
  }, [clearCollectTimer]);

  useEffect(() => {
    const updateFanWidth = () => {
      const lowLandscape = window.innerHeight <= 520 && window.innerWidth > window.innerHeight;
      const maxWidth = lowLandscape
        ? Math.max(240, Math.min(window.innerWidth - 280, window.innerHeight * 0.82, 320))
        : Math.min(window.innerWidth - 32, 780);
      setTableFanMaxWidth(maxWidth);
    };
    updateFanWidth();
    window.addEventListener("resize", updateFanWidth);
    return () => window.removeEventListener("resize", updateFanWidth);
  }, []);

  const setSeatNodeRef = useCallback(
    (playerIdx: number) => (node: HTMLDivElement | null) => {
      if (node) {
        originRefs.current.set(playerIdx, node);
        winnerRefs.current.set(playerIdx, node);
      } else {
        originRefs.current.delete(playerIdx);
        winnerRefs.current.delete(playerIdx);
      }
    },
    [],
  );

  const setHumanWinnerRef = useCallback((node: HTMLDivElement | null) => {
    if (node) winnerRefs.current.set(0, node);
    else winnerRefs.current.delete(0);
  }, []);

  const setTargetRef = useCallback(
    (key: string) => (node: HTMLDivElement | null) => {
      if (node) targetRefs.current.set(key, node);
      else targetRefs.current.delete(key);
    },
    [],
  );

  const captureClickOrigin = useCallback((cardKey: string, node: HTMLElement) => {
    clickOriginsRef.current.set(cardKey, snapshotRect(node.getBoundingClientRect()));
  }, []);

  const completeFlight = useCallback((flightId: string, playKeyToReveal: string) => {
    pendingPlayAnimationKeysRef.current.delete(playKeyToReveal);
    setFlights((current) => current.filter((flight) => flight.id !== flightId));
    setHiddenPlayKeys((current) => {
      if (!current.has(playKeyToReveal)) return current;
      const next = new Set(current);
      next.delete(playKeyToReveal);
      return next;
    });
  }, []);

  const completeCollectFlight = useCallback((flightId: string) => {
    setCollectFlights((current) => current.filter((flight) => flight.id !== flightId));
  }, []);

  const closeAbandonConfirm = useCallback(() => {
    setAbandonConfirmOpen(false);
  }, []);

  const confirmAbandonMatch = useCallback(() => {
    setAbandonConfirmOpen(false);
    if (onAbandon) {
      onAbandon();
      return;
    }

    localAbandon();
    router.push("/");
  }, [localAbandon, onAbandon, router]);

  const fullTrickPlays = useMemo(
    () =>
      state
        ? state.currentTrick.map((play, index) => ({
            ...play,
            order: index,
            playKey: playKey(play, state.round, state.trickIdx, index),
          }))
        : [],
    [state],
  );
  const visualTrickKey = state ? `${state.round}:${state.trickIdx}` : "";
  latestFullPlaySignatureRef.current = `${visualTrickKey}:${fullTrickPlays
    .map((play) => play.playKey)
    .join("|")}`;
  const visualVisibleCount =
    visualTrick?.key === visualTrickKey
      ? Math.min(visualTrick.visibleCount, fullTrickPlays.length)
      : fullTrickPlays.length;
  const currentTrickPlays = useMemo(
    () => fullTrickPlays.slice(0, visualVisibleCount),
    [fullTrickPlays, visualVisibleCount],
  );
  const currentPlayKeys = useMemo(
    () => currentTrickPlays.map((play) => play.playKey),
    [currentTrickPlays],
  );
  const currentWinningPlayKey = useMemo(() => {
    const currentLeadSuit = currentTrickPlays[0]?.card.s ?? null;
    if (currentLeadSuit == null) return null;
    const winningPlay = resolveTrick(currentTrickPlays, currentLeadSuit, state?.trumpCard?.s ?? null);
    return currentTrickPlays.find((play) => play === winningPlay)?.playKey ?? null;
  }, [currentTrickPlays, state?.trumpCard?.s]);

  useLayoutEffect(() => {
    if (!state) {
      setVisualTrick((current) => (current == null ? current : null));
      prevPlayKeysRef.current = [];
      setFlights((current) => (current.length ? [] : current));
      setCollectFlights((current) => (current.length ? [] : current));
      setHiddenPlayKeys((current) => (current.size ? new Set() : current));
      setCollectingPlayKeys((current) => (current.size ? new Set() : current));
      pendingPlayAnimationKeysRef.current.clear();
      collectedTricksRef.current.clear();
      clearCollectTimer();
      return;
    }

    setVisualTrick((current) => {
      if (windowInactiveRef.current || suppressCatchUpAnimationsRef.current) {
        return { key: visualTrickKey, visibleCount: fullTrickPlays.length };
      }
      if (current?.key === visualTrickKey) {
        const clampedCount = Math.min(current.visibleCount, fullTrickPlays.length);
        return clampedCount === current.visibleCount ? current : { ...current, visibleCount: clampedCount };
      }
      return {
        key: visualTrickKey,
        visibleCount: initialVisibleCardsForNewTrick({
          hasExistingVisualTrick: current != null,
          incomingPlayCount: fullTrickPlays.length,
          showAllImmediately: shouldReduceMotion,
        }),
      };
    });
  }, [clearCollectTimer, fullTrickPlays.length, shouldReduceMotion, state, visualTrickKey]);

  useLayoutEffect(() => {
    if (!state || visualTrick?.key !== visualTrickKey) return;
    if (visualTrick.visibleCount >= fullTrickPlays.length) return;
    if (windowInactiveRef.current || suppressCatchUpAnimationsRef.current) {
      setVisualTrick((current) =>
        current?.key === visualTrickKey
          ? { ...current, visibleCount: fullTrickPlays.length }
          : current,
      );
      return;
    }
    if (flights.length > 0 || hiddenPlayKeys.size > 0) return;

    setVisualTrick((current) => {
      if (!current || current.key !== visualTrickKey) return current;
      if (current.visibleCount >= fullTrickPlays.length) return current;
      return { ...current, visibleCount: current.visibleCount + 1 };
    });
  }, [
    flights.length,
    fullTrickPlays.length,
    hiddenPlayKeys.size,
    state,
    visualTrick,
    visualTrickKey,
  ]);

  useLayoutEffect(() => {
    if (!state) {
      return;
    }

    const previousKeys = prevPlayKeysRef.current;
    const previousKeySet = new Set(previousKeys);
    const previousTrickPlays = currentTrickPlays.filter((play) => previousKeySet.has(play.playKey));
    const addedPlays = currentTrickPlays.filter((play) => !previousKeySet.has(play.playKey));
    const shouldSuppressCatchUp = windowInactiveRef.current || suppressCatchUpAnimationsRef.current;
    prevPlayKeysRef.current = currentPlayKeys;
    for (const key of [...pendingPlayAnimationKeysRef.current]) {
      if (!currentPlayKeys.includes(key)) pendingPlayAnimationKeysRef.current.delete(key);
    }

    setHiddenPlayKeys((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of current) {
        if (currentPlayKeys.includes(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : current;
    });
    setCollectingPlayKeys((current) => {
      let changed = false;
      const next = new Set<string>();
      for (const key of current) {
        if (currentPlayKeys.includes(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : current;
    });
    setFlights((current) => {
      const next = current.filter((flight) => currentPlayKeys.includes(flight.playKey));
      return next.length === current.length ? current : next;
    });

    if (shouldSuppressCatchUp) {
      if (addedPlays.length > 0) {
        clearCollectTimer();
        pendingPlayAnimationKeysRef.current.clear();
        setVisualTrick((current) =>
          current?.key === visualTrickKey
            ? { ...current, visibleCount: fullTrickPlays.length }
            : current,
        );
        setFlights((current) => (current.length ? [] : current));
        setHiddenPlayKeys((current) => (current.size ? new Set() : current));
      }
      suppressCatchUpAnimationsRef.current = false;
      inactiveStartFullPlaySignatureRef.current = latestFullPlaySignatureRef.current;
      return;
    }

    if (shouldReduceMotion || addedPlays.length === 0) {
      return;
    }

    const newFlights = addedPlays.flatMap((play) => {
      const targetNode = targetRefs.current.get(play.playKey);
      if (!targetNode) return [];

      const targetRect = targetCardRect(targetNode);
      if (targetRect.width <= 0 || targetRect.height <= 0) return [];

      const clickOrigin = clickOriginsRef.current.get(play.card.key);
      const originRect =
        clickOrigin ??
        (play.playerIdx === 0 ? undefined : originRefs.current.get(play.playerIdx)?.getBoundingClientRect()) ??
        originRefs.current.get(play.playerIdx)?.getBoundingClientRect();
      clickOriginsRef.current.delete(play.card.key);

      const source = originRect
        ? snapshotRect(originRect)
        : fallbackOriginRect(play.playerIdx, state.players.length, targetRect);
      const sourceCenter = centerOf(source);
      const targetCenter = centerOf(targetRect);
      const fromX = sourceCenter.x - targetCenter.x;
      const fromY = sourceCenter.y - targetCenter.y;
      const distance = Math.hypot(fromX, fromY);
      const duration = clamp(
        0.44 + distance / 1900,
        CARD_PLAY_MIN_FLIGHT_SECONDS,
        CARD_PLAY_MAX_FLIGHT_SECONDS,
      );
      const startRotate = cardStartRotation(fromX, fromY, play.order);
      const trailLength = distance > 0 ? clamp(distance / 52, 4, 14) : 0;
      const trailX = distance > 0 ? (fromX / distance) * trailLength : 0;
      const trailY = distance > 0 ? (fromY / distance) * trailLength : 0;

      return [{
        id: `${play.playKey}:${performance.now()}`,
        playKey: play.playKey,
        card: play.card,
        rect: targetRect,
        fromX,
        fromY,
        trailX,
        trailY,
        startRotate,
        duration,
        landingImpact: shouldShowLandingImpact(
          previousTrickPlays,
          currentTrickPlays,
          play.playKey,
          state.trumpCard?.s ?? null,
        ),
      }];
    });

    if (newFlights.length === 0) {
      return;
    }

    clearCollectTimer();
    for (const flight of newFlights) pendingPlayAnimationKeysRef.current.add(flight.playKey);
    setHiddenPlayKeys((current) => {
      const next = new Set(current);
      for (const flight of newFlights) next.add(flight.playKey);
      return next;
    });
    setFlights((current) => [...current, ...newFlights]);
  }, [
    clearCollectTimer,
    currentPlayKeys,
    currentTrickPlays,
    fullTrickPlays.length,
    shouldReduceMotion,
    state,
    visualTrickKey,
  ]);

  useLayoutEffect(() => {
    if (
      !state ||
      shouldReduceMotion ||
      state.phase !== "trick-end" ||
      state.trickWinner == null ||
      currentTrickPlays.length === 0 ||
      currentTrickPlays.length < fullTrickPlays.length ||
      flights.length > 0 ||
      hiddenPlayKeys.size > 0 ||
      pendingPlayAnimationKeysRef.current.size > 0
    ) {
      clearCollectTimer();
      return;
    }

    const collectKey = trickCollectKey(state, currentPlayKeys);
    if (collectedTricksRef.current.has(collectKey)) return;
    if (collectTimerRef.current != null) return;
    const trickWinner = state.trickWinner;

    collectTimerRef.current = window.setTimeout(() => {
      collectTimerRef.current = null;
      if (collectedTricksRef.current.has(collectKey)) return;

      const referenceNode = targetRefs.current.get(currentTrickPlays[0]?.playKey ?? "");
      const referenceRect = referenceNode
        ? targetCardRect(referenceNode)
        : {
            left: window.innerWidth / 2 - 40,
            top: window.innerHeight / 2 - 56,
            width: 80,
            height: 112,
          };
      const winnerRect = winnerRefs.current.get(trickWinner)
        ? snapshotRect(winnerRefs.current.get(trickWinner)!.getBoundingClientRect())
        : fallbackOriginRect(trickWinner, state.players.length, referenceRect);
      if (winnerRect.width <= 0 || winnerRect.height <= 0) return;

      const winnerCenter = centerOf(winnerRect);
      const midpoint = (currentTrickPlays.length - 1) / 2;
      let farthestDistance = 0;
      const cards = currentTrickPlays.flatMap((play, index) => {
        const targetNode = targetRefs.current.get(play.playKey);
        if (!targetNode) return [];

        const rect = targetCardRect(targetNode);
        if (rect.width <= 0 || rect.height <= 0) return [];

        const sourceCenter = centerOf(rect);
        const spread = index - midpoint;
        const baseToX = winnerCenter.x - sourceCenter.x;
        const baseToY = winnerCenter.y - sourceCenter.y;
        const distance = Math.hypot(baseToX, baseToY);
        farthestDistance = Math.max(farthestDistance, distance);
        const pullAngle = Math.atan2(baseToY, baseToX) * RAD_TO_DEG;

        return [{
          id: `${collectKey}:${play.playKey}`,
          playKey: play.playKey,
          card: play.card,
          rect,
          liftX: clamp(-baseToX * 0.055 + spread * 8, -30, 30),
          liftY: clamp(-18 - Math.abs(baseToY) * 0.028, -46, -18),
          toX: baseToX + clamp(spread * 4.5, -18, 18),
          toY: baseToY + clamp(Math.abs(spread) * 2.2, -2, 10),
          startRotate: normalizeRotation(spread * 2.4),
          liftRotate: normalizeRotation(spread * 4.4),
          endRotate: normalizeRotation(clamp(pullAngle * 0.08, -11, 11) + spread * 5.6),
          delay: index * 0.018,
        }];
      });

      if (cards.length !== currentTrickPlays.length) return;

      collectedTricksRef.current.add(collectKey);
      setCollectingPlayKeys((current) => {
        const next = new Set(current);
        for (const card of cards) next.add(card.playKey);
        return next;
      });
      setCollectFlights((current) => [
        ...current,
        {
          id: `${collectKey}:${performance.now()}`,
          trickKey: collectKey,
          cards,
          duration: clamp(0.66 + farthestDistance / 2300 + cards.length * 0.012, 0.72, 1.08),
        },
      ]);
    }, TRICK_COLLECT_SETTLE_DELAY_MS);

    return clearCollectTimer;
  }, [
    clearCollectTimer,
    currentPlayKeys,
    currentTrickPlays,
    flights.length,
    fullTrickPlays.length,
    hiddenPlayKeys.size,
    shouldReduceMotion,
    state,
  ]);

  const activeHumanPlaySeatIdx =
    state?.phase === "playing" &&
    state.trickWinner == null &&
    state.players[state.turnIdx]?.isHuman === true
      ? state.turnIdx
      : null;
  const activeHumanPlayTurnKey =
    state && activeHumanPlaySeatIdx != null
      ? turnTimerKey ??
        [
          state.round,
          state.trickIdx,
          activeHumanPlaySeatIdx,
          state.currentTrick.length,
          state.playLog.length,
        ].join(":")
      : null;
  const turnTimer = useHumanPlayTurnTimer({
    active: activeHumanPlaySeatIdx != null,
    disabled: turnTimeoutDisabled,
    startedAtMs: turnStartedAtMs,
    timeoutMs: turnTimeoutMs,
    turnKey: activeHumanPlayTurnKey,
    onTimeout: onHumanPlayTimeout,
  });

  if (!state) return null;

  const trumpSuit = state.trumpCard?.s ?? null;
  const youHand = state.hands[0] ?? [];
  const sortedYou = trumpSuit ? sortHand(youHand, trumpSuit) : youHand;
  const leadSuit = state.currentTrick.length ? state.currentTrick[0].card.s : null;
  const myLegal =
    state.phase === "playing" ? new Set(legalCards(youHand, leadSuit).map((c) => c.key)) : null;
  const playLog = state.playLog ?? [];
  const trickCards = currentTrickPlays.length;
  const isHumanActing =
    (state.phase === "bidding" && state.bidTurn === 0) ||
    (state.phase === "playing" && state.turnIdx === 0 && state.trickWinner == null);
  const isViewerBidTurn =
    state.phase === "bidding" && state.bidTurn === 0 && state.players[0]?.isHuman === true;
  const quitWillUseChampionReplacement =
    !!onAbandon && state.players.filter((player) => player.isHuman).length > 1;
  const compactTrickViewport = tableFanMaxWidth < 520;
  const trickGapBase = compactTrickViewport
    ? trickCards >= 8 ? 3 : trickCards >= 6 ? 4 : 6
    : trickCards >= 10 ? 4 : trickCards >= 8 ? 6 : trickCards >= 6 ? 8 : 10;
  const trickCardMin = compactTrickViewport
    ? trickCards >= 8 ? 34 : trickCards >= 6 ? 40 : trickCards >= 4 ? 46 : 54
    : trickCards >= 10 ? 44 : trickCards >= 8 ? 50 : trickCards >= 6 ? 58 : 70;
  const trickCardMax = compactTrickViewport
    ? trickCards >= 6 ? 46 : trickCards >= 4 ? 52 : trickCards >= 3 ? 60 : 76
    : 104;
  const playedCardSize = trickCards
    ? Math.max(
        trickCardMin,
        Math.min(
          trickCardMax,
          Math.floor((tableFanMaxWidth - (trickCards - 1) * trickGapBase) / trickCards),
        ),
      )
    : trickCardMax;
  const playedCardGap = trickCards > 1
    ? Math.max(
        3,
        Math.min(
          trickGapBase,
          Math.floor((tableFanMaxWidth - playedCardSize * trickCards) / (trickCards - 1)),
        ),
      )
    : 0;
  const density = seatDensity(state.players.length);
  const humanSeat = humanSeatPos();
  const seatPositions = state.players.map((_, i) =>
    i === 0 ? null : seatPos(i, state.players.length),
  );
  const tablePlayers = `${state.players.length} player${state.players.length === 1 ? "" : "s"}`;
  const tableDecks = `${state.decks} deck${state.decks === 1 ? "" : "s"}`;
  const renderTurnTimer = (seatIdx: number) => {
    const visible =
      activeHumanPlaySeatIdx === seatIdx &&
      (turnTimer.active || turnTimer.hasTimedOut || turnTimeoutPending);
    if (!visible) return null;

    const progress = turnTimeoutPending ? 0 : turnTimer.progress;
    const remainingMs = turnTimeoutPending ? 0 : turnTimer.remainingMs;
    const remainingSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    return (
      <div
        className={
          "gb-turn-timer" +
          (progress <= 0.25 ? " is-low" : "") +
          (turnTimeoutPending || turnTimer.hasTimedOut ? " is-expired" : "")
        }
        role="progressbar"
        aria-label="Turn timer"
        aria-valuemin={0}
        aria-valuemax={turnTimeoutMs}
        aria-valuenow={Math.max(0, Math.round(remainingMs))}
        aria-valuetext={`${remainingSeconds} seconds remaining`}
      >
        <span className="gb-turn-timer-fill" style={{ transform: `scaleX(${progress})` }} />
      </div>
    );
  };

  const totalBid = state.bids.filter((b) => b != null).reduce<number>((a, b) => a + (b ?? 0), 0);
  const showBidOnlyScores =
    state.phase === "bidding" || state.phase === "trump" || state.phase === "dealing";
  const scoreMeta = (seatIdx: number) => {
    const bid = state.bids[seatIdx];
    const bidLabel = bid == null ? "–" : bid;
    const won = state.won[seatIdx] ?? 0;
    if (showBidOnlyScores) {
      return (
        <>
          <span className="gb-seat-meta-long">
            bid <b>{bidLabel}</b>
          </span>
          <span className="gb-seat-meta-short">
            bid <b>{bidLabel}</b>
          </span>
        </>
      );
    }
    if (bid == null) return null;
    return (
      <>
        <span className="gb-seat-meta-long">
          won <b>{won}</b> · bid <b>{bid}</b>
        </span>
        <span className="gb-seat-meta-short">
          <b>{won}</b>/<b>{bid}</b>
        </span>
      </>
    );
  };
  const tableStatus =
    state.phase === "bidding"
      ? state.bidTurn === 0
        ? "Your bid"
        : `${state.players[state.bidTurn]?.name ?? "Player"} bidding`
      : state.phase === "playing" && state.trickWinner == null
        ? state.turnIdx === 0
          ? "Your turn"
          : `${state.players[state.turnIdx]?.name ?? "Player"} to play`
        : state.phase === "trick-end" && state.trickWinner != null
          ? `${state.players[state.trickWinner]?.name ?? "Player"} won trick`
          : state.phase === "round-end"
            ? "Hand settled"
            : state.phase === "match-end"
              ? "Match complete"
              : state.phase === "trump"
                ? "Trump revealed"
                : state.phase === "dealing"
                  ? "Dealing"
                  : "Table ready";
  const aiRecommendedCardKeys =
    aiRecommendation?.status === "ready" &&
    aiRecommendation.phase === "playing" &&
    state.phase === "playing" &&
    state.turnIdx === 0 &&
    state.trickWinner == null
      ? new Set(aiRecommendation.cardKeys)
      : new Set<string>();

  const openHistory = () => {
    setTableMenuOpen(false);
    setLeaderboardOpen(false);
    setHistoryOpen(true);
  };
  const openLeaderboard = () => {
    setTableMenuOpen(false);
    setHistoryOpen(false);
    setLeaderboardOpen(true);
  };
  const openLobby = () => {
    setTableMenuOpen(false);
    router.push("/");
  };
  const openAbandonConfirm = () => {
    setTableMenuOpen(false);
    setHistoryOpen(false);
    setLeaderboardOpen(false);
    setAbandonConfirmOpen(true);
  };

  return (
    <div
      className={"gb-table-wrap layout-" + layout + (impactShakeActive ? " impact-shake" : "")}
      data-phase={state.phase}
    >
      {/* HUD */}
      <div className="gb-hud">
        <div className="gb-hud-pill gb-hud-table">
          <span className="lbl">Table</span>
          <span className="mono">
            {tablePlayers} · {tableDecks}
          </span>
        </div>
        <div className="gb-hud-pill gb-hud-hand">
          <span className="lbl">Hand</span>
          <span className="mono">
            {formatCurrentHand(state.round, state.maxRounds)}
          </span>
        </div>
        <div className="gb-hud-pill gb-hud-status-pill">
          <span className="lbl gb-status-label">Status</span>
          <span className="mono gb-status-text">{tableStatus}</span>
          <span className="lbl gb-mobile-total-label">Total bid</span>
          <span className="mono gb-mobile-total-value">{totalBid}</span>
        </div>
        <div className="gb-hud-pill gb-hud-bids">
          <span className="lbl">Total Bids</span>
          <span className="mono">
            {totalBid}
          </span>
        </div>
        <div className="gb-hud-pill gb-hud-cards-played">
          <span className="lbl">Total Cards Played</span>
          <span className="mono">
            {state.trickIdx}/{state.tricksTotal}
          </span>
        </div>
        <div className="gb-hud-pill gb-trump-pill">
          <span className="lbl">Trump</span>
          {state.trumpCard ? (
            <CardMark card={state.trumpCard} size="sm" />
          ) : (
            <span className="mono">—</span>
          )}
        </div>
        <div className="gb-hud-spacer" />
        <button
          type="button"
          className="gb-hud-btn history gb-hud-action"
          aria-haspopup="dialog"
          aria-expanded={historyOpen}
          onClick={openHistory}
        >
          <span>History</span>
          <span className="mono">{playLog.length}</span>
        </button>
        <button
          type="button"
          className="gb-hud-btn history gb-hud-action"
          aria-haspopup="dialog"
          aria-expanded={leaderboardOpen}
          onClick={openLeaderboard}
        >
          <span>Leaderboard</span>
        </button>
        <button
          type="button"
          className="gb-hud-btn danger gb-hud-action"
          onClick={openAbandonConfirm}
        >
          Quit
        </button>
        <div className="gb-hud-menu-wrap">
          <button
            type="button"
            className="gb-hud-btn gb-hud-menu-btn"
            aria-controls={tableMenuId}
            aria-expanded={tableMenuOpen}
            aria-haspopup="menu"
            onClick={() => setTableMenuOpen((open) => !open)}
          >
            Menu
          </button>
          {tableMenuOpen && (
            <div id={tableMenuId} className="gb-table-menu" role="menu">
              <button type="button" role="menuitem" onClick={openLobby}>
                Lobby
              </button>
              <button type="button" role="menuitem" onClick={openHistory}>
                <span>History</span>
                <span className="mono">{playLog.length}</span>
              </button>
              <button type="button" role="menuitem" onClick={openLeaderboard}>
                Leaderboard
              </button>
              <button type="button" role="menuitem" className="danger" onClick={openAbandonConfirm}>
                Quit
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Stage */}
      <div className="gb-stage">
        <div className="gb-play-area">
          <div className="gb-felt" data-density={density}>
            {/* Center trick well */}
            <div className="gb-trick-well">
              <AnimatePresence mode="wait">
                {state.phase === "dealing" && (
                  <motion.div
                    key="dealing"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={stateTransition}
                    className="gb-deal-msg"
                  >
                    Dealing…
                  </motion.div>
                )}

                {state.phase === "trump" && state.trumpCard && (
                  <motion.div
                    key="trump"
                    initial={{ opacity: 0, transform: "translateY(10px) scale(0.98)" }}
                    animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
                    exit={{ opacity: 0 }}
                    transition={stateTransition}
                    className="gb-trump-reveal"
                  >
                    <div className="eyebrow">Trump for the hand</div>
                    <CardMark card={state.trumpCard} size="xl" />
                    <div className="gb-trump-name">{SUIT_NAME[state.trumpCard.s]}</div>
                  </motion.div>
                )}

                {(state.phase === "playing" || state.phase === "trick-end") && (
                  <motion.div
                    key="playing"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={exitTransition}
                    style={{ gap: `${playedCardGap}px` }}
                    className="gb-played-fan"
                  >
                    {currentTrickPlays.map((p, index) => {
                      const isWinner = state.trickWinner === p.playerIdx;
                      const isCurrentWinner = currentWinningPlayKey === p.playKey;
                      return (
                        <motion.div
                          ref={setTargetRef(p.playKey)}
                          key={p.playKey}
                          initial={
                            hiddenPlayKeys.has(p.playKey)
                              ? false
                              : { opacity: 0, transform: "translateY(10px) scale(0.96)" }
                          }
                          animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
                          transition={stateTransition}
                          className={
                            "gb-trick-card" +
                            (isWinner ? " winner" : "") +
                            (isCurrentWinner ? " current-winner" : "") +
                            (hiddenPlayKeys.has(p.playKey) ? " settling" : "") +
                            (collectingPlayKeys.has(p.playKey) ? " collecting" : "")
                          }
                        >
                          <div className="gb-trick-name">
                            <span className="gb-trick-order">{index + 1}</span>
                            <span className="gb-trick-player-name">
                              {state.players[p.playerIdx]?.name.split(" ")[0]}
                            </span>
                          </div>
                          <PlayingCard card={p.card} size={playedCardSize} priority />
                        </motion.div>
                      );
                    })}
                    {currentTrickPlays.length === 0 && (
                      <div className="gb-deal-msg gb-lead-msg">
                        {state.players[state.turnIdx]?.name} leads
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Seats around the felt */}
            {state.players.map((p, i) => {
              if (i === 0) return null;
              const isActing =
                (state.phase === "bidding" && state.bidTurn === i) ||
                (state.phase === "playing" && state.turnIdx === i && state.trickWinner == null);
              const isDealer = state.dealerIdx === i;
              const pos = seatPositions[i]!;
              return (
                <div
                  key={p.id}
                  className={"gb-seat" + (isActing ? " acting" : "")}
                  data-zone={pos.zone}
                  style={{ left: `${pos.x}%`, top: `${pos.y}%` }}
                >
                  <div ref={setSeatNodeRef(i)} className="gb-seat-id">
                    <div className="gb-seat-info">
                      <div className="gb-seat-name">
                        <span>{p.name}</span>
                        {ratingsBySeat?.[String(i)] && (
                          <RatingBadge
                            rating={ratingsBySeat[String(i)]!.rating}
                            provisional={ratingsBySeat[String(i)]!.provisional}
                            rankedGamesPlayed={ratingsBySeat[String(i)]!.rankedGamesPlayed}
                            className="gb-seat-rating"
                          />
                        )}
                      </div>
                      <div className={"gb-seat-meta" + (showBidOnlyScores || state.bids[i] != null ? " has-score" : " is-status")}>
                        {scoreMeta(i)}
                      </div>
                    </div>
                    {isDealer && (
                      <div className="gb-dealer-chip" title="Dealer">
                        D
                      </div>
                    )}
                    {renderTurnTimer(i)}
                  </div>
                </div>
              );
            })}

            <div
              className={"gb-seat gb-seat-human" + (isHumanActing ? " acting" : "")}
              data-zone={humanSeat.zone}
              style={{ left: `${humanSeat.x}%`, top: `${humanSeat.y}%` }}
            >
              <div ref={setHumanWinnerRef} className="gb-seat-id gb-hero-meta">
                <div className="gb-seat-info">
                  <div className="gb-seat-name">
                    <span>{state.players[0].name}</span>
                    {ratingsBySeat?.["0"] && (
                      <RatingBadge
                        rating={ratingsBySeat["0"]!.rating}
                        provisional={ratingsBySeat["0"]!.provisional}
                        rankedGamesPlayed={ratingsBySeat["0"]!.rankedGamesPlayed}
                        className="gb-seat-rating"
                      />
                    )}
                  </div>
                  <div className={"gb-seat-meta" + (showBidOnlyScores || state.bids[0] != null ? " has-score" : " is-status")}>
                    {scoreMeta(0)}
                  </div>
                </div>
                {state.dealerIdx === 0 && <div className="gb-dealer-chip">D</div>}
                {renderTurnTimer(0)}
              </div>
            </div>
          </div>
        </div>

        {isViewerBidTurn && (
          <div className="gb-bid-stack">
            <div className="gb-table-dock" data-mode="bid">
              <BiddingDial
                variant="panel"
                state={state}
                onBid={onBid}
                isSubmitting={bidSubmitting}
              />
            </div>
            <AiBidRecommendation recommendation={aiRecommendation} />
          </div>
        )}

        {/* Hero hand */}
        <div className="gb-hero">
          <div className="gb-hero-hand">
            {sortedYou.map((c, index) => {
              const isYourTurn =
                state.phase === "playing" && state.turnIdx === 0 && state.trickWinner == null;
              const isLegal = state.phase !== "playing" || myLegal?.has(c.key) === true;
              const isPreMoveForNextTrick =
                state.phase === "trick-end" ||
                state.currentTrick.some((play) => play.playerIdx === 0);
              const isTrump = c.s === trumpSuit && showTrumpHints;
              const isPlayable = !cardPlayDisabled && isYourTurn && isLegal;
              const canPreMove =
                !!onPreMove &&
                !cardPlayDisabled &&
                (state.phase === "playing" || state.phase === "trick-end") &&
                !isYourTurn &&
                state.players[0]?.isHuman === true &&
                (isPreMoveForNextTrick || isLegal);
              const isPreMove = preMoveCardKey === c.key;
              const disabled = !isPlayable && !canPreMove;
              const rank = c.r === "T" ? "10" : c.r;
              const cardName = `${rank} of ${SUIT_NAME[c.s]}`;
              const preMoveLabel = isPreMove
                ? `Pre-move selected: ${cardName}`
                : canPrimaryTapPreMove
                ? `Tap to pre-move ${cardName}`
                : `Right-click to pre-move ${cardName}`;
              const preMoveTitle = canPrimaryTapPreMove ? "Tap to pre-move" : "Right-click to pre-move";
              const handlePreMove = (node: HTMLElement) => {
                if (!canPreMove) return;
                captureClickOrigin(c.key, node);
                onPreMove?.(isPreMove ? null : c);
              };
              const handlePlay = (node: HTMLElement) => {
                if (!isPlayable) return;
                captureClickOrigin(c.key, node);
                if (onPlay) onPlay(c);
                else localPlay(0, c);
              };
              return (
                <button
                  key={c.key}
                  className={
                    "gb-hero-card" +
                    (isPlayable ? " playable" : "") +
                    (aiRecommendedCardKeys.has(c.key) ? " ai-recommended" : "") +
                    (canPreMove ? " pre-move-selectable" : "") +
                    (isPreMove ? " pre-move" : "") +
                    (isYourTurn && !isLegal ? " unavailable" : "") +
                    (isTrump ? " trump" : "") +
                    (isTrump && isRed(c.s) ? " trump-red" : "")
                  }
                  data-trump-suit={isTrump ? SUIT_CHAR[c.s] : undefined}
                  disabled={disabled}
                  aria-label={
                    canPreMove || isPreMove
                      ? preMoveLabel
                      : isYourTurn
                      ? isLegal
                        ? `Play ${cardName}`
                        : `${cardName} unavailable; follow suit`
                      : `${cardName} in your hand`
                  }
                  aria-pressed={isPreMove ? true : undefined}
                  title={canPreMove ? preMoveTitle : undefined}
                  onPointerDown={(event: ReactPointerEvent<HTMLButtonElement>) => {
                    if (event.button !== 0) return;
                    lastPrimaryPointerTypeRef.current = event.pointerType;
                  }}
                  onClick={(event: ReactMouseEvent<HTMLButtonElement>) => {
                    if (isPlayable) {
                      handlePlay(event.currentTarget);
                      return;
                    }
                    if (!canPrimaryTapPreMove) return;
                    if (lastPrimaryPointerTypeRef.current === "mouse") return;
                    handlePreMove(event.currentTarget);
                  }}
                  onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => {
                    if (!isPlayable && !canPreMove) return;
                    event.preventDefault();
                    if (isPlayable) return;
                    handlePreMove(event.currentTarget);
                  }}
                  onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
                    if (
                      !canPreMove ||
                      !canPrimaryTapPreMove ||
                      (event.key !== "Enter" && event.key !== " ")
                    ) {
                      return;
                    }
                    event.preventDefault();
                    handlePreMove(event.currentTarget);
                  }}
                >
                  {isTrump && (
                    <span className="gb-trump-card-star" aria-hidden="true">
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        x="0px"
                        y="0px"
                        width="48px"
                        height="48px"
                        viewBox="0 0 48 48"
                        focusable="false"
                      >
                        <path
                          fillRule="evenodd"
                          clipRule="evenodd"
                          d="M24 3L28.8937 18.695H45L32.174 28.372L37.2312 44L24 34.3481L10.7688 44L15.826 28.372L3 18.695H19.1063L24 3Z"
                          fill="currentColor"
                        />
                      </svg>
                    </span>
                  )}
                  <PlayingCard card={c} size={108} priority={index === 0} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <AnimatePresence>
        {historyOpen && (
          <PlayedCardsModal
            state={state}
            playLog={playLog}
            titleId={historyTitleId}
            onClose={() => setHistoryOpen(false)}
          />
        )}
        {leaderboardOpen && (
          <LeaderboardModal
            state={state}
            titleId={leaderboardTitleId}
            onClose={() => setLeaderboardOpen(false)}
            ratingsBySeat={ratingsBySeat}
          />
        )}
        {abandonConfirmOpen && (
          <AbandonMatchModal
            titleId={abandonTitleId}
            bodyId={abandonBodyId}
            willUseChampionReplacement={quitWillUseChampionReplacement}
            onCancel={closeAbandonConfirm}
            onConfirm={confirmAbandonMatch}
          />
        )}
      </AnimatePresence>
      <AiDebugPanel recommendation={aiRecommendation} />
      <CardFlightLayer flights={flights} onComplete={completeFlight} onImpactStart={triggerImpactShake} />
      <TrickCollectLayer flights={collectFlights} onComplete={completeCollectFlight} />
    </div>
  );
}

function AiBidRecommendation({ recommendation }: { recommendation: AiDebugRecommendation | null }) {
  if (!recommendation || recommendation.phase !== "bidding") return null;

  if (recommendation.status === "thinking") {
    return (
      <div className="gb-ai-bid-recommendation mono" aria-live="polite">
        <span>AI bid</span>
        <b>thinking</b>
      </div>
    );
  }

  if (recommendation.status === "error") {
    return (
      <div className="gb-ai-bid-recommendation is-muted mono" aria-live="polite">
        <span>AI bid</span>
        <b>unavailable</b>
      </div>
    );
  }

  return (
    <div className="gb-ai-bid-recommendation mono" aria-live="polite">
      <span>AI bid</span>
      <b>{recommendation.bid}</b>
    </div>
  );
}

function AiDebugPanel({ recommendation }: { recommendation: AiDebugRecommendation | null }) {
  if (!recommendation) return null;

  if (recommendation.status === "thinking") {
    return (
      <aside className="gb-ai-debug-panel" aria-live="polite">
        <div className="gb-ai-debug-kicker mono">Champion full strength</div>
        <div className="gb-ai-debug-title">Thinking…</div>
        <div className="gb-ai-debug-summary">Running full-depth search.</div>
      </aside>
    );
  }

  if (recommendation.status === "error") {
    return (
      <aside className="gb-ai-debug-panel is-error" aria-live="polite">
        <div className="gb-ai-debug-kicker mono">Champion full strength</div>
        <div className="gb-ai-debug-title">No recommendation</div>
        <div className="gb-ai-debug-summary">{recommendation.message}</div>
      </aside>
    );
  }

  return (
    <aside className="gb-ai-debug-panel" aria-live="polite">
      <div className="gb-ai-debug-kicker mono">Champion full strength</div>
      <div className="gb-ai-debug-title">{recommendation.title}</div>
      <div className="gb-ai-debug-summary">{recommendation.summary}</div>
      <div className="gb-ai-debug-confidence mono">{recommendation.confidence}</div>
      {recommendation.topActions.length > 0 && (
        <div className="gb-ai-debug-actions" aria-label="Top AI actions">
          {recommendation.topActions.slice(0, 3).map((action) => (
            <span key={action} className="mono">
              {action}
            </span>
          ))}
        </div>
      )}
    </aside>
  );
}

const flightMoveEase: [number, number, number, number] = [0.645, 0.045, 0.355, 1];
const flightCollectEase: [number, number, number, number] = [0.76, 0, 0.24, 1];

function flightTransform(x: number, y: number, rotate: number, scale: number) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${rotate}deg) scale(${scale})`;
}

export function cardPlayFlightTransform(x: number, y: number, rotate: number) {
  return `translate3d(${x}px, ${y}px, 0) rotate(${rotate}deg)`;
}

function CardFlightLayer({
  flights,
  onComplete,
  onImpactStart,
}: {
  flights: CardFlight[];
  onComplete: (flightId: string, playKey: string) => void;
  onImpactStart: () => void;
}) {
  return (
    <div className="gb-card-flight-layer" aria-hidden="true">
      <AnimatePresence>
        {flights.map((flight) => (
          <CardFlightSprite
            key={flight.id}
            flight={flight}
            onComplete={onComplete}
            onImpactStart={onImpactStart}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}

function CardFlightSprite({
  flight,
  onComplete,
  onImpactStart,
}: {
  flight: CardFlight;
  onComplete: (flightId: string, playKey: string) => void;
  onImpactStart: () => void;
}) {
  const [hasLanded, setHasLanded] = useState(false);
  const completionTimerRef = useRef<number | null>(null);
  const completedRef = useRef(false);

  useEffect(
    () => () => {
      if (completionTimerRef.current != null) {
        window.clearTimeout(completionTimerRef.current);
      }
    },
    [],
  );

  const finishFlight = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;

    const holdMs = flight.landingImpact
      ? cardFlightCompletionHoldMs(flight.duration, flight.landingImpact)
      : CARD_PLAY_SETTLE_PAUSE_MS;
    if (holdMs <= 0) {
      onComplete(flight.id, flight.playKey);
      return;
    }

    setHasLanded(true);
    if (shouldTriggerLandingImpactShake(flight.landingImpact)) {
      onImpactStart();
    }
    completionTimerRef.current = window.setTimeout(() => {
      completionTimerRef.current = null;
      onComplete(flight.id, flight.playKey);
    }, holdMs);
  }, [flight.duration, flight.id, flight.landingImpact, flight.playKey, onComplete, onImpactStart]);

  return (
    <motion.div
      key={flight.id}
      className={
        "gb-card-flight" +
        (flight.landingImpact ? " landing-impact" : "") +
        (hasLanded ? " impact-landed" : "") +
        (isRed(flight.card.s) ? " impact-red" : " impact-black")
      }
      style={{
        left: flight.rect.left,
        top: flight.rect.top,
        width: flight.rect.width,
        height: flight.rect.height,
      }}
      initial={{
        opacity: 1,
        transform: cardPlayFlightTransform(flight.fromX, flight.fromY, flight.startRotate),
      }}
      animate={{
        opacity: 1,
        transform: cardPlayFlightTransform(0, 0, 0),
      }}
      exit={{ opacity: 0, transition: { duration: 0.04 } }}
      transition={{
        duration: flight.duration,
        ease: flightMoveEase,
      }}
      onAnimationComplete={finishFlight}
    >
      <motion.div
        className="gb-card-flight-smear"
        style={{
          transform: `translate3d(${flight.trailX}px, ${flight.trailY}px, 0)`,
        }}
        initial={{
          opacity: 0.18,
        }}
        animate={{
          opacity: 0,
        }}
        transition={{
          duration: flight.duration * 0.82,
          ease: easeOutQuart,
        }}
      >
        <PlayingCard card={flight.card} size={flight.rect.width} priority />
      </motion.div>
      <div className="gb-card-flight-body">
        <PlayingCard card={flight.card} size={flight.rect.width} priority />
      </div>
      {flight.landingImpact && hasLanded && (
        <div className="gb-card-landing-impact">
          <span className="gb-impact-smoke smoke-1" />
          <span className="gb-impact-smoke smoke-2" />
          <span className="gb-impact-smoke smoke-3" />
          <span className="gb-impact-smoke smoke-4" />
        </div>
      )}
    </motion.div>
  );
}

function TrickCollectLayer({
  flights,
  onComplete,
}: {
  flights: TrickCollectFlight[];
  onComplete: (flightId: string) => void;
}) {
  return (
    <div className="gb-card-flight-layer gb-trick-collect-layer" aria-hidden="true">
      <AnimatePresence>
        {flights.flatMap((flight) =>
          flight.cards.map((card, index) => {
            const isLastCard = index === flight.cards.length - 1;
            return (
              <motion.div
                key={`${flight.id}:${card.id}`}
                className="gb-trick-collect-card"
                style={{
                  left: card.rect.left,
                  top: card.rect.top,
                  width: card.rect.width,
                  height: card.rect.height,
                }}
                initial={{
                  opacity: 1,
                  transform: flightTransform(0, 0, card.startRotate, 1),
                }}
                animate={{
                  opacity: [1, 1, 0.96, 0],
                  transform: [
                    flightTransform(0, 0, card.startRotate, 1),
                    flightTransform(card.liftX, card.liftY, card.startRotate + card.liftRotate, 1.035),
                    flightTransform(
                      card.toX * 0.78 + card.liftX * 0.18,
                      card.toY * 0.78 + card.liftY * 0.18,
                      card.endRotate,
                      0.58,
                    ),
                    flightTransform(card.toX, card.toY, card.endRotate, 0.34),
                  ],
                }}
                exit={{ opacity: 0, transition: { duration: 0.04 } }}
                transition={{
                  duration: flight.duration,
                  times: [0, 0.18, 0.80, 1],
                  ease: flightCollectEase,
                  delay: card.delay,
                }}
                onAnimationComplete={isLastCard ? () => onComplete(flight.id) : undefined}
              >
                <PlayingCard card={card.card} size={card.rect.width} priority />
              </motion.div>
            );
          }),
        )}
      </AnimatePresence>
    </div>
  );
}

function rankLabel(card: Card): string {
  return card.r === "T" ? "10" : card.r;
}

function cardLabel(card: Card): string {
  return `${rankLabel(card)}${SUIT_CHAR[card.s]}`;
}

function groupByTrick(entries: PlayLogEntry[]): Array<[number, PlayLogEntry[]]> {
  const groups = new Map<number, PlayLogEntry[]>();
  for (const entry of entries) {
    const next = groups.get(entry.trick) ?? [];
    next.push(entry);
    groups.set(entry.trick, next);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([trick, plays]) => [
      trick,
      [...plays].sort((a, b) => a.order - b.order),
    ]);
}

function latestTricksFirst(entries: PlayLogEntry[]): Array<[number, PlayLogEntry[]]> {
  return [...groupByTrick(entries)].reverse();
}

type HistoryRoundView = {
  round: number;
  tricksTotal: number;
  trump: Card | null;
  playLog: PlayLogEntry[];
};

function historyRoundsForState(state: GameState, currentPlayLog: PlayLogEntry[]): HistoryRoundView[] {
  const completedRounds = state.history.map((round) => ({
    round: round.round,
    tricksTotal: round.tricksTotal ?? round.round,
    trump: round.trump,
    playLog:
      round.playLog && round.playLog.length > 0
        ? round.playLog
        : round.round === state.round
          ? currentPlayLog
          : [],
  }));
  const hasCurrentRoundRecord = state.history.some((round) => round.round === state.round);
  const shouldShowCurrentRound =
    state.round > 0 &&
    state.trumpCard != null &&
    !hasCurrentRoundRecord &&
    state.phase !== "lobby" &&
    state.phase !== "match-end";

  const rounds = shouldShowCurrentRound
    ? [
        ...completedRounds,
        {
          round: state.round,
          tricksTotal: state.tricksTotal,
          trump: state.trumpCard,
          playLog: currentPlayLog,
        },
      ]
    : completedRounds;

  return [...rounds].sort((a, b) => b.round - a.round);
}

function ModalCloseButton({
  label,
  onClose,
}: {
  label: string;
  onClose: () => void;
}) {
  return (
    <button type="button" className="gb-history-close" aria-label={label} onClick={onClose}>
      <svg viewBox="0 0 48 48" aria-hidden="true" focusable="false">
        <circle className="gb-history-close-disc" cx="24" cy="24" r="22" />
        <path
          className="gb-history-close-mark"
          d="M16.5 16.5L31.5 31.5M31.5 16.5L16.5 31.5"
        />
      </svg>
    </button>
  );
}

const AbandonMatchModal = memo(function AbandonMatchModal({
  titleId,
  bodyId,
  willUseChampionReplacement,
  onCancel,
  onConfirm,
}: {
  titleId: string;
  bodyId: string;
  willUseChampionReplacement: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  const eyebrow = willUseChampionReplacement ? "Leave table" : "Quit match";
  const title = willUseChampionReplacement ? "Leave this table?" : "Abandon this match?";
  const body = willUseChampionReplacement
    ? "Champion will take over your seat. You can reclaim it later by joining with the invite code."
    : "Your current table will close and progress from this match will be lost.";
  const confirmLabel = willUseChampionReplacement ? "Leave table" : "Quit match";

  return (
    <motion.div
      className="gb-history-overlay gb-abandon-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={exitTransition}
      onClick={onCancel}
    >
      <motion.section
        className="gb-history-modal gb-abandon-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        initial={{ opacity: 0, transform: "translateY(10px) scale(0.97)" }}
        animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
        exit={{ opacity: 0, transform: "translateY(8px) scale(0.985)" }}
        transition={stateTransition}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="gb-abandon-mark" aria-hidden="true">
          <Icon name="warning" size={22} />
        </div>
        <div className="gb-abandon-copy">
          <div className="eyebrow">{eyebrow}</div>
          <h2 id={titleId}>{title}</h2>
          <p id={bodyId}>{body}</p>
        </div>
        <div className="gb-abandon-actions">
          <button type="button" className="gb-abandon-btn secondary" onClick={onCancel}>
            Stay
          </button>
          <button type="button" className="gb-abandon-btn danger" onClick={onConfirm} autoFocus>
            {confirmLabel}
          </button>
        </div>
      </motion.section>
    </motion.div>
  );
});

const LeaderboardModal = memo(function LeaderboardModal({
  state,
  titleId,
  onClose,
  ratingsBySeat,
}: {
  state: GameState;
  titleId: string;
  onClose: () => void;
  ratingsBySeat?: Record<string, SeatRating> | null;
}) {
  const cumulative = useMemo(() => cumulativeScores(state), [state]);
  const ranked = useMemo(
    () =>
      state.players
        .map((player, playerIndex) => ({
          player,
          playerIndex,
          total: cumulative[playerIndex] ?? 0,
          bid: state.bids[playerIndex],
          won: state.won[playerIndex] ?? 0,
        }))
        .sort((a, b) => b.total - a.total || a.playerIndex - b.playerIndex),
    [cumulative, state],
  );

  return (
    <motion.div
      className="gb-history-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={exitTransition}
      onClick={onClose}
    >
      <motion.section
        className="gb-history-modal gb-leaderboard-modal"
        role="dialog"
        aria-labelledby={titleId}
        initial={{ opacity: 0, transform: "translateY(12px) scale(0.98)" }}
        animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
        exit={{ opacity: 0, transform: "translateY(8px) scale(0.985)" }}
        transition={stateTransition}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="gb-history-head">
          <div>
            <div className="eyebrow">Leaderboard</div>
            <h2 id={titleId}>Standings</h2>
          </div>
          <ModalCloseButton label="Close leaderboard" onClose={onClose} />
        </div>

        <div className="gb-history-summary">
          <span className="mono">
            Hand {state.round}/{state.maxRounds}
          </span>
          <span className="mono">
            Cards played {state.trickIdx}/{state.tricksTotal}
          </span>
        </div>

        <div className="gb-leaderboard-list">
          {ranked.map(({ player, playerIndex, total, bid, won }, rank) => (
            <div
              key={player.id}
              className={"gb-leaderboard-row" + (player.isHuman ? " you" : "")}
            >
              <div className="gb-leaderboard-rank mono">{rank + 1}</div>
              <div className="gb-leaderboard-player">
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {player.name}
                  {ratingsBySeat?.[String(playerIndex)] && (
                    <RatingBadge
                      rating={ratingsBySeat[String(playerIndex)]!.rating}
                      provisional={ratingsBySeat[String(playerIndex)]!.provisional}
                      rankedGamesPlayed={ratingsBySeat[String(playerIndex)]!.rankedGamesPlayed}
                    />
                  )}
                </span>
                <small>{player.isHuman ? "You" : `Seat ${playerIndex + 1}`}</small>
              </div>
              <div className="gb-leaderboard-hand mono">
                bid {bid ?? "-"} · won {won}
              </div>
              <div className="gb-leaderboard-score mono">{total}</div>
            </div>
          ))}
        </div>
      </motion.section>
    </motion.div>
  );
});

const PlayedCardsModal = memo(function PlayedCardsModal({
  state,
  playLog,
  titleId,
  onClose,
}: {
  state: GameState;
  playLog: PlayLogEntry[];
  titleId: string;
  onClose: () => void;
}) {
  const rounds = useMemo(() => historyRoundsForState(state, playLog), [playLog, state]);
  const roundViews = useMemo(
    () =>
      rounds.map((round) => ({
        round,
        groups: latestTricksFirst(round.playLog),
        totalCards: round.tricksTotal * state.players.length,
      })),
    [rounds, state.players.length],
  );
  const latestRound = roundViews[0]?.round ?? null;

  return (
    <motion.div
      className="gb-history-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={exitTransition}
      onClick={onClose}
    >
      <motion.section
        className="gb-history-modal gb-played-history-modal"
        role="dialog"
        aria-labelledby={titleId}
        initial={{ opacity: 0, transform: "translateY(12px) scale(0.98)" }}
        animate={{ opacity: 1, transform: "translateY(0) scale(1)" }}
        exit={{ opacity: 0, transform: "translateY(8px) scale(0.985)" }}
        transition={stateTransition}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="gb-history-head">
          <div>
            <h2 id={titleId}>History</h2>
          </div>
          <div className="gb-history-head-actions">
            <ModalCloseButton label="Close history" onClose={onClose} />
          </div>
        </div>

        <div className="gb-history-summary gb-history-summary-plain">
          <div className="gb-history-summary-copy">
            <span className="mono">
              Latest hand {latestRound?.round ?? state.round}/{state.maxRounds}
            </span>
            <span className="mono">
              {roundViews.length} hand{roundViews.length === 1 ? "" : "s"} shown
            </span>
          </div>
          {latestRound?.trump && (
            <span className="gb-log-trump">
              <CardMark card={latestRound.trump} size="xs" />
            </span>
          )}
        </div>

        <div className="gb-history-list gb-history-rounds">
          {roundViews.length === 0 && <div className="gb-history-empty">No cards played yet</div>}
          {roundViews.map(({ round, groups, totalCards }) => (
            <section key={round.round} className="gb-history-round">
              <div className="gb-history-round-head">
                <div className="gb-history-round-copy">
                  <span className="gb-history-round-title">Hand {round.round}</span>
                  <span className="gb-history-round-meta mono">
                    {round.playLog.length}/{totalCards} cards
                  </span>
                </div>
                {round.trump && (
                  <span className="gb-log-trump">
                    <CardMark card={round.trump} size="xs" />
                  </span>
                )}
              </div>

              {groups.length === 0 ? (
                <div className="gb-history-round-empty">No cards played yet</div>
              ) : (
                <div className="gb-history-trick-list">
                  {groups.map(([trick, plays]) => {
                    const winner = plays.find((entry) => entry.winner);
                    return (
                      <section
                        key={`${round.round}-${trick}`}
                        className={"gb-play-log-trick" + (winner ? " complete" : " current")}
                      >
                        <div className="gb-play-log-trick-head">
                          <span>Trick {trick}</span>
                          <span>{winner ? state.players[winner.playerIdx]?.name : "In play"}</span>
                        </div>

                        <div className="gb-play-log-plays">
                          {plays.map((entry) => {
                            const player = state.players[entry.playerIdx];
                            return (
                              <div
                                key={`${round.round}-${entry.trick}-${entry.order}-${entry.card.key}`}
                                className={"gb-play-log-row" + (entry.winner ? " winner" : "")}
                              >
                                <span className="gb-play-order mono">{entry.order}</span>
                                <span className="gb-play-player">{player?.name ?? "Player"}</span>
                                <span
                                  className={"gb-play-card-chip mono " + (isRed(entry.card.s) ? "red" : "black")}
                                  aria-label={`${rankLabel(entry.card)} of ${SUIT_NAME[entry.card.s]}`}
                                >
                                  {cardLabel(entry.card)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </section>
          ))}
        </div>
      </motion.section>
    </motion.div>
  );
});
