import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Doc } from "../../../../convex/_generated/dataModel";
import { ScorekeeperScreen, type ScorekeeperPayload } from "./ScorekeeperScreen";

function docId(value: string) {
  return value as Doc<"physicalScoreSheets">["_id"];
}

function handId(value: string) {
  return value as Doc<"physicalScoreHands">["_id"];
}

function activePayload(overrides: Partial<ScorekeeperPayload> = {}): ScorekeeperPayload {
  const sheet = {
    _id: docId("sheet1"),
    _creationTime: 1,
    ownerUserId: "user1",
    status: "active",
    playerNames: ["Ava", "Ben", "Cam"],
    decks: 1,
    startingTricksPerHand: 1,
    tricksPerHand: 2,
    initialDealerIdx: 0,
    displayOrder: [0, 1, 2],
    createdAt: 1,
    updatedAt: 1,
  } as Doc<"physicalScoreSheets">;
  return {
    sheet,
    hands: [
      {
        _id: handId("hand1"),
        _creationTime: 2,
        sheetId: sheet._id,
        ownerUserId: "user1",
        handNumber: 1,
        handSize: 1,
        dealerIdx: 0,
        bids: [0, 0, 0],
        won: [1, 0, 0],
        scores: [-1, 10, 10],
        createdAt: 2,
        updatedAt: 2,
      } as Doc<"physicalScoreHands">,
    ],
    totals: [-1, 10, 10],
    rankedOrder: [1, 2, 0],
    nextHandNumber: 2,
    maxHands: 2,
    ...overrides,
  };
}

function renderScreen(active: ScorekeeperPayload | null = activePayload()) {
  return render(
    <ScorekeeperScreen
      active={active}
      onCreateSheet={vi.fn()}
      onRecordHand={vi.fn().mockResolvedValue(null)}
      onUndoLastHand={vi.fn().mockResolvedValue(null)}
      onUpdateDisplayOrder={vi.fn().mockResolvedValue(null)}
      onFinishSheet={vi.fn().mockResolvedValue(null)}
    />,
  );
}

describe("ScorekeeperScreen", () => {
  it("keeps record disabled until won tricks match the hand size", () => {
    renderScreen({
      ...activePayload(),
      hands: [],
      totals: [0, 0, 0],
      nextHandNumber: 1,
    });

    const record = screen.getByRole("button", { name: "Record hand" });
    expect(record).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Increase Ava won" }));
    expect(record).not.toBeDisabled();
  });

  it("does not sort automatically and sends sorted order only on demand", async () => {
    const onUpdateDisplayOrder = vi.fn().mockResolvedValue(null);
    render(
      <ScorekeeperScreen
        active={activePayload()}
        onCreateSheet={vi.fn()}
        onRecordHand={vi.fn()}
        onUndoLastHand={vi.fn()}
        onUpdateDisplayOrder={onUpdateDisplayOrder}
        onFinishSheet={vi.fn()}
      />,
    );

    expect(onUpdateDisplayOrder).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Scores" }));
    const leaderboard = screen.getByText("Current totals").closest(".gb-scorekeeper-leaderboard");
    expect(leaderboard).not.toBeNull();
    expect(within(leaderboard as HTMLElement).getByText("Ava")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Sort by current total" }));
    await waitFor(() => {
      expect(onUpdateDisplayOrder).toHaveBeenCalledWith({
        sheetId: docId("sheet1"),
        displayOrder: [1, 2, 0],
      });
    });
  });

  it("renders setup when there is no active sheet", () => {
    renderScreen(null);
    expect(screen.getByLabelText("Players")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start scoring" })).toBeInTheDocument();
  });
});
