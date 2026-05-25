import { describe, expect, it } from "vitest";
import {
  botMoodForFrontend,
  getBotMoodOptions,
  shouldShowAiBotMoodControls,
} from "./botOptions";

describe("bot mood frontend options", () => {
  it("only exposes the two supported champion choices", () => {
    const moods = getBotMoodOptions({ nodeEnv: "production" }).map((option) => option.id);

    expect(moods).toEqual(["champion", "champion_full"]);
    expect(shouldShowAiBotMoodControls({ nodeEnv: "production" })).toBe(false);
  });

  it("keeps removed bot controls hidden outside production too", () => {
    const moods = getBotMoodOptions({ nodeEnv: "development" }).map((option) => option.id);

    expect(moods).not.toContain("cautious");
    expect(moods).not.toContain("mixed");
    expect(moods).not.toContain("aggressive");
    expect(moods).not.toContain("gpt");
    expect(moods).not.toContain("gemini");
  });

  it("falls back old selections to Champion", () => {
    expect(botMoodForFrontend("cautious", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("mixed", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("aggressive", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("gpt", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("gemini", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("champion", { nodeEnv: "production" })).toBe("champion");
    expect(botMoodForFrontend("champion_full", { nodeEnv: "production" })).toBe("champion_full");
  });

  it("does not re-enable removed controls with the old public flag", () => {
    const env = { nodeEnv: "production", enableAiBotUi: "1" };

    expect(shouldShowAiBotMoodControls(env)).toBe(false);
    expect(getBotMoodOptions(env).map((option) => option.id)).toEqual([
      "champion",
      "champion_full",
    ]);
    expect(botMoodForFrontend("gpt", env)).toBe("champion");
  });
});
