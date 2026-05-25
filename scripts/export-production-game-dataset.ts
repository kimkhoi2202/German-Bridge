import { execFileSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { createObservation } from "../src/lib/botObservation";
import type { Personality } from "../src/lib/bot";
import type { Card } from "../src/lib/cards";
import { placeBid, playCard, settleTrick, type GameState, type Player, type RoundRecord } from "../src/lib/game";
import { examplesToJsonl, serializeCard, serializeObservation, type TrainingExample } from "../src/lib/ai/dataset";
import { ranksFromScores } from "../src/lib/ai/ratings";
import { score } from "../src/lib/scoring";
import { numberArg, parseArgs, stringArg } from "./ai-cli";

type ParticipantDoc = {
  seatIdx: number;
  kind: "human" | "bot";
  userId?: string;
  username?: string;
  name: string;
  personality: Personality;
};

type GameDoc = {
  _id: string;
  decks: number;
  playerCount: number;
  startingTricksPerHand?: number;
  tricksPerHand: number;
  maxRounds: number;
  status: string;
  winnerSeatIdx?: number;
};

type GameStateDoc = {
  state: GameState;
};

type ProductionPayload = {
  game: GameDoc;
  participants: ParticipantDoc[];
  gameState: GameStateDoc | null;
};

type ExportStats = {
  humanBidExamples: number;
  humanPlayExamples: number;
  correctedBotBidExamples: number;
  repeatedExamples: number;
};

const DEFAULT_GAME_ID = "kh75sm60gsc78vnrpm7tq5dz5h875zyj";

async function main() {
  const args = parseArgs();
  const gameId = stringArg(args, "game-id", DEFAULT_GAME_ID);
  const out = resolve(
    stringArg(
      args,
      "out",
      `ai-data/production-human-6p-champion-full-${gameId}.bidfix-v1.jsonl`,
    ),
  );
  const manifestOut = resolve(stringArg(args, "manifest", out.replace(/\.jsonl$/u, ".manifest.json")));
  const humanRepeat = numberArg(args, "human-repeat", 20);
  const winnerRepeat = numberArg(args, "winner-repeat", 50);
  const correctedBotBidRepeat = numberArg(args, "corrected-bot-bid-repeat", 120);

  const payload = fetchProductionGame(gameId);
  const { game, gameState } = payload;
  if (game.status !== "completed") {
    throw new Error(`Expected completed game ${gameId}, got status=${game.status}`);
  }
  if (!gameState) {
    throw new Error(`No gameStates document found for ${gameId}`);
  }

  const participants = payload.participants.toSorted((a, b) => a.seatIdx - b.seatIdx);
  if (participants.length !== game.playerCount) {
    throw new Error(`Expected ${game.playerCount} participants, got ${participants.length}`);
  }
  participants.forEach((participant, index) => {
    if (participant.seatIdx !== index) {
      throw new Error(`Participants must cover contiguous seats; expected seat ${index}, got ${participant.seatIdx}`);
    }
  });

  const players = participants.map(toPlayer);
  const humanSeats = new Set(participants.filter((p) => p.kind === "human").map((p) => p.seatIdx));
  const botSeats = new Set(participants.filter((p) => p.kind === "bot").map((p) => p.seatIdx));
  const winnerSeatIdx = game.winnerSeatIdx ?? winningSeat(cumulativeScores(gameState.state.history, game.playerCount));
  const finalScores = cumulativeScores(gameState.state.history, game.playerCount);
  const finalRanks = ranksFromScores(finalScores);
  const examples: TrainingExample[] = [];
  const stats: ExportStats = {
    humanBidExamples: 0,
    humanPlayExamples: 0,
    correctedBotBidExamples: 0,
    repeatedExamples: 0,
  };

  let history: RoundRecord[] = [];
  let decisionIndex = 0;

  for (const round of gameState.state.history) {
    const state = roundInitialState({
      game,
      players,
      history,
      round,
    });

    let replay = state;
    for (let offset = 0; offset < players.length; offset += 1) {
      const playerIdx = (round.dealerIdx + offset) % players.length;
      const actualBid = round.bids[playerIdx] ?? 0;
      const won = round.won[playerIdx] ?? 0;
      const observation = createObservation(replay, playerIdx);
      const legalBids = new Set(observation.legalBids);

      if (humanSeats.has(playerIdx)) {
        appendRepeatedExample(
          examples,
          createBidExample({
            gameId,
            decisionIndex: decisionIndex++,
            playerIdx,
            policyId: `production-human:${participants[playerIdx].username ?? participants[playerIdx].name}`,
            round,
            observation,
            action: actualBid,
            finalScores,
            finalRanks,
            winnerSeatIdx,
            outcomeBid: actualBid,
            outcomeWon: won,
            adjustedFinalScore: finalScores[playerIdx],
            valueBaseFinalScore: finalScores[playerIdx],
          }),
          playerIdx === winnerSeatIdx ? winnerRepeat : humanRepeat,
        );
        stats.humanBidExamples += 1;
      }

      if (botSeats.has(playerIdx) && actualBid !== won && legalBids.has(won)) {
        const adjustedFinalScore = finalScores[playerIdx] + score(won, won) - score(actualBid, won);
        const adjustedScores = [...finalScores];
        adjustedScores[playerIdx] = adjustedFinalScore;
        const adjustedRanks = ranksFromScores(adjustedScores);
        appendRepeatedExample(
          examples,
          createBidExample({
            gameId,
            decisionIndex: decisionIndex++,
            playerIdx,
            policyId: `production-bot-corrected-bid:${participants[playerIdx].name}`,
            round,
            observation,
            action: won,
            finalScores: adjustedScores,
            finalRanks: adjustedRanks,
            winnerSeatIdx: winningSeat(adjustedScores),
            outcomeBid: won,
            outcomeWon: won,
            adjustedFinalScore,
            valueBaseFinalScore: finalScores[playerIdx],
          }),
          correctedBotBidRepeat,
        );
        stats.correctedBotBidExamples += 1;
      }

      replay = placeBid(replay, playerIdx, actualBid);
    }

    const plays = [...(round.playLog ?? [])].sort((a, b) => a.trick - b.trick || a.order - b.order);
    for (const play of plays) {
      const observation = createObservation(replay, play.playerIdx);
      if (humanSeats.has(play.playerIdx)) {
        const playDecisionIndex = decisionIndex++;
        appendRepeatedExample(
          examples,
          {
            id: `${gameId}:decision:${playDecisionIndex}`,
            matchIndex: 0,
            decisionIndex: playDecisionIndex,
            seed: gameId,
            kind: "play",
            policyId: `production-human:${participants[play.playerIdx].username ?? participants[play.playerIdx].name}`,
            playerIdx: play.playerIdx,
            round: round.round,
            trick: play.trick,
            order: play.order,
            observation: serializeObservation(observation),
            action: serializeCard(play.card),
            outcome: {
              finalScore: finalScores[play.playerIdx],
              finalRank: finalRanks[play.playerIdx],
              winner: winnerSeatIdx === play.playerIdx,
              bid: round.bids[play.playerIdx] ?? 0,
              won: round.won[play.playerIdx] ?? 0,
              madeBid: (round.bids[play.playerIdx] ?? 0) === (round.won[play.playerIdx] ?? 0),
            },
          },
          play.playerIdx === winnerSeatIdx ? winnerRepeat : humanRepeat,
        );
        stats.humanPlayExamples += 1;
      }

      replay = playCard(replay, play.playerIdx, play.card);
      if (replay.phase === "trick-end") {
        replay = settleTrick(replay);
      }
    }

    const replayedRound = replay.history.at(-1);
    if (!replayedRound || JSON.stringify(replayedRound.bids) !== JSON.stringify(round.bids)) {
      throw new Error(`Replay failed to reproduce bids for round ${round.round}`);
    }
    if (JSON.stringify(replayedRound.won) !== JSON.stringify(round.won)) {
      throw new Error(`Replay failed to reproduce won counters for round ${round.round}`);
    }
    history = replay.history;
  }

  stats.repeatedExamples = examples.length;
  await mkdir(dirname(out), { recursive: true });
  await mkdir(dirname(manifestOut), { recursive: true });

  const stream = createWriteStream(out, { encoding: "utf8" });
  try {
    await writeAll(stream, examplesToJsonl(examples));
  } finally {
    stream.end();
    await once(stream, "finish");
  }

  const manifest = {
    created_by: "export-production-game-dataset",
    gameId,
    source: "convex-production",
    out,
    examples: examples.length,
    stats,
    repeatPolicy: {
      humanRepeat,
      winnerRepeat,
      correctedBotBidRepeat,
    },
    participants: participants.map((p) => ({
      seatIdx: p.seatIdx,
      kind: p.kind,
      username: p.username,
      name: p.name,
      personality: p.personality,
    })),
    finalScores,
    finalRanks,
    winnerSeatIdx,
    config: {
      decks: game.decks,
      playerCount: game.playerCount,
      startingTricksPerHand: game.startingTricksPerHand ?? 1,
      tricksPerHand: game.tricksPerHand,
      maxRounds: game.maxRounds,
    },
  };
  await writeFile(manifestOut, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  console.log(JSON.stringify({ out, manifest: manifestOut, examples: examples.length, stats }, null, 2));
}

function fetchProductionGame(gameId: string): ProductionPayload {
  const inlineQuery = `
    const gameId = ${JSON.stringify(gameId)};
    const game = await ctx.db.get(gameId);
    if (!game) throw new Error("Game not found: " + gameId);
    const participants = await ctx.db
      .query("gameParticipants")
      .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
      .collect();
    const gameState = await ctx.db
      .query("gameStates")
      .withIndex("by_gameId", (q) => q.eq("gameId", gameId))
      .first();
    return { game, participants, gameState };
  `;
  const output = execFileSync(
    "pnpm",
    ["exec", "convex", "run", "--prod", "--inline-query", inlineQuery],
    {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "inherit"],
    },
  );
  return JSON.parse(output) as ProductionPayload;
}

function toPlayer(participant: ParticipantDoc): Player {
  return {
    id: participant.userId ?? `bot-seat-${participant.seatIdx}`,
    name: participant.name,
    isHuman: participant.kind === "human",
    personality: participant.personality,
  };
}

function roundInitialState({
  game,
  players,
  history,
  round,
}: {
  game: GameDoc;
  players: Player[];
  history: RoundRecord[];
  round: RoundRecord;
}): GameState {
  const hands = players.map((_, playerIdx) =>
    (round.playLog ?? [])
      .filter((entry) => entry.playerIdx === playerIdx)
      .sort((a, b) => a.trick - b.trick || a.order - b.order)
      .map((entry) => entry.card),
  );
  const leadIdx = (round.dealerIdx + 1) % players.length;
  return {
    players,
    decks: game.decks,
    tricksPerHand: game.tricksPerHand,
    startingTricksPerHand: game.startingTricksPerHand ?? 1,
    maxRounds: game.maxRounds,
    phase: "bidding",
    round: round.round,
    dealerIdx: round.dealerIdx,
    history,
    hands,
    trumpCard: round.trump,
    tricksTotal: round.tricksTotal ?? hands[0]?.length ?? round.round,
    bids: Array(players.length).fill(null),
    bidTurn: round.dealerIdx,
    won: Array(players.length).fill(0),
    trickIdx: 0,
    currentTrick: [],
    playLog: [],
    leadIdx,
    turnIdx: leadIdx,
    trickWinner: null,
  };
}

function createBidExample({
  gameId,
  decisionIndex,
  playerIdx,
  policyId,
  round,
  observation,
  action,
  finalScores,
  finalRanks,
  winnerSeatIdx,
  outcomeBid,
  outcomeWon,
  adjustedFinalScore,
  valueBaseFinalScore,
}: {
  gameId: string;
  decisionIndex: number;
  playerIdx: number;
  policyId: string;
  round: RoundRecord;
  observation: ReturnType<typeof createObservation>;
  action: number;
  finalScores: number[];
  finalRanks: number[];
  winnerSeatIdx: number;
  outcomeBid: number;
  outcomeWon: number;
  adjustedFinalScore: number;
  valueBaseFinalScore: number;
}): TrainingExample {
  const actualBid = round.bids[playerIdx] ?? 0;
  const won = round.won[playerIdx] ?? 0;
  return {
    id: `${gameId}:decision:${decisionIndex}`,
    matchIndex: 0,
    decisionIndex,
    seed: gameId,
    kind: "bid",
    policyId,
    playerIdx,
    round: round.round,
    trick: 0,
    order: bidOrder(round.dealerIdx, playerIdx, observation.playerCount),
    observation: serializeObservation(observation),
    action,
    actionValueTargets: observation.legalBids.map((bid) => ({
      action: bid,
      value: valueBaseFinalScore + score(bid, won) - score(actualBid, won),
    })),
    outcome: {
      finalScore: adjustedFinalScore,
      finalRank: finalRanks[playerIdx],
      winner: winnerSeatIdx === playerIdx,
      bid: outcomeBid,
      won: outcomeWon,
      madeBid: outcomeBid === outcomeWon,
    },
  };
}

function appendRepeatedExample(examples: TrainingExample[], example: TrainingExample, repeat: number): void {
  const count = Math.max(1, Math.trunc(repeat));
  for (let i = 0; i < count; i += 1) {
    examples.push({
      ...example,
      id: `${example.id}:rep:${i}`,
    });
  }
}

function cumulativeScores(history: readonly RoundRecord[], playerCount: number): number[] {
  return Array.from({ length: playerCount }, (_, playerIdx) =>
    history.reduce((total, round) => total + (round.scores[playerIdx] ?? 0), 0),
  );
}

function winningSeat(scores: readonly number[]): number {
  let bestIdx = 0;
  for (let i = 1; i < scores.length; i += 1) {
    if (scores[i] > scores[bestIdx]) bestIdx = i;
  }
  return bestIdx;
}

function bidOrder(dealerIdx: number, playerIdx: number, playerCount: number): number {
  return ((playerIdx - dealerIdx + playerCount) % playerCount) + 1;
}

async function writeAll(stream: NodeJS.WritableStream, chunk: string): Promise<void> {
  if (!stream.write(chunk)) {
    await once(stream, "drain");
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
