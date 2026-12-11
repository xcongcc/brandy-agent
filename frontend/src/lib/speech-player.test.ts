import { describe, expect, it, vi } from "vitest";

import { SpeechPlayer, type SpeechAudioContext } from "./speech-player";

type FakeSource = {
  buffer: { duration: number; samples: Float32Array } | null;
  startedAt: number | null;
  stopped: boolean;
  onended: (() => void) | null;
  connect: () => void;
  start: (at: number) => void;
  stop: () => void;
};

function fakeContext() {
  const sources: FakeSource[] = [];
  const ctx = {
    currentTime: 10,
    destination: {},
    closed: false,
    decoded: [] as ArrayBuffer[],
    failDecode: false,
    resume: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => {
      ctx.closed = true;
      return Promise.resolve();
    }),
    createBuffer: (_channels: number, length: number, sampleRate: number) => {
      const samples = new Float32Array(length);
      return { duration: length / sampleRate, samples, getChannelData: () => samples };
    },
    createBufferSource: () => {
      const source: FakeSource = {
        buffer: null,
        startedAt: null,
        stopped: false,
        onended: null,
        connect: () => {},
        start: (at) => {
          source.startedAt = at;
        },
        stop: () => {
          source.stopped = true;
        },
      };
      sources.push(source);
      return source;
    },
    decodeAudioData: (data: ArrayBuffer) => {
      ctx.decoded.push(data);
      if (ctx.failDecode) return Promise.reject(new Error("bad file"));
      return Promise.resolve({ duration: 2, samples: new Float32Array(0) });
    },
  };
  return { ctx, sources, create: () => ctx as unknown as SpeechAudioContext };
}

/** Little-endian 16-bit samples as bytes. */
function pcm(...samples: number[]): Uint8Array {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((sample, i) => view.setInt16(i * 2, sample, true));
  return bytes;
}

describe("SpeechPlayer", () => {
  it("resumes the context it creates, so a click can start sound", () => {
    const { ctx, create } = fakeContext();
    new SpeechPlayer(create);
    expect(ctx.resume).toHaveBeenCalledOnce();
  });

  it("queues PCM parts back to back and converts the samples", () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    const started = vi.fn();
    player.onStart = started;
    player.pcm(pcm(0, 16384, -32768), 24000);
    player.pcm(new Uint8Array(24000 * 2), 24000);
    player.pcm(pcm(1), 24000);
    player.flush();

    expect(started).toHaveBeenCalledOnce();
    expect(Array.from(sources[0]!.buffer!.samples)).toEqual([0, 0.5, -1]);
    const first = sources[0]!.startedAt!;
    expect(first).toBeGreaterThan(10);
    expect(sources[1]!.startedAt).toBeCloseTo(first + 3 / 24000, 9);
    expect(sources[2]!.startedAt).toBeCloseTo(first + 3 / 24000 + 1, 9);
  });

  it("ignores an empty part and a trailing odd byte", () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(new Uint8Array(0), 24000);
    player.pcm(new Uint8Array([1]), 24000);
    player.flush();
    expect(sources).toHaveLength(0);
    player.pcm(new Uint8Array([0, 64, 9]), 24000);
    player.flush();
    expect(Array.from(sources[0]!.buffer!.samples)).toEqual([0.5]);
  });

  it("reads samples from a view into a larger buffer", () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    const whole = pcm(111, 16384, 222);
    player.pcm(whole.subarray(2, 4), 24000);
    player.flush();
    expect(Array.from(sources[0]!.buffer!.samples)).toEqual([0.5]);
  });

  it("finishes only after the last queued part has ended", async () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(pcm(1, 2), 24000);
    player.pcm(pcm(3, 4), 24000);
    let done = false;
    const finished = player.finish().then(() => {
      done = true;
    });
    sources[0]!.onended!();
    await Promise.resolve();
    expect(done).toBe(false);
    sources[1]!.onended!();
    await finished;
    expect(done).toBe(true);
  });

  it("finishes at once when nothing is queued", async () => {
    const { create } = fakeContext();
    await expect(new SpeechPlayer(create).finish()).resolves.toBeUndefined();
  });

  it("decodes a whole file and plays it", async () => {
    const { ctx, sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    const file = new Uint8Array([73, 68, 51, 4]);
    await player.encoded(file.subarray(1));
    expect(Array.from(new Uint8Array(ctx.decoded[0]!))).toEqual([68, 51, 4]);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.buffer!.duration).toBe(2);
  });

  it("rejects a file that cannot be decoded", async () => {
    const { ctx, sources, create } = fakeContext();
    ctx.failDecode = true;
    const player = new SpeechPlayer(create);
    await expect(player.encoded(new Uint8Array([1, 2]))).rejects.toThrow("bad file");
    expect(sources).toHaveLength(0);
  });

  it("close stops every part, settles finish, and releases the context", async () => {
    const { ctx, sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(pcm(1, 2), 24000);
    player.pcm(pcm(3, 4), 24000);
    const finished = player.finish();
    player.close();
    await finished;
    expect(sources.every((source) => source.stopped)).toBe(true);
    expect(ctx.close).toHaveBeenCalledOnce();

    player.pcm(pcm(5, 6), 24000);
    await player.encoded(new Uint8Array([1, 2]));
    expect(sources).toHaveLength(2);
    player.close();
    expect(ctx.close).toHaveBeenCalledOnce();
  });
});

describe("SpeechPlayer drain", () => {
  /** Plays one part to its end and returns a flag set when `finish` resolves. */
  function playToEnd(latency: { outputLatency?: number; baseLatency?: number } = {}) {
    const fake = fakeContext();
    Object.assign(fake.ctx, latency);
    const player = new SpeechPlayer(fake.create);
    player.pcm(pcm(1, 2), 24000);
    const state = { done: false };
    void player.finish().then(() => (state.done = true));
    fake.sources[0]!.onended!();
    return { ...fake, player, state };
  }

  it("lets the device play out the tail before finishing: the reported latency plus a margin", async () => {
    vi.useFakeTimers();
    try {
      const { state } = playToEnd({ outputLatency: 0.183, baseLatency: 0.003 });
      await vi.advanceTimersByTimeAsync(255);
      expect(state.done).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(state.done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["none reported", {}, 250],
    ["a value that is not a number", { outputLatency: NaN }, 250],
    ["zero", { outputLatency: 0 }, 250],
    ["an implausibly long one, held to a second", { outputLatency: 30 }, 1000],
  ])("falls back for %s", async (_name, latency, wait) => {
    vi.useFakeTimers();
    try {
      const { state } = playToEnd(latency);
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(state.done).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(state.done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not wait when stopped: close ends the drain at once and leaves no timer", async () => {
    vi.useFakeTimers();
    try {
      const { player, state, ctx } = playToEnd({ outputLatency: 0.183 });
      await vi.advanceTimersByTimeAsync(10);
      expect(state.done).toBe(false);
      player.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(state.done).toBe(true);
      expect(ctx.closed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stopped while audio still plays, it finishes at once with no drain", async () => {
    vi.useFakeTimers();
    try {
      const { create } = fakeContext();
      const player = new SpeechPlayer(create);
      player.pcm(pcm(1, 2), 24000);
      let done = false;
      void player.finish().then(() => (done = true));
      player.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits only what is left of the drain when finish is asked after the end", async () => {
    vi.useFakeTimers();
    try {
      const { sources, create } = fakeContext();
      const player = new SpeechPlayer(create);
      player.pcm(pcm(1, 2), 24000);
      player.flush();
      sources[0]!.onended!();
      await vi.advanceTimersByTimeAsync(200);
      let done = false;
      void player.finish().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(49);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(done).toBe(true);

      // Long after the end, there is nothing to wait for.
      await vi.advanceTimersByTimeAsync(5000);
      let late = false;
      void player.finish().then(() => (late = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(late).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a part queued during the drain is played before finish resolves again", async () => {
    vi.useFakeTimers();
    try {
      const { player, sources } = playToEnd();
      player.pcm(new Uint8Array(24000), 24000);
      let done = false;
      void player.finish().then(() => (done = true));
      await vi.advanceTimersByTimeAsync(400);
      expect(done).toBe(false);
      sources[1]!.onended!();
      await vi.advanceTimersByTimeAsync(251);
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SpeechPlayer start", () => {
  it("reports through ready that the context could not start", async () => {
    const { ctx, create } = fakeContext();
    ctx.resume.mockReturnValueOnce(Promise.reject(new Error("blocked")));
    const player = new SpeechPlayer(create);
    await expect(player.ready()).rejects.toThrow("blocked");
    await expect(new SpeechPlayer(fakeContext().create).ready()).resolves.toBeUndefined();
  });
});

describe("SpeechPlayer playback position", () => {
  it("reports where queued audio ends, or now when nothing is queued", () => {
    const { ctx, create } = fakeContext();
    const player = new SpeechPlayer(create);
    expect(player.end).toBe(10);
    player.pcm(pcm(1, 2, 3, 4), 4);
    // One second of audio after the lead.
    expect(player.end).toBeCloseTo(11.08);
    // Audio still buffered counts too.
    ctx.currentTime = 12;
    player.pcm(pcm(1, 2), 4);
    expect(player.end).toBeCloseTo(12.5);
    player.flush();
    ctx.currentTime = 20;
    expect(player.end).toBe(20);
  });

  it("waits until the context's clock reaches a time", async () => {
    vi.useFakeTimers();
    try {
      const { ctx, create } = fakeContext();
      const player = new SpeechPlayer(create);
      let reached = false;
      void player.reached(12).then(() => (reached = true));
      await vi.advanceTimersByTimeAsync(1999);
      expect(reached).toBe(false);
      // The clock ran slow: it checks again for what is left.
      ctx.currentTime = 11.5;
      await vi.advanceTimersByTimeAsync(1);
      expect(reached).toBe(false);
      ctx.currentTime = 12;
      await vi.advanceTimersByTimeAsync(500);
      expect(reached).toBe(true);

      let past = false;
      void player.reached(5).then(() => (past = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(past).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("releases a wait when it is closed", async () => {
    vi.useFakeTimers();
    try {
      const { create } = fakeContext();
      const player = new SpeechPlayer(create);
      let reached = false;
      void player.reached(100).then(() => (reached = true));
      player.close();
      await vi.advanceTimersByTimeAsync(0);
      expect(reached).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SpeechPlayer buffering", () => {
  /** A part of `seconds` at 10 samples a second. */
  const part = (seconds: number) => new Uint8Array(seconds * 10 * 2);

  it("starts a stream only once 0.4 s of it has arrived", () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    const started = vi.fn();
    player.onStart = started;
    player.pcm(part(0.2), 10);
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(0);
    expect(started).not.toHaveBeenCalled();
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(3);
    expect(started).toHaveBeenCalledOnce();
    // Back to back from one start.
    expect(sources[1]!.startedAt).toBeCloseTo(sources[0]!.startedAt! + 0.2);
    expect(sources[2]!.startedAt).toBeCloseTo(sources[0]!.startedAt! + 0.3);
  });

  it("plays a stream shorter than the buffer when it ends", async () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(0);
    void player.finish();
    expect(sources).toHaveLength(1);
  });

  it("adds a part at once while audio is still scheduled ahead", () => {
    const { ctx, sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(part(1), 10);
    ctx.currentTime = 10.5;
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(2);
    expect(sources[1]!.startedAt).toBeCloseTo(11.08);
  });

  it("continues scheduled audio exactly where it ends, with no lead added", () => {
    // Three 0.4 s parts arriving 30 to 50 ms before the one before them ends.
    const { ctx, sources, create } = fakeContext();
    ctx.currentTime = 0;
    const player = new SpeechPlayer(create);
    player.pcm(part(0.4), 10);
    ctx.currentTime = 0.45;
    player.pcm(part(0.4), 10);
    ctx.currentTime = 0.85;
    player.pcm(part(0.4), 10);
    [0.08, 0.48, 0.88].forEach((at, i) => expect(sources[i]!.startedAt).toBeCloseTo(at, 9));
    for (let i = 1; i < sources.length; i++) {
      expect(sources[i]!.startedAt).toBeCloseTo(
        sources[i - 1]!.startedAt! + sources[i - 1]!.buffer!.duration,
        9,
      );
    }
    // Nothing ran dry, so the buffer did not grow: a later dry spell needs 0.8 s, not more.
    ctx.currentTime = 5;
    player.pcm(part(0.7), 10);
    expect(sources).toHaveLength(3);
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(5);
  });

  it("buffers again after running dry, twice as much each time up to 2 s", () => {
    const { ctx, sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(part(0.4), 10);
    expect(sources).toHaveLength(1);

    // Ran dry: now 0.8 s is needed.
    ctx.currentTime = 20;
    player.pcm(part(0.4), 10);
    player.pcm(part(0.3), 10);
    expect(sources).toHaveLength(1);
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(4);
    expect(sources[1]!.startedAt).toBeCloseTo(20.08);

    // Dry again: 1.6 s, then 2 s and no more.
    for (const [now, needed] of [
      [30, 1.6],
      [40, 2],
      [50, 2],
    ] as const) {
      ctx.currentTime = now;
      const before = sources.length;
      player.pcm(part(needed - 0.1), 10);
      expect(sources).toHaveLength(before);
      player.pcm(part(0.1), 10);
      expect(sources).toHaveLength(before + 2);
    }
  });

  it("does not count the parts of one refill as running dry again", () => {
    const { ctx, sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    player.pcm(part(0.4), 10);
    ctx.currentTime = 20;
    // Many small parts fill one 0.8 s buffer; the amount doubles once, not per part.
    for (let i = 0; i < 7; i++) player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(1);
    player.pcm(part(0.1), 10);
    expect(sources).toHaveLength(9);
  });

  it("plays what is buffered before a decoded file, and drops it on close", async () => {
    const first = fakeContext();
    const player = new SpeechPlayer(first.create);
    player.pcm(part(0.1), 10);
    await player.encoded(new Uint8Array([1]));
    expect(first.sources).toHaveLength(2);

    const second = fakeContext();
    const closed = new SpeechPlayer(second.create);
    closed.pcm(part(0.1), 10);
    closed.close();
    closed.flush();
    expect(second.sources).toHaveLength(0);
    expect(closed.end).toBe(10);
  });
});
