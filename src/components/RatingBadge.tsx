"use client";

export type RatingBadgeProps = {
  rating: number | null | undefined;
  provisional?: boolean;
  rankedGamesPlayed?: number;
  className?: string;
  ariaLabel?: string;
};

// Small inline badge showing a Glicko-2 rating.
//   • provisional=true appends "?" — chess.com convention while RD is wide
//   • rating=null/undefined renders nothing (caller-side gating, but defensive)
export function RatingBadge({
  rating,
  provisional,
  rankedGamesPlayed,
  className,
  ariaLabel,
}: RatingBadgeProps) {
  if (rating == null) return null;
  const rounded = Math.round(rating);
  const suffix = provisional ? "?" : "";
  const label =
    ariaLabel ??
    (provisional
      ? `Rating ${rounded}, provisional (${rankedGamesPlayed ?? 0} ranked games)`
      : `Rating ${rounded}`);
  return (
    <span
      className={"gb-rating-badge mono" + (provisional ? " provisional" : "") + (className ? ` ${className}` : "")}
      aria-label={label}
      title={label}
    >
      {rounded}
      {suffix}
    </span>
  );
}
