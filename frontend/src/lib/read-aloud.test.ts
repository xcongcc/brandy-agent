import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  Speech,
  SpeechChunk,
  SpeechRequest,
  SpeechResult,
  SpeechSessionResult,
} from "../mygo";
import type { SpeechPlayer } from "./speech-player";

type Call = {
  req: SpeechRequest;
  onChunk: (chunk: SpeechChunk) => void;
  signal: AbortSignal;
  resolve: (result: SpeechResult) => void;
  reject: (reason: unknown) => void;
};

const mocks = vi.hoisted(() => ({
  calls: [] as Call[],
  toast: { error: vi.fn() },
  /** What the service answers when asked for a voice session. */
  session: { id: "", supported: false } as SpeechSessionResult,
  failOpen: false,
  opened: [] as SpeechRequest[],
  closed: [] as SpeechRequest[],
}));
vi.mock("./api", () => ({
  api: {
    speak: (req: SpeechRequest, onChunk: (chunk: SpeechChunk) => void, signal: AbortSignal) =>
      new Promise<SpeechResult>((resolve, reject) => {
        mocks.calls.push({ req, onChunk, signal, resolve, reject });
      }),
    speechSessionOpen: (req: SpeechRequest) => {
      mocks.opened.push(req);
      return mocks.failOpen ? Promise.reject(new Error("offline")) : Promise.resolve(mocks.session);
    },
    speechSessionClose: (req: SpeechRequest) => {
      mocks.closed.push(req);
      return Promise.resolve();
    },
  },
}));
vi.mock("./toast", () => ({ toast: mocks.toast }));

import {
  readAloud,
  readAloudTextLoaded,
  resetReadAloudForTest,
  setReadAloudClockForTest,
  type RunMessage,
} from "./read-aloud";

type FakePlayer = {
  queued: string[];
  closed: boolean;
  end: number;
  onStart: (() => void) | null;
  reach: Array<{ time: number; done: () => void }>;
  finished: (() => void) | null;
  failDecode: boolean;
  failStart: boolean;
};

let failCreate = false;
let failNextStart = false;

let players: FakePlayer[] = [];

function createPlayer(): SpeechPlayer {
  if (failCreate) throw new Error("no audio device");
  const fake: FakePlayer = {
    failStart: failNextStart,
    queued: [],
    closed: false,
    end: 0,
    onStart: null,
    reach: [],
    finished: null,
    failDecode: false,
  };
  const queue = (label: string) => {
    fake.queued.push(label);
    fake.end += 1;
    if (fake.queued.length === 1) fake.onStart?.();
  };
  players.push(fake);
  return Object.assign(fake, {
    pcm: (bytes: Uint8Array) => queue(`pcm:${Array.from(bytes).join(",")}`),
    encoded: async (bytes: Uint8Array) => {
      if (fake.failDecode) throw new Error("bad file");
      queue(`file:${Array.from(bytes).join(",")}`);
    },
    reached: (time: number) =>
      new Promise<void>((done) => {
        fake.reach.push({ time, done });
      }),
    flush: () => {},
    ready: () =>
      fake.failStart ? Promise.reject(new Error("audio is blocked")) : Promise.resolve(),
    finish: () =>
      new Promise<void>((done) => {
        fake.finished = done;
      }),
    close: () => {
      fake.closed = true;
      for (const wait of fake.reach) wait.done();
      fake.finished?.();
    },
  }) as unknown as SpeechPlayer;
}

const speech: Speech = {
  enabled: true,
  baseUrl: "http://127.0.0.1:1/v1",
  model: "m",
  voice: "v",
  speed: 1,
};

/** Three parts of at most 500 characters. */
const long = `${"a".repeat(499)}. ${"b".repeat(499)}. ${"c".repeat(20)}.`;

const tick = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

/** Answers the pending request with two PCM bytes. */
async function answer(call: Call, byte: number) {
  call.onChunk({ format: "pcm", sampleRate: 24000, data: "" });
  call.onChunk({ data: btoa(String.fromCharCode(byte, 0)) });
  call.resolve({});
  await tick();
}

beforeEach(async () => {
  await readAloudTextLoaded();
  failCreate = false;
  failNextStart = false;
  players = [];
  mocks.calls.length = 0;
  mocks.toast.error.mockReset();
  mocks.session = { id: "", supported: false };
  mocks.failOpen = false;
  mocks.opened.length = 0;
  mocks.closed.length = 0;
  resetReadAloudForTest(createPlayer);
});

afterEach(() => resetReadAloudForTest());

describe("readAloud", () => {
  it("is available only when it is on and the service is set up", () => {
    expect(readAloud.snapshot().available).toBe(false);
    readAloud.configure({ ...speech, enabled: false });
    expect(readAloud.snapshot().available).toBe(false);
    readAloud.configure({ ...speech, voice: "" });
    expect(readAloud.snapshot().available).toBe(false);
    readAloud.configure(speech);
    expect(readAloud.snapshot().available).toBe(true);
  });

  it("does nothing while unavailable or for a reply with nothing to read", () => {
    readAloud.toggle("m1", "Hello.");
    readAloud.configure(speech);
    readAloud.toggle("m1", "```\ncode\n```");
    expect(players).toHaveLength(0);
    expect(readAloud.readable("```\ncode\n```")).toBe(false);
    expect(readAloud.readable("Hello.")).toBe(true);
  });

  it("goes from preparing to playing to idle, sending the readable text", async () => {
    readAloud.configure(speech);
    const seen: string[] = [];
    readAloud.subscribe(() => seen.push(readAloud.snapshot().phase));
    readAloud.toggle("m1", "**Hello** [there](https://example.com).");
    expect(readAloud.snapshot()).toMatchObject({ available: true, id: "m1", phase: "preparing" });
    await tick();
    expect(mocks.calls[0]!.req).toMatchObject({ text: "Hello there.", model: "m", voice: "v" });

    await answer(mocks.calls[0]!, 1);
    expect(readAloud.snapshot().phase).toBe("playing");
    players[0]!.finished!();
    await tick();
    expect(readAloud.snapshot()).toMatchObject({ available: true, id: null, phase: "idle" });
    expect(players[0]!.closed).toBe(true);
    expect(seen).toEqual(["preparing", "playing", "idle"]);
  });

  it("asks for at most one part ahead of the one playing", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", long);
    await tick();
    expect(mocks.calls).toHaveLength(1);
    await answer(mocks.calls[0]!, 1);
    // The second part waits for the first to begin, which it has.
    expect(players[0]!.reach).toHaveLength(1);
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls).toHaveLength(2);
    await answer(mocks.calls[1]!, 2);
    // The third waits until the second begins to play.
    expect(mocks.calls).toHaveLength(2);
    expect(players[0]!.reach[1]!.time).toBe(1);
    players[0]!.reach[1]!.done();
    await tick();
    expect(mocks.calls).toHaveLength(3);
    expect(mocks.calls.map((call) => call.req.text.length)).toEqual([500, 500, 21]);
  });

  it("stops when the reply being read is toggled again, and cancels the request", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", "Hello.");
    await tick();
    readAloud.toggle("m1", "Hello.");
    expect(readAloud.snapshot().id).toBeNull();
    expect(mocks.calls[0]!.signal.aborted).toBe(true);
    expect(players[0]!.closed).toBe(true);
    mocks.calls[0]!.reject(new Error("canceled"));
    await tick();
    expect(mocks.toast.error).not.toHaveBeenCalled();
    expect(players).toHaveLength(1);
  });

  it("reads one reply at a time", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", "First.");
    await tick();
    readAloud.toggle("m2", "Second.");
    await tick();
    expect(players[0]!.closed).toBe(true);
    expect(mocks.calls[0]!.signal.aborted).toBe(true);
    expect(readAloud.snapshot()).toMatchObject({ id: "m2", phase: "preparing" });
    // The first request settling late changes nothing.
    mocks.calls[0]!.resolve({});
    await tick();
    expect(readAloud.snapshot().id).toBe("m2");
  });

  it("shows one toast for a failed part and stops, with no retry", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", "Hello.");
    await tick();
    mocks.calls[0]!.resolve({ problem: "unauthorized", status: 401 });
    await tick();
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't read the reply aloud", {
      description: "The speech service rejected the key (HTTP 401).",
    });
    expect(readAloud.snapshot().id).toBeNull();
    expect(mocks.calls).toHaveLength(1);
  });

  it("shows a call that fails outright", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", "Hello.");
    await tick();
    mocks.calls[0]!.reject(new Error("bridge is gone"));
    await tick();
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't read the reply aloud", {
      description: "bridge is gone",
    });
    expect(readAloud.snapshot().phase).toBe("idle");
  });

  it("says so and stays idle when the audio context cannot be made", () => {
    readAloud.configure(speech);
    failCreate = true;
    expect(() => readAloud.toggle("m1", "Hello.")).not.toThrow();
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't read the reply aloud", {
      description: "no audio device",
    });
    expect(readAloud.snapshot()).toMatchObject({ available: true, id: null, phase: "idle" });
  });

  it("says so and asks for nothing when the audio context cannot start", async () => {
    readAloud.configure(speech);
    failNextStart = true;
    readAloud.toggle("m1", "Hello.");
    await tick();
    expect(mocks.calls).toHaveLength(0);
    expect(mocks.toast.error).toHaveBeenCalledExactlyOnceWith("Couldn't read the reply aloud", {
      description: "audio is blocked",
    });
    expect(readAloud.snapshot().phase).toBe("idle");
    expect(players[0]!.closed).toBe(true);
  });

  describe("kept audio", () => {
    async function readTwoParts() {
      readAloud.toggle("m1", long);
      await tick();
      await answer(mocks.calls[0]!, 1);
      players[0]!.reach[0]!.done();
      await tick();
      await answer(mocks.calls[1]!, 2);
      readAloud.stop();
      await tick();
      mocks.calls.length = 0;
    }

    it("replays the parts it has and asks only for the missing one", async () => {
      readAloud.configure(speech);
      await readTwoParts();

      readAloud.toggle("m1", long);
      await tick();
      const player = players[1]!;
      expect(player.queued).toEqual(["pcm:1,0"]);
      player.reach[0]!.done();
      await tick();
      expect(player.queued).toEqual(["pcm:1,0", "pcm:2,0"]);
      expect(mocks.calls).toHaveLength(0);
      player.reach[1]!.done();
      await tick();
      expect(mocks.calls).toHaveLength(1);
      expect(mocks.calls[0]!.req.text).toBe(`${"c".repeat(20)}.`);
    });

    it("is replaced by another reply", async () => {
      readAloud.configure(speech);
      await readTwoParts();
      readAloud.toggle("m2", "Other.");
      await tick();
      readAloud.stop();
      mocks.calls.length = 0;
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls).toHaveLength(1);
    });

    it.each([
      ["voice", { voice: "other" }],
      ["model", { model: "other" }],
      ["speed", { speed: 1.5 }],
      ["service", { baseUrl: "http://127.0.0.1:2/v1" }],
    ])("is not used after the %s changes", async (_name, patch) => {
      readAloud.configure(speech);
      await readTwoParts();
      readAloud.configure({ ...speech, ...patch });
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls).toHaveLength(1);
      expect(players[1]!.queued).toEqual([]);
    });

    it("is not used when the reply's text changed", async () => {
      readAloud.configure(speech);
      await readTwoParts();
      readAloud.toggle("m1", `${long} More.`);
      await tick();
      expect(mocks.calls).toHaveLength(1);
    });

    it("is dropped when the session changes and when read aloud is turned off", async () => {
      readAloud.configure(speech);
      await readTwoParts();
      readAloud.reset();
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls).toHaveLength(1);

      readAloud.stop();
      await readTwoParts();
      readAloud.configure({ ...speech, enabled: false });
      readAloud.configure(speech);
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls).toHaveLength(1);
    });

    it("does not keep a part that failed or was stopped midway", async () => {
      readAloud.configure(speech);
      readAloud.toggle("m1", "Hello.");
      await tick();
      mocks.calls[0]!.onChunk({ format: "pcm", sampleRate: 24000, data: "" });
      mocks.calls[0]!.onChunk({ data: btoa("\u0001\u0000") });
      readAloud.stop();
      mocks.calls[0]!.reject(new Error("canceled"));
      await tick();
      mocks.calls.length = 0;
      readAloud.toggle("m1", "Hello.");
      await tick();
      expect(mocks.calls).toHaveLength(1);
      expect(players[1]!.queued).toEqual([]);
    });

    it("keeps and replays an encoded file", async () => {
      readAloud.configure(speech);
      readAloud.toggle("m1", "Hello.");
      await tick();
      mocks.calls[0]!.onChunk({ format: "mp3", data: btoa("\u0007\u0008") });
      mocks.calls[0]!.resolve({});
      await tick();
      expect(players[0]!.queued).toEqual(["file:7,8"]);
      readAloud.stop();
      mocks.calls.length = 0;
      readAloud.toggle("m1", "Hello.");
      await tick();
      expect(players[1]!.queued).toEqual(["file:7,8"]);
      expect(mocks.calls).toHaveLength(0);
    });
  });

  describe("voice session", () => {
    /** Three turns: 80 wide characters fill one. */
    const reply = `${"\u4e00".repeat(79)}。${"\u4e8c".repeat(79)}。${"\u4e09".repeat(10)}。`;
    const withSession = () => {
      mocks.session = { id: "tts_1", supported: true };
      readAloud.configure(speech);
    };

    it("reads the parts as turns of one session, sized for a turn, and closes it", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      expect(mocks.opened).toHaveLength(1);
      expect(mocks.opened[0]!.voice).toBe("v");
      expect(mocks.calls[0]!.req).toMatchObject({
        session: "tts_1",
        text: `${"\u4e00".repeat(79)}。`,
      });
      await answer(mocks.calls[0]!, 1);
      players[0]!.reach[0]!.done();
      await tick();
      expect(mocks.calls[1]!.req).toMatchObject({
        session: "tts_1",
        text: `${"\u4e8c".repeat(79)}。`,
      });
      await answer(mocks.calls[1]!, 2);
      players[0]!.reach[1]!.done();
      await tick();
      await answer(mocks.calls[2]!, 3);
      expect(mocks.closed).toHaveLength(0);
      players[0]!.finished!();
      await tick();
      expect(mocks.opened).toHaveLength(1);
      expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
      expect(readAloud.snapshot().phase).toBe("idle");
    });

    it("closes the session when the read is stopped", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      readAloud.stop();
      mocks.calls[0]!.reject(new Error("aborted"));
      await tick();
      expect(mocks.calls[0]!.signal.aborted).toBe(true);
      expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it("closes a session that opened after the read was stopped", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      readAloud.stop();
      await tick();
      expect(mocks.calls).toHaveLength(0);
      expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
    });

    it("reads statelessly, in the usual parts, when the service has no sessions, and does not ask again", async () => {
      readAloud.configure(speech);
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls[0]!.req.session).toBeUndefined();
      expect(mocks.calls[0]!.req.text).toBe(`${"a".repeat(499)}.`);
      readAloud.stop();
      await tick();
      readAloud.toggle("m2", long);
      await tick();
      expect(mocks.opened).toHaveLength(1);
      expect(mocks.closed).toHaveLength(0);

      // Changed settings may name another service.
      readAloud.configure({ ...speech, baseUrl: "http://127.0.0.1:2/v1" });
      readAloud.toggle("m3", long);
      await tick();
      expect(mocks.opened).toHaveLength(2);
    });

    it("asks again next time when a session could not be opened", async () => {
      mocks.failOpen = true;
      readAloud.configure(speech);
      readAloud.toggle("m1", long);
      await tick();
      expect(mocks.calls[0]!.req.session).toBeUndefined();
      readAloud.stop();
      await tick();
      mocks.session = { id: "", supported: true }; // the limit of sessions was reached
      mocks.failOpen = false;
      readAloud.toggle("m2", long);
      await tick();
      readAloud.stop();
      await tick();
      readAloud.toggle("m3", long);
      await tick();
      expect(mocks.opened).toHaveLength(3);
      expect(mocks.toast.error).not.toHaveBeenCalled();
    });

    it("reads a turn the session refused, and the rest, statelessly", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      mocks.calls[0]!.resolve({ problem: "speech_session", status: 500, detail: "full context" });
      await tick();
      expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
      expect(mocks.calls).toHaveLength(2);
      expect(mocks.calls[1]!.req.session).toBeUndefined();
      expect(mocks.calls[1]!.req.text).toBe(mocks.calls[0]!.req.text);
      await answer(mocks.calls[1]!, 1);
      players[0]!.reach[0]!.done();
      await tick();
      expect(mocks.calls[2]!.req.session).toBeUndefined();
      expect(mocks.toast.error).not.toHaveBeenCalled();
      readAloud.stop();
      await tick();
      expect(mocks.closed).toHaveLength(1);
    });

    it("stops with a message when a turn fails after its audio began", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      const call = mocks.calls[0]!;
      call.onChunk({ format: "pcm", sampleRate: 24000, data: "" });
      call.onChunk({ data: btoa(String.fromCharCode(1, 0)) });
      call.resolve({ problem: "speech_session" });
      await tick();
      expect(mocks.calls).toHaveLength(1);
      expect(mocks.toast.error).toHaveBeenCalledTimes(1);
      expect(mocks.toast.error.mock.calls[0]![1]).toEqual({
        description: "The speech service stopped partway through.",
      });
      expect(readAloud.snapshot().phase).toBe("idle");
      expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
    });

    it("reads a reply stopped partway again from the start, in a new session", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      await answer(mocks.calls[0]!, 1);
      readAloud.stop();
      mocks.calls[1]?.reject(new Error("aborted"));
      await tick();
      mocks.opened.length = 0;
      mocks.calls.length = 0;

      // The kept first turn is not played before a turn of another session:
      // that turn would not have it as context.
      mocks.session = { id: "tts_2", supported: true };
      readAloud.toggle("m1", reply);
      await tick();
      expect(players[1]!.queued).toEqual([]);
      expect(mocks.opened).toHaveLength(1);
      expect(mocks.calls[0]!.req).toMatchObject({
        session: "tts_2",
        text: `${"\u4e00".repeat(79)}。`,
      });
    });

    it("replays a reply read to the end without a session or a request", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      for (let i = 0; i < 3; i++) {
        await answer(mocks.calls[i]!, i + 1);
        players[0]!.reach[i]?.done();
        await tick();
      }
      // Stopped while the last turn plays: every turn is kept.
      readAloud.stop();
      await tick();
      mocks.opened.length = 0;
      mocks.calls.length = 0;

      readAloud.toggle("m1", reply);
      await tick();
      const player = players[1]!;
      player.reach[0]!.done();
      await tick();
      player.reach[1]!.done();
      await tick();
      expect(player.queued).toEqual(["pcm:1,0", "pcm:2,0", "pcm:3,0"]);
      expect(mocks.opened).toHaveLength(0);
      expect(mocks.calls).toHaveLength(0);
    });

    it("keeps replaying part by part on a service without sessions", async () => {
      readAloud.configure(speech);
      readAloud.toggle("m1", long);
      await tick();
      await answer(mocks.calls[0]!, 1);
      readAloud.stop();
      mocks.calls[1]?.reject(new Error("aborted"));
      await tick();
      mocks.calls.length = 0;

      readAloud.toggle("m1", long);
      await tick();
      expect(players[1]!.queued).toEqual(["pcm:1,0"]);
      players[1]!.reach[0]!.done();
      await tick();
      expect(mocks.calls[0]!.req.text).toBe(`${"b".repeat(499)}.`);
    });

    it("reads a reply begun while the service could not say again from the start once it has sessions", async () => {
      mocks.session = { id: "", supported: true }; // 503 while its model loads
      readAloud.configure(speech);
      readAloud.toggle("m1", reply);
      await tick();
      expect(mocks.calls[0]!.req.session).toBeUndefined();
      await answer(mocks.calls[0]!, 1);
      readAloud.stop();
      mocks.calls[1]?.reject(new Error("aborted"));
      await tick();
      mocks.calls.length = 0;

      // The kept stateless part is not played before a session turn, and
      // the parts are cut again to the size of a turn.
      mocks.session = { id: "tts_2", supported: true };
      readAloud.toggle("m1", reply);
      await tick();
      expect(players[1]!.queued).toEqual([]);
      expect(mocks.calls).toHaveLength(1);
      expect(mocks.calls[0]!.req).toMatchObject({
        session: "tts_2",
        text: `${"\u4e00".repeat(79)}。`,
      });
    });

    it("does not replay a reply finished statelessly while the service could not say", async () => {
      mocks.session = { id: "", supported: true };
      readAloud.configure(speech);
      readAloud.toggle("m1", "Short reply.");
      await tick();
      await answer(mocks.calls[0]!, 1);
      players[0]!.finished!();
      await tick();
      mocks.calls.length = 0;

      mocks.session = { id: "tts_2", supported: true };
      readAloud.toggle("m1", "Short reply.");
      await tick();
      expect(players[1]!.queued).toEqual([]);
      expect(mocks.calls[0]!.req.session).toBe("tts_2");
    });

    it("does not replay a read that left its session partway", async () => {
      withSession();
      readAloud.toggle("m1", reply);
      await tick();
      await answer(mocks.calls[0]!, 1);
      players[0]!.reach[0]!.done();
      await tick();
      // Turn 2 is refused before audio: it and turn 3 are read statelessly.
      mocks.calls[1]!.resolve({ problem: "speech_session", status: 500 });
      await tick();
      await answer(mocks.calls[2]!, 2);
      players[0]!.reach[1]!.done();
      await tick();
      await answer(mocks.calls[3]!, 3);
      expect(mocks.calls[3]!.req.session).toBeUndefined();
      players[0]!.finished!();
      await tick();
      expect(readAloud.snapshot().phase).toBe("idle");
      mocks.calls.length = 0;

      // Every part is kept, but they do not belong together.
      mocks.session = { id: "tts_2", supported: true };
      readAloud.toggle("m1", reply);
      await tick();
      expect(players[1]!.queued).toEqual([]);
      expect(mocks.calls).toHaveLength(1);
      expect(mocks.calls[0]!.req).toMatchObject({
        session: "tts_2",
        text: `${"\u4e00".repeat(79)}。`,
      });
    });

    it("asks a service that could not say whether it has sessions again", async () => {
      mocks.session = { id: "", supported: true }; // 503 while its model loads
      readAloud.configure(speech);
      readAloud.toggle("m1", reply);
      await tick();
      expect(mocks.calls[0]!.req.session).toBeUndefined();
      readAloud.stop();
      mocks.calls[0]!.reject(new Error("aborted"));
      await tick();

      mocks.session = { id: "tts_1", supported: true };
      readAloud.toggle("m2", reply);
      await tick();
      expect(mocks.opened).toHaveLength(2);
      expect(mocks.calls[1]!.req.session).toBe("tts_1");
    });
  });

  it("stops and turns unavailable when read aloud is turned off while reading", async () => {
    readAloud.configure(speech);
    readAloud.toggle("m1", "Hello.");
    await tick();
    readAloud.configure({ ...speech, enabled: false });
    expect(readAloud.snapshot()).toMatchObject({ available: false, id: null, phase: "idle" });
    expect(mocks.calls[0]!.signal.aborted).toBe(true);
  });
});

describe("reading without a click", () => {
  const msg = (id: string, stamp: number, markdown: string, live = false): RunMessage => ({
    id,
    stamp,
    markdown,
    live,
  });
  /** Turns it on and sends a message at time 1000. */
  const send = (key = "chat") => {
    setReadAloudClockForTest(() => 1000);
    readAloud.prime();
    readAloud.arm(key);
  };
  const on = () => {
    readAloud.configure(speech);
    readAloud.setAuto(true);
  };

  it("is off at first, and cannot be turned on while read aloud is unavailable", () => {
    expect(readAloud.snapshot().auto).toBe(false);
    readAloud.setAuto(true);
    expect(readAloud.snapshot().auto).toBe(false);
    readAloud.configure(speech);
    readAloud.setAuto(true);
    expect(readAloud.snapshot().auto).toBe(true);
  });

  it("reads finished sentences while the reply is written, and the rest when it ends", async () => {
    on();
    send();
    readAloud.follow("chat", [], true);
    readAloud.follow(
      "chat",
      [msg("live-1", 1100, "Hello there. And this sentence is not fini", true)],
      true,
    );
    await tick();
    expect(players).toHaveLength(1);
    expect(mocks.calls[0]!.req.text).toBe("Hello there.");
    expect(readAloud.snapshot()).toMatchObject({ id: "live-1", phase: "preparing" });
    await answer(mocks.calls[0]!, 1);
    expect(mocks.calls).toHaveLength(1); // nothing else is finished

    readAloud.follow(
      "chat",
      [msg("e1", 1050, "Hello there. And this sentence is not finished yet")],
      false,
    );
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls[1]!.req.text).toBe("And this sentence is not finished yet");
    expect(readAloud.snapshot().id).toBe("e1");
    await answer(mocks.calls[1]!, 2);
    players[0]!.reach[1]?.done();
    await tick();
    players[0]!.finished!();
    await tick();
    expect(readAloud.snapshot().phase).toBe("idle");
    expect(mocks.calls).toHaveLength(2);
  });

  it("reads every message of the run in order, preambles included, as one read", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Let me look at the file.\n", true)], true);
    await tick();
    await answer(mocks.calls[0]!, 1);
    readAloud.follow("chat", [msg("e1", 1050, "Let me look at the file.")], true);
    readAloud.follow(
      "chat",
      [msg("e1", 1050, "Let me look at the file."), msg("live-2", 1300, "Fixed it. More to", true)],
      true,
    );
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls.map((call) => call.req.text)).toEqual([
      "Let me look at the file.",
      "Fixed it.",
    ]);
    expect(players).toHaveLength(1);
  });

  it("joins the sentences that became ready while a part was asked for into one part", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "One. ", true)], true);
    await tick();
    readAloud.follow(
      "chat",
      [msg("live-1", 1100, "One. Two is here now. Three is here as well. Fo", true)],
      true,
    );
    await answer(mocks.calls[0]!, 1);
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls[1]!.req.text).toBe("Two is here now. Three is here as well.");
  });

  it("reads nothing written before the message was sent, and nothing without a message sent", async () => {
    on();
    readAloud.follow("chat", [msg("e0", 900, "An earlier reply.")], false);
    send();
    readAloud.follow("chat", [msg("e0", 900, "An earlier reply.")], false);
    readAloud.follow("chat", [msg("live-0", 950, "Still writing the earlier one. ", true)], true);
    await tick();
    expect(mocks.calls).toHaveLength(0);
  });

  it("reads nothing for a message sent before it was turned on", async () => {
    readAloud.configure(speech);
    send();
    readAloud.setAuto(true);
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(mocks.calls).toHaveLength(0);
    expect(players).toHaveLength(0);
  });

  it("does not read a run twice, nor what the same transcript shows again", async () => {
    on();
    send();
    const done = [msg("e1", 1050, "Hello there.")];
    readAloud.follow("chat", done, true);
    readAloud.follow("chat", done, true);
    readAloud.follow("chat", done, false);
    await tick();
    await answer(mocks.calls[0]!, 1);
    players[0]!.reach[0]!.done();
    await tick();
    players[0]!.finished!();
    await tick();
    readAloud.follow("chat", done, false);
    await tick();
    expect(mocks.calls).toHaveLength(1);
    expect(readAloud.snapshot().phase).toBe("idle");
  });

  it("goes on at the next sentence when what it read is no longer how the text begins", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Fixed **the bug. And then", true)], true);
    await tick();
    await answer(mocks.calls[0]!, 1);
    readAloud.follow(
      "chat",
      [msg("e1", 1050, "Fixed **the bug. And then** some. Last one.")],
      false,
    );
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls).toHaveLength(2);
    expect(mocks.calls[1]!.req.text).toBe("Last one.");
  });

  it("ends the read when the run is stopped or fails", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    readAloud.follow("chat", [msg("e1", 1050, "Hello there. Half")], false, true);
    await tick();
    expect(readAloud.snapshot().phase).toBe("idle");
    expect(players[0]!.closed).toBe(true);
    expect(mocks.calls[0]!.signal.aborted).toBe(true);
  });

  it("closes the player of a run that wrote nothing to read", () => {
    on();
    send();
    readAloud.follow("chat", [], true);
    readAloud.follow("chat", [msg("e1", 1050, "```\ncode\n```")], false);
    expect(players[0]!.closed).toBe(true);
    expect(readAloud.snapshot().phase).toBe("idle");
  });

  it("does not read a reply to a message sent to a chat no longer shown", async () => {
    on();
    send("a");
    readAloud.show("a");
    expect(players[0]!.closed).toBe(false);
    readAloud.show("b");
    expect(players[0]!.closed).toBe(true);
    readAloud.follow("a", [msg("live-1", 1100, "Hello there. ", true)], true);
    readAloud.follow("b", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(mocks.calls).toHaveLength(0);
  });

  it("keeps the player of a first message through the new chat being shown", async () => {
    on();
    setReadAloudClockForTest(() => 1000);
    readAloud.prime(); // in the gesture, before the chat has a key
    readAloud.reset();
    readAloud.show("new");
    readAloud.arm("new");
    readAloud.follow("new", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(players).toHaveLength(1);
    expect(players[0]!.closed).toBe(false);
    expect(mocks.calls).toHaveLength(1);
  });

  it("takes over from a reply being read by hand, and from the run before", async () => {
    on();
    readAloud.toggle("old", "An earlier reply.");
    await tick();
    send();
    expect(readAloud.snapshot().id).toBe("old");
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(players[0]!.closed).toBe(true);
    expect(readAloud.snapshot().id).toBe("live-1");

    setReadAloudClockForTest(() => 2000);
    readAloud.prime();
    readAloud.arm("chat");
    readAloud.follow("chat", [msg("live-2", 2100, "Next reply. ", true)], true);
    await tick();
    expect(players[1]!.closed).toBe(true);
    expect(readAloud.snapshot().id).toBe("live-2");
  });

  it("stops for good when the reply being read is clicked or reading is stopped", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    readAloud.toggle("live-1", "");
    readAloud.follow(
      "chat",
      [msg("live-1", 1100, "Hello there. And another sentence. ", true)],
      true,
    );
    await tick();
    expect(readAloud.snapshot().phase).toBe("idle");
    expect(mocks.calls).toHaveLength(1);
  });

  it("stops, and reads no reply still to come, when turned off", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    readAloud.prime();
    readAloud.setAuto(false);
    expect(readAloud.snapshot()).toMatchObject({ auto: false, phase: "idle" });
    expect(players.every((player) => player.closed)).toBe(true);
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. More. ", true)], true);
    await tick();
    expect(mocks.calls).toHaveLength(1);
  });

  it("stops the read of the run before when turned off after another message was sent", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    // A second message, whose reply has not begun.
    setReadAloudClockForTest(() => 2000);
    readAloud.prime();
    readAloud.arm("chat");
    readAloud.setAuto(false);
    expect(readAloud.snapshot()).toMatchObject({ auto: false, id: null, phase: "idle" });
    expect(mocks.calls[0]!.signal.aborted).toBe(true);
    expect(players.every((player) => player.closed)).toBe(true);
  });

  it("does not stop a reply read by hand when turned off", async () => {
    on();
    readAloud.toggle("old", "An earlier reply.");
    await tick();
    readAloud.setAuto(false);
    expect(readAloud.snapshot()).toMatchObject({ id: "old", phase: "preparing" });
  });

  it("finishes a run that was over before it was seen running", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("e1", 1050, "Hello there.")], false);
    await tick();
    expect(mocks.calls[0]!.req.text).toBe("Hello there.");
    await answer(mocks.calls[0]!, 1);
    players[0]!.reach[0]!.done();
    await tick();
    expect(players[0]!.finished).not.toBeNull();
    players[0]!.finished!();
    await tick();
    expect(readAloud.snapshot().phase).toBe("idle");
    expect(players[0]!.closed).toBe(true);
  });

  it("reads nothing, and closes the player, for a message that was not sent", async () => {
    on();
    send();
    readAloud.unsent("chat");
    expect(players[0]!.closed).toBe(true);
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(mocks.calls).toHaveLength(0);
  });

  it("does not stop a read that has begun when told the message was not sent", async () => {
    on();
    send();
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    readAloud.unsent("chat");
    expect(readAloud.snapshot()).toMatchObject({ id: "live-1", phase: "preparing" });
  });

  it("turns off with read aloud", () => {
    on();
    readAloud.prime();
    readAloud.configure({ ...speech, enabled: false });
    expect(readAloud.snapshot()).toMatchObject({ auto: false, available: false });
    expect(players[0]!.closed).toBe(true);
  });

  it("makes a player when the reply begins if none could be made when sending", async () => {
    on();
    failCreate = true;
    send();
    failCreate = false;
    readAloud.follow("chat", [msg("live-1", 1100, "Hello there. ", true)], true);
    await tick();
    expect(players).toHaveLength(1);
    expect(mocks.calls).toHaveLength(1);
  });

  it("reads the run in one voice session, in turns sized for it", async () => {
    mocks.session = { id: "tts_1", supported: true };
    on();
    send();
    readAloud.follow(
      "chat",
      [msg("live-1", 1100, `${"\u4e00".repeat(79)}。${"\u4e8c".repeat(79)}。`, true)],
      true,
    );
    await tick();
    expect(mocks.opened).toHaveLength(1);
    expect(mocks.calls[0]!.req).toMatchObject({
      session: "tts_1",
      text: `${"\u4e00".repeat(79)}。`,
    });
    await answer(mocks.calls[0]!, 1);
    players[0]!.reach[0]!.done();
    await tick();
    expect(mocks.calls[1]!.req.session).toBe("tts_1");
    readAloud.stop();
    mocks.calls[1]!.reject(new Error("aborted"));
    await tick();
    expect(mocks.closed.map((req) => req.session)).toEqual(["tts_1"]);
  });
});
