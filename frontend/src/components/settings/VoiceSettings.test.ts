import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../../lib/i18n";
import type {
  Preferences,
  Speech,
  SpeechChunk,
  SpeechRequest,
  SpeechResult,
  SpeechVoicesResult,
} from "../../mygo";
import { VoiceSettings } from "./VoiceSettings";

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
  setPreferences: vi.fn<(p: Preferences) => Promise<void>>(),
  speak:
    vi.fn<
      (
        req: SpeechRequest,
        onChunk: (chunk: SpeechChunk) => void,
        signal: AbortSignal,
      ) => Promise<SpeechResult>
    >(),
  speechVoices: vi.fn<(req: SpeechRequest, signal: AbortSignal) => Promise<SpeechVoicesResult>>(),
  players: [] as { closed: boolean; onStart: (() => void) | null }[],
  failPlayer: false,
}));
vi.mock("../../lib/api", () => ({
  api: {
    piConfigInspect: mocks.inspect,
    setPreferences: mocks.setPreferences,
    speak: mocks.speak,
    speechVoices: mocks.speechVoices,
  },
}));
vi.mock("../../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock("../../lib/speech-player", () => ({
  SpeechPlayer: class {
    closed = false;
    onStart: (() => void) | null = null;
    constructor() {
      if (mocks.failPlayer) throw new Error("no audio");
      mocks.players.push(this);
    }
    pcm() {}
    async encoded() {}
    flush() {}
    async ready() {}
    async finish() {}
    close() {
      this.closed = true;
    }
  },
}));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Call = {
  req: SpeechRequest;
  signal: AbortSignal;
  resolve: (result: SpeechResult) => void;
  reject: (reason: unknown) => void;
};

let host: HTMLDivElement;
let root: Root;
let calls: Call[];
const onSaved = vi.fn();

const local: Speech = {
  enabled: false,
  baseUrl: "http://127.0.0.1:18124/v1",
  model: "moss-tts-realtime",
  voice: "yj",
  speed: 1,
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  calls = [];
  mocks.players.length = 0;
  mocks.failPlayer = false;
  mocks.inspect.mockResolvedValue({
    providers: [
      { id: "voicebox", name: "Voice Box", api: "openai-completions", baseUrl: "https://v/v1" },
      { id: "claude", api: "anthropic-messages", baseUrl: "https://a" },
    ],
  });
  mocks.setPreferences.mockResolvedValue();
  mocks.speak.mockImplementation(
    (req, _onChunk, signal) =>
      new Promise<SpeechResult>((resolve, reject) => {
        calls.push({ req, signal, resolve, reject });
      }),
  );
});

afterEach(() => {
  setLocale("en");
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function render(saved: Speech) {
  await act(async () => {
    root.render(createElement(VoiceSettings, { saved, onSaved }));
  });
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Sets a number field, which has no text selection to type into. */
function setNumber(field: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const input = (id: string) => host.querySelector<HTMLInputElement>(`#${id}`);
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === label);
const status = () => host.querySelector('[role="status"]')?.textContent ?? "";

async function click(label: string) {
  await act(async () => {
    button(label)!.click();
  });
}

describe("VoiceSettings", () => {
  it("shows the address and key variable of a separate service", async () => {
    await render(local);
    expect(input("speech-base-url")!.value).toBe("http://127.0.0.1:18124/v1");
    expect(input("speech-key-env")!.value).toBe("");
    expect(input("speech-model")!.value).toBe("moss-tts-realtime");
    expect(input("speech-voice")!.value).toBe("yj");
    expect(host.querySelector('[aria-label="Speech service"]')!.textContent).toContain(
      "Another address",
    );
  });

  it("hides them for a provider and says where its key goes", async () => {
    await render({
      enabled: false,
      providerId: "voicebox",
      model: "tts-1",
      voice: "alloy",
      speed: 1,
    });
    expect(input("speech-base-url")).toBeNull();
    expect(input("speech-key-env")).toBeNull();
    expect(host.querySelector('[aria-label="Speech service"]')!.textContent).toContain(
      "Voice Box (voicebox)",
    );
    expect(host.textContent).toContain("The key is sent only to that address.");
  });

  it("keeps a saved provider that is gone instead of replacing it", async () => {
    await render({ enabled: false, providerId: "removed", model: "m", voice: "v", speed: 1 });
    expect(host.querySelector('[aria-label="Speech service"]')!.textContent).toContain("removed");
  });

  it("cannot preview before a service, a model, and a voice are set", async () => {
    await render({ enabled: false, speed: 1 });
    expect(button("Preview voice")!.disabled).toBe(true);
    type(input("speech-base-url")!, "http://127.0.0.1:1/v1");
    type(input("speech-model")!, "m");
    expect(button("Preview voice")!.disabled).toBe(true);
    type(input("speech-voice")!, "v");
    expect(button("Preview voice")!.disabled).toBe(false);
  });

  it("previews the unsaved draft and returns to idle when it has played", async () => {
    await render(local);
    type(input("speech-voice")!, "bfy");
    await click("Preview voice");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.req).toEqual({
      providerId: "",
      baseUrl: "http://127.0.0.1:18124/v1",
      keyEnv: "",
      model: "moss-tts-realtime",
      voice: "bfy",
      speed: 1,
      text: "Hello, this is the voice brandy reads replies in.",
    });
    expect(mocks.setPreferences).not.toHaveBeenCalled();
    const stop = button("Stop preview")!;
    expect(stop.getAttribute("aria-busy")).toBe("true");

    act(() => mocks.players[0]!.onStart!());
    expect(button("Stop preview")!.getAttribute("aria-busy")).toBe("false");

    await act(async () => calls[0]!.resolve({}));
    expect(button("Preview voice")).toBeDefined();
    expect(mocks.players[0]!.closed).toBe(true);
    expect(status()).toBe("");
  });

  it("explains a failed preview", async () => {
    await render(local);
    await click("Preview voice");
    await act(async () => calls[0]!.resolve({ problem: "not_found", status: 404 }));
    expect(status()).toBe("No speech endpoint at this address (HTTP 404). Check the base URL.");
    expect(button("Preview voice")).toBeDefined();
    expect(mocks.players[0]!.closed).toBe(true);
  });

  it("reports a call that fails outright", async () => {
    await render(local);
    await click("Preview voice");
    await act(async () => calls[0]!.reject(new Error("ipc")));
    expect(status()).toBe("The preview failed.");
  });

  it("says so when the window cannot play audio", async () => {
    mocks.failPlayer = true;
    await render(local);
    await click("Preview voice");
    expect(status()).toBe("This window can't play audio.");
    expect(calls).toHaveLength(0);
  });

  it("stops: the request is aborted, the player closed, and a late error stays silent", async () => {
    await render(local);
    await click("Preview voice");
    await click("Stop preview");
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(mocks.players[0]!.closed).toBe(true);
    expect(button("Preview voice")).toBeDefined();
    await act(async () => calls[0]!.reject(new Error("aborted")));
    expect(status()).toBe("");
  });

  it("stops the preview when a field changes or the section goes away", async () => {
    await render(local);
    await click("Preview voice");
    type(input("speech-model")!, "other");
    expect(calls[0]!.signal.aborted).toBe(true);
    expect(button("Preview voice")).toBeDefined();

    await click("Preview voice");
    act(() => root.unmount());
    expect(calls[1]!.signal.aborted).toBe(true);
    expect(mocks.players[1]!.closed).toBe(true);
    root = createRoot(host);
  });

  it("saves the whole draft once it differs from what is saved", async () => {
    await render(local);
    expect(button("Save voice settings")!.disabled).toBe(true);
    type(input("speech-key-env")!, "TTS_API_KEY");
    setNumber(input("speech-speed")!, "1.5");
    await click("Save voice settings");
    expect(mocks.setPreferences).toHaveBeenCalledWith({
      speech: { ...local, keyEnv: "TTS_API_KEY", speed: 1.5 },
    });
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("turns read aloud on as part of the draft", async () => {
    await render(local);
    const box = host.querySelector<HTMLElement>(
      '[role="checkbox"][aria-label="Read replies aloud"]',
    )!;
    expect(box.getAttribute("aria-checked")).toBe("false");
    await act(async () => box.click());
    expect(box.getAttribute("aria-checked")).toBe("true");
    await click("Save voice settings");
    expect(mocks.setPreferences).toHaveBeenCalledWith({ speech: { ...local, enabled: true } });
  });

  it("returns an out-of-range speed to normal when the field is left", async () => {
    await render(local);
    const speed = input("speech-speed")!;
    setNumber(speed, "9");
    expect(button("Save voice settings")!.disabled).toBe(true);
    act(() => {
      speed.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(speed.value).toBe("1");
  });

  it("lists the service's voices", async () => {
    mocks.speechVoices.mockResolvedValue({
      voices: [{ id: "yj", name: "Yu Jie" }, { id: "bfy" }],
    });
    await render(local);
    await click("Load voices");
    expect(mocks.speechVoices.mock.calls[0]![0]).toMatchObject({
      baseUrl: "http://127.0.0.1:18124/v1",
      text: "",
    });
    const listed = host.querySelector<HTMLElement>('[aria-label="Voices from the service"]')!;
    // The saved voice is shown by its name, with the ID the request sends.
    expect(listed.textContent).toContain("Yu Jie (yj)");
  });

  it("asks for a typed voice when the service lists none", async () => {
    mocks.speechVoices.mockResolvedValue({ voices: [], problem: "not_found", status: 404 });
    await render(local);
    await click("Load voices");
    expect(host.textContent).toContain("This service doesn't list its voices. Type a voice ID.");
    expect(host.querySelector('[aria-label="Voices from the service"]')).toBeNull();
  });

  it("shows why the voice list could not be read", async () => {
    mocks.speechVoices.mockResolvedValue({ voices: [], problem: "unauthorized", status: 401 });
    await render(local);
    await click("Load voices");
    expect(host.textContent).toContain("The speech service rejected the key (HTTP 401).");
  });

  it("is translated", async () => {
    setLocale("zh");
    await render(local);
    expect(button("试听")).toBeDefined();
    expect(button("保存语音设置")).toBeDefined();
    expect(host.textContent).toContain("密钥变量");
  });
});
