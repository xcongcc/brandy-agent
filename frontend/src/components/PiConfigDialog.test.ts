import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { Provider, Snapshot } from "../mygo";
import { toast } from "../lib/toast";
import { PiConfigPanel } from "./PiConfigDialog";

const apiMocks = vi.hoisted(() => ({
  piConfigInspect: vi.fn(),
  piConfigModels: vi.fn(),
  piConfigSaveProvider: vi.fn(),
  piConfigRemoveProvider: vi.fn(),
  piConfigRemovePath: vi.fn(),
  piConfigRemovePackage: vi.fn(),
  setPreferences: vi.fn(),
}));
const mocks = apiMocks;

vi.mock("../lib/api", () => ({ api: apiMocks }));
vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  setLocale("en");
});

describe("PiConfigPanel provider refresh notifications", () => {
  /** Mounts the panel with one provider and returns the change callback. */
  async function mountWithProvider() {
    const provider: Provider = {
      id: "lab",
      api: "openai-completions",
      baseUrl: "https://lab.example/v1",
      apiKeySet: true,
      entryHash: "hash-1",
      models: [{ id: "m1", prevId: "m1", name: "M1", reasoning: false }],
    };
    apiMocks.piConfigInspect.mockResolvedValue({
      agentDir: "/home/user/.brandy-agent/agent",
      defaults: { provider: "", model: "", thinking: "" },
      providers: [provider],
      skills: [],
      extensions: [],
      packages: [],
      mcp: [],
      userMcp: [],
      trusted: false,
      warnings: [],
      fingerprint: "fp-1",
    });
    apiMocks.piConfigModels.mockResolvedValue([]);
    apiMocks.piConfigSaveProvider.mockResolvedValue(undefined);
    apiMocks.piConfigRemoveProvider.mockResolvedValue(undefined);
    apiMocks.setPreferences.mockResolvedValue(undefined);

    const onProvidersChanged = vi.fn();
    await act(async () => {
      root.render(
        createElement(PiConfigPanel, {
          confirmedHash: "fp-1",
          onConfirmed: () => {},
          onProvidersChanged,
        }),
      );
    });

    return onProvidersChanged;
  }

  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes(text),
    )!;
  const confirmRemoval = async () => {
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Remove lab"]')!.click(),
    );
    const confirmRemove = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent?.trim() === "Remove",
    );
    await act(async () => confirmRemove.at(-1)!.click());
  };

  it("notifies when saving or removing a provider succeeds", async () => {
    const onProvidersChanged = await mountWithProvider();
    apiMocks.piConfigSaveProvider.mockClear();
    await act(async () => button("Edit").click());
    await act(async () => button("Save provider").click());
    expect(apiMocks.piConfigSaveProvider).toHaveBeenCalledTimes(1);
    expect(onProvidersChanged).toHaveBeenCalledTimes(1);

    await confirmRemoval();
    expect(apiMocks.piConfigRemoveProvider).toHaveBeenCalledWith("lab");
    expect(onProvidersChanged).toHaveBeenCalledTimes(2);
  });

  it("notifies after a written provider whose reload failed, not after a failed write", async () => {
    const onProvidersChanged = await mountWithProvider();

    // models.json is written; reading the configuration again fails.
    await act(async () => button("Edit").click());
    apiMocks.piConfigInspect.mockRejectedValueOnce(new Error("read failed"));
    await act(async () => button("Save provider").click());
    expect(onProvidersChanged).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenLastCalledWith("read failed");

    // A save that did not write announces nothing.
    await act(async () => button("Edit").click());
    apiMocks.piConfigSaveProvider.mockRejectedValueOnce(new Error("write failed"));
    await act(async () => button("Save provider").click());
    expect(onProvidersChanged).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenLastCalledWith("write failed");
    await act(async () => button("Cancel").click());

    // The same for a removal: failed write, then failed reload.
    apiMocks.piConfigRemoveProvider.mockRejectedValueOnce(new Error("remove failed"));
    await confirmRemoval();
    expect(onProvidersChanged).toHaveBeenCalledTimes(1);
    apiMocks.piConfigInspect.mockRejectedValueOnce(new Error("read failed"));
    await confirmRemoval();
    expect(onProvidersChanged).toHaveBeenCalledTimes(2);
  });
});

describe("PiConfigPanel removals", () => {
  const snapshot: Snapshot = {
    agentDir: "/synthetic",
    defaults: {},
    providers: [{ id: "lab", apiKeySet: false, entryHash: "hash", models: [] }],
    skills: [
      {
        name: "alpha-skill",
        path: "/tmp/alpha-skill",
        source: "user",
        project: false,
        active: true,
        userRef: "/tmp/alpha-skill",
      },
    ],
    extensions: [
      {
        name: "beta-ext",
        path: "/tmp/beta-ext",
        source: "user",
        project: false,
        active: true,
        userRef: "/tmp/beta-ext",
      },
    ],
    mcp: [],
    userMcp: [],
    trusted: true,
    packages: [{ source: "npm:example", project: false, active: true }],
    fingerprint: "hash",
  };

  it.each([
    ["provider", "lab", mocks.piConfigRemoveProvider],
    ["package", "npm:example", mocks.piConfigRemovePackage],
  ] as const)(
    "prevents duplicate pending %s removal and allows retry after rejection",
    async (kind, id, remove) => {
      let reject!: (error: Error) => void;
      let resolve!: () => void;
      const pending = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      vi.mocked(remove).mockReturnValue(pending);
      vi.mocked(mocks.piConfigInspect).mockResolvedValue(snapshot);
      vi.mocked(mocks.piConfigModels).mockResolvedValue([]);
      const onConfirmed = vi.fn();
      try {
        await act(async () =>
          root.render(createElement(PiConfigPanel, { confirmedHash: "hash", onConfirmed })),
        );
        const trigger = host.querySelector<HTMLButtonElement>(`button[aria-label="Remove ${id}"]`)!;
        await act(async () => {
          trigger.focus();
          trigger.click();
        });
        const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
        expect(dialog.textContent).toContain(`Remove ${kind}`);
        const confirm = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent === "Remove",
        )!;
        const cancel = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent === "Cancel",
        )!;
        await act(async () => {
          await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
        });
        expect(document.activeElement).not.toBe(confirm);
        await act(async () => confirm.click());
        expect(remove).toHaveBeenCalledWith(id);
        await act(async () => confirm.click());
        expect(remove).toHaveBeenCalledTimes(1);
        expect(confirm.disabled).toBe(true);
        expect(cancel.disabled).toBe(true);
        expect(
          dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.disabled,
        ).toBe(false);
        await act(async () => reject(new Error("Removal refused")));
        expect(toast.error).toHaveBeenCalledWith("Removal refused");
        expect(confirm.disabled).toBe(false);
        expect(cancel.disabled).toBe(false);
        expect(onConfirmed).not.toHaveBeenCalled();
        expect(dialog.isConnected).toBe(true);
        vi.mocked(remove).mockRejectedValueOnce(new Error("Retry refused"));
        await act(async () => confirm.click());
        expect(toast.error).toHaveBeenCalledWith("Retry refused");
        expect(remove).toHaveBeenCalledTimes(2);
        expect(remove).toHaveBeenLastCalledWith(id);
        await act(async () => cancel.click());
        expect(document.querySelector("[role=dialog]")).toBeNull();
        await act(async () => {
          await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
        });
      } finally {
        await act(async () => resolve());
        vi.resetAllMocks();
      }
    },
  );

  it.each([
    ["provider", "lab", mocks.piConfigRemoveProvider, "Models and providers"],
    ["package", "npm:example", mocks.piConfigRemovePackage, "Pi packages"],
  ] as const)(
    "returns focus safely when %s removal completes or is dismissed",
    async (kind, id, remove, label) => {
      for (const dismissPending of [true, false]) {
        let resolve!: () => void;
        const pending = new Promise<void>((done) => {
          resolve = done;
        });
        const next = {
          ...snapshot,
          fingerprint: "next",
          ...(kind === "provider" ? { providers: [] } : { packages: [] }),
        };
        mocks.piConfigInspect.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(next);
        mocks.piConfigModels.mockResolvedValue([]);
        mocks.setPreferences.mockResolvedValue(undefined);
        remove.mockReturnValue(pending);
        const onConfirmed = vi.fn();
        try {
          await act(async () =>
            root.render(
              createElement(PiConfigPanel, {
                key: String(dismissPending),
                confirmedHash: "hash",
                onConfirmed,
              }),
            ),
          );
          const trigger = host.querySelector<HTMLButtonElement>(
            `button[aria-label="Remove ${id}"]`,
          )!;
          const fallback = host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
          await act(async () => {
            trigger.focus();
            trigger.click();
          });
          const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
          await act(async () => {
            await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
          });
          const confirm = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
            (b) => b.textContent === "Remove",
          )!;
          await act(async () => confirm.click());
          expect(remove).toHaveBeenCalledTimes(1);
          expect(trigger.matches(":disabled")).toBe(true);
          if (dismissPending) {
            const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
            await act(async () => close.click());
            await act(async () => {
              await vi.waitFor(() => expect(document.activeElement).toBe(fallback));
            });
            expect(onConfirmed).not.toHaveBeenCalled();
          }
          await act(async () => resolve());
          expect(onConfirmed).toHaveBeenCalledWith("next");
          expect(trigger.isConnected).toBe(false);
          expect(document.querySelector("[role=dialog]")).toBeNull();
          await act(async () => {
            await vi.waitFor(() => expect(document.activeElement).toBe(fallback));
          });
        } finally {
          await act(async () => resolve());
          vi.resetAllMocks();
        }
      }
    },
  );

  it.each([
    ["skills", "/tmp/alpha-skill", "Skills", 0],
    ["extensions", "/tmp/beta-ext", "Extensions", 1],
  ] as const)(
    "keeps %s path confirmation busy until settled and returns focus safely",
    async (kind, path, sectionLabel, triggerIndex) => {
      for (const dismissPending of [true, false]) {
        let resolve!: () => void;
        const pending = new Promise<void>((done) => {
          resolve = done;
        });
        const next: Snapshot = {
          ...snapshot,
          fingerprint: "next",
          ...(kind === "skills" ? { skills: [] } : { extensions: [] }),
        };
        mocks.piConfigInspect.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(next);
        mocks.piConfigModels.mockResolvedValue([]);
        mocks.setPreferences.mockResolvedValue(undefined);
        mocks.piConfigRemovePath.mockReturnValue(pending);
        const onConfirmed = vi.fn();
        try {
          await act(async () =>
            root.render(
              createElement(PiConfigPanel, {
                key: `${kind}-${dismissPending}`,
                confirmedHash: "hash",
                onConfirmed,
              }),
            ),
          );
          const triggers = host.querySelectorAll<HTMLButtonElement>(
            'button[aria-label="Remove path"]',
          );
          const trigger = triggers[triggerIndex]!;
          const fallback = host.querySelector<HTMLElement>(`[aria-label="${sectionLabel}"]`)!;
          await act(async () => {
            trigger.focus();
            trigger.click();
          });
          const dialog = document.querySelector<HTMLElement>("[role=dialog]")!;
          await act(async () => {
            await vi.waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
          });
          const confirm = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
            (b) => b.textContent === "Remove",
          )!;
          await act(async () => confirm.click());
          expect(mocks.piConfigRemovePath).toHaveBeenCalledWith(kind, path);
          await act(async () => confirm.click());
          expect(mocks.piConfigRemovePath).toHaveBeenCalledTimes(1);
          expect(confirm.disabled).toBe(true);
          expect(trigger.matches(":disabled")).toBe(true);
          if (dismissPending) {
            const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!;
            await act(async () => close.click());
            await act(async () => {
              await vi.waitFor(() => expect(document.activeElement).toBe(fallback));
            });
            expect(onConfirmed).not.toHaveBeenCalled();
          }
          await act(async () => resolve());
          expect(onConfirmed).toHaveBeenCalledWith("next");
          expect(trigger.isConnected).toBe(false);
          expect(document.querySelector("[role=dialog]")).toBeNull();
          await act(async () => {
            await vi.waitFor(() => expect(document.activeElement).toBe(fallback));
          });
        } finally {
          await act(async () => resolve());
          vi.resetAllMocks();
        }
      }
    },
  );
});

describe("PiConfigPanel in Settings", () => {
  const snapshot: Snapshot = {
    agentDir: "/synthetic",
    defaults: { provider: "lab", model: "m1", thinking: "high" },
    providers: [
      {
        id: "lab",
        name: "Lab",
        api: "openai-completions",
        apiKeySet: false,
        entryHash: "hash",
        models: [{ id: "m1", prevId: "m1", reasoning: false }],
      },
    ],
    skills: [],
    extensions: [],
    packages: [],
    mcp: [],
    userMcp: [],
    trusted: true,
    fingerprint: "hash",
  };

  function type(input: HTMLInputElement, value: string) {
    act(() => {
      input.setRangeText(value, 0, input.value.length, "end");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  const field = (name: string) =>
    host.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;

  // Settings renders one section at a time from the same mounted panel, so each section's
  // unsaved input has to outlive the section's own components.
  it("keeps unsaved paths, the package source, and the provider draft across sections", async () => {
    vi.mocked(mocks.piConfigInspect).mockResolvedValue(snapshot);
    vi.mocked(mocks.piConfigModels).mockResolvedValue([]);
    const render = (section: string) =>
      act(async () =>
        root.render(
          createElement(PiConfigPanel, {
            confirmedHash: "hash",
            onConfirmed: () => {},
            embedded: true,
            section: section as never,
          }),
        ),
      );
    await render("skills");
    type(field("Skill path"), "~/skills/review");
    type(field("Search skills…"), "rev");
    await render("extensions");
    expect(field("Skill path")).toBeNull();
    type(field("Extension path"), "~/ext/lint.ts");
    type(field("Package source"), "npm:pi-web-access");
    await render("models");
    const edit = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Edit",
    )!;
    await act(async () => edit.click());
    const name = [...host.querySelectorAll("label")]
      .find((label) => label.textContent?.startsWith("Display name"))!
      .querySelector("input")!;
    type(name, "Lab renamed");
    await render("mcp");
    await render("skills");
    expect(field("Skill path").value).toBe("~/skills/review");
    expect(field("Search skills…").value).toBe("rev");
    await render("extensions");
    expect(field("Extension path").value).toBe("~/ext/lint.ts");
    expect(field("Package source").value).toBe("npm:pi-web-access");
    await render("models");
    const kept = [...host.querySelectorAll("label")]
      .find((label) => label.textContent?.startsWith("Display name"))
      ?.querySelector("input");
    expect(kept?.value).toBe("Lab renamed");
    // The loaded defaults fill the Defaults draft once; switching sections does not reload it.
    await render("defaults");
    expect(host.querySelector('[aria-label="Thinking level"]')?.textContent).toContain("high");
    expect(mocks.piConfigInspect).toHaveBeenCalledTimes(1);
  });
});
