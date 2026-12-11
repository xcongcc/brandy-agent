import type { Speech } from "../mygo";
import { api } from "./api";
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
  /** Replies to messages sent from now on are read without a click. Not saved: off at every start. */
  auto: boolean;
};

type Job = { id: string; player: SpeechPlayer; abort: AbortController };

/** A reply waiting for the one being read to end. */
type Waiting = { id: string; markdown: string; player: SpeechPlayer | null };

/**
 * The audio of the reply read last, by part of its text. `texts` are the
 * parts, set by the first read: their size depends on how the service is asked.
 */
type Cache = {
  key: string;
  texts: string[] | null;
  /**
   * Every part is kept and they belong together: all from the stateless
   * endpoint of a service without sessions, or all turns of one session.
   * Such audio is replayed with no request.
   */
  complete: boolean;
  /**
   * The parts came from a service that has no voice sessions. Only then are
   * some of the parts replayed and the rest asked for. Anywhere else a part
   * asked for later could be a turn of a new session, without the parts
   * before it, and the voice would start afresh at that join.
   */
  plain: boolean;
  parts: (SpeechAudio | undefined)[];
  bytes: number;
};

let speech: Speech | null = null;
let state: ReadAloudState = { available: false, id: null, phase: "idle", auto: false };
let job: Job | null = null;
let waiting: Waiting[] = [];
/**
 * A player made inside the gesture that sent a message, for the reply to it:
 * by the time the reply is finished there is no gesture, and a webview may
 * not let an audio context start without one.
 */
let primed: SpeechPlayer | null = null;
/** The chat whose next finished run is read, with the player made for it. */
let armed: { key: string; player: SpeechPlayer | null } | null = null;
let cache: Cache | null = null;
/** The service that answered it has no voice sessions: it is not asked again until the settings change. */
let noSessions: string | null = null;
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
    disarm();
    cache = null;
  }
  if (available !== state.available || (!wanted && state.auto)) {
    set({ available, auto: wanted && state.auto });
  }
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

function serviceKey(with_: Speech): string {
  return JSON.stringify([with_.providerId ?? "", with_.baseUrl ?? "", with_.keyEnv ?? ""]);
}

/**
 * Opens a voice session for one reply, or resolves "" when the service has
 * none or the call fails: the reply is then read with the stateless endpoint.
 */
async function openSession(with_: Speech): Promise<string> {
  const service = serviceKey(with_);
  if (noSessions === service) return "";
  try {
    const opened = await api.speechSessionOpen(speechRequest(with_, ""));
    if (!opened.supported) noSessions = service;
    return opened.id;
  } catch {
    return "";
  }
}

function end(current: Job): void {
  if (job !== current) return;
  job = null;
  current.abort.abort();
  current.player.close();
  set({ id: null, phase: "idle" });
  const next = waiting.shift();
  if (next) start(next.id, next.markdown, next.player);
}

function disarm(): void {
  primed?.close();
  primed = null;
  armed?.player?.close();
  armed = null;
}

function clearWaiting(): void {
  for (const entry of waiting) entry.player?.close();
  waiting = [];
}

/** Starts reading a reply; nothing else is being read. `made` is a player from an earlier gesture. */
function start(id: string, markdown: string, made: SpeechPlayer | null = null): void {
  if (!speech || !state.available || !text) {
    made?.close();
    return;
  }
  const read = text.speechText(markdown);
  if (read === "") {
    made?.close();
    return;
  }
  let player: SpeechPlayer;
  try {
    player = made ?? createPlayer();
  } catch (err) {
    toast.error(t("Couldn't read the reply aloud"), {
      description: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  const key = cacheKey(id, read, speech);
  if (cache?.key !== key) {
    cache = { key, texts: null, complete: false, plain: false, parts: [], bytes: 0 };
  }
  const current: Job = { id, player, abort: new AbortController() };
  job = current;
  set({ id, phase: "preparing" });
  current.player.onStart = () => {
    if (job === current) set({ phase: "playing" });
  };
  void run(current, speech, read, cache);
}

async function run(current: Job, with_: Speech, read: string, kept: Cache): Promise<void> {
  const { player, abort } = current;
  let previousStart = -1;
  // In a voice session the parts of the reply are turns of one context, so
  // the voice carries its intonation across them. It is opened for this read
  // alone and holds only this reply.
  let session = "";
  let all = true;
  const close = () => {
    if (!session) return;
    void api.speechSessionClose(speechRequest(with_, "", session)).catch(() => {});
    session = "";
  };
  try {
    // An audio context that cannot start would leave the reply "preparing" for ever.
    await player.ready();
    if (!kept.complete) {
      // Something will be asked for, so how to ask is settled before any
      // kept part plays. For a service known to have no sessions this sends nothing.
      session = await openSession(with_);
      if (job !== current || !text) return;
      const plain = noSessions === serviceKey(with_);
      if (!kept.texts || !kept.plain || !plain) {
        kept.texts = session
          ? text.speechChunks(read, text.SESSION_CHUNK_COST, text.SESSION_WIDE_COST)
          : text.speechChunks(read);
        kept.parts = [];
        kept.bytes = 0;
      }
      kept.plain = plain;
    }
    const parts = kept.texts!;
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
        const ask = () =>
          feedSpeech(speechRequest(with_, parts[i]!, session), player, abort.signal, fresh);
        let result = await ask();
        if (job !== current) return;
        // A turn the session did not speak: this part and the rest go to the
        // stateless endpoint. One that failed after audio cannot be asked
        // again without saying its start twice, so it ends the read.
        if (session && result.problem === "speech_session" && fresh.bytes === 0) {
          close();
          result = await ask();
          if (job !== current) return;
        }
        if (result.problem) {
          toast.error(t("Couldn't read the reply aloud"), {
            description: speechProblemText(result),
          });
          end(current);
          return;
        }
        if (cache === kept && kept.bytes + fresh.bytes <= CACHE_BYTES) {
          kept.parts[i] = fresh;
          kept.bytes += fresh.bytes;
        } else {
          all = false;
        }
        if (fresh.bytes === 0) continue;
      }
      previousStart = start;
    }
    // A read that could not use a session, or left it partway, is not kept
    // as a whole: the next read asks the service again.
    if (all && (kept.plain || session !== "")) kept.complete = true;
    await player.finish();
  } catch (err) {
    // A stopped request rejects; anything else is a failure worth showing.
    if (job === current && !abort.signal.aborted) {
      toast.error(t("Couldn't read the reply aloud"), {
        description: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    // After the request was canceled, so the service is ending the turn.
    close();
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
    noSessions = null;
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
    if (!same) start(id, markdown);
  },

  /** Stops reading, cancels the request, and forgets the replies waiting to be read. The kept audio stays. */
  stop: (): void => {
    clearWaiting();
    if (job) end(job);
  },

  /**
   * Turns reading replies without a click on or off. Off stops what is being
   * read and forgets what was waiting. On reads nothing that exists already:
   * only the reply to a message sent afterwards.
   */
  setAuto: (on: boolean): void => {
    if (on === state.auto || (on && !state.available)) return;
    if (!on) {
      readAloud.stop();
      disarm();
    }
    set({ auto: on });
  },

  /**
   * Makes the player for the reply to the message being sent. Call it inside
   * the gesture that sends, before anything is awaited. Does nothing while
   * replies are not read without a click.
   */
  prime: (): void => {
    if (!state.auto) return;
    primed?.close();
    primed = null;
    try {
      primed = createPlayer();
    } catch {
      // The reply still gets a player when it is finished; that one says what is wrong.
    }
  },

  /** The message was sent to the chat `key`: the reply that ends its run is read. */
  arm: (key: string): void => {
    if (!state.auto) return;
    const player = primed ?? armed?.player ?? null;
    if (primed) armed?.player?.close();
    primed = null;
    armed = { key, player };
  },

  /**
   * A run of the chat `key` has ended with `answer`, the reply that stands
   * as its result, or null when it has none (stopped, failed, or only tool
   * steps). It is read when a message was sent to that chat since replies
   * are read without a click, after the reply being read, if any.
   */
  settled: (key: string, answer: { id: string; markdown: string } | null): void => {
    if (armed?.key !== key) return;
    const { player } = armed;
    armed = null;
    if (!state.auto || !answer) {
      player?.close();
      return;
    }
    if (job) waiting.push({ ...answer, player });
    else start(answer.id, answer.markdown, player);
  },

  /** The chat `key` is shown, or none: a reply to a message sent to another chat is not read. */
  show: (key: string | null): void => {
    if (armed && armed.key !== key) {
      armed.player?.close();
      armed = null;
    }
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
  disarm();
  speech = null;
  noSessions = null;
  createPlayer = create;
  state = { available: false, id: null, phase: "idle", auto: false };
}
