import { maxTricks } from "./cards";
import { score } from "./scoring";
import {
  clampDecks,
  clampInteger,
  clampPlayers,
  clampStartingTricksPerHand,
  clampTricksPerHand,
  sanitizePlayerName,
} from "./hardening";

export type PhysicalScoreStatus = "active" | "finished";

export interface PhysicalScoreSheetConfig {
  playerNames: string[];
  decks: number;
  startingTricksPerHand: number;
  tricksPerHand: number;
  initialDealerIdx: number;
  displayOrder: number[];
}

export interface PhysicalScoreHand {
  handNumber: number;
  handSize: number;
  dealerIdx: number;
  bids: number[];
  won: number[];
  scores: number[];
}

export interface PhysicalScoreDraft {
  playerNames: unknown;
  decks: unknown;
  startingTricksPerHand?: unknown;
  tricksPerHand: unknown;
  initialDealerIdx?: unknown;
  displayOrder?: unknown;
}

const DEFAULT_PLAYER_NAMES = ["You", "Lina", "Marco", "Nina"];

export function sanitizePhysicalPlayerNames(value: unknown, fallbackCount = 4): string[] {
  const source = Array.isArray(value) ? value : [];
  const playerCount = clampPlayers(source.length || fallbackCount, 4);
  return Array.from({ length: playerCount }, (_, index) =>
    sanitizePlayerName(source[index], DEFAULT_PLAYER_NAMES[index] ?? `Player ${index + 1}`),
  );
}

export function normalizeDisplayOrder(value: unknown, playerCount: number): number[] {
  const fallback = Array.from({ length: playerCount }, (_, index) => index);
  if (!Array.isArray(value)) return fallback;
  const seen = new Set<number>();
  const picked = value.flatMap((raw) => {
    const index = clampInteger(raw, 0, playerCount - 1, -1);
    if (index < 0 || seen.has(index)) return [];
    seen.add(index);
    return [index];
  });
  for (let index = 0; index < playerCount; index += 1) {
    if (!seen.has(index)) picked.push(index);
  }
  return picked.slice(0, playerCount);
}

export function normalizePhysicalScoreConfig(args: PhysicalScoreDraft): PhysicalScoreSheetConfig {
  const playerNames = sanitizePhysicalPlayerNames(args.playerNames);
  const playerCount = playerNames.length;
  const decks = clampDecks(args.decks, 1);
  const maxHandSize = maxTricks(playerCount, decks);
  const tricksPerHand = clampTricksPerHand(args.tricksPerHand, playerCount, decks, Math.min(10, maxHandSize));
  const startingTricksPerHand = clampStartingTricksPerHand(
    args.startingTricksPerHand,
    tricksPerHand,
    1,
  );
  const initialDealerIdx = clampInteger(args.initialDealerIdx, 0, playerCount - 1, 0);
  return {
    playerNames,
    decks,
    startingTricksPerHand,
    tricksPerHand,
    initialDealerIdx,
    displayOrder: normalizeDisplayOrder(args.displayOrder, playerCount),
  };
}

export function physicalHandCount(config: Pick<PhysicalScoreSheetConfig, "startingTricksPerHand" | "tricksPerHand">) {
  return Math.max(1, config.tricksPerHand - config.startingTricksPerHand + 1);
}

export function physicalHandSizeForNumber(
  handNumber: number,
  config: Pick<PhysicalScoreSheetConfig, "startingTricksPerHand" | "tricksPerHand">,
) {
  const safeHandNumber = Math.max(1, Math.trunc(handNumber));
  return Math.min(config.tricksPerHand, config.startingTricksPerHand + safeHandNumber - 1);
}

export function physicalDealerForHand(
  handNumber: number,
  config: Pick<PhysicalScoreSheetConfig, "initialDealerIdx" | "playerNames">,
) {
  return (config.initialDealerIdx + Math.max(0, Math.trunc(handNumber) - 1)) % config.playerNames.length;
}

export function physicalLastBidderRestriction(
  bids: readonly (number | null)[],
  handSize: number,
): number | null {
  const placed = bids.filter((bid): bid is number => bid != null);
  if (placed.length !== bids.length - 1) return null;
  const sumOthers = placed.reduce((total, bid) => total + bid, 0);
  const restricted = handSize - sumOthers;
  return restricted >= 0 && restricted <= handSize ? restricted : null;
}

export function scorePhysicalHand(args: {
  bids: readonly number[];
  won: readonly number[];
  handSize: number;
  playerCount: number;
}) {
  const bids = sanitizeScoreArray(args.bids, args.playerCount, args.handSize);
  const won = sanitizeScoreArray(args.won, args.playerCount, args.handSize);
  const wonTotal = won.reduce((total, value) => total + value, 0);
  if (wonTotal !== args.handSize) {
    throw new Error(`Tricks won must total ${args.handSize}`);
  }
  return bids.map((bid, index) => score(bid, won[index] ?? 0));
}

export function physicalCumulativeScores(playerCount: number, hands: readonly PhysicalScoreHand[]) {
  return Array.from({ length: playerCount }, (_, playerIndex) =>
    hands.reduce((total, hand) => total + (hand.scores[playerIndex] ?? 0), 0),
  );
}

export function sortedPhysicalDisplayOrder(displayOrder: readonly number[], totals: readonly number[]) {
  return [...displayOrder].sort((a, b) => (totals[b] ?? 0) - (totals[a] ?? 0) || a - b);
}

function sanitizeScoreArray(values: readonly number[], playerCount: number, max: number) {
  if (!Array.isArray(values) || values.length !== playerCount) {
    throw new Error(`Expected ${playerCount} player values`);
  }
  return values.map((value) => {
    if (!Number.isFinite(value) || Math.trunc(value) !== value || value < 0 || value > max) {
      throw new Error(`Values must be whole numbers from 0 to ${max}`);
    }
    return value;
  });
}
