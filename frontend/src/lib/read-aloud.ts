import type { Speech } from "../mygo";
import { t } from "./i18n";
import {
  emptySpeechAudio,
  feedSpeech,
  queueSpeech,
  speechProblemText,
  speechReady,
  speechRequest,
  type SpeechAudio,
} from "./speech";
import { SpeechPlayer } from "./speech-player";
import { toast } from "./toast";

/** Kept audio stops growing here; later parts are asked for again when replayed. */
const CACHE_BYTES = 32 << 20;

export type ReadAloudState = {
  /** Read aloud is on and the speech service is set up. */
  available: boolean;
  /** The reply being read, or null. */
  id: string | null;
  /** `preparing` until the first audio is queued. */
  phase: "idle" | "preparing" | "playing";
};

type Job = { id: string; player: SpeechPlayer; abort: AbortController };

/** The audio of the reply read last, by part of its text. */
type Cache = { key: string; parts: (SpeechAudio | undefined)[]; bytes: number };

let speech: Speech | null = null;
let state: ReadAloudState = { available: false, id: null, phase: "idle" };
let job: Job | null = null;
let cache: Cache | null = null;
let createPlayer = () => new SpeechPlayer();
const listeners = new Set<() => void>();

// The Markdown parser is large, so it loads only once read aloud is on.
type TextModule = typeof import("./speech-text");
let text: TextModule | null = null;
let textLoading: Promise<void> | null = null;

function loadText(): Promise<void> {
  textLoading ??= import("./speech-text").then(
    (module) => {
      text = module;
      refresh();
    },
    () => {
      // A failed load leaves read aloud unavailable; turning it on again retries.
      textLoading = null;
    },
  );
  return textLoading;
}

/** Read aloud is offered once it is on, the service is set up, and the parser is loaded. */
function refresh(): void {
  const wanted = Boolean(speech?.enabled && speechReady(speech));
  if (wanted && !text) void loadText();
  const available = wanted && text !== null;
  if (!wanted) {
    readAloud.stop();
    cache = null;
  }
  if (available !== state.available) set({ available });
}

function set(next: Partial<ReadAloudState>): void {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** What makes kept audio the same: the reply, its text, and everything the service is asked. */
function cacheKey(id: string, read: string, with_: Speech): string {
  return JSON.stringify([
    id,
    read,
    with_.providerId ?? "",
    with_.baseUrl ?? "",
    with_.keyEnv ?? "",
    with_.model ?? "",
    with_.voice ?? "",
    with_.speed,
  ]);
}

function end(current: Job): void {
  if (job !== current) return;
  job = null;
  current.abort.abort();
  current.player.close();
  set({ id: null, phase: "idle" });
}

async function run(current: Job, with_: Speech, parts: string[], kept: Cache): Promise<void> {
  const { player, abort } = current;
  let previousStart = -1;
  try {
    // An audio context that cannot start would leave the reply "preparing" for ever.
    await player.ready();
    for (let i = 0; i < parts.length; i++) {
      // At most one part ahead: the next is asked for once the previous has begun to play.
      if (previousStart >= 0) await player.reached(previousStart);
      if (job !== current) return;
      const start = player.end;
      const audio = kept.parts[i];
      if (audio) {
        await queueSpeech(audio, player);
      } else {
        const fresh = emptySpeechAudio();
        const result = await feedSpeech(
          speechRequest(with_, parts[i]!),
          player,
          abort.signal,
          fresh,
        );
        if (job !== current) return;
        if (result.problem) {
          toast.error(t("Couldn't read the reply aloud"), {
            description: speechProblemText(result),
          });
          end(current);
          return;
        }
        if (fresh.bytes === 0) continue;
        if (cache === kept && kept.bytes + fresh.bytes <= CACHE_BYTES) {
          kept.parts[i] = fresh;
          kept.bytes += fresh.bytes;
        }
      }
      previousStart = start;
    }
    await player.finish();
  } catch (err) {
    // A stopped request rejects; anything else is a failure worth showing.
    if (job === current && !abort.signal.aborted) {
      toast.error(t("Couldn't read the reply aloud"), {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  }
  end(current);
}

/**
 * Reads replies aloud, one at a time. The audio of the reply read last is
 * kept in memory, by part, so reading it again asks the service only for
 * what is missing. Nothing is written to disk.
 */
export const readAloud = {
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  snapshot: (): ReadAloudState => {
    return state;
  },

  /** Follows the saved speech settings. Turning read aloud off stops it and drops the kept audio. */
  configure: (next: Speech | null): void => {
    speech = next;
    refresh();
  },

  /** Whether a reply has text to read once code and marks are left out. */
  readable: (markdown: string): boolean => {
    return text !== null && text.speechText(markdown) !== "";
  },

  /**
   * Reads a reply, or stops when it is the one being read. Call it inside
   * the click: the audio context can start only from a user gesture.
   */
  toggle: (id: string, markdown: string): void => {
    const same = state.id === id;
    readAloud.stop();
    if (same || !speech || !state.available || !text) return;
    const read = text.speechText(markdown);
    const parts = text.speechChunks(read);
    if (parts.length === 0) return;
    let player: SpeechPlayer;
    try {
      player = createPlayer();
    } catch (err) {
      toast.error(t("Couldn't read the reply aloud"), {
        description: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    const key = cacheKey(id, read, speech);
    if (cache?.key !== key) cache = { key, parts: [], bytes: 0 };
    const current: Job = { id, player, abort: new AbortController() };
    job = current;
    set({ id, phase: "preparing" });
    current.player.onStart = () => {
      if (job === current) set({ phase: "playing" });
    };
    void run(current, speech, parts, cache);
  },

  /** Stops reading and cancels the request. The kept audio stays. */
  stop: (): void => {
    if (job) end(job);
  },

  /** Stops reading and drops the kept audio: another session is shown. */
  reset: (): void => {
    readAloud.stop();
    cache = null;
  },
};

/** Resolves once the text module is loaded. Tests await it; the app does not need to. */
export function readAloudTextLoaded(): Promise<void> {
  return loadText();
}

/** Test seam: replaces how the player is made and clears every state. */
export function resetReadAloudForTest(create: () => SpeechPlayer = () => new SpeechPlayer()): void {
  readAloud.reset();
  speech = null;
  createPlayer = create;
  state = { available: false, id: null, phase: "idle" };
}
