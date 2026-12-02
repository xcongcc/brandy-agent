import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { UserMessage } from "./SessionTranscript";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));

vi.mock("../lib/toast", () => ({ toast }));

let root: Root | null = null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  toast.success.mockReset();
  toast.error.mockReset();
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  setLocale("en");
});

async function renderUser(text: string) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      createElement(UserMessage, { item: { kind: "user", id: "u1", text, images: [] } }),
    ),
  );
  return container;
}

function stubClipboard(writeText: (text: string) => Promise<void>) {
  const spy = vi.fn(writeText);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: spy } });
  return spy;
}

describe("UserMessage copy", () => {
  it("copies the message text and confirms it", async () => {
    const writeText = stubClipboard(async () => {});
    const container = await renderUser("hello\nworld");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
    await act(async () => button!.click());
    expect(writeText).toHaveBeenCalledWith("hello\nworld");
    expect(toast.success).toHaveBeenCalledWith("Message copied");
  });

  it("shows an error toast when the clipboard refuses", async () => {
    stubClipboard(async () => {
      throw new Error("denied");
    });
    const container = await renderUser("hello");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "Copy");
    await act(async () => button!.click());
    expect(toast.error).toHaveBeenCalledWith("Could not copy");
  });

  it("shows the error toast in Chinese", async () => {
    setLocale("zh");
    stubClipboard(async () => {
      throw new Error("denied");
    });
    const container = await renderUser("你好");
    const button = [...container.querySelectorAll("button")].find((b) => b.textContent === "复制");
    await act(async () => button!.click());
    expect(toast.error).toHaveBeenCalledWith("无法复制");
  });
});
