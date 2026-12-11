import { afterEach, describe, expect, it, vi } from "vitest";

import type { Provider, SpeechChunk, SpeechRequest, SpeechResult } from "../mygo";
import { setLocale } from "./i18n";
import {
  base64Bytes,
  emptySpeechAudio,
  feedSpeech,
  playSpeech,
  queueSpeech,
  speechCapable,
  speechProblemText,
  speechReady,
  speechRequest,
} from "./speech";
import type { SpeechPlayer } from "./speech-player";

const mocks = vi.hoisted(() => ({
  speak:
    vi.fn<
      (
        req: SpeechRequest,
        onChunk: (chunk: SpeechChunk) => void,
        signal: AbortSignal,
      ) => Promise<SpeechResult>
    >(),
}));
vi.mock("./api", () => ({ api: { speak: mocks.speak } }));

afterEach(() => {
  setLocale("en");
  vi.clearAllMocks();
});

function fakePlayer() {
  const calls: string[] = [];
  const player = {
    pcm: (bytes: Uint8Array, rate: number) =>
      calls.push(`pcm ${Array.from(bytes).join(",")} @${rate}`),
    encoded: vi.fn(async (bytes: Uint8Array) => {
      calls.push(`file ${Array.from(bytes).join(",")}`);
    }),
    flush: vi.fn(),
    ready: vi.fn(() => Promise.resolve()),
    finish: vi.fn(async () => {
      calls.push("finish");
    }),
  };
  return { calls, player, asPlayer: player as unknown as SpeechPlayer };
}

const req: SpeechRequest = {
  providerId: "",
  baseUrl: "http://127.0.0.1:1/v1",
  keyEnv: "",
  model: "tts-1",
  voice: "alloy",
  speed: 1,
  text: "Hi.",
};
const b64 = (...bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe("playSpeech", () => {
  it("plays PCM parts as they arrive, at the declared rate, then waits for the end", async () => {
    const { calls, asPlayer } = fakePlayer();
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "pcm", sampleRate: 16000, data: "" });
      onChunk({ data: b64(1, 2) });
      onChunk({ data: b64(3, 4) });
      calls.push("call settled");
      return {};
    });
    const result = await playSpeech(req, asPlayer, new AbortController().signal);
    expect(result.problem).toBeUndefined();
    expect(calls).toEqual(["pcm 1,2 @16000", "pcm 3,4 @16000", "call settled", "finish"]);
  });

  it("uses 24 kHz when the first part names no rate", async () => {
    const { calls, asPlayer } = fakePlayer();
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "pcm", data: b64(1, 2) });
      return {};
    });
    await playSpeech(req, asPlayer, new AbortController().signal);
    expect(calls[0]).toBe("pcm 1,2 @24000");
  });

  it("joins a file's parts and decodes it once", async () => {
    const { calls, asPlayer } = fakePlayer();
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "mp3", data: b64(73, 68) });
      onChunk({ data: b64(51) });
      return {};
    });
    await playSpeech(req, asPlayer, new AbortController().signal);
    expect(calls).toEqual(["file 73,68,51", "finish"]);
  });

  it("returns the problem without waiting for audio", async () => {
    const { calls, asPlayer } = fakePlayer();
    mocks.speak.mockResolvedValue({ problem: "unauthorized", status: 401 });
    const result = await playSpeech(req, asPlayer, new AbortController().signal);
    expect(result).toEqual({ problem: "unauthorized", status: 401 });
    expect(calls).toEqual([]);
  });

  it("reports a file that cannot be decoded as bad audio", async () => {
    const { player, asPlayer } = fakePlayer();
    player.encoded.mockRejectedValue(new Error("bad file"));
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "wav", data: b64(1) });
      return {};
    });
    const result = await playSpeech(req, asPlayer, new AbortController().signal);
    expect(result.problem).toBe("bad_audio");
    expect(player.finish).not.toHaveBeenCalled();
  });

  it("passes the request and the signal to the call", async () => {
    const { asPlayer } = fakePlayer();
    mocks.speak.mockResolvedValue({});
    const abort = new AbortController();
    await playSpeech(req, asPlayer, abort.signal);
    expect(mocks.speak.mock.calls[0]![0]).toBe(req);
    expect(mocks.speak.mock.calls[0]![2]).toBe(abort.signal);
  });
});

describe("feedSpeech and queueSpeech", () => {
  it("queues without waiting for the end and keeps what it played", async () => {
    const { calls, asPlayer } = fakePlayer();
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "pcm", sampleRate: 16000, data: "" });
      onChunk({ data: "AQI=" });
      onChunk({ data: "AwQ=" });
      return {};
    });
    const audio = emptySpeechAudio();
    const result = await feedSpeech(req, asPlayer, new AbortController().signal, audio);
    expect(result).toEqual({});
    expect(calls).toEqual(["pcm 1,2 @16000", "pcm 3,4 @16000"]);
    expect(audio).toMatchObject({ format: "pcm", sampleRate: 16000, bytes: 4 });

    const again = fakePlayer();
    await queueSpeech(audio, again.asPlayer);
    expect(again.calls).toEqual(["pcm 1,2 @16000", "pcm 3,4 @16000"]);
  });

  it("asks for nothing when the player cannot start", async () => {
    const { player, asPlayer } = fakePlayer();
    player.ready.mockRejectedValueOnce(new Error("blocked"));
    await expect(feedSpeech(req, asPlayer, new AbortController().signal)).rejects.toThrow(
      "blocked",
    );
    expect(mocks.speak).not.toHaveBeenCalled();
  });

  it("replays a kept file by decoding it whole", async () => {
    const { asPlayer } = fakePlayer();
    mocks.speak.mockImplementation(async (_req, onChunk) => {
      onChunk({ format: "mp3", data: "AQI=" });
      onChunk({ data: "Aw==" });
      return {};
    });
    const audio = emptySpeechAudio();
    await feedSpeech(req, asPlayer, new AbortController().signal, audio);
    const again = fakePlayer();
    await queueSpeech(audio, again.asPlayer);
    expect(again.calls).toEqual(["file 1,2,3"]);
  });
});

describe("speech helpers", () => {
  it("decodes base64", () => {
    expect(Array.from(base64Bytes(b64(0, 255, 16)))).toEqual([0, 255, 16]);
    expect(base64Bytes("").byteLength).toBe(0);
  });

  it("offers only providers with an address and an OpenAI API type", () => {
    const provider = (next: Partial<Provider>): Provider => ({
      id: "p",
      apiKeySet: true,
      models: [],
      entryHash: "",
      ...next,
    });
    expect(speechCapable(provider({ baseUrl: "https://x/v1", api: "openai-completions" }))).toBe(
      true,
    );
    expect(speechCapable(provider({ baseUrl: "https://x/v1", api: "openai-responses" }))).toBe(
      true,
    );
    expect(speechCapable(provider({ baseUrl: "https://x/v1" }))).toBe(true);
    expect(speechCapable(provider({ baseUrl: "https://x", api: "anthropic-messages" }))).toBe(
      false,
    );
    expect(speechCapable(provider({ api: "openai-completions" }))).toBe(false);
  });

  it("is ready only with a service, a model, and a voice", () => {
    expect(speechReady({ enabled: false, speed: 1 })).toBe(false);
    expect(speechReady({ enabled: false, speed: 1, baseUrl: "http://x", model: "m" })).toBe(false);
    expect(
      speechReady({ enabled: false, speed: 1, baseUrl: "http://x", model: "m", voice: "v" }),
    ).toBe(true);
    expect(speechReady({ enabled: false, speed: 1, providerId: "p", model: "m", voice: "v" })).toBe(
      true,
    );
  });

  it("sends a provider without the separate address and key variable", () => {
    const speech = {
      enabled: true,
      providerId: "p",
      baseUrl: "http://old/v1",
      keyEnv: "OLD_KEY",
      model: "m",
      voice: "v",
      speed: 1.5,
    };
    expect(speechRequest(speech, "Hi.")).toEqual({
      providerId: "p",
      baseUrl: "",
      keyEnv: "",
      model: "m",
      voice: "v",
      speed: 1.5,
      text: "Hi.",
    });
    expect(speechRequest({ ...speech, providerId: "" }, "Hi.")).toMatchObject({
      providerId: "",
      baseUrl: "http://old/v1",
      keyEnv: "OLD_KEY",
    });
  });

  it("explains a problem in the app language and shows unknown codes as they are", () => {
    expect(speechProblemText({ problem: "unauthorized", status: 401 })).toBe(
      "The speech service rejected the key (HTTP 401).",
    );
    expect(speechProblemText({ problem: "missing_env", detail: "TTS_KEY" })).toBe(
      "The environment variable TTS_KEY is not set in brandy's environment.",
    );
    expect(speechProblemText({ problem: "something_new" })).toBe("something_new");
    setLocale("zh");
    expect(speechProblemText({ problem: "key_required" })).toBe(
      "其他机器上的语音服务需要密钥，请填写保存密钥的环境变量名。",
    );
  });
});
