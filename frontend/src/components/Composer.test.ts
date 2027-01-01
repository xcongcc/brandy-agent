import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../lib/i18n";
import type { Attachment } from "../lib/pi-types";
import { setPlatform } from "../lib/platform";
import type { PermissionPolicy } from "../lib/types";
import { COMPOSER_HINT_BELOW, COMPOSER_TOOLS_BELOW, Composer } from "./Composer";
import type { PermissionOff } from "../lib/permission-mode";
import { pressWithMouse } from "../lib/test-press";

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock("../lib/toast", () => ({ toast }));

vi.mock("../lib/api", () => ({
  api: { searchFiles: async () => [{ path: "package.json", name: "package.json" }] },
}));

// jsdom has no layout or ResizeObserver: the test sets the composer width and fires the callbacks.
const resizeCallbacks: Array<() => void> = [];
class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}
let width = 800;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  resizeCallbacks.length = 0;
  width = 800;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get() {
      return (this as HTMLElement).dataset.composerStage === undefined ? 0 : width;
    },
  });
});

afterEach(() => {
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
  setPlatform("");
  setLocale("en");
});

function resize(next: number) {
  width = next;
  act(() => resizeCallbacks.forEach((callback) => callback()));
}

async function withComposer(
  options: {
    draft?: string;
    sendOnEnter?: boolean;
    workspace?: string;
    disabled?: boolean;
    thinking?: string;
    builtInPlan?: boolean;
    permissionMode?: PermissionPolicy;
    permissionOff?: PermissionOff;
    onPermissionMode?: (mode: PermissionPolicy) => void;
    contextUsage?: { percent: number | null; tokens: number | null; contextWindow: number };
    imageInput?: string[];
    attachments?: Attachment[];
    held?: "compaction" | "navigation";
    onCancelHeld?: () => void;
    onAddAttachment?: (attachment: Attachment) => void;
    /** Puts the composer in the document, so focus can move in it. */
    attached?: boolean;
  },
  check: (
    input: HTMLTextAreaElement,
    onSubmit: () => void,
    container: HTMLElement,
  ) => void | Promise<void>,
) {
  const container = document.createElement("div");
  const root = createRoot(container);
  const onSubmit = vi.fn();
  function Harness() {
    const [draft, setDraft] = useState(options.draft ?? "检查 api");
    const [planMode, setPlanMode] = useState(false);
    const [mode, setMode] = useState(options.permissionMode);
    const [held, setHeld] = useState(options.held);
    return createElement(Composer, {
      draft,
      onDraft: setDraft,
      onSubmit,
      onStop: () => {},
      disabled: options.disabled ?? false,
      running: false,
      submitting: Boolean(held),
      held,
      onCancelHeld: () => {
        options.onCancelHeld?.();
        setHeld(undefined);
      },
      onAddAttachment: options.onAddAttachment,
      modelLabel: "Test model",
      imageInput: options.imageInput,
      attachments: options.attachments,
      commands: options.builtInPlan ? [] : [{ name: "plan", source: "extension" }],
      planMode,
      onTogglePlan: () => setPlanMode(!planMode),
      sendOnEnter: options.sendOnEnter,
      workspace: options.workspace,
      thinking: options.thinking,
      permissionMode: mode,
      permissionOff: options.permissionOff,
      contextUsage: options.contextUsage,
      onPermissionMode: options.onPermissionMode
        ? (next: PermissionPolicy) => {
            options.onPermissionMode!(next);
            setMode(next);
          }
        : undefined,
    });
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  if (options.attached) document.body.append(container);
  try {
    act(() => root.render(createElement(Harness)));
    const input = container.querySelector("textarea");
    if (!input) throw new Error("Composer did not render a textarea");
    await check(input, onSubmit, container);
  } finally {
    try {
      act(() => root.unmount());
    } finally {
      container.remove();
      vi.unstubAllGlobals();
    }
  }
}

function pressEnter(input: HTMLTextAreaElement, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "Enter",
    keyCode: 13,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    input.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("the context button", () => {
  const contextButton = (container: HTMLElement) =>
    [...container.querySelectorAll("button")].find((button) =>
      /^\d+%$/.test(button.textContent ?? ""),
    )!;

  it("is named starting with the percentage it shows", () =>
    withComposer({}, (_input, _onSubmit, container) => {
      const button = contextButton(container);
      expect(button.textContent).toBe("0%");
      expect(button.getAttribute("aria-label")).toBe("0% context used: waiting for usage data");
    }));

  it("names the token counts after the percentage", () =>
    withComposer(
      { contextUsage: { percent: 12.4, tokens: 1234, contextWindow: 200000 } },
      (_input, _onSubmit, container) => {
        const button = contextButton(container);
        expect(button.textContent).toBe("12%");
        expect(button.getAttribute("aria-label")).toBe("12% context used: 1,234 / 200,000 tokens");
      },
    ));

  // pi reports tokens and percent as null after a compaction until the next reply.
  it("shows the size as unknown after a compaction instead of 0%", () =>
    withComposer(
      { contextUsage: { percent: null, tokens: null, contextWindow: 200000 } },
      (_input, _onSubmit, container) => {
        const button = [...container.querySelectorAll("button")].find(
          (b) => b.textContent === "?",
        )!;
        expect(button.getAttribute("aria-label")).toBe(
          "Context used: unknown until the next reply",
        );
      },
    ));
});

describe("image input", () => {
  const image = {
    id: "image-1",
    kind: "image" as const,
    name: "shot.png",
    mimeType: "image/png",
    data: "AA==",
    size: 1,
  };

  it("warns when the model declares text input only", () =>
    withComposer({ imageInput: ["text"], attachments: [image] }, (_input, _onSubmit, container) => {
      expect(container.textContent).toContain("This model declares text input only");
    }));

  it("stays quiet for a model with image input", () =>
    withComposer(
      { imageInput: ["text", "image"], attachments: [image] },
      (_input, _onSubmit, container) => {
        expect(container.textContent).not.toContain("This model declares text input only");
      },
    ));

  it("stays quiet before a model is known", () =>
    withComposer({ attachments: [image] }, (_input, _onSubmit, container) => {
      expect(container.textContent).not.toContain("This model declares text input only");
    }));

  it("stays quiet when pi reports no input", () =>
    withComposer(
      { imageInput: null as unknown as string[], attachments: [image] },
      (_input, _onSubmit, container) => {
        expect(container.textContent).not.toContain("This model declares text input only");
      },
    ));
});

const imeSignals = [
  { isComposing: true, keyCode: 13 },
  { isComposing: false, keyCode: 229 },
];

it.each(imeSignals)("leaves the IME confirmation to the browser (%j)", (signal) =>
  withComposer({}, (input, onSubmit) => {
    const prevented = pressEnter(input, signal);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(prevented).toBe(false);
    expect(input.value).toBe("检查 api");
    expect(pressEnter(input)).toBe(true);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  }),
);

describe.each([
  { query: "/pl", label: "/plan", result: "/plan ", workspace: undefined },
  { query: "@pack", label: "package.json", result: "@package.json ", workspace: "/project" },
])("with the $label suggestion", ({ query, label, result, workspace }) => {
  it.each(imeSignals)("only chooses the suggestion on an ordinary Enter (%j)", async (signal) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await withComposer({ draft: "", workspace }, async (input, onSubmit) => {
        act(() => {
          input.setRangeText(query, 0, 0, "end");
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        if (workspace) await act(() => vi.advanceTimersByTimeAsync(100));
        expect(input.parentElement?.textContent).toContain(label);
        const prevented = pressEnter(input, signal);
        expect(input.value).toBe(query);
        expect(prevented).toBe(false);
        expect(onSubmit).not.toHaveBeenCalled();
        expect(pressEnter(input)).toBe(true);
        expect(input.value).toBe(result);
        expect(onSubmit).not.toHaveBeenCalled();
      });
    } finally {
      // jsdom schedules animation frames and its focus fixup with setTimeout and waits for that
      // timer before it sets another. One left on the fake clock would never fire, and no later
      // test in this file would get an animation frame.
      vi.runAllTimers();
      vi.useRealTimers();
    }
  });
});

it("does not intercept Shift+Enter", () =>
  withComposer({}, (input, onSubmit) => {
    expect(pressEnter(input, { shiftKey: true })).toBe(false);
    expect(onSubmit).not.toHaveBeenCalled();
  }));

it.each([
  ["darwin", { metaKey: true }, { ctrlKey: true }],
  ["linux", { ctrlKey: true }, { metaKey: true }],
  ["windows", { ctrlKey: true }, { metaKey: true }],
])(
  "with Send on Enter off, only sends with the platform modifier (%s)",
  (platform, modifier, other) => {
    setPlatform(platform);
    return withComposer({ sendOnEnter: false }, (input, onSubmit) => {
      expect(pressEnter(input)).toBe(false);
      expect(pressEnter(input, { ...modifier, isComposing: true })).toBe(false);
      expect(pressEnter(input, other)).toBe(false);
      expect(pressEnter(input, { ...modifier, altKey: true })).toBe(false);
      expect(onSubmit).not.toHaveBeenCalled();
      expect(pressEnter(input, modifier)).toBe(true);
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
  },
);

describe("Composer while disabled", () => {
  it("disables the mention, attach, and plan buttons", async () => {
    await withComposer({ disabled: true }, (_input, _onSubmit, container) => {
      for (const name of ["Mention a project file", "Attach a file"]) {
        const button = container.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`);
        expect(button?.disabled, name).toBe(true);
      }
      const plan = [...container.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Plan"),
      );
      expect(plan?.disabled).toBe(true);
    });
  });
});

describe("Composer send hint", () => {
  const hint = (container: HTMLElement) => container.querySelector('[role="status"]')!;

  it("is read only while a sent message waits for a compaction, and can cancel it", () => {
    const onCancelHeld = vi.fn();
    return withComposer({ held: "compaction", onCancelHeld }, (input, onSubmit, container) => {
      expect(input.readOnly).toBe(true);
      expect(hint(container).textContent).toBe("Sends after the compaction · Esc cancels");
      expect(pressEnter(input)).toBe(true);
      expect(onSubmit).not.toHaveBeenCalled();
      const cancel = container.querySelector<HTMLElement>('[aria-label="Cancel sending"]');
      expect(cancel).not.toBeNull();
      act(() => cancel!.click());
      expect(onCancelHeld).toHaveBeenCalledOnce();
    });
  });

  it("returns focus to the message when the cancel button leaves", () =>
    withComposer({ held: "compaction", attached: true }, async (input, _onSubmit, container) => {
      const cancel = container.querySelector<HTMLElement>('[aria-label="Cancel sending"]')!;
      act(() => cancel.focus());
      expect(document.activeElement).toBe(cancel);
      act(() => cancel.click());
      expect(container.querySelector('[aria-label="Cancel sending"]')).toBeNull();
      await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(document.activeElement).toBe(input);
      expect(input.readOnly).toBe(false);
    }));

  it("says when a held message waits for a tree navigation", () =>
    withComposer({ held: "navigation" }, (_input, _onSubmit, container) => {
      expect(hint(container).textContent).toBe(
        "Sends after moving in the session tree · Esc cancels",
      );
    }));

  const paste = (input: HTMLTextAreaElement) => {
    const file = new File(["png"], "shot.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { items: [{ kind: "file", getAsFile: () => file }] },
    });
    act(() => {
      input.dispatchEvent(event);
    });
    return event;
  };

  it("refuses files while a message is held, and says why", () => {
    toast.mockClear();
    const onAddAttachment = vi.fn();
    return withComposer({ held: "compaction", onAddAttachment }, (input, _onSubmit, container) => {
      expect(paste(input).defaultPrevented).toBe(true);
      expect(onAddAttachment).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledWith(
        "The message is waiting to send. Press Esc to change it, then attach.",
      );
      const attach = container.querySelector<HTMLButtonElement>('[aria-label="Attach a file"]');
      expect(attach?.disabled).toBe(true);
    });
  });

  it("attaches a pasted file when no message is held", () => {
    toast.mockClear();
    const onAddAttachment = vi.fn();
    return withComposer({ onAddAttachment }, async (input) => {
      paste(input);
      await vi.waitFor(() => expect(onAddAttachment).toHaveBeenCalledOnce());
      expect(toast).not.toHaveBeenCalled();
    });
  });

  it("is editable otherwise", () =>
    withComposer({}, (input) => {
      expect(input.readOnly).toBe(false);
    }));

  it.each([
    ["windows", "en", "Ctrl+Enter sends · Enter newline"],
    ["linux", "en", "Ctrl+Enter sends · Enter newline"],
    ["darwin", "en", "⌘Enter sends · Enter newline"],
    ["darwin", "zh", "⌘Enter 发送 · Enter 换行"],
  ])("shows the platform modifier with Send on Enter off (%s, %s)", (platform, lang, text) => {
    setPlatform(platform);
    setLocale(lang);
    return withComposer({ sendOnEnter: false }, (_input, _onSubmit, container) => {
      expect(hint(container).textContent).toBe(text);
    });
  });
});

describe("Composer width stages", () => {
  const find = (container: HTMLElement, text: string) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
  const hidden = (el: Element) => el.classList.contains("hidden");

  it("collapses toolbar labels without losing the Plan toggle at 461 px", () =>
    withComposer({ thinking: "high", builtInPlan: true }, (_input, _onSubmit, container) => {
      const hint = container.querySelector('[role="status"]')!;
      const plan = find(container, "Plan");
      expect(plan.hasAttribute("aria-label")).toBe(false);
      expect(hidden(hint)).toBe(false);
      expect(hidden(plan)).toBe(false);
      expect(hidden(find(container, "high"))).toBe(false);

      resize(COMPOSER_HINT_BELOW.quiet - 1);
      expect(hidden(hint)).toBe(true);
      expect(hidden(find(container, "Plan"))).toBe(false);
      expect(hidden(find(container, "high"))).toBe(false);

      resize(461);
      expect(hidden(hint)).toBe(true);
      expect(hidden(find(container, "high"))).toBe(true);
      expect(hidden(plan)).toBe(false);
      expect(plan.textContent?.trim()).toBe("");
      expect(plan.getAttribute("aria-label")).toBe("Plan");
      expect(container.querySelector('[aria-label="Plan"]')).toBe(plan);
      expect(plan.getAttribute("aria-pressed")).toBe("false");
      act(() => plan.click());
      expect(plan.getAttribute("aria-pressed")).toBe("true");
      act(() => plan.click());
      expect(plan.getAttribute("aria-pressed")).toBe("false");

      resize(COMPOSER_HINT_BELOW.quiet);
      expect(hidden(hint)).toBe(false);
      expect(find(container, "Plan")).toBe(plan);
      expect(plan.hasAttribute("aria-label")).toBe(false);
    }));
});

describe("Composer permission chip", () => {
  const chip = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>("[data-permission-mode]");
  const menuItem = (name: string) => {
    const item = [...document.body.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].find(
      (el) => el.textContent?.startsWith(name),
    );
    if (!item) throw new Error(`no menu item "${name}"`);
    return item;
  };
  const dialogButton = (name: string) => {
    const button = [
      ...document.body.querySelectorAll<HTMLButtonElement>("[role=dialog] button"),
    ].find((el) => el.textContent?.trim() === name);
    if (!button) throw new Error(`no dialog button "${name}"`);
    return button;
  };
  const open = pressWithMouse;
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("names Full access until the tools stage and hides the send hint earlier for it", () =>
    withComposer(
      { permissionMode: "allow", onPermissionMode: () => {}, thinking: "high" },
      (_input, _onSubmit, container) => {
        const hint = container.querySelector('[role="status"]')!;
        for (const [width, text, label, hintShown] of [
          [COMPOSER_HINT_BELOW.full, "Full access", null, true],
          [COMPOSER_HINT_BELOW.full - 1, "Full access", null, false],
          [COMPOSER_HINT_BELOW.quiet, "Full access", null, false],
          [COMPOSER_TOOLS_BELOW, "Full access", null, false],
          [COMPOSER_TOOLS_BELOW - 1, "", "Full access", false],
          [300, "", "Full access", false],
        ] as const) {
          resize(width);
          const el = chip(container)!;
          expect(el, `${width}`).not.toBeNull();
          expect(el.classList.contains("hidden"), `${width}`).toBe(false);
          expect(el.textContent?.trim(), `${width}`).toBe(text);
          expect(el.getAttribute("aria-label"), `${width}`).toBe(label);
          expect(el.getAttribute("data-permission-mode")).toBe("allow");
          expect(hint.classList.contains("hidden"), `${width}`).toBe(!hintShown);
        }
      },
    ));

  it("shows Default as a named shield at every width and keeps the send hint longer", () =>
    withComposer(
      { permissionMode: "smart", onPermissionMode: () => {}, thinking: "high" },
      (_input, _onSubmit, container) => {
        const hint = container.querySelector('[role="status"]')!;
        for (const [width, hintShown] of [
          [1200, true],
          [COMPOSER_HINT_BELOW.quiet, true],
          [COMPOSER_HINT_BELOW.quiet - 1, false],
          [COMPOSER_TOOLS_BELOW - 1, false],
          [300, false],
        ] as const) {
          resize(width);
          const el = chip(container)!;
          expect(el.classList.contains("hidden"), `${width}`).toBe(false);
          expect(el.textContent?.trim(), `${width}`).toBe("");
          expect(el.getAttribute("aria-label"), `${width}`).toBe("Default");
          expect(el.getAttribute("data-permission-mode")).toBe("smart");
          expect(hint.classList.contains("hidden"), `${width}`).toBe(!hintShown);
        }
      },
    ));

  it("shows Auto as a named shield at every width, like Default", () =>
    withComposer(
      { permissionMode: "auto", onPermissionMode: () => {}, thinking: "high" },
      (_input, _onSubmit, container) => {
        const hint = container.querySelector('[role="status"]')!;
        for (const [width, hintShown] of [
          [1200, true],
          [COMPOSER_HINT_BELOW.quiet, true],
          [COMPOSER_HINT_BELOW.quiet - 1, false],
          [COMPOSER_TOOLS_BELOW - 1, false],
          [300, false],
        ] as const) {
          resize(width);
          const el = chip(container)!;
          expect(el.classList.contains("hidden"), `${width}`).toBe(false);
          expect(el.textContent?.trim(), `${width}`).toBe("");
          expect(el.getAttribute("aria-label"), `${width}`).toBe("Auto");
          expect(el.getAttribute("data-permission-mode")).toBe("auto");
          expect(hint.classList.contains("hidden"), `${width}`).toBe(!hintShown);
        }
      },
    ));

  it("switches to Auto at once from the menu and back to Default", async () => {
    const onPermissionMode = vi.fn();
    await withComposer({ permissionMode: "smart", onPermissionMode }, async (_i, _s, container) => {
      await open(chip(container)!);
      const items = [...document.body.querySelectorAll<HTMLElement>('[data-slot="menu-item"]')].map(
        (el) => el.textContent ?? "",
      );
      expect(items.map((text) => text.split(/(?=[A-Z])/)[0])).toEqual([
        "Default",
        "Auto",
        "Full access",
      ]);
      expect(menuItem("Auto").textContent).toContain("An AI check approves low-risk calls");
      await act(async () => menuItem("Auto").click());
      expect(onPermissionMode.mock.calls).toEqual([["auto"]]);
      expect(document.body.querySelector("[role=dialog]")).toBeNull();
      expect(chip(container)!.getAttribute("aria-label")).toBe("Auto");

      await open(chip(container)!);
      await act(async () => menuItem("Default").click());
      expect(onPermissionMode.mock.calls).toEqual([["auto"], ["smart"]]);
    });
  });

  it("names Auto in Chinese", () => {
    setLocale("zh");
    return withComposer(
      { permissionMode: "auto", onPermissionMode: () => {} },
      (_input, _onSubmit, container) => {
        expect(chip(container)!.getAttribute("aria-label")).toBe("自动授权");
      },
    );
  });

  it.each([
    ["disabled", "Approvals off"],
    ["other-guard", "Other guard"],
  ] as const)("explains approvals that are off (%s) without a menu", (off, text) =>
    withComposer({ permissionOff: off }, (_input, _onSubmit, container) => {
      expect(chip(container)).toBeNull();
      const el = container.querySelector<HTMLButtonElement>(`[aria-label="${text}"]`)!;
      expect(el.getAttribute("aria-disabled")).toBe("true");
      expect(el.textContent?.trim()).toBe("");
      resize(300);
      expect(container.querySelector(`[aria-label="${text}"]`)).toBe(el);
    }),
  );

  it("switches to Default at once and to Full access only after confirmation", async () => {
    const onPermissionMode = vi.fn();
    await withComposer({ permissionMode: "smart", onPermissionMode }, async (_i, _s, container) => {
      expect(chip(container)!.getAttribute("aria-label")).toBe("Default");
      await open(chip(container)!);
      await act(async () => menuItem("Full access").click());
      expect(document.body.textContent).toContain("This is not a sandbox");
      expect(onPermissionMode).not.toHaveBeenCalled();
      await act(async () => dialogButton("Cancel").click());
      expect(onPermissionMode).not.toHaveBeenCalled();
      expect(chip(container)!.getAttribute("data-permission-mode")).toBe("smart");

      await open(chip(container)!);
      await act(async () => menuItem("Full access").click());
      await act(async () => dialogButton("Use Full access").click());
      expect(onPermissionMode.mock.calls).toEqual([["allow"]]);
      expect(chip(container)!.getAttribute("data-permission-mode")).toBe("allow");

      await open(chip(container)!);
      await act(async () => menuItem("Default").click());
      expect(onPermissionMode.mock.calls).toEqual([["allow"], ["smart"]]);
      expect(document.body.querySelector("[role=dialog]")).toBeNull();
    });
  });

  it("cannot be changed without a handler or while the composer is disabled", () =>
    withComposer(
      { permissionMode: "smart", disabled: true, onPermissionMode: () => {} },
      (_i, _s, c) => {
        expect(chip(c)!.disabled).toBe(true);
      },
    ));
});
