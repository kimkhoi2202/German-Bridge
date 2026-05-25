import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "recover stale automatic game turns",
  { seconds: 30 },
  internal.games.recoverStaleAutoTurns,
  {},
);

export default crons;
