import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BiddingDial } from "./BiddingDial";
import { useMatch } from "@/store/match";
import type { GameState, Player } from "@/lib/game";

const players: Player[] = [
  { id: "you", name: "You", isHuman: true, personality: "mixed" },
  { id: "bot1", name: "Margot", isHuman: false, personality: "mixed" },
  { id: "bot2", name: "Theodore", isHuman: false, personality: "mixed" },
];

function biddingState(partial: Partial<GameState> = {}): GameState {
  return {
    players,
    decks: 1,
    tricksPerHand: 2,
    maxRounds: 1,
    phase: "bidding",
    round: 1,
    dealerIdx: 2,
    history: [],
    hands: [[], [], []],
    trumpCard: { r: "A", s: "s", d: 0, key: "As-0-test" },
    tricksTotal: 2,
    bids: [null, 1, 1],
    bidTurn: 0,
    won: [0, 0, 0],
    trickIdx: 0,
    currentTrick: [],
    playLog: [],
    leadIdx: 0,
    turnIdx: 0,
    trickWinner: null,
    ...partial,
  };
}

beforeEach(() => {
  useMatch.setState({ state: null, archive: [] });
  localStorage.clear();
});

describe("BiddingDial", () => {
  it("starts on the first legal bid and skips the restricted value", () => {
    useMatch.setState({ state: biddingState() });

    render(<BiddingDial />);

    expect(screen.getByRole("textbox", { name: "Selected bid" })).toHaveValue("1");
    expect(screen.getByRole("button", { name: "Decrease bid" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Increase bid" })).not.toBeDisabled();
    expect(screen.getByRole("heading", { name: "Your bid" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Bid" })).not.toBeInTheDocument();
    expect(screen.getByText("Total bid so far: 2")).toBeInTheDocument();
    expect(screen.getByText("Total bids so far: 2")).toBeInTheDocument();
    expect(screen.queryByText("2 bids total so far")).not.toBeInTheDocument();
    expect(screen.queryByText("2 bid so far")).not.toBeInTheDocument();
    expect(screen.queryByText("2 bid / 2 total")).not.toBeInTheDocument();
    expect(screen.getByText("Last bidder: 0 locked. Total cannot equal 2.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Place bid" })).not.toBeDisabled();
  });

  it("uses the Total bids so far label for each bid sum", () => {
    const { rerender } = render(
      <BiddingDial state={biddingState({ bids: [null, 0, 0] })} />,
    );

    expect(screen.getByText("Total bids so far: 0")).toBeInTheDocument();

    rerender(<BiddingDial state={biddingState({ bids: [null, 1, 0] })} />);

    expect(screen.getByText("Total bids so far: 1")).toBeInTheDocument();

    rerender(<BiddingDial state={biddingState({ bids: [null, 1, 1] })} />);

    expect(screen.getByText("Total bids so far: 2")).toBeInTheDocument();
  });

  it("steps between legal bids without showing a second bid picker", () => {
    render(<BiddingDial state={biddingState()} />);

    const input = screen.getByRole("textbox", { name: "Selected bid" });
    const decrease = screen.getByRole("button", { name: "Decrease bid" });
    const increase = screen.getByRole("button", { name: "Increase bid" });
    const submit = screen.getByRole("button", { name: "Place bid" });

    expect(screen.queryByRole("button", { name: "Bid 1" })).not.toBeInTheDocument();
    expect(input).toHaveValue("1");
    expect(decrease).toBeDisabled();
    expect(submit).not.toBeDisabled();

    fireEvent.click(increase);

    expect(input).toHaveValue("2");
    expect(decrease).not.toBeDisabled();

    fireEvent.click(decrease);

    expect(input).toHaveValue("1");
    expect(decrease).toBeDisabled();
    expect(submit).not.toBeDisabled();
  });

  it("lets the bid input choose an exact bid", () => {
    render(<BiddingDial state={biddingState()} />);

    const input = screen.getByRole("textbox", { name: "Selected bid" });
    const submit = screen.getByRole("button", { name: "Place bid" });

    expect(input).toHaveValue("1");
    expect(submit).not.toBeDisabled();

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "2" } });

    expect(input).toHaveValue("2");
    expect(submit).not.toBeDisabled();
  });

  it("keeps typed restricted bids visible and blocks submit", () => {
    render(<BiddingDial state={biddingState()} />);

    const input = screen.getByRole("textbox", { name: "Selected bid" });
    const submit = screen.getByRole("button", { name: "Place bid" });

    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "0" } });

    expect(input).toHaveValue("0");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(submit).toBeDisabled();
  });

  it("preselects the only legal bid on one-card last-bidder hands", async () => {
    render(
      <BiddingDial
        state={biddingState({
          tricksTotal: 1,
          bids: [null, 1, 0],
        })}
      />,
    );

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Selected bid" })).toHaveValue("1"),
    );
    expect(screen.getByRole("button", { name: "Place bid" })).not.toBeDisabled();
  });

  it("lets the viewer queue and update a bid before their turn", () => {
    const onBid = vi.fn();
    useMatch.setState({
      state: biddingState({
        bidTurn: 1,
        bids: [null, null, 1],
        players: [
          { id: "you", name: "You", isHuman: true, personality: "mixed" },
          { id: "bot1", name: "Margot", isHuman: false, personality: "mixed" },
          { id: "bot2", name: "Theodore", isHuman: false, personality: "mixed" },
        ],
      }),
    });

    render(<BiddingDial onBid={onBid} />);

    expect(screen.getByRole("heading", { name: "Pre-bid" })).toBeInTheDocument();
    expect(screen.getByText("Margot choosing")).toBeInTheDocument();
    expect(screen.getByText("Pre-bid optional")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Queue bid" })).not.toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Increase bid" }));
    fireEvent.click(screen.getByRole("button", { name: "Queue bid" }));

    expect(onBid).not.toHaveBeenCalled();
    expect(screen.getByText("Queued 1")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Increase bid" }));
    fireEvent.click(screen.getByRole("button", { name: "Update queue" }));

    expect(onBid).not.toHaveBeenCalled();
    expect(screen.getByText("Queued 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear queue" }));

    expect(screen.queryByText("Queued 2")).not.toBeInTheDocument();
    expect(screen.getByText("Pre-bid optional")).toBeInTheDocument();
  });

  it("submits a queued bid once the viewer's turn arrives", async () => {
    const onBid = vi.fn();
    const waiting = biddingState({
      bidTurn: 1,
      bids: [null, null, 1],
    });
    const { rerender } = render(<BiddingDial state={waiting} onBid={onBid} />);

    const input = screen.getByRole("textbox", { name: "Selected bid" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Queue bid" }));

    expect(screen.getByText("Queued 2")).toBeInTheDocument();

    rerender(
      <BiddingDial
        state={biddingState({
          bidTurn: 0,
          bids: [null, 0, 1],
        })}
        onBid={onBid}
      />,
    );

    await waitFor(() => expect(onBid).toHaveBeenCalledWith(2));
  });

  it("closes after the viewer places a bid", () => {
    const onBid = vi.fn();
    render(<BiddingDial state={biddingState()} onBid={onBid} />);

    fireEvent.click(screen.getByRole("button", { name: "Place bid" }));

    expect(onBid).toHaveBeenCalledWith(1);
    expect(screen.queryByRole("heading", { name: "Your bid" })).not.toBeInTheDocument();
  });

  it("does not enable bidding for another human seat in a live-room view", () => {
    useMatch.setState({
      state: biddingState({
        bidTurn: 1,
        bids: [0, null, 1],
        players: [
          { id: "you", name: "You", isHuman: true, personality: "mixed" },
          { id: "guest", name: "Guest", isHuman: true, personality: "mixed" },
          { id: "bot2", name: "Theodore", isHuman: false, personality: "mixed" },
        ],
      }),
    });

    render(<BiddingDial />);

    expect(screen.queryByRole("heading", { name: "Your bid" })).not.toBeInTheDocument();
    expect(screen.queryByText("Waiting for your turn")).not.toBeInTheDocument();
  });
});
