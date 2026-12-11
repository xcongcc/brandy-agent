import { beforeEach, expect, it, vi } from "vitest";

import type { SpeechChunk, SpeechRequest, SpeechResult } from "../mygo";

type FakeChannel = { onmessage: ((chunk: SpeechChunk) => void) | null; closed: boolean };

const mocks = vi.hoisted(() => {
  const speak = Object.assign(
    vi.fn<(req: SpeechRequest, channel: FakeChannel) => Promise<SpeechResult>>(),
    {
      // The generated binding has `with` for call options. Speech must not use it.
      with: vi.fn(() => {
        throw new Error("speak was called with call options");
      }),
    },
  );
  return { speak, channels: [] as FakeChannel[] };
});

vi.mock("mygo-runtime", () => ({
  isMyGo: () => true,
  Channel: class {
    closed = false;
    constructor(public onmessage: ((chunk: SpeechChunk) => void) | null = null) {
      mocks.channels.push(this);
    }
    close() {
      this.closed = true;
    }
  },
}));
vi.mock("../mygo", () => ({ PiConfig: { speak: mocks.speak }, events: {} }));

const req: SpeechRequest = {
  providerId: "",
  baseUrl: "http://127.0.0.1:1/v1",
  keyEnv: "",
  model: "m",
  voice: "v",
  speed: 1,
  text: "Hi.",
};

let api: typeof import("./api").api;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.channels.length = 0;
  ({ api } = await import("./api"));
});

it("streams through a channel and never passes the abort signal to the call (P-108)", async () => {
  const chunks: SpeechChunk[] = [];
  mocks.speak.mockImplementation(async (_req, channel) => {
    channel.onmessage!({ format: "pcm", sampleRate: 24000, data: "" });
    channel.onmessage!({ data: "AQI=" });
    return {};
  });
  const result = await api.speak(req, (chunk) => chunks.push(chunk), new AbortController().signal);

  expect(result).toEqual({});
  expect(chunks.map((chunk) => chunk.data)).toEqual(["", "AQI="]);
  expect(mocks.speak).toHaveBeenCalledWith(req, mocks.channels[0]);
  expect(mocks.speak.with).not.toHaveBeenCalled();
  expect(mocks.channels[0]!.closed).toBe(false);
});

it("cancels by closing the channel, and the call's rejection reaches the caller", async () => {
  let fail!: (reason: unknown) => void;
  mocks.speak.mockImplementation(
    () =>
      new Promise<SpeechResult>((_, reject) => {
        fail = reject;
      }),
  );
  const abort = new AbortController();
  const call = api.speak(req, () => {}, abort.signal);
  await Promise.resolve();
  expect(mocks.channels[0]!.closed).toBe(false);

  abort.abort();
  expect(mocks.channels[0]!.closed).toBe(true);
  fail(new Error("context canceled"));
  await expect(call).rejects.toThrow("context canceled");
});

it("does not start a call for a signal that is already aborted", async () => {
  const abort = new AbortController();
  abort.abort(new Error("stopped"));
  await expect(api.speak(req, () => {}, abort.signal)).rejects.toThrow("stopped");
  expect(mocks.speak).not.toHaveBeenCalled();
  expect(mocks.channels).toHaveLength(0);
});

it("leaves a finished call's channel alone when the signal aborts later", async () => {
  mocks.speak.mockResolvedValue({});
  const abort = new AbortController();
  await api.speak(req, () => {}, abort.signal);
  abort.abort();
  expect(mocks.channels[0]!.closed).toBe(false);
});
