import { describe, expect, it } from "vitest";
import { type Card } from "../cards";
import { createObservation } from "../botObservation";
import { initialState, startRound, type GameState, type Player } from "../game";
import { createSeededRng } from "./rng";
import { createRolloutSearchPolicy } from "./policies";

const C = (r: string, s: string, d = 0, suffix = "test"): Card => ({
  r: r as Card["r"],
  s: s as Card["s"],
  d,
  key: `${r}${s}-${d}-${suffix}`,
});

function players(n: number): Player[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    name: `P${i}`,
    isHuman: false,
    personality: "mixed",
  }));
}

describe("rollout policy", () => {
  it("does not change its decision when only hidden opponent cards change", () => {
    const initial = initialState({
      players: players(4),
      decks: 2,
      tricksPerHand: 4,
      maxRounds: 4,
    });
    const dealt = startRound({ ...initial, round: 3 }, createSeededRng("policy-no-cheat").next);
    const state: GameState = {
      ...dealt,
      phase: "playing",
      bids: [1, 2, 1, 0],
      won: [0, 0, 0, 0],
      turnIdx: 1,
      currentTrick: [],
      playLog: [],
    };
    const changedHidden: GameState = {
      ...state,
      hands: state.hands.map((hand, idx) =>
        idx === 1
          ? hand
          : hand.map((_, cardIdx) =>
              C(
                cardIdx % 2 === 0 ? "A" : "2",
                idx % 2 === 0 ? "s" : "d",
                cardIdx % 2,
                `hidden-${idx}-${cardIdx}`,
              ),
            ),
      ),
    };
    const policy = createRolloutSearchPolicy({ rolloutsPerMove: 3, depthTricks: 1 });
    const first = policy.play({
      state,
      playerIdx: 1,
      rng: createSeededRng("same-rollout"),
    });
    const second = policy.play({
      state: changedHidden,
      playerIdx: 1,
      rng: createSeededRng("same-rollout"),
    });

    expect(second.key).toBe(first.key);
  });

  it("exposes rollout scores for legal card actions", () => {
    const initial = initialState({
      players: players(4),
      decks: 2,
      tricksPerHand: 4,
      maxRounds: 4,
    });
    const dealt = startRound({ ...initial, round: 3 }, createSeededRng("policy-score-actions").next);
    const state: GameState = {
      ...dealt,
      phase: "playing",
      bids: [1, 2, 1, 0],
      won: [0, 0, 0, 0],
      turnIdx: 1,
      currentTrick: [],
      playLog: [],
    };
    const policy = createRolloutSearchPolicy({ rolloutsPerMove: 2, depthTricks: 1 });
    const scored = policy.scorePlayActions?.({
      state,
      playerIdx: 1,
      rng: createSeededRng("same-score-rollout"),
    });
    const selected = policy.play({
      state,
      playerIdx: 1,
      rng: createSeededRng("same-score-rollout"),
    });

    expect(scored?.length).toBe(createObservation(state, 1).legalCards.length);
    expect(scored?.[0]?.action.key).toBe(selected.key);
    expect(scored?.every((entry) => Number.isFinite(entry.score))).toBe(true);
  });

  it("can restrict rollout card scoring to a progressive candidate subset", () => {
    const initial = initialState({
      players: players(4),
      decks: 2,
      tricksPerHand: 4,
      maxRounds: 4,
    });
    const dealt = startRound({ ...initial, round: 3 }, createSeededRng("policy-card-subset").next);
    const state: GameState = {
      ...dealt,
      phase: "playing",
      bids: [1, 2, 1, 0],
      won: [0, 0, 0, 0],
      turnIdx: 1,
      currentTrick: [],
      playLog: [],
    };
    const legalCards = createObservation(state, 1).legalCards;
    const candidateCardKeys = legalCards.slice(0, 2).map((card) => card.key);
    const policy = createRolloutSearchPolicy({
      rolloutsPerMove: 2,
      depthTricks: 1,
      candidateCardKeys,
    });
    const scored = policy.scorePlayActions?.({
      state,
      playerIdx: 1,
      rng: createSeededRng("subset-card-rollout"),
    });

    expect(scored?.map((entry) => entry.action.key).sort()).toEqual([...candidateCardKeys].sort());
  });

  it("uses exact endgame scoring when the sampled hand is small enough", () => {
    const win = C("A", "s", 0, "target-win");
    const lose = C("2", "c", 0, "target-lose");
    const state: GameState = {
      ...initialState({
        players: players(4),
        decks: 2,
        tricksPerHand: 1,
        maxRounds: 1,
      }),
      phase: "playing",
      round: 1,
      dealerIdx: 0,
      hands: [[], [], [win, lose], []],
      trumpCard: C("5", "s", 0, "trump"),
      tricksTotal: 1,
      bids: [0, 0, 1, 0],
      bidTurn: 0,
      won: [0, 0, 0, 0],
      trickIdx: 0,
      currentTrick: [
        { playerIdx: 3, card: C("K", "h", 0, "lead") },
        { playerIdx: 0, card: C("3", "h", 0, "follow-0") },
        { playerIdx: 1, card: C("4", "h", 0, "follow-1") },
      ],
      playLog: [],
      leadIdx: 3,
      turnIdx: 2,
      trickWinner: null,
    };
    const policy = createRolloutSearchPolicy({
      rolloutsPerMove: 1,
      depthTricks: 1,
      utilityMode: "scored",
      useEndgameSolver: true,
      endgameMaxCardsPerPlayer: 2,
      endgameMaxNodes: 1_000,
    });

    const scored = policy.scorePlayActions?.({
      state,
      playerIdx: 2,
      rng: createSeededRng("exact-endgame"),
    });

    expect(scored?.[0]?.action.key).toBe(win.key);
    expect(scored?.[0]?.score).toBeGreaterThan(scored?.[1]?.score ?? Number.NEGATIVE_INFINITY);
  });

  it("can search bids without reading hidden opponent cards", () => {
    const initial = initialState({
      players: players(4),
      decks: 2,
      tricksPerHand: 4,
      maxRounds: 4,
    });
    const dealt = startRound({ ...initial, round: 3 }, createSeededRng("bid-policy-no-cheat").next);
    const state: GameState = {
      ...dealt,
      phase: "bidding",
      bids: [null, null, null, null],
      bidTurn: 1,
    };
    const changedHidden: GameState = {
      ...state,
      hands: state.hands.map((hand, idx) =>
        idx === 1
          ? hand
          : hand.map((_, cardIdx) =>
              C(
                cardIdx % 2 === 0 ? "K" : "4",
                idx % 2 === 0 ? "h" : "c",
                cardIdx % 2,
                `bid-hidden-${idx}-${cardIdx}`,
              ),
            ),
      ),
    };
    const policy = createRolloutSearchPolicy({
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 2,
      bidDepthTricks: 1,
      depthTricks: 1,
    });
    const first = policy.bid({
      state,
      playerIdx: 1,
      rng: createSeededRng("same-bid-rollout"),
    });
    const second = policy.bid({
      state: changedHidden,
      playerIdx: 1,
      rng: createSeededRng("same-bid-rollout"),
    });

    expect(createObservation(state, 1).legalBids).toContain(first);
    expect(second).toBe(first);
  });

  it("can restrict rollout bid scoring to a progressive candidate subset", () => {
    const initial = initialState({
      players: players(4),
      decks: 2,
      tricksPerHand: 4,
      maxRounds: 4,
    });
    const dealt = startRound({ ...initial, round: 3 }, createSeededRng("bid-policy-subset").next);
    const state: GameState = {
      ...dealt,
      phase: "bidding",
      bids: [null, null, null, null],
      bidTurn: 1,
    };
    const candidateBids = createObservation(state, 1).legalBids.slice(0, 2);
    const policy = createRolloutSearchPolicy({
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 2,
      bidDepthTricks: 1,
      depthTricks: 1,
      candidateBids,
    });
    const scored = policy.scoreBidActions?.({
      state,
      playerIdx: 1,
      rng: createSeededRng("subset-bid-rollout"),
    });

    expect(scored?.map((entry) => entry.action).sort()).toEqual([...candidateBids].sort());
  });

  it("discounts high rollout bids when earlier seats have bid above their fair share", () => {
    const initial = initialState({
      players: players(6),
      decks: 2,
      tricksPerHand: 6,
      maxRounds: 6,
    });
    const dealt = startRound({ ...initial, round: 6 }, createSeededRng("bid-policy-table-pressure").next);
    const highPressureState: GameState = {
      ...dealt,
      phase: "bidding",
      bids: [3, 3, 3, null, null, null],
      bidTurn: 3,
    };
    const lowPressureState: GameState = {
      ...highPressureState,
      bids: [0, 0, 0, null, null, null],
    };
    const policy = createRolloutSearchPolicy({
      rolloutsPerMove: 0,
      bidRolloutsPerCandidate: 2,
      bidDepthTricks: 1,
      depthTricks: 1,
      candidateBids: [1, 3],
    });

    const highPressureBest = policy.scoreBidActions?.({
      state: highPressureState,
      playerIdx: 3,
      rng: createSeededRng("same-table-pressure-bids"),
    })?.[0]?.action;
    const lowPressureBest = policy.scoreBidActions?.({
      state: lowPressureState,
      playerIdx: 3,
      rng: createSeededRng("same-table-pressure-bids"),
    })?.[0]?.action;

    expect(highPressureBest).toBeDefined();
    expect(lowPressureBest).toBeDefined();
    expect(highPressureBest!).toBeLessThanOrEqual(lowPressureBest!);
  });
});
