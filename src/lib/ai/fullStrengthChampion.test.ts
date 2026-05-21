import { describe, expect, it } from "vitest";
import {
  DEFAULT_FULL_STRENGTH_SEARCH_PROFILE,
  normalizeFullStrengthSearchProfile,
} from "./fullStrengthChampion";

describe("full-strength champion search profile", () => {
  it("keeps full-depth explicit and defaults unknown values to balanced", () => {
    expect(normalizeFullStrengthSearchProfile("full-depth")).toBe("full-depth");
    expect(normalizeFullStrengthSearchProfile("balanced")).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
    expect(normalizeFullStrengthSearchProfile("surprise")).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
    expect(normalizeFullStrengthSearchProfile(undefined)).toBe(DEFAULT_FULL_STRENGTH_SEARCH_PROFILE);
  });
});
