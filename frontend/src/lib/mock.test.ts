import { afterEach, describe, expect, it, vi } from "vitest";

import {
  mockBootstrap,
  mockLanguage,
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
