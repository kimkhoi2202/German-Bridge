"use client";

import { useAction, useMutation, useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import {
  Component,
  FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
  type FC,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  BarChart01,
  Grid01,
  LayersTwo01,
  Minus,
  Plus,
  Star01,
  Trophy01,
  Users01,
} from "@untitledui/icons";
import { api } from "../../convex/_generated/api";
import { AuthGate } from "@/components/AuthGate";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import { PinInput } from "@/components/base/input/pin-input";
import * as RadioGroups from "@/components/base/radio-groups/radio-groups";
import { RatingBadge } from "@/components/RatingBadge";
import { useBoundedNumberInput } from "@/components/useBoundedNumberInput";
import { MAX_DECKS, maxTricks } from "@/lib/cards";
import { botMoodForFrontend, getBotMoodOptions, type ActiveBotMood } from "@/lib/botOptions";
import { useGameViewportLock } from "./useGameViewportLock";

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

class OptionalLobbyPanelBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { didFail: boolean }
> {
  state = { didFail: false };

  static getDerivedStateFromError() {
    return { didFail: true };
  }

  componentDidCatch(error: unknown) {
    console.warn("Optional lobby panel failed to load.", error);
  }

  render() {
    if (this.state.didFail) return this.props.fallback ?? null;
    return this.props.children;
  }
}

export default function LobbyPage() {
  return (
    <AuthGate>
      <LobbyContent />
    </AuthGate>
  );
}

function LobbyContent() {
  const router = useRouter();
  const settings = useQuery(api.settings.get);
  const warmChampionWorker = useAction(api.games.warmChampionWorker);
  const createRoom = useMutation(api.rooms.create);
  const joinByCode = useMutation(api.rooms.joinByCode);
  useGameViewportLock();

  const [playerCount, setPlayerCount] = useState(4);
  const [decks, setDecks] = useState(2);
  const [startingTricks, setStartingTricks] = useState(1);
  const [tricks, setTricks] = useState(10);
  const [botMood, setBotMood] = useState<ActiveBotMood>("champion");
  const [inviteCode, setInviteCode] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fullStrengthWarmRequestedRef = useRef(false);

  const warmFullStrengthBots = useCallback(
    (reason: "lobby_select" | "create_room") => {
      if (fullStrengthWarmRequestedRef.current) return;
      fullStrengthWarmRequestedRef.current = true;
      void warmChampionWorker({ reason }).catch(() => {
        fullStrengthWarmRequestedRef.current = false;
      });
    },
    [warmChampionWorker],
  );

  useEffect(() => {
    if (!settings) return;
    setPlayerCount(settings.defaultPlayers);
    setDecks(settings.defaultDecks);
    setStartingTricks(settings.defaultStartingTricksPerHand ?? 1);
    setTricks(settings.defaultTricksPerHand);
    const nextMood = botMoodForFrontend(settings.defaultBotMood);
    setBotMood(nextMood);
    if (nextMood === "champion_full") warmFullStrengthBots("lobby_select");
  }, [settings, warmFullStrengthBots]);

  const max = Math.max(1, maxTricks(playerCount, decks));
  const safeTricks = Math.min(tricks, max);
  const safeStartingTricks = Math.min(startingTricks, safeTricks);
  const totalCards = 52 * decks;
  const largestHandCards = playerCount * safeTricks + 1;
  const smallestHandCards = playerCount * safeStartingTricks + 1;
  const botStyleItems = MOODS.map((mood) => ({
    value: mood.id,
    ...BOT_STYLE_DETAILS[mood.id],
  }));

  useEffect(() => {
    if (tricks > max) setTricks(max);
  }, [max, tricks]);

  useEffect(() => {
    if (startingTricks > safeTricks) setStartingTricks(safeTricks);
  }, [safeTricks, startingTricks]);

  async function onCreate() {
    setCreateError(null);
    setJoinError(null);
    setBusy(true);
    try {
      if (botMoodForFrontend(botMood) === "champion_full") {
        warmFullStrengthBots("create_room");
      }
      const room = await createRoom({
        playerCount,
        decks,
        startingTricksPerHand: safeStartingTricks,
        tricksPerHand: safeTricks,
        botMood: botMoodForFrontend(botMood),
      });
      router.push(`/play/${room.gameId}`);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Could not create room");
    } finally {
      setBusy(false);
    }
  }

  async function onJoin(event: FormEvent) {
    event.preventDefault();
    setJoinError(null);
    setCreateError(null);
    setBusy(true);
    try {
      const room = await joinByCode({ inviteCode });
      router.push(`/play/${room.gameId}`);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : "Could not join room");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="gb-lobby gb-lobby-screen">
      <div className="gb-lobby-card gb-lobby-redesign fade-in">
        <header className="gb-lobby-hero">
          <div className="gb-lobby-brand-lockup">
            <div className="gb-wordmark-rule" aria-hidden="true" />
            <h1 className="gb-lobby-h1" aria-label="German Bridge">
              <span>German</span>
              <span>Bridge</span>
            </h1>
            <p>Set a private table, tune the bots, and get into the first hand.</p>
          </div>
          <div className="gb-lobby-hero-meta">
            <OptionalLobbyPanelBoundary>
              <MineRating />
            </OptionalLobbyPanelBoundary>
          </div>
        </header>

        <div className="gb-lobby-layout">
          <section className="gb-lobby-panel gb-create-panel" aria-labelledby="create-room-title">
            <div className="gb-panel-head">
              <div>
                <div className="eyebrow">Create private room</div>
                <h2 id="create-room-title">Table setup</h2>
              </div>
              <Badge type="modern" size="sm" color="gray" className="gb-setup-badge">
                {playerCount} players · {decks} deck{decks === 1 ? "" : "s"}
              </Badge>
            </div>

            <div className="gb-setup-grid">
              <SetupStepper
                label="Players"
                description="Seats at the private table."
                value={playerCount}
                min={3}
                max={12}
                set={setPlayerCount}
                icon={<Users01 aria-hidden="true" />}
              />
              <SetupStepper
                label="Decks"
                description="Card supply for bigger tables."
                value={decks}
                min={1}
                max={MAX_DECKS}
                set={setDecks}
                icon={<LayersTwo01 aria-hidden="true" />}
              />
              <SetupStepper
                label="Starting hand"
                description="First hand size in the match."
                value={safeStartingTricks}
                min={1}
                max={safeTricks}
                set={setStartingTricks}
                icon={<Grid01 aria-hidden="true" />}
              />
              <SetupStepper
                label="Max hand"
                description={`Cap for this table is ${max}.`}
                value={safeTricks}
                min={1}
                max={max}
                set={setTricks}
                icon={<BarChart01 aria-hidden="true" />}
              />
            </div>

            <div className="gb-table-summary" aria-label="Room summary">
              <SummaryMetric label="Hand range" value={`${safeStartingTricks}-${safeTricks}`} />
              <SummaryMetric label="Cards used" value={`${smallestHandCards}-${largestHandCards}`} />
              <SummaryMetric label="Total cards" value={totalCards} />
            </div>

            <div className="gb-field gb-bot-field">
              <div className="gb-section-title-row">
                <div>
                  <div className="gb-field-label">Bot style for empty seats</div>
                  <p>Choose how computer seats behave when the table is not full.</p>
                </div>
              </div>
              <RadioGroups.IconSimple
                aria-label="Bot style for empty seats"
                value={botMood}
                onChange={(value) => {
                  const nextMood = value as ActiveBotMood;
                  setBotMood(nextMood);
                  setDecks(2);
                  if (nextMood === "champion_full") warmFullStrengthBots("lobby_select");
                }}
                items={botStyleItems}
                showIndicator={false}
                className="gb-untitled-radio-grid gb-bot-radio-grid"
              />
            </div>

            <div className="gb-lobby-actions">
              <Button size="lg" className="gb-deal-button" onClick={onCreate} isDisabled={busy} iconLeading={Plus}>
                Create room
              </Button>
            </div>
            {createError && <div className="gb-auth-error">{createError}</div>}
          </section>

          <aside className="gb-lobby-side">
            <form className="gb-lobby-panel gb-join-panel" onSubmit={onJoin}>
              <div className="gb-panel-head compact gb-join-panel-head">
                <div>
                  <div className="eyebrow">Join private room</div>
                  <h2>Invite code</h2>
                </div>
              </div>

              <PinInput size="xxxs" className="gb-invite-pin" invalid={Boolean(joinError)}>
                <PinInput.Group
                  maxLength={3}
                  value={inviteCode}
                  onChange={(value) => setInviteCode(value.replace(/\D/g, "").slice(0, 3))}
                  containerClassName="gb-invite-pin-group"
                  inputMode="numeric"
                  pattern="[0-9]*"
                >
                  {Array.from({ length: 3 }).map((_, index) => (
                    <PinInput.Slot key={index} index={index} className="gb-invite-pin-slot" />
                  ))}
                </PinInput.Group>
                <PinInput.Description className="gb-invite-hint">
                  Enter the room code from your host.
                </PinInput.Description>
              </PinInput>

              <Button type="submit" size="md" isDisabled={busy || inviteCode.trim().length !== 3} iconTrailing={ArrowRight}>
                Join room
              </Button>
              {joinError && <div className="gb-auth-error">{joinError}</div>}
            </form>
          </aside>
        </div>
      </div>
    </div>
  );
}

function MineRating() {
  const myRating = useQuery(api.ratings.getMine);

  if (!myRating) return null;

  return (
    <div className="eyebrow gb-rating-strip">
      <span>Your rating</span>
      <RatingBadge
        rating={myRating.rating}
        provisional={myRating.provisional}
        rankedGamesPlayed={myRating.rankedGamesPlayed}
      />
    </div>
  );
}

function SetupStepper({
  label,
  description,
  value,
  min,
  max,
  set,
  icon,
}: {
  label: string;
  description: string;
  value: number;
  min: number;
  max: number;
  set: (value: number) => void;
  icon: ReactNode;
}) {
  const update = (next: number) => {
    if (!Number.isFinite(next)) return;
    set(Math.min(max, Math.max(min, next)));
  };
  const input = useBoundedNumberInput({ value, min, max, onChange: update });

  return (
    <div className="gb-setup-stepper">
      <div className="gb-setup-stepper-copy">
        <span className="gb-setup-stepper-icon">{icon}</span>
        <span>
          <span className="gb-setup-stepper-label">{label}</span>
          <span className="gb-setup-stepper-description">{description}</span>
        </span>
      </div>
      <div className="gb-setup-stepper-control">
        <Button
          type="button"
          color="secondary"
          size="md"
          aria-label={`Decrease ${label}`}
          onClick={() => update(value - 1)}
          isDisabled={value <= min}
          iconLeading={Minus}
        />
        <input
          className="gb-setup-stepper-input mono"
          aria-label={label}
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={input.value}
          onFocus={input.onFocus}
          onChange={input.onChange}
          onBlur={input.onBlur}
          onKeyDown={input.onKeyDown}
        />
        <Button
          type="button"
          color="secondary"
          size="md"
          aria-label={`Increase ${label}`}
          onClick={() => update(value + 1)}
          isDisabled={value >= max}
          iconLeading={Plus}
        />
      </div>
    </div>
  );
}

function SummaryMetric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="gb-summary-metric">
      <span>{label}</span>
      <strong className="mono">{value}</strong>
    </div>
  );
}
