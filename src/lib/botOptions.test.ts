import { describe, expect, it } from "vitest";
import {
  botMoodForFrontend,
  getBotMoodOptions,
  shouldShowAiBotMoodControls,
} from "./botOptions";

describe("bot mood frontend options", () => {
  it("hides GPT and Gemini controls in production", () => {
    const moods = getBotMoodOptions({ nodeEnv: "production" }).map((option) => option.id);

    expect(moods).toEqual(["cautious", "mixed", "aggressive", "champion", "champion_full"]);
    expect(shouldShowAiBotMoodControls({ nodeEnv: "production" })).toBe(false);
  });

  it("keeps AI controls available outside production", () => {
    const moods = getBotMoodOptions({ nodeEnv: "development" }).map((option) => option.id);

    expect(moods).toContain("gpt");
    expect(moods).toContain("gemini");
  });

  it("falls back old AI selections to mixed in production", () => {
    expect(botMoodForFrontend("gpt", { nodeEnv: "production" })).toBe("mixed");
    expect(botMoodForFrontend("gemini", { nodeEnv: "production" })).toBe("mixed");
    expect(botMoodForFrontend("champion", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("champion_full", { nodeEnv: "production" })).toBe("champion_full");
  });

  it("can temporarily re-enable AI controls with an explicit public flag", () => {
    const env = { nodeEnv: "production", enableAiBotUi: "1" };

    expect(shouldShowAiBotMoodControls(env)).toBe(true);
    expect(botMoodForFrontend("gpt", env)).toBe("gpt");
  });
});
