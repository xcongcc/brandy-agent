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
    expect(sources).toHaveLength(0);
    player.pcm(new Uint8Array([0, 64, 9]), 24000);
    expect(Array.from(sources[0]!.buffer!.samples)).toEqual([0.5]);
  });

  it("reads samples from a view into a larger buffer", () => {
    const { sources, create } = fakeContext();
    const player = new SpeechPlayer(create);
    const whole = pcm(111, 16384, 222);
    player.pcm(whole.subarray(2, 4), 24000);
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

describe("SpeechPlayer playback position", () => {
  it("reports where queued audio ends, or now when nothing is queued", () => {
    const { ctx, create } = fakeContext();
    const player = new SpeechPlayer(create);
    expect(player.end).toBe(10);
    player.pcm(pcm(1, 2, 3, 4), 4);
    // One second of audio after the lead.
    expect(player.end).toBeCloseTo(11.08);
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
