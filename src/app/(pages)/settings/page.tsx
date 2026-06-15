"use client";

import { useAuthActions } from "@convex-dev/auth/react";
import { useMutation, useQuery } from "convex/react";
import { useCallback, useEffect, useMemo, useState, type FC, type ReactNode } from "react";
import {
  BarChart01,
  Grid01,
  LayersTwo01,
  Minus,
  Plus,
  Settings03,
  Sliders01,
  Star01,
  Trophy01,
  User01,
  Users01,
} from "@untitledui/icons";
import { api } from "../../../../convex/_generated/api";
import { AuthGate } from "@/components/AuthGate";
import { Avatar } from "@/components/base/avatar/avatar";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import * as RadioGroups from "@/components/base/radio-groups/radio-groups";
import { Toggle } from "@/components/base/toggle/toggle";
import { useBoundedNumberInput } from "@/components/useBoundedNumberInput";
import { botMoodForFrontend, getBotMoodOptions, type ActiveBotMood } from "@/lib/botOptions";
import { MAX_DECKS, maxTricks } from "@/lib/cards";
import { useSettings, type CardBack, type TableLayout, type Theme } from "@/store/settings";
import { useGameViewportLock } from "../../useGameViewportLock";

type SettingsDraft = {
  theme: Theme;
  cardBack: CardBack;
  layout: TableLayout;
  showTrumpHints: boolean;
  animations: boolean;
  defaultPlayers: number;
  defaultDecks: number;
  defaultStartingTricksPerHand: number;
  defaultTricksPerHand: number;
  defaultBotMood: ActiveBotMood;
};

type SaveState = "idle" | "saving" | "saved";

function toSettingsDraft(settings: SettingsDraft): SettingsDraft {
  return {
    theme: settings.theme,
    cardBack: settings.cardBack,
    layout: settings.layout,
    showTrumpHints: settings.showTrumpHints,
    animations: settings.animations,
    defaultPlayers: settings.defaultPlayers,
    defaultDecks: settings.defaultDecks,
    defaultStartingTricksPerHand: settings.defaultStartingTricksPerHand ?? 1,
    defaultTricksPerHand: settings.defaultTricksPerHand,
    defaultBotMood: botMoodForFrontend(settings.defaultBotMood),
  };
}

const THEMES: { id: Theme; label: string }[] = [
  { id: "emerald", label: "Emerald" },
  { id: "midnight", label: "Midnight" },
  { id: "graphite", label: "Graphite" },
];
const CARD_BACKS: { id: CardBack; label: string }[] = [
  { id: "classic", label: "Classic crosshatch" },
  { id: "lattice", label: "Brass lattice" },
  { id: "monogram", label: "Monogram" },
];
const LAYOUTS: { id: TableLayout; label: string }[] = [
  { id: "salon", label: "Salon" },
  { id: "pad", label: "Card-pad" },
];
const MOODS = getBotMoodOptions();

const BOT_STYLE_DETAILS: Record<
  ActiveBotMood,
  {
    title: string;
    secondaryTitle: string;
    description: string;
    icon: FC<{ className?: string }>;
  }
> = {
  champion: {
    title: "Champion",
    secondaryTitle: "Fast strong play",
    description: "Uses the champion policy with a practical search budget for everyday games.",
    icon: Trophy01,
  },
  champion_full: {
    title: "Full Strength",
    secondaryTitle: "Full-depth search",
    description: "Forces the deepest champion search every turn. Strongest play, slower moves.",
    icon: Star01,
  },
};

const THEME_DETAILS: Record<Theme, { title: string; secondaryTitle: string; description: string; icon: FC<{ className?: string }> }> = {
  emerald: {
    title: "Emerald",
    secondaryTitle: "Classic",
    description: "Green felt, brass accents, and the current table mood.",
    icon: Settings03,
  },
  midnight: {
    title: "Midnight",
    secondaryTitle: "Cool",
    description: "Blue-black surfaces with a calmer high-contrast table.",
    icon: Settings03,
  },
  graphite: {
    title: "Graphite",
    secondaryTitle: "Neutral",
    description: "Low-saturation chrome for a quieter play surface.",
    icon: Settings03,
  },
};

const LAYOUT_DETAILS: Record<TableLayout, { title: string; secondaryTitle: string; description: string; icon: FC<{ className?: string }> }> = {
  salon: {
    title: "Salon",
    secondaryTitle: "Roomy",
    description: "More atmosphere and presence around the table.",
    icon: Grid01,
  },
  pad: {
    title: "Card-pad",
    secondaryTitle: "Compact",
    description: "Denser layout for small screens and quick scanning.",
    icon: Sliders01,
  },
};

const CARD_BACK_DETAILS: Record<CardBack, { title: string; secondaryTitle: string; description: string; icon: FC<{ className?: string }> }> = {
  classic: {
    title: "Classic",
    secondaryTitle: "Crosshatch",
    description: "Traditional card texture with crisp table contrast.",
    icon: LayersTwo01,
  },
  lattice: {
    title: "Lattice",
    secondaryTitle: "Brass",
    description: "Warmer detail for a more ornamental deck back.",
    icon: LayersTwo01,
  },
  monogram: {
    title: "Monogram",
    secondaryTitle: "GB",
    description: "A simple branded back for a cleaner table.",
    icon: LayersTwo01,
  },
};

function serializeDraft(draft: SettingsDraft | null) {
  return draft ? JSON.stringify(draft) : "";
}

export default function SettingsPage() {
  return (
    <AuthGate>
      <SettingsContent />
    </AuthGate>
  );
}

function SettingsContent() {
  const profile = useQuery(api.profiles.me);
  const settings = useQuery(api.settings.get);
  const stats = useQuery(api.stats.mine);
  const saveSettings = useMutation(api.settings.save);
  const updateProfile = useMutation(api.profiles.update);
  const localSet = useSettings((s) => s.set);
  const { signOut } = useAuthActions();
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [savedDraft, setSavedDraft] = useState<SettingsDraft | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [savedDisplayName, setSavedDisplayName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  useGameViewportLock();

  const applyLocalDraft = useCallback((nextDraft: SettingsDraft) => {
    localSet("theme", nextDraft.theme);
    localSet("cardBack", nextDraft.cardBack);
    localSet("layout", nextDraft.layout);
    localSet("showTrumpHints", nextDraft.showTrumpHints);
    localSet("animations", nextDraft.animations);
    localSet("defaultPlayers", nextDraft.defaultPlayers);
    localSet("defaultDecks", nextDraft.defaultDecks);
    localSet("defaultStartingTricksPerHand", nextDraft.defaultStartingTricksPerHand);
    localSet("defaultTricksPerHand", nextDraft.defaultTricksPerHand);
    localSet("defaultBotMood", nextDraft.defaultBotMood);
  }, [localSet]);

  useEffect(() => {
    if (!settings) return;
    const nextDraft = toSettingsDraft(settings);
    setDraft(nextDraft);
    setSavedDraft(nextDraft);
    applyLocalDraft(nextDraft);
  }, [settings, applyLocalDraft]);

  useEffect(() => {
    if (!profile?.displayName) return;
    setDisplayName(profile.displayName);
    setSavedDisplayName(profile.displayName);
  }, [profile?.displayName]);

  const isDirty = Boolean(
    draft &&
      savedDraft &&
      (serializeDraft(draft) !== serializeDraft(savedDraft) || displayName !== savedDisplayName),
  );

  const themeItems = useMemo(
    () =>
      THEMES.map((theme) => ({
        value: theme.id,
        ...THEME_DETAILS[theme.id],
      })),
    [],
  );
  const layoutItems = useMemo(
    () =>
      LAYOUTS.map((layout) => ({
        value: layout.id,
        ...LAYOUT_DETAILS[layout.id],
      })),
    [],
  );
  const cardBackItems = useMemo(
    () =>
      CARD_BACKS.map((cardBack) => ({
        value: cardBack.id,
        ...CARD_BACK_DETAILS[cardBack.id],
      })),
    [],
  );
  const botStyleItems = useMemo(
    () =>
      MOODS.map((mood) => ({
        value: mood.id,
        ...BOT_STYLE_DETAILS[mood.id],
      })),
    [],
  );

  async function saveAll() {
    if (!draft) return;
    setError(null);
    setSaveState("saving");
    try {
      await saveSettings(toSettingsDraft(draft));
      if (displayName !== savedDisplayName) {
        await updateProfile({ displayName });
      }
      setSavedDraft(draft);
      setSavedDisplayName(displayName);
      setError(null);
      setSaveState("saved");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save settings");
      setSaveState("idle");
    }
  }

  function resetDraft() {
    if (!savedDraft) return;
    setDraft(savedDraft);
    setDisplayName(savedDisplayName);
    applyLocalDraft(savedDraft);
    setError(null);
    setSaveState("idle");
  }

  function update<K extends keyof SettingsDraft>(key: K, value: SettingsDraft[K]) {
    if (!draft) return;
    const next = { ...draft, [key]: value };
    if (
      key === "defaultPlayers" ||
      key === "defaultDecks" ||
      key === "defaultStartingTricksPerHand" ||
      key === "defaultTricksPerHand"
    ) {
      const cap = Math.max(1, maxTricks(next.defaultPlayers, next.defaultDecks));
      next.defaultTricksPerHand = Math.min(cap, Math.max(1, next.defaultTricksPerHand));
      next.defaultStartingTricksPerHand = Math.min(
        next.defaultTricksPerHand,
        Math.max(1, next.defaultStartingTricksPerHand),
      );
    }
    setDraft(next);
    applyLocalDraft(next);
    setSaveState("idle");
  }

  if (!draft) {
    return (
      <div className="gb-settings-page">
        <div className="gb-settings-inner">
          <div className="eyebrow">Loading settings</div>
        </div>
      </div>
    );
  }

  return (
    <div className="gb-settings-page">
      <div className="gb-settings-inner gb-settings-redesign">
        <header className="gb-settings-head">
          <div>
            <div className="eyebrow">Preferences</div>
            <h1 className="gb-history-title">Settings</h1>
          </div>
          <div className="gb-settings-savebar">
            <span className="gb-save-status" data-state={saveState} data-dirty={isDirty ? "1" : "0"}>
              {saveState === "saving" ? "Saving..." : saveState === "saved" && !isDirty ? "Saved" : isDirty ? "Unsaved changes" : "Up to date"}
            </span>
            <Button color="secondary" size="md" onClick={resetDraft} isDisabled={!isDirty || saveState === "saving"}>
              Reset
            </Button>
            <Button size="md" onClick={saveAll} isDisabled={!isDirty || saveState === "saving"} isLoading={saveState === "saving"}>
              Save changes
            </Button>
          </div>
        </header>

        <div className="gb-settings-shell">
          <div className="gb-settings-content">
            <Section id="profile" title="Profile" eyebrow="Account">
              <div className="gb-profile-card">
                <Avatar
                  size="2xl"
                  initials={initialsFor(displayName || profile?.username || "GB")}
                  placeholderIcon={User01}
                  className="gb-profile-avatar"
                />
                <div className="gb-profile-main">
                  <Input
                    label="Display name"
                    value={displayName}
                    onChange={(value) => {
                      setDisplayName(value.slice(0, 24));
                      setSaveState("idle");
                    }}
                    maxLength={24}
                    wrapperClassName="gb-untitled-input"
                    inputClassName="gb-untitled-input-field"
                  />
                  <div className="gb-profile-meta">
                    {profile?.username && <Badge type="modern" size="sm" color="gray">@{profile.username}</Badge>}
                    <Button color="tertiary" size="sm" className="gb-settings-signout" onClick={() => signOut()}>
                      Sign out
                    </Button>
                  </div>
                </div>
              </div>
              {stats && (
                <div className="gb-history-score-grid">
                  <Stat label="Games" value={stats.gamesPlayed} />
                  <Stat label="Wins" value={stats.gamesWon} />
                  <Stat
                    label="Avg"
                    value={stats.gamesPlayed ? Math.round(stats.totalScore / stats.gamesPlayed) : 0}
                  />
                  <Stat label="Best" value={stats.bestScore} />
                </div>
              )}
            </Section>

            <div className="gb-settings-columns">
              <div className="gb-settings-stack">
                <Section id="look" title="Look" eyebrow="Appearance">
                  <Field label="Theme">
                    <RadioGroups.IconSimple
                      aria-label="Theme"
                      value={draft.theme}
                      onChange={(value) => update("theme", value as Theme)}
                      items={themeItems}
                      className="gb-untitled-radio-stack"
                    />
                  </Field>
                  <Field label="Table layout">
                    <RadioGroups.IconSimple
                      aria-label="Table layout"
                      value={draft.layout}
                      onChange={(value) => update("layout", value as TableLayout)}
                      items={layoutItems}
                      className="gb-untitled-radio-stack"
                    />
                  </Field>
                  <Field label="Card back">
                    <RadioGroups.IconSimple
                      aria-label="Card back"
                      value={draft.cardBack}
                      onChange={(value) => update("cardBack", value as CardBack)}
                      items={cardBackItems}
                      className="gb-untitled-radio-stack"
                    />
                  </Field>
                  <Field label="Trump marker on your cards">
                    <SettingToggle
                      label="Show trump marker"
                      hint="Highlight trump cards in your hand."
                      value={draft.showTrumpHints}
                      onChange={(value) => update("showTrumpHints", value)}
                    />
                  </Field>
                  <Field label="Animations">
                    <SettingToggle
                      label="Use table animations"
                      hint="Keeps motion on for deals, turns, and summaries."
                      value={draft.animations}
                      onChange={(value) => update("animations", value)}
                    />
                  </Field>
                </Section>
              </div>

              <div className="gb-settings-stack">
                <Section id="defaults" title="Match defaults" eyebrow="New rooms">
                  <div className="gb-settings-num-grid">
                    <NumField
                      label="Players"
                      value={draft.defaultPlayers}
                      min={3}
                      max={12}
                      onChange={(value) => update("defaultPlayers", value)}
                      icon={<Users01 aria-hidden="true" />}
                    />
                    <NumField
                      label="Decks"
                      value={draft.defaultDecks}
                      min={1}
                      max={MAX_DECKS}
                      onChange={(value) => update("defaultDecks", value)}
                      icon={<LayersTwo01 aria-hidden="true" />}
                    />
                    <NumField
                      label="Starting hand size"
                      value={draft.defaultStartingTricksPerHand}
                      min={1}
                      max={draft.defaultTricksPerHand}
                      onChange={(value) => update("defaultStartingTricksPerHand", value)}
                      icon={<Grid01 aria-hidden="true" />}
                    />
                    <NumField
                      label="Max hand size"
                      value={draft.defaultTricksPerHand}
                      min={1}
                      max={Math.max(1, maxTricks(draft.defaultPlayers, draft.defaultDecks))}
                      onChange={(value) => update("defaultTricksPerHand", value)}
                      icon={<BarChart01 aria-hidden="true" />}
                    />
                  </div>
                  <Field label="Default bot style">
                    <RadioGroups.IconSimple
                      aria-label="Default bot style"
                      value={draft.defaultBotMood}
                      items={botStyleItems}
                      onChange={(value) => update("defaultBotMood", value as ActiveBotMood)}
                      className="gb-untitled-radio-stack gb-settings-bot-grid"
                    />
                  </Field>
                </Section>
                {error && <div className="gb-auth-error">{error}</div>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Section({
  id,
  title,
  eyebrow,
  children,
}: {
  id: string;
  title: string;
  eyebrow: string;
  children: ReactNode;
}) {
  return (
    <section id={id} className="gb-settings-section">
      <div className="gb-settings-section-head">
        <div className="eyebrow gb-section-kicker">{eyebrow}</div>
        <h2>{title}</h2>
      </div>
      <div className="gb-field-stack">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="gb-field">
      <div className="gb-field-label">{label}</div>
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="gb-history-score">
      <div className="gb-history-score-copy">
        <div className="gb-history-score-name">{label}</div>
        <div className="gb-history-score-num mono">{value}</div>
      </div>
    </div>
  );
}

function SettingToggle({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Toggle
      size="md"
      label={label}
      hint={hint}
      isSelected={value}
      onChange={onChange}
      className="gb-untitled-toggle"
    />
  );
}

function NumField({
  label,
  value,
  min,
  max,
  onChange,
  icon,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  icon: ReactNode;
}) {
  const input = useBoundedNumberInput({ value, min, max, onChange });

  return (
    <Field label={label}>
      <div className="gb-settings-stepper">
        <span className="gb-settings-stepper-icon">{icon}</span>
        <Button
          type="button"
          color="secondary"
          size="sm"
          aria-label={`Decrease ${label}`}
          onClick={() => onChange(Math.max(min, value - 1))}
          isDisabled={value <= min}
          iconLeading={Minus}
        />
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          className="gb-settings-input mono"
          aria-label={label}
          value={input.value}
          onFocus={input.onFocus}
          onChange={input.onChange}
          onBlur={input.onBlur}
          onKeyDown={input.onKeyDown}
        />
        <Button
          type="button"
          color="secondary"
          size="sm"
          aria-label={`Increase ${label}`}
          onClick={() => onChange(Math.min(max, value + 1))}
          isDisabled={value >= max}
          iconLeading={Plus}
        />
      </div>
    </Field>
  );
}

function initialsFor(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "GB";
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
}
