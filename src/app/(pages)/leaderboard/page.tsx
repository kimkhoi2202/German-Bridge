"use client";

import { usePaginatedQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import { AuthGate } from "@/components/AuthGate";
import { Avatar } from "@/components/Avatar";
import { Button } from "@/components/base/buttons/button";
import { Icon } from "@/components/Icon";
import { RatingBadge } from "@/components/RatingBadge";
import { useGameViewportLock } from "../../useGameViewportLock";

const PAGE_SIZE = 50;

export default function LeaderboardPage() {
  return (
    <AuthGate>
      <LeaderboardContent />
    </AuthGate>
  );
}

function LeaderboardContent() {
  const { results, status, loadMore } = usePaginatedQuery(
    api.ratings.leaderboard,
    {},
    { initialNumItems: PAGE_SIZE },
  );
  useGameViewportLock();

  const isLoading = status === "LoadingFirstPage";
  const canLoadMore = status === "CanLoadMore";
  const isLoadingMore = status === "LoadingMore";
  const topPlayers = results.slice(0, 3);
  const remainingPlayers = results.slice(3);

  return (
    <div className="gb-lobby gb-history-page gb-leaderboard-page">
      <div className="gb-history-shell gb-leaderboard-shell">
        <div className="gb-leaderboard-head">
          <div className="gb-leaderboard-title-row">
            <span className="gb-leaderboard-title-icon" aria-hidden="true">
              <Icon name="leaderboard" size={28} />
            </span>
            <h1 className="gb-history-title">Leaderboard</h1>
          </div>
          {results.length > 0 && (
            <div className="gb-leaderboard-count mono">{results.length} ranked</div>
          )}
        </div>

        {isLoading && (
          <div className="gb-history-card gb-history-empty">
            <div>
              <div className="gb-history-empty-title">Loading leaderboard</div>
            </div>
          </div>
        )}

        {!isLoading && results.length === 0 && (
          <div className="gb-history-card gb-history-empty">
            <div>
              <div className="gb-history-empty-title">No ranked players yet</div>
              <div className="gb-history-empty-sub">Ranked games will fill this table.</div>
            </div>
          </div>
        )}

        {results.length > 0 && (
          <div className="gb-history-list gb-leaderboard-scroll" aria-busy={isLoadingMore}>
            <section className="gb-leaderboard-top" aria-label="Strongest players">
              {topPlayers.map((player, index) => (
                <PlayerPodiumCard key={player.userId} player={player} rank={index + 1} />
              ))}
            </section>

            {remainingPlayers.length > 0 && (
              <section className="gb-leaderboard-table" aria-label="Ranked players from fourth place">
                {remainingPlayers.map((player, index) => (
                  <PlayerRow key={player.userId} player={player} rank={index + 4} />
                ))}
              </section>
            )}

            {canLoadMore || isLoadingMore ? (
              <div className="gb-leaderboard-more">
                <Button
                  size="md"
                  color="secondary"
                  isLoading={isLoadingMore}
                  showTextWhileLoading
                  onClick={() => loadMore(PAGE_SIZE)}
                >
                  Load more
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

type LeaderboardRow = {
  userId: string;
  displayName: string;
  username: string;
  avatarSeed: number;
  rating: number;
  provisional: boolean;
  rankedGamesPlayed: number;
  lastUpdatedAt: number;
};

function PlayerPodiumCard({ player, rank }: { player: LeaderboardRow; rank: number }) {
  return (
    <article className="gb-leaderboard-podium-card" data-rank={rank}>
      <div className="gb-leaderboard-podium-rank mono">#{rank}</div>
      <Avatar name={player.displayName} seed={player.avatarSeed} size={rank === 1 ? 58 : 48} />
      <div className="gb-leaderboard-podium-copy">
        <div className="gb-leaderboard-name">{player.displayName}</div>
        <div className="gb-leaderboard-meta mono">@{player.username}</div>
      </div>
      <RatingBadge
        rating={player.rating}
        provisional={player.provisional}
        rankedGamesPlayed={player.rankedGamesPlayed}
        className="gb-leaderboard-rating"
      />
      <div className="gb-leaderboard-games mono">
        {player.rankedGamesPlayed} ranked game{player.rankedGamesPlayed === 1 ? "" : "s"}
      </div>
    </article>
  );
}

function PlayerRow({ player, rank }: { player: LeaderboardRow; rank: number }) {
  return (
    <article className="gb-leaderboard-page-row">
      <div className="gb-leaderboard-page-rank mono">{rank}</div>
      <Avatar name={player.displayName} seed={player.avatarSeed} size={34} />
      <div className="gb-leaderboard-row-copy">
        <div className="gb-leaderboard-name">{player.displayName}</div>
        <div className="gb-leaderboard-meta mono">
          @{player.username} · {player.rankedGamesPlayed} ranked
        </div>
      </div>
      <div className="gb-leaderboard-row-rating">
        <RatingBadge
          rating={player.rating}
          provisional={player.provisional}
          rankedGamesPlayed={player.rankedGamesPlayed}
          className="gb-leaderboard-rating"
        />
        {player.provisional && <span className="gb-leaderboard-provisional mono">Provisional</span>}
      </div>
    </article>
  );
}
