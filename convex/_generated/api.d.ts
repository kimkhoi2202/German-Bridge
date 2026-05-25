/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as crons from "../crons.js";
import type * as games from "../games.js";
import type * as http from "../http.js";
import type * as lib_db from "../lib/db.js";
import type * as lib_gameEngine from "../lib/gameEngine.js";
import type * as lib_ratings from "../lib/ratings.js";
import type * as lib_users from "../lib/users.js";
import type * as physicalScores from "../physicalScores.js";
import type * as profiles from "../profiles.js";
import type * as ratings from "../ratings.js";
import type * as rooms from "../rooms.js";
import type * as settings from "../settings.js";
import type * as stats from "../stats.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  crons: typeof crons;
  games: typeof games;
  http: typeof http;
  "lib/db": typeof lib_db;
  "lib/gameEngine": typeof lib_gameEngine;
  "lib/ratings": typeof lib_ratings;
  "lib/users": typeof lib_users;
  physicalScores: typeof physicalScores;
  profiles: typeof profiles;
  ratings: typeof ratings;
  rooms: typeof rooms;
  settings: typeof settings;
  stats: typeof stats;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
