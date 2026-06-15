"use client";

import { useEffect, useState } from "react";
import type { Doc } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/base/buttons/button";
import { Icon } from "@/components/Icon";
import { maxTricks } from "@/lib/cards";
import {
  physicalDealerForHand,
  physicalHandCount,
  physicalHandSizeForNumber,
  sortedPhysicalDisplayOrder,
  type PhysicalScoreSheetConfig,
} from "@/lib/physicalScore";
import { describeScore, score } from "@/lib/scoring";
import { sanitizePlayerName } from "@/lib/hardening";

export type ScorekeeperPayload = {
  sheet: Doc<"physicalScoreSheets">;
  hands: Doc<"physicalScoreHands">[];
  totals: number[];
  rankedOrder: number[];
  nextHandNumber: number;
  maxHands: number;
};

export type CreateScoreSheetInput = Pick<
  PhysicalScoreSheetConfig,
  "playerNames" | "decks" | "startingTricksPerHand" | "tricksPerHand" | "initialDealerIdx"
>;

type ScorekeeperScreenProps = {
  active: ScorekeeperPayload | null | undefined;
  onCreateSheet: (input: CreateScoreSheetInput) => Promise<unknown>;
  onRecordHand: (input: { sheetId: Doc<"physicalScoreSheets">["_id"]; bids: number[]; won: number[] }) => Promise<unknown>;
  onUndoLastHand: (sheetId: Doc<"physicalScoreSheets">["_id"]) => Promise<unknown>;
  onUpdateDisplayOrder: (input: {
    sheetId: Doc<"physicalScoreSheets">["_id"];
    displayOrder: number[];
  }) => Promise<unknown>;
  onFinishSheet: (sheetId: Doc<"physicalScoreSheets">["_id"]) => Promise<unknown>;
};

type Tab = "enter" | "scores";

const DEFAULT_NAMES = ["You", "Lina", "Marco", "Nina"];

export function ScorekeeperScreen({
  active,
  onCreateSheet,
  onRecordHand,
  onUndoLastHand,
  onUpdateDisplayOrder,
  onFinishSheet,
}: ScorekeeperScreenProps) {
  const [tab, setTab] = useState<Tab>("enter");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (active === undefined) {
    return (
      <div className="gb-scorekeeper-page">
        <div className="gb-scorekeeper-loading">Loading scorekeeper</div>
      </div>
    );
  }

  return (
    <div className="gb-scorekeeper-page">
      {active ? (
        <ActiveScorekeeper
          active={active}
          tab={tab}
          setTab={setTab}
          busy={busy}
          setBusy={setBusy}
          error={error}
          setError={setError}
          onRecordHand={onRecordHand}
          onUndoLastHand={onUndoLastHand}
          onUpdateDisplayOrder={onUpdateDisplayOrder}
          onFinishSheet={onFinishSheet}
        />
      ) : (
        <SetupScorekeeper
          busy={busy}
          error={error}
          setBusy={setBusy}
          setError={setError}
          onCreateSheet={onCreateSheet}
        />
      )}
    </div>
  );
}

function SetupScorekeeper({
  busy,
  error,
  setBusy,
  setError,
  onCreateSheet,
}: {
  busy: string | null;
  error: string | null;
  setBusy: (busy: string | null) => void;
  setError: (error: string | null) => void;
  onCreateSheet: ScorekeeperScreenProps["onCreateSheet"];
}) {
  const [playerCount, setPlayerCount] = useState(4);
  const [playerNames, setPlayerNames] = useState(DEFAULT_NAMES);
  const [decks, setDecks] = useState(1);
  const maxHandLimit = maxTricks(playerCount, decks);
  const [startingTricksPerHand, setStartingTricksPerHand] = useState(1);
  const [tricksPerHand, setTricksPerHand] = useState(Math.min(10, maxHandLimit));
  const [initialDealerIdx, setInitialDealerIdx] = useState(0);

  useEffect(() => {
    setPlayerNames((names) =>
      Array.from({ length: playerCount }, (_, index) =>
        names[index] ?? DEFAULT_NAMES[index] ?? `Player ${index + 1}`,
      ),
    );
    setInitialDealerIdx((dealer) => Math.min(dealer, playerCount - 1));
  }, [playerCount]);

  useEffect(() => {
    setTricksPerHand((value) => Math.min(value, maxHandLimit));
    setStartingTricksPerHand((value) => Math.min(value, tricksPerHand, maxHandLimit));
  }, [maxHandLimit, tricksPerHand]);

  async function create() {
    setBusy("create");
    setError(null);
    try {
      await onCreateSheet({
        playerNames,
        decks,
        startingTricksPerHand,
        tricksPerHand,
        initialDealerIdx,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create score sheet");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="gb-scorekeeper-setup">
      <div className="gb-scorekeeper-setup-panel">
        <div className="gb-scorekeeper-setup-grid">
          <SetupStepper label="Players" value={playerCount} min={3} max={12} onChange={setPlayerCount} />
          <SetupStepper label="Decks" value={decks} min={1} max={4} onChange={setDecks} />
          <SetupStepper
            label="Starting hand"
            value={startingTricksPerHand}
            min={1}
            max={tricksPerHand}
            onChange={setStartingTricksPerHand}
          />
          <SetupStepper
            label="Max hand"
            value={tricksPerHand}
            min={startingTricksPerHand}
            max={maxHandLimit}
            onChange={setTricksPerHand}
            hint={`max ${maxHandLimit}`}
          />
        </div>

        <div className="gb-scorekeeper-name-list">
          {playerNames.map((name, index) => (
            <label key={index} className="gb-scorekeeper-name-row">
              <span>Seat {index + 1}</span>
              <input
                value={name}
                onChange={(event) => {
                  const next = [...playerNames];
                  next[index] = event.target.value;
                  setPlayerNames(next);
                }}
                onBlur={(event) => {
                  const next = [...playerNames];
                  next[index] = sanitizePlayerName(event.target.value, `Player ${index + 1}`);
                  setPlayerNames(next);
                }}
              />
              <button
                type="button"
                className={initialDealerIdx === index ? "on" : ""}
                onClick={() => setInitialDealerIdx(index)}
              >
                Dealer
              </button>
            </label>
          ))}
        </div>

        <div className="gb-scorekeeper-setup-foot">
          <div className="mono">
            {physicalHandCount({ startingTricksPerHand, tricksPerHand })} hands, {startingTricksPerHand}-
            {tricksPerHand} cards
          </div>
          <Button size="md" isLoading={busy === "create"} showTextWhileLoading onClick={create}>
            Start scoring
          </Button>
        </div>
        {error && <div className="gb-scorekeeper-error">{error}</div>}
      </div>
    </section>
  );
}

function ActiveScorekeeper({
  active,
  tab,
  setTab,
  busy,
  setBusy,
  error,
  setError,
  onRecordHand,
  onUndoLastHand,
  onUpdateDisplayOrder,
  onFinishSheet,
}: {
  active: ScorekeeperPayload;
  tab: Tab;
  setTab: (tab: Tab) => void;
  busy: string | null;
  setBusy: (busy: string | null) => void;
  error: string | null;
  setError: (error: string | null) => void;
  onRecordHand: ScorekeeperScreenProps["onRecordHand"];
  onUndoLastHand: ScorekeeperScreenProps["onUndoLastHand"];
  onUpdateDisplayOrder: ScorekeeperScreenProps["onUpdateDisplayOrder"];
  onFinishSheet: ScorekeeperScreenProps["onFinishSheet"];
}) {
  const playerCount = active.sheet.playerNames.length;
  const nextHandNumber = Math.min(active.hands.length + 1, active.maxHands);
  const hasAllHands = active.hands.length >= active.maxHands;
  const handSize = physicalHandSizeForNumber(nextHandNumber, active.sheet);
  const dealerIdx = physicalDealerForHand(nextHandNumber, active.sheet);
  const [bids, setBids] = useState(() => Array(playerCount).fill(0) as number[]);
  const [won, setWon] = useState(() => Array(playerCount).fill(0) as number[]);
  const [focusedPlayer, setFocusedPlayer] = useState(0);

  useEffect(() => {
    setBids(Array(playerCount).fill(0));
    setWon(Array(playerCount).fill(0));
    setFocusedPlayer(0);
  }, [active.sheet._id, active.hands.length, playerCount]);

  const wonTotal = won.reduce((total, value) => total + value, 0);
  const bidTotal = bids.reduce((total, value) => total + value, 0);
  const wonTotalValid = wonTotal === handSize;
  const bidTotalValid = bidTotal !== handSize;
  const canRecord = !hasAllHands && wonTotalValid && bidTotalValid && busy == null;
  const displayOrder = active.sheet.displayOrder;

  async function run(name: string, action: () => Promise<unknown>) {
    setBusy(name);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="gb-scorekeeper-shell">
      <header className="gb-scorekeeper-top">
        <div>
          <div className="gb-scorekeeper-brand">German Bridge</div>
          <h1 className="display">Scorekeeper</h1>
        </div>
        <div className="gb-scorekeeper-status">
          <span>Hand {Math.min(active.hands.length + 1, active.maxHands)} of {active.maxHands}</span>
          <span>{hasAllHands ? "Complete" : `${handSize} cards`}</span>
          <span>Dealer {active.sheet.playerNames[dealerIdx]}</span>
        </div>
      </header>

      <div className="gb-scorekeeper-tabs" role="tablist" aria-label="Scorekeeper views">
        <button type="button" role="tab" aria-selected={tab === "enter"} onClick={() => setTab("enter")}>
          Enter
        </button>
        <button type="button" role="tab" aria-selected={tab === "scores"} onClick={() => setTab("scores")}>
          Scores
        </button>
      </div>

      <div className="gb-scorekeeper-layout">
        <div className={"gb-scorekeeper-entry-pane" + (tab === "enter" ? " active" : "")}>
          <div className="gb-scorekeeper-section-head">
            <div>
              <div className="eyebrow">Active hand</div>
              <h2>Bid and won</h2>
            </div>
            <div className="gb-scorekeeper-hand-chip mono">
              Bids {bidTotal}/{handSize} · Won {wonTotal}/{handSize}
            </div>
          </div>

          <div className="gb-scorekeeper-entry-list">
            {active.sheet.playerNames.map((name, index) => {
              const delta = score(bids[index] ?? 0, won[index] ?? 0);
              const made = bids[index] === won[index];
              return (
                <div
                  key={index}
                  className={
                    "gb-scorekeeper-entry-row " +
                    (focusedPlayer === index ? "focused " : "") +
                    (made ? "made" : "missed")
                  }
                >
                  <button
                    type="button"
                    className="gb-scorekeeper-player-button"
                    onClick={() => setFocusedPlayer(index)}
                  >
                    <span className="gb-scorekeeper-seat mono">{index + 1}</span>
                    <span>{name}</span>
                    {dealerIdx === index && <span className="gb-scorekeeper-dealer">Dealer</span>}
                  </button>
                  <ScoreStepper
                    label={`${name} bid`}
                    shortLabel="Bid"
                    value={bids[index] ?? 0}
                    max={handSize}
                    onFocus={() => setFocusedPlayer(index)}
                    onChange={(value) => setBids(replaceAt(bids, index, value))}
                  />
                  <ScoreStepper
                    label={`${name} won`}
                    shortLabel="Won"
                    value={won[index] ?? 0}
                    max={handSize}
                    onFocus={() => setFocusedPlayer(index)}
                    onChange={(value) => setWon(replaceAt(won, index, value))}
                  />
                  <div className={"gb-scorekeeper-delta mono " + (delta >= 0 ? "pos" : "neg")}>
                    {delta >= 0 ? "+" : ""}
                    {delta}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="gb-scorekeeper-formula">
            <span>{active.sheet.playerNames[focusedPlayer]}</span>
            <span className="mono">
              {describeScore(bids[focusedPlayer] ?? 0, won[focusedPlayer] ?? 0)}
            </span>
          </div>

          {!bidTotalValid && (
            <div className="gb-scorekeeper-warning">Total bids cannot equal the tricks in the hand.</div>
          )}
          {!wonTotalValid && (
            <div className="gb-scorekeeper-warning">Tricks won must total exactly {handSize} before recording.</div>
          )}
        </div>

        <div className={"gb-scorekeeper-score-pane" + (tab === "scores" ? " active" : "")}>
          <ScoreSurfaces active={active} displayOrder={displayOrder} />
        </div>
      </div>

      {error && <div className="gb-scorekeeper-error">{error}</div>}

      <div className="gb-scorekeeper-actions">
        <Button
          size="md"
          isDisabled={!canRecord}
          isLoading={busy === "record"}
          showTextWhileLoading
          onClick={() => {
            void run("record", () => onRecordHand({ sheetId: active.sheet._id, bids, won }));
          }}
        >
          Record hand
        </Button>
        <button
          type="button"
          className="gb-scorekeeper-action-icon"
          aria-label="Undo last hand"
          disabled={active.hands.length === 0 || busy != null}
          onClick={() => {
            void run("undo", () => onUndoLastHand(active.sheet._id));
          }}
        >
          <Icon name="history" size={18} />
          <span>Undo</span>
        </button>
        <button
          type="button"
          className="gb-scorekeeper-action-icon"
          aria-label="Sort by current total"
          disabled={busy != null}
          onClick={() => {
            const sorted = sortedPhysicalDisplayOrder(active.sheet.displayOrder, active.totals);
            void run("sort", () => onUpdateDisplayOrder({ sheetId: active.sheet._id, displayOrder: sorted }));
          }}
        >
          <Icon name="score" size={18} />
          <span>Sort</span>
        </button>
        <button
          type="button"
          className="gb-scorekeeper-action-icon"
          aria-label="Finish score sheet"
          disabled={busy != null}
          onClick={() => {
            void run("finish", () => onFinishSheet(active.sheet._id));
          }}
        >
          <Icon name="check" size={18} />
          <span>Finish</span>
        </button>
      </div>
    </section>
  );
}

function ScoreSurfaces({ active, displayOrder }: { active: ScorekeeperPayload; displayOrder: number[] }) {
  return (
    <>
      <div className="gb-scorekeeper-leaderboard">
        <div className="gb-scorekeeper-section-head">
          <div>
            <div className="eyebrow">Leaderboard</div>
            <h2>Current totals</h2>
          </div>
          <div className="gb-scorekeeper-rank-note">Manual sort</div>
        </div>
        <div className="gb-scorekeeper-leader-list">
          {displayOrder.map((playerIndex, displayIndex) => {
            const total = active.totals[playerIndex] ?? 0;
            return (
              <div key={playerIndex} className="gb-scorekeeper-leader-row">
                <span className="mono">{displayIndex + 1}</span>
                <strong>{active.sheet.playerNames[playerIndex]}</strong>
                <span className={"mono " + (total >= 0 ? "pos" : "neg")}>
                  {total >= 0 ? "+" : ""}
                  {total}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="gb-scorekeeper-sheet-wrap">
        <div className="gb-scorekeeper-section-head">
          <div>
            <div className="eyebrow">Score sheet</div>
            <h2>Hands</h2>
          </div>
          <div className="mono">{active.hands.length}/{active.maxHands}</div>
        </div>
        <div className="gb-scorekeeper-sheet-scroll">
          {active.hands.length === 0 ? (
            <div className="gb-scorekeeper-empty-sheet">Recorded hands will appear here.</div>
          ) : (
            <div className="gb-scorekeeper-sheet" style={{ ["--hands" as string]: active.hands.length }}>
              <div className="gb-scorekeeper-sheet-head">Player</div>
              {active.hands.map((hand) => (
                <div key={hand._id} className="gb-scorekeeper-sheet-head mono">
                  H{hand.handNumber}
                </div>
              ))}
              <div className="gb-scorekeeper-sheet-head total">Total</div>
              {displayOrder.map((playerIndex) => (
                <ScoreSheetRow key={playerIndex} active={active} playerIndex={playerIndex} />
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function ScoreSheetRow({ active, playerIndex }: { active: ScorekeeperPayload; playerIndex: number }) {
  return (
    <>
      <div className="gb-scorekeeper-sheet-cell name">{active.sheet.playerNames[playerIndex]}</div>
      {active.hands.map((hand) => {
        const delta = hand.scores[playerIndex] ?? 0;
        const made = hand.bids[playerIndex] === hand.won[playerIndex];
        return (
          <div key={hand._id} className={"gb-scorekeeper-sheet-cell entry " + (made ? "made" : "missed")}>
            <span className="mono">{hand.bids[playerIndex]}/{hand.won[playerIndex]}</span>
            <span className={"mono " + (delta >= 0 ? "pos" : "neg")}>
              {delta >= 0 ? "+" : ""}
              {delta}
            </span>
          </div>
        );
      })}
      <div className="gb-scorekeeper-sheet-cell total mono">
        {(active.totals[playerIndex] ?? 0) >= 0 ? "+" : ""}
        {active.totals[playerIndex] ?? 0}
      </div>
    </>
  );
}

function SetupStepper({
  label,
  value,
  min,
  max,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  hint?: string;
}) {
  return (
    <div className="gb-scorekeeper-setup-stepper">
      <div>
        <span>{label}</span>
        {hint && <em>{hint}</em>}
      </div>
      <div>
        <button type="button" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
          -
        </button>
        <input
          value={value}
          inputMode="numeric"
          aria-label={label}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(Math.max(min, Math.min(max, Math.trunc(next))));
          }}
        />
        <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          +
        </button>
      </div>
    </div>
  );
}

function ScoreStepper({
  label,
  shortLabel,
  value,
  max,
  onChange,
  onFocus,
}: {
  label: string;
  shortLabel: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
  onFocus: () => void;
}) {
  return (
    <div className="gb-scorekeeper-stepper">
      <span>{shortLabel}</span>
      <div>
        <button type="button" aria-label={`Decrease ${label}`} disabled={value <= 0} onClick={() => onChange(value - 1)}>
          -
        </button>
        <input
          aria-label={label}
          value={value}
          inputMode="numeric"
          onFocus={onFocus}
          onChange={(event) => {
            const next = Number(event.target.value);
            if (Number.isFinite(next)) onChange(Math.max(0, Math.min(max, Math.trunc(next))));
          }}
        />
        <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
          +
        </button>
      </div>
    </div>
  );
}

function replaceAt(values: number[], index: number, value: number) {
  const next = [...values];
  next[index] = value;
  return next;
}
