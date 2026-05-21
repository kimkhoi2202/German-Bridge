import type { Personality } from "./bot";

export type BotMoodOption = { id: Personality; label: string };

export type BotMoodEnvironment = {
  nodeEnv?: string;
  enableAiBotUi?: string;
};

export const BOT_MOOD_OPTIONS: readonly BotMoodOption[] = [
  { id: "cautious", label: "Cautious" },
  { id: "mixed", label: "Mixed" },
  { id: "aggressive", label: "Aggressive" },
  { id: "champion", label: "Champion" },
  { id: "champion_full", label: "Champion Full Strength" },
  { id: "gpt", label: "GPT" },
  { id: "gemini", label: "Gemini" },
];

export function isAiBotMood(mood: Personality): boolean {
  return mood === "gpt" || mood === "gemini";
}

export function shouldShowAiBotMoodControls(env: BotMoodEnvironment = {}): boolean {
  const nodeEnv = env.nodeEnv ?? process.env.NODE_ENV;
  const enableAiBotUi = env.enableAiBotUi ?? process.env.NEXT_PUBLIC_ENABLE_AI_BOT_UI;
  return enableAiBotUi === "1" || nodeEnv !== "production";
}

export function getBotMoodOptions(env?: BotMoodEnvironment): BotMoodOption[] {
  if (shouldShowAiBotMoodControls(env)) return [...BOT_MOOD_OPTIONS];
  return BOT_MOOD_OPTIONS.filter((option) => !isAiBotMood(option.id));
}

export function botMoodForFrontend(mood: Personality, env?: BotMoodEnvironment): Personality {
  return !shouldShowAiBotMoodControls(env) && isAiBotMood(mood) ? "mixed" : mood;
}
