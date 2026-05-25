import type { Personality } from "./bot";

export type ActiveBotMood = Extract<Personality, "champion" | "champion_full">;

export type BotMoodOption = { id: ActiveBotMood; label: string };

export type BotMoodEnvironment = {
  nodeEnv?: string;
  enableAiBotUi?: string;
};

export const BOT_MOOD_OPTIONS: readonly BotMoodOption[] = [
  { id: "champion", label: "Champion" },
  { id: "champion_full", label: "Full Strength" },
];

export function isAiBotMood(mood: Personality): boolean {
  return mood === "gpt" || mood === "gemini";
}

export function shouldShowAiBotMoodControls(env: BotMoodEnvironment = {}): boolean {
  void env;
  return false;
}

export function getBotMoodOptions(env?: BotMoodEnvironment): BotMoodOption[] {
  void env;
  return [...BOT_MOOD_OPTIONS];
}

export function botMoodForFrontend(
  mood: unknown,
  env?: BotMoodEnvironment,
): ActiveBotMood {
  void env;
  return mood === "champion_full" ? "champion_full" : "champion";
}
