import { afterEach, describe, expect, it, vi } from "vitest";

import {
  mockBootstrap,
  mockLanguage,
  mockPiListModels,
  mockSearchSessions,
  mockTakeTitle,
  mockTrackTitle,
  setMockPreferences,
} from "./mock";

function browserLanguages(tags: string[]) {
  vi.spyOn(navigator, "languages", "get").mockReturnValue(tags);
}

afterEach(() => {
  vi.restoreAllMocks();
  setMockPreferences({ language: "system" });
});

describe("the preview's language", () => {
  it("follows the browser's languages under System, first supported one first", () => {
    browserLanguages(["fr-FR", "zh-TW", "en-US"]);
    const boot = mockBootstrap();
    expect(boot.settings.language).toBe("system");
    expect(boot.language).toBe("zh");
    expect(boot.systemLanguage).toBe("zh");

    browserLanguages(["ja", "de"]);
    expect(mockLanguage()).toBe("en");
  });

  it("keeps an explicit choice and reports what System would show", () => {
    browserLanguages(["zh-CN"]);
    setMockPreferences({ language: "en" });
    const boot = mockBootstrap();
    expect(boot.settings.language).toBe("en");
    expect(boot.language).toBe("en");
    expect(boot.systemLanguage).toBe("zh");

    setMockPreferences({ language: "fr" });
    expect(mockBootstrap().settings.language).toBe("en");
  });

  it("titles a new session in the language shown", () => {
    browserLanguages(["zh-Hans"]);
    mockTrackTitle("mock-title", true);
    expect(mockTakeTitle("mock-title")).toBe("修复重命名时的缓存");
  });
});

describe("the preview's model list", () => {
  const req = {
    providerId: "",
    create: true,
    api: "openai-completions",
    baseUrl: "https://gw.example/v1",
    apiKey: "",
    clearKey: false,
  };
  const signal = () => new AbortController().signal;

  it("reaches every state from the draft", async () => {
    expect((await mockPiListModels(req, signal())).models.length).toBeGreaterThan(30);
    const claude = await mockPiListModels({ ...req, api: "anthropic-messages" }, signal());
    expect(claude.models.every((m) => m.name)).toBe(true);
    expect((await mockPiListModels({ ...req, api: "google-vertex" }, signal())).problem).toBe(
      "unsupported_api",
    );
    expect(
      (await mockPiListModels({ ...req, baseUrl: "https://empty.example" }, signal())).problem,
    ).toBe("empty");
    expect(
      await mockPiListModels({ ...req, baseUrl: "https://fail.example" }, signal()),
    ).toMatchObject({
      problem: "unauthorized",
      status: 401,
    });
  });

  it("ends a slow call only when it is aborted", async () => {
    const controller = new AbortController();
    const call = mockPiListModels({ ...req, baseUrl: "https://slow.example" }, controller.signal);
    controller.abort(new Error("stopped"));
    await expect(call).rejects.toThrow("stopped");
  });
});

describe("the preview's session search", () => {
  it("returns hits and rejects an aborted search like the Go call", async () => {
    const workspace = "/Users/you/Projects/atlas";
    const hits = await mockSearchSessions(workspace, "cache", 10, new AbortController().signal);
    expect(hits.map(({ snippet, titleOnly }) => [snippet, titleOnly])).toEqual([
      ["Fix cache invalidation on rename", true],
      ["…cache…", undefined],
    ]);
    const controller = new AbortController();
    controller.abort(new Error("superseded"));
    await expect(mockSearchSessions(workspace, "cache", 10, controller.signal)).rejects.toThrow(
      "superseded",
    );
  });
});
