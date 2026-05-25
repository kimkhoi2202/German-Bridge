import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BottomNav } from "./BottomNav";

const navMock = vi.hoisted(() => ({ pathname: "/scorekeeper" }));

vi.mock("next/navigation", () => ({
  usePathname: () => navMock.pathname,
  useRouter: () => ({ prefetch: vi.fn() }),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ prewarmQuery: vi.fn() }),
  useConvexAuth: () => ({ isAuthenticated: true }),
  useQuery: () => null,
}));

describe("BottomNav", () => {
  it("places History between Scores and Settings", () => {
    navMock.pathname = "/scorekeeper";

    render(<BottomNav />);
    const labels = screen.getAllByRole("link").map((link) => link.getAttribute("aria-label"));
    expect(labels).toEqual(["Lobby", "Play", "Leaderboard", "Scores", "History", "Settings"]);
    expect(screen.getByRole("link", { name: "Scores" })).toHaveAttribute("aria-current", "page");
  });

  it("treats /beta as the lobby route", () => {
    navMock.pathname = "/beta";

    render(<BottomNav />);

    expect(screen.getByRole("link", { name: "Lobby" })).toHaveAttribute("aria-current", "page");
  });
});
