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

type Job = { id: string; player: SpeechPlayer; abort: AbortController; follows?: Following };

/** One assistant message of a run, as the transcript shows it now. */
export type RunMessage = {
  id: string;
  /** When it began, in milliseconds. */
  stamp: number;
  /** Its text so far, or all of it once it is no longer `live`. */
  markdown: string;
  live: boolean;
};

/**
 * The run of a message sent while replies are read without a click. Its
 * assistant text is read as it is written, a finished sentence at a time.
 */
type Following = {
  key: string;
  /** When the message was sent: text written before it is not its reply. */
  since: number;
  /** A player made in the gesture that sent the message. */
  player: SpeechPlayer | null;
  /** The message being written: what was taken of its text to read, and its Markdown length when last parsed. */
  open: { taken: string; seen: number } | null;
  /** The stamp of the last message read to its end. */
  closed: number;
  /** Finished sentences not yet asked for. */
  ready: string;
  /** The run was seen: running, or by a message it wrote. It is `done` once it is then seen ended. */
  ran: boolean;
  done: boolean;
  wake: (() => void) | null;
  job: Job | null;
};

/** A live message is parsed again once it has grown by this much. */
const FOLLOW_STEP = 24;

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
/**
 * A player made inside the gesture that sent a message, for the reply to it:
 * by the time the reply is written there is no gesture, and a webview may
 * not let an audio context start without one.
 */
let primed: SpeechPlayer | null = null;
let following: Following | null = null;
let now = () => Date.now();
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
  if (current.follows) {
    // The read of a run does not start again once it has been ended.
    if (following === current.follows) following = null;
    current.follows.wake?.();
  }
}

/** Gives up the run being followed: its read, when one began, ends. */
function unfollow(): void {
  const run = following;
  if (!run) return;
  following = null;
  if (run.job && run.job === job) end(run.job);
  else if (!run.job) run.player?.close();
}

function disarm(): void {
  primed?.close();
  primed = null;
  unfollow();
}

/** Starts reading a reply; nothing else is being read. */
function start(id: string, markdown: string): void {
  if (!speech || !state.available || !text) return;
  const read = text.speechText(markdown);
  if (read === "") return;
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

/** A voice session of one read: `id` is "" when there is none, or once it was left. */
type Session = { id: string };

function closeSession(with_: Speech, session: Session): void {
  if (!session.id) return;
  void api.speechSessionClose(speechRequest(with_, "", session.id)).catch(() => {});
  session.id = "";
}

/**
 * Asks for one part and queues its audio. Resolves with the audio, or null
 * when the read has ended: stopped, or failed with a toast.
 */
async function speakPart(
  current: Job,
  with_: Speech,
  part: string,
  session: Session,
): Promise<SpeechAudio | null> {
  const fresh = emptySpeechAudio();
  const ask = () =>
    feedSpeech(speechRequest(with_, part, session.id), current.player, current.abort.signal, fresh);
  let result = await ask();
  if (job !== current) return null;
  // A turn the session did not speak: this part and the rest go to the
  // stateless endpoint. One that failed after audio cannot be asked
  // again without saying its start twice, so it ends the read.
  if (session.id && result.problem === "speech_session" && fresh.bytes === 0) {
    closeSession(with_, session);
    result = await ask();
    if (job !== current) return null;
  }
  if (result.problem) {
    toast.error(t("Couldn't read the reply aloud"), { description: speechProblemText(result) });
    end(current);
    return null;
  }
  return fresh;
}

/** Shows a read that failed outright, unless it was stopped. */
function failed(current: Job, err: unknown): void {
  if (job === current && !current.abort.signal.aborted) {
    toast.error(t("Couldn't read the reply aloud"), {
      description: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Reads the text of a run as it becomes ready, with one player and, where
 * the service has them, one voice session, so the voice carries on from one
 * message of the run to the next. Each part is every finished sentence that
 * is waiting, up to the size of a part. Nothing of it is kept for replay.
 */
async function runFollowing(current: Job, with_: Speech, run: Following): Promise<void> {
  const { player } = current;
  const session: Session = { id: "" };
  let previousStart = -1;
  try {
    await player.ready();
    session.id = await openSession(with_);
    for (;;) {
      if (previousStart >= 0) await player.reached(previousStart);
      while (job === current && !run.ready && !run.done) {
        await new Promise<void>((wake) => {
          run.wake = wake;
        });
      }
      if (job !== current || !text) return;
      if (!run.ready) break;
      const next = session.id
        ? text.firstChunk(run.ready, text.SESSION_CHUNK_COST, text.SESSION_WIDE_COST)
        : text.firstChunk(run.ready);
      run.ready = next.rest;
      const start = player.end;
      const audio = await speakPart(current, with_, next.chunk, session);
      if (!audio) return;
      if (audio.bytes > 0) previousStart = start;
    }
    await player.finish();
  } catch (err) {
    failed(current, err);
  } finally {
    closeSession(with_, session);
  }
  end(current);
}

/** Takes what can be read of a message of the run being followed. */
function take(run: Following, markdown: string, whole: boolean): void {
  if (!text) return;
  const open = (run.open ??= { taken: "", seen: 0 });
  if (!whole && open.seen > 0 && markdown.length - open.seen < FOLLOW_STEP) return;
  open.seen = markdown.length;
  const read = text.speechText(markdown);
  let from = open.taken.length;
  if (!read.startsWith(open.taken)) {
    // What was read is no longer how the text begins: marks that were still
    // open then, or a rewrite. Go on at the next sentence, without reading again.
    from = text.sentenceAfter(read, Math.min(from, read.length));
  }
  const to = whole ? read.length : text.sentenceEnd(read);
  if (to > from) {
    const piece = read.slice(from, to).trim();
    if (piece) run.ready += (run.ready ? "\n" : "") + piece;
    open.taken = read.slice(0, to);
  }
  if (whole) run.open = null;
}

async function run(current: Job, with_: Speech, read: string, kept: Cache): Promise<void> {
  const { player } = current;
  let previousStart = -1;
  // In a voice session the parts of the reply are turns of one context, so
  // the voice carries its intonation across them. It is opened for this read
  // alone and holds only this reply.
  const session: Session = { id: "" };
  let all = true;
  try {
    // An audio context that cannot start would leave the reply "preparing" for ever.
    await player.ready();
    if (!kept.complete) {
      // Something will be asked for, so how to ask is settled before any
      // kept part plays. For a service known to have no sessions this sends nothing.
      session.id = await openSession(with_);
      if (job !== current || !text) return;
      const plain = noSessions === serviceKey(with_);
      if (!kept.texts || !kept.plain || !plain) {
        kept.texts = session.id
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
        const fresh = await speakPart(current, with_, parts[i]!, session);
        if (!fresh) return;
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
    if (all && (kept.plain || session.id !== "")) kept.complete = true;
    await player.finish();
  } catch (err) {
    // A stopped request rejects; anything else is a failure worth showing.
    failed(current, err);
  } finally {
    // After the request was canceled, so the service is ending the turn.
    closeSession(with_, session);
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

  /** Stops reading and cancels the request. The kept audio stays. */
  stop: (): void => {
    if (job) end(job);
  },

  /**
   * Turns reading replies without a click on or off. Off stops what is being
   * read. On reads nothing that exists already: only the replies to a
   * message sent afterwards.
   */
  setAuto: (on: boolean): void => {
    if (on === state.auto || (on && !state.available)) return;
    if (!on) {
      // Also the read of a run that a later message has taken the place of.
      if (job?.follows) end(job);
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
      // The reply still gets a player when it is written; that one says what is wrong.
    }
  },

  /**
   * The message was sent to the chat `key`: what the assistant writes in
   * that chat from now on is read. A run still being read stops taking text.
   */
  arm: (key: string): void => {
    if (!state.auto) return;
    const before = following;
    if (before) {
      before.done = true;
      before.wake?.();
      if (!before.job) before.player?.close();
    }
    following = {
      key,
      since: now(),
      player: primed,
      open: null,
      closed: 0,
      ready: "",
      ran: false,
      done: false,
      wake: null,
      job: null,
    };
    primed = null;
  },

  /**
   * The chat `key` shows `messages`, the assistant messages after the last
   * message from the user, oldest first, and is `running` or not. Text
   * written since a message was sent to that chat is read: sentences that
   * are finished, as they come, and the rest of each message when it ends.
   * `stopped` says the run was stopped or failed: the read ends with it.
   */
  follow: (key: string, messages: RunMessage[], running: boolean, stopped = false): void => {
    const run = following;
    if (!run || run.key !== key || run.done || !state.auto || !speech || !text) return;
    if (running) run.ran = true;
    for (const message of messages) {
      if (message.stamp < run.since) continue;
      if (message.live) {
        take(run, message.markdown, false);
      } else if (message.stamp > run.closed) {
        take(run, message.markdown, true);
        run.closed = message.stamp;
      } else {
        continue;
      }
      // The page shows what was rendered, not every event: a quick run can
      // be over before it was ever seen running.
      run.ran = true;
      if (run.job === job && job) {
        job.id = message.id;
        if (state.id !== message.id) set({ id: message.id });
      }
    }
    if (stopped && !running) {
      unfollow();
      return;
    }
    if (run.ran && !running) run.done = true;
    if (!run.job && run.ready) {
      // The first sentence: this run takes over from whatever is being read.
      readAloud.stop();
      let player: SpeechPlayer;
      try {
        player = run.player ?? createPlayer();
      } catch (err) {
        toast.error(t("Couldn't read the reply aloud"), {
          description: err instanceof Error ? err.message : String(err),
        });
        following = null;
        return;
      }
      const id = messages[messages.length - 1]?.id ?? "";
      const current: Job = { id, player, abort: new AbortController(), follows: run };
      run.job = current;
      job = current;
      set({ id, phase: "preparing" });
      player.onStart = () => {
        if (job === current) set({ phase: "playing" });
      };
      void runFollowing(current, speech, run);
    } else if (run.done && !run.job) {
      unfollow();
    } else {
      run.wake?.();
    }
  },

  /** The message for the chat `key` was not sent after all: nothing is read for it. */
  unsent: (key: string): void => {
    if (following?.key === key && !following.job && !following.ran) unfollow();
  },

  /** The chat `key` is shown, or none: a reply to a message sent to another chat is not read. */
  show: (key: string | null): void => {
    if (following && following.key !== key) unfollow();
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
  now = () => Date.now();
  createPlayer = create;
  state = { available: false, id: null, phase: "idle", auto: false };
}

/** Test seam: the clock that says when a message was sent. */
export function setReadAloudClockForTest(clock: () => number): void {
  now = clock;
}
