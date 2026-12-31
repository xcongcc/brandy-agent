import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { COMPACT_AT_STORED, useCompactAtWrites } from "../lib/compact-at";
import { setLocale, t } from "../lib/i18n";
import { setPlatform } from "../lib/platform";
import { pressWithMouse } from "../lib/test-press";
import type { Bootstrap, Diagnostics, PiStatus } from "../lib/types";
import { SettingsDialog } from "./SettingsDialog";

const mocks = vi.hoisted(() => ({
  api: {
    diagnostics: vi.fn<() => Promise<Diagnostics | null>>(async () => null),
    runtimeDiagnostics: vi.fn<() => Promise<unknown>>(),
    approvalGrants: vi.fn(async () => ({ grants: [] })),
    setPreferences: vi.fn<(patch: unknown) => Promise<void>>(async () => {}),
    piConfigSetCompactAt: vi.fn<(percent: number) => Promise<{ applied: number; kept: string[] }>>(
      async () => ({ applied: 2, kept: ["lab/own"] }),
    ),
    setPiPath: vi.fn<(path: string) => Promise<PiStatus>>(),
  },
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock("../lib/api", () => ({ api: mocks.api }));
vi.mock("../lib/toast", () => ({ toast: mocks.toast }));

function bootWith(pi: Partial<PiStatus>, piPath?: string): Bootstrap {
  return {
    appName: "brandy",
    appVersion: "0.0.0",
    platform: "darwin",
    arch: "arm64",
    dataDir: "/tmp/brandy",
    recents: [],
    settings: {
      version: 4,
      theme: "system",
      palette: "amber",
      recents: [],
      companionsMigrated: true,
      trust: {},
      trustSnapshots: {},
      permissions: { policy: "smart", disabled: false, force: false },
      piPath,
      showWidgets: false,
      notifications: true,
      autoTitle: true,
      compactAt: 0,
      codeFontSize: 13,
      uiFontSize: 14,
      sendOnEnter: true,
      sidebarWidth: 280,
      rightWidth: 360,
      speech: { enabled: false, speed: 1 },
      language: "en",
    },
    language: "en",
    systemLanguage: "en",
    pi: { found: false, compatible: false, checking: false, ...pi },
    guard: { detected: [], active: false, force: false, disabled: false },
    loginSupported: true,
    settingsPath: "/tmp/brandy/settings.json",
  };
}

const checking = bootWith({ checking: true });
const discovered = bootWith({
  found: true,
  compatible: true,
  path: "/usr/local/bin/pi",
  version: "1.6.0",
});

let root: Root | null = null;
const onReload = vi.fn();

function render(boot: Bootstrap, open = true) {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  const current = root;
  act(() =>
    current.render(
      createElement(SettingsDialog, {
        open,
        onOpenChange: () => {},
        boot,
        theme: "system",
        onTheme: () => {},
        palette: "amber",
        onPalette: () => {},
        onReload,
        confirmedHash: "",
        onConfirmed: () => {},
      }),
    ),
  );
}

function button(name: string) {
  const match = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent?.trim() === name,
  );
  if (!match) throw new Error(`no button named ${name}`);
  return match;
}

function checkbox(name: string) {
  const match = document.body.querySelector<HTMLElement>(`[role=checkbox][aria-label="${name}"]`);
  if (!match) throw new Error(`no checkbox named ${name}`);
  return match;
}

function pathField() {
  const match = document.body.querySelector<HTMLInputElement>('input[aria-label="pi executable"]');
  if (!match) throw new Error("no pi path field");
  return match;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// jsdom does not implement element scrolling.
const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTo");
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(Element.prototype, "scrollTo", { configurable: true, value: () => {} });
  process.on("unhandledRejection", onUnhandled);
});

afterEach(() => {
  if (root) {
    const current = root;
    act(() => current.unmount());
    root = null;
  }
  if (scrollTo) Object.defineProperty(Element.prototype, "scrollTo", scrollTo);
  else Reflect.deleteProperty(Element.prototype, "scrollTo");
  process.off("unhandledRejection", onUnhandled);
  unhandled.length = 0;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  mocks.api.setPreferences.mockReset();
  mocks.api.setPiPath.mockReset();
  mocks.api.piConfigSetCompactAt.mockClear();
  useCompactAtWrites.setState({ writing: 0, kept: [] });
  mocks.toast.error.mockReset();
  mocks.toast.success.mockReset();
  mocks.api.runtimeDiagnostics.mockReset();
  onReload.mockReset();
  setPlatform("");
  setLocale("en");
});

// Each case mounts the whole settings dialog (Base UI dialog, select, and
// checkboxes) in jsdom and switches sections. The first mount in a worker took
// over 5 s on a contended 2-core host, so these cases get a 15 s budget.
vi.setConfig({ testTimeout: 15_000 });

describe("approval settings", () => {
  const withPolicy = (policy: "smart" | "auto" | "allow", detected: string[] = []) => {
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.permissions.policy = policy;
    boot.guard = { detected, active: detected.length === 0, force: false, disabled: false };
    return boot;
  };
  const dialogButton = (name: string) => {
    const match = [...document.body.querySelectorAll<HTMLButtonElement>("[role=dialog] button")]
      .reverse()
      .find((el) => el.textContent?.trim() === name);
    if (!match) throw new Error(`no dialog button named ${name}`);
    return match;
  };
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

  it("offers Default, Auto, and Full access, not Ask all", async () => {
    render(withPolicy("smart"));
    await click(button("Approvals"));
    // The section list marks the current section, not a pressed toggle.
    expect(button("Approvals").getAttribute("aria-current")).toBe("true");
    expect(button("Approvals").hasAttribute("aria-pressed")).toBe(false);
    expect(button("pi executable").hasAttribute("aria-current")).toBe(false);
    expect(button("Default").getAttribute("aria-pressed")).toBe("true");
    expect(button("Auto").getAttribute("aria-pressed")).toBe("false");
    expect(button("Full access").getAttribute("aria-pressed")).toBe("false");
    expect(() => button("Ask all")).toThrow();
    expect(() => button("Smart")).toThrow();
  });

  it("sends only the policy from the default buttons, even with another guard", async () => {
    render(withPolicy("allow", ["npm:cc-safety-net"]));
    await click(button("Approvals"));
    await click(button("Default"));
    await settle();
    expect(mocks.api.setPreferences.mock.calls).toEqual([[{ policy: "smart" }]]);
  });

  it("makes Auto the default at once, without a confirmation", async () => {
    render(withPolicy("smart"));
    await click(button("Approvals"));
    await click(button("Auto"));
    await settle();
    expect(document.body.querySelector("[role=alertdialog]")).toBeNull();
    expect(document.body.textContent).not.toContain("This is not a sandbox");
    expect(mocks.api.setPreferences.mock.calls).toEqual([[{ policy: "auto" }]]);
  });

  it("describes Auto when it is the default", async () => {
    render(withPolicy("auto"));
    await click(button("Approvals"));
    expect(button("Auto").getAttribute("aria-pressed")).toBe("true");
    expect(document.body.textContent).toContain("An AI check approves low-risk calls");
  });

  it("asks before making Full access the default and sends nothing on Cancel", async () => {
    render(withPolicy("smart"));
    await click(button("Approvals"));
    await click(button("Full access"));
    expect(document.body.textContent).toContain("New sessions will start with Full access.");
    expect(document.body.textContent).toContain("This is not a sandbox");
    await click(dialogButton("Cancel"));
    await settle();
    expect(mocks.api.setPreferences).not.toHaveBeenCalled();

    await click(button("Full access"));
    await click(dialogButton("Use Full access"));
    await settle();
    expect(mocks.api.setPreferences.mock.calls).toEqual([[{ policy: "allow" }]]);
  });

  it("controls only the gate from the checkbox", async () => {
    for (const policy of ["smart", "allow"] as const) {
      for (const on of [true, false]) {
        mocks.api.setPreferences.mockClear();
        const boot = withPolicy(policy);
        boot.guard.active = on;
        boot.guard.disabled = !on;
        boot.settings.permissions.disabled = !on;
        render(boot);
        await click(button("Approvals"));
        expect(document.body.textContent).toContain(
          "Changes apply to sessions started afterwards.",
        );
        await click(checkbox("Use brandy approvals"));
        await settle();
        expect(mocks.api.setPreferences.mock.calls, `${policy} ${on}`).toEqual([
          [{ guardDisabled: on, guardForce: !on }],
        ]);
        expect(Object.keys(mocks.api.setPreferences.mock.calls[0]?.[0] as object).sort()).toEqual([
          "guardDisabled",
          "guardForce",
        ]);
      }
    }
  });

  it("shows the copy in Chinese", async () => {
    setLocale("zh");
    render(withPolicy("smart"));
    await click(button(t("Approvals")));
    expect(button("默认权限").getAttribute("aria-pressed")).toBe("true");
    expect(document.body.textContent).toContain("更改只对之后新开的会话生效。");
    await click(button("完全权限"));
    expect(document.body.textContent).toContain("新会话将以完全权限启动。");
  });
});

describe("session title setting", () => {
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });

  it("shows the saved value and sends only autoTitle", async () => {
    for (const saved of [true, false]) {
      const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
      boot.settings.autoTitle = saved;
      render(boot);
      await click(button("Sessions"));
      const control = checkbox("Generate session titles");
      expect(control.getAttribute("aria-checked")).toBe(String(saved));
      expect(document.body.textContent).toContain("Changes apply to sessions started afterwards.");
      await click(control);
      await settle();
      expect(mocks.api.setPreferences.mock.calls).toEqual([[{ autoTitle: !saved }]]);
      mocks.api.setPreferences.mockReset();
    }
  });

  it("shows the copy in Chinese", async () => {
    setLocale("zh");
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.language = "zh";
    boot.language = "zh";
    render(boot);
    await click(button("会话"));
    expect(checkbox("自动生成会话标题")).toBeTruthy();
    expect(document.body.textContent).toContain("这部分用量不计入会话的用量显示");
  });
});

describe("compaction threshold setting", () => {
  const trigger = () => {
    const el = document.body.querySelector<HTMLElement>('[aria-label="Compact the context at"]');
    if (!el) throw new Error("no compaction threshold select");
    return el;
  };
  const options = async () => {
    await pressWithMouse(trigger());
    return [...document.body.querySelectorAll<HTMLElement>("[role=option]")];
  };

  it("offers pi's own limit and 50 to 90 percent, and writes the choice to pi", async () => {
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    mocks.api.piConfigSetCompactAt.mockImplementationOnce(async (percent) => {
      boot.settings.compactAt = percent;
      boot.settings.compactOverrides = { "lab/a": 40_000, "lab/b": 40_000 };
      return { applied: 2, kept: ["lab/own"] };
    });
    render(boot);
    await click(button("Sessions"));
    expect(trigger().textContent).toContain("Only when nearly full");
    expect(document.body.querySelector("[role=status]")).toBeNull();
    const shown = await options();
    expect(shown.map((el) => el.textContent?.trim())).toEqual([
      "Only when nearly full",
      "50%",
      "60%",
      "70%",
      "80%",
      "90%",
    ]);
    await act(async () => {
      shown.find((el) => el.textContent?.trim() === "80%")!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(mocks.api.piConfigSetCompactAt.mock.calls).toEqual([[80]]);
    expect(mocks.api.setPreferences).not.toHaveBeenCalled();
    expect(document.body.querySelector("[role=status]")?.textContent).toBe(
      "Applied to 2 models. Your own setting is kept for lab/own.",
    );
  });

  it("shows the saved count when Settings opens again", async () => {
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.compactAt = 70;
    boot.settings.compactOverrides = { "lab/a": 60_000, "lab/b": 60_000, "lab/c": 300_000 };
    render(boot);
    await click(button("Sessions"));
    expect(document.body.querySelector("[role=status]")?.textContent).toBe("Applied to 3 models.");
    expect(mocks.api.piConfigSetCompactAt).not.toHaveBeenCalled();
  });

  it("says a stored threshold reached no model, and applies it again", async () => {
    // A threshold stored without overrides: pi's settings hold nothing for it.
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.compactAt = 70;
    mocks.api.piConfigSetCompactAt.mockImplementationOnce(async () => {
      boot.settings.compactOverrides = { "lab/a": 60_000 };
      return { applied: 1, kept: ["a/1", "a/2", "a/3", "a/4", "a/5"] };
    });
    render(boot);
    await click(button("Sessions"));
    expect(document.body.querySelector("[role=status]")?.textContent).toBe("Applied to 0 models.");
    await click(button("Apply again"));
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
    // Go reads the stored percent itself.
    expect(mocks.api.piConfigSetCompactAt.mock.calls).toEqual([[COMPACT_AT_STORED]]);
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(mocks.toast.success.mock.calls).toEqual([["Compaction threshold applied"]]);
    // The list of kept models is cut after three names.
    expect(document.body.querySelector("[role=status]")?.textContent).toBe(
      "Applied to 1 model. Your own setting is kept for a/1, a/2, a/3 and 2 more.",
    );
  });

  it("waits for a write that a changed model list started", async () => {
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.compactAt = 70;
    render(boot);
    await click(button("Sessions"));
    expect(button("Apply again").disabled).toBe(false);
    act(() => useCompactAtWrites.setState({ writing: 1 }));
    expect(button("Apply again").disabled).toBe(true);
    const select = trigger();
    expect(select.hasAttribute("disabled") || select.hasAttribute("data-disabled")).toBe(true);
    // Its result replaces the models the last change named.
    act(() => useCompactAtWrites.setState({ writing: 0, kept: ["lab/own"] }));
    expect(button("Apply again").disabled).toBe(false);
    expect(document.body.querySelector("[role=status]")?.textContent).toBe(
      "Applied to 0 models. Your own setting is kept for lab/own.",
    );
  });

  it("keeps a saved value that is not in the list", async () => {
    const boot = bootWith({ found: true, compatible: true, path: "/usr/local/bin/pi" });
    boot.settings.compactAt = 75;
    render(boot);
    await click(button("Sessions"));
    expect(trigger().textContent).toContain("75%");
    expect((await options()).map((el) => el.textContent?.trim())).toContain("75%");
  });
});

describe("when a preference cannot be saved", () => {
  const cases: [string, string, () => HTMLElement, Record<string, unknown>][] = [
    [
      "appearance",
      "Appearance",
      () => checkbox("Show raw extension widgets"),
      { showWidgets: true },
    ],
    [
      "notifications",
      "Notifications",
      () => checkbox("Desktop notifications"),
      { notifications: false },
    ],
    ["session title", "Sessions", () => checkbox("Generate session titles"), { autoTitle: false }],
    ["approval policy", "Approvals", () => button("Default"), { policy: "smart" }],
    [
      "approval guard",
      "Approvals",
      () => checkbox("Use brandy approvals"),
      { guardDisabled: false, guardForce: true },
    ],
  ];

  it.each(cases)(
    "the %s control shows the error and can retry",
    async (_, section, control, patch) => {
      mocks.api.setPreferences.mockRejectedValue(new Error("settings.json is read-only"));
      render(discovered);
      await click(button(section));
      await click(control());
      await act(async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });

      expect(mocks.api.setPreferences).toHaveBeenCalledWith(expect.objectContaining(patch));
      expect(mocks.toast.error).toHaveBeenCalledWith("settings.json is read-only");
      expect(onReload).not.toHaveBeenCalled();
      expect(unhandled).toEqual([]);

      await click(control());
      expect(mocks.api.setPreferences).toHaveBeenCalledTimes(2);

      await click(button("pi executable"));
      expect(button("Use path").disabled).toBe(false);
    },
  );

  it("the language control shows the error and can retry", async () => {
    mocks.api.setPreferences.mockRejectedValue(new Error("settings.json is read-only"));
    render(discovered);
    const chooseChinese = async () => {
      const trigger = document.body.querySelector<HTMLElement>('[aria-label="Language"]');
      if (!trigger) throw new Error("no language select");
      await pressWithMouse(trigger);
      const option = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].find(
        (el) => el.textContent?.trim() === "中文",
      );
      if (!option) throw new Error("no 中文 option");
      await act(async () => {
        option.click();
      });
      await act(async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
    };

    await chooseChinese();
    expect(mocks.api.setPreferences).toHaveBeenCalledWith({ language: "zh" });
    expect(mocks.toast.error).toHaveBeenCalledWith("settings.json is read-only");
    expect(onReload).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
    expect(document.body.querySelector('[aria-label="Language"]')?.textContent).toContain(
      "English",
    );

    await chooseChinese();
    expect(mocks.api.setPreferences).toHaveBeenCalledTimes(2);
  });
});

describe("Language", () => {
  const languageTrigger = () => {
    const trigger = document.body.querySelector<HTMLElement>(
      "[aria-label=Language], [aria-label=语言]",
    );
    if (!trigger) throw new Error("no language select");
    return trigger;
  };
  const optionLabels = async () => {
    await pressWithMouse(languageTrigger());
    return [...document.body.querySelectorAll<HTMLElement>("[role=option]")].map((el) =>
      el.textContent?.trim(),
    );
  };

  it("offers System, labelled with what the OS resolves to, then English and 中文", async () => {
    const boot = bootWith({ found: true, compatible: true });
    boot.settings.language = "system";
    boot.systemLanguage = "zh";
    render(boot);
    expect(languageTrigger().textContent).toContain("System (中文)");
    expect(await optionLabels()).toEqual(["System (中文)", "English", "中文"]);
  });

  it("labels System in Chinese", async () => {
    setLocale("zh");
    const boot = bootWith({ found: true, compatible: true });
    boot.settings.language = "system";
    boot.language = "zh";
    boot.systemLanguage = "en";
    render(boot);
    expect(languageTrigger().textContent).toContain("跟随系统（English）");
  });

  it("saves System as the preference, not the language it resolves to", async () => {
    const boot = bootWith({ found: true, compatible: true });
    boot.systemLanguage = "zh";
    render(boot);
    await optionLabels();
    const option = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("System"),
    );
    if (!option) throw new Error("no System option");
    await act(async () => {
      option.click();
    });
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
    });
    expect(mocks.api.setPreferences).toHaveBeenCalledWith({ language: "system" });
  });
});

describe("Send on Enter", () => {
  it.each([
    ["windows", "en", "Off: Ctrl+Enter sends and Enter adds a line."],
    ["windows", "zh", "关闭时：Ctrl+Enter 发送，Enter 换行。"],
    ["darwin", "zh", "关闭时：⌘Enter 发送，Enter 换行。"],
  ])("names the platform modifier (%s, %s)", async (platform, lang, text) => {
    setPlatform(platform);
    setLocale(lang);
    render(discovered);
    await click(button(t("Text and input")));
    expect(document.body.textContent).toContain(text);
  });
});

describe("font sizes", () => {
  async function optionsOf(name: string) {
    const trigger = document.body.querySelector<HTMLElement>(`[aria-label="${name}"]`);
    if (!trigger) throw new Error(`no ${name} select`);
    await pressWithMouse(trigger);
    const labels = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].map((el) =>
      el.textContent?.trim(),
    );
    await act(async () => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Escape" }));
    });
    return labels;
  }

  // The lists span the sizes the backend accepts (10..22 and 11..22).
  it("offers code font sizes 10 to 22 px", async () => {
    render(discovered);
    await click(button("Text and input"));
    const sizes = Array.from({ length: 13 }, (_, i) => `${10 + i}px`);
    expect(await optionsOf("Code font size")).toEqual(sizes);
  });

  it("offers interface sizes 11 to 22", async () => {
    render(discovered);
    await click(button("Text and input"));
    const sizes = Array.from({ length: 12 }, (_, i) => `${Math.round(((11 + i) / 14) * 100)}%`);
    expect(await optionsOf("Interface size")).toEqual(sizes);
  });
});

describe("the pi path field", () => {
  it("shows the discovered pi once discovery finishes", async () => {
    render(checking);
    await click(button("pi executable"));
    expect(pathField().value).toBe("");

    render(discovered);
    expect(pathField().value).toBe("/usr/local/bin/pi");
  });

  it("keeps an unsaved edit when discovery finishes", async () => {
    render(checking);
    await click(button("pi executable"));
    type(pathField(), "/opt/pi/bin/pi");

    render(discovered);
    expect(pathField().value).toBe("/opt/pi/bin/pi");
  });

  it("prefers the configured path over the discovered one", async () => {
    render(bootWith({ checking: true }, "/opt/custom/pi"));
    await click(button("pi executable"));
    render(bootWith({ found: true, path: "/usr/local/bin/pi" }, "/opt/custom/pi"));
    expect(pathField().value).toBe("/opt/custom/pi");
  });

  it("shows the detected pi after the configured path is cleared and saved", async () => {
    mocks.api.setPiPath.mockResolvedValue({
      found: true,
      compatible: true,
      path: "/usr/local/bin/pi",
      version: "1.6.0",
      checking: false,
    });
    render(bootWith({ found: true, path: "/usr/local/bin/pi" }, "/opt/custom/pi"));
    await click(button("pi executable"));
    expect(pathField().value).toBe("/opt/custom/pi");

    type(pathField(), "");
    await click(button("Use path"));
    expect(mocks.api.setPiPath).toHaveBeenCalledWith("");
    expect(onReload).toHaveBeenCalledTimes(1);

    render(discovered);
    expect(pathField().value).toBe("/usr/local/bin/pi");
  });

  it("drops an unsaved edit when the dialog opens again", async () => {
    render(checking);
    await click(button("pi executable"));
    type(pathField(), "/opt/pi/bin/pi");

    render(discovered, false);
    render(discovered, true);
    await click(button("pi executable"));
    expect(pathField().value).toBe("/usr/local/bin/pi");
  });
});

describe("diagnostics", () => {
  it("shows and copies the damaged settings backup", async () => {
    const backup = "/tmp/brandy/settings.json.corrupt-20261201T090000.000000000Z";
    mocks.api.diagnostics.mockResolvedValueOnce({
      appVersion: "0.0.0",
      platform: "darwin",
      arch: "arm64",
      dataDir: "/tmp/brandy",
      settings: "/tmp/brandy/settings.json",
      pi: { found: false, compatible: false, checking: false },
      settingsBackup: backup,
      notes: [],
    });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    render(checking);
    await click(button("Diagnostics"));
    expect(document.body.textContent).toContain(`backup ${backup}`);
    await click(button("Copy report"));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining(`settings backup: ${backup}`));
  });
});

describe("runtime diagnostics preview", () => {
  const preview = () =>
    document.body.querySelector('pre[aria-label="Runtime diagnostics preview"]');
  const copyButton = () =>
    [...document.body.querySelectorAll("button")].find(
      (el) => el.textContent?.trim() === "Copy runtime diagnostics",
    );
  function clipboard() {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    return writeText;
  }
  it("generates explicitly and copies the exact displayed snapshot without refresh", async () => {
    const writeText = clipboard();
    mocks.api.runtimeDiagnostics.mockResolvedValueOnce([
      "unexpected_exit",
      "response_deadline",
      "unexpected_exit",
    ]);
    render(checking);
    await click(button("Diagnostics"));
    expect(mocks.api.runtimeDiagnostics).not.toHaveBeenCalled();
    expect(copyButton()).toBeUndefined();
    await click(button("Generate preview"));
    expect(preview()?.textContent).toBe("unexpected_exit\nresponse_deadline\nunexpected_exit");
    expect(writeText).not.toHaveBeenCalled();
    await click(button("Copy runtime diagnostics"));
    expect(writeText).toHaveBeenCalledWith(preview()?.textContent);
    expect(mocks.api.runtimeDiagnostics).toHaveBeenCalledTimes(1);
    await click(button("Appearance"));
    await click(button("Diagnostics"));
    expect(preview()).toBeNull();
    expect(copyButton()).toBeUndefined();
  });
  it("accepts empty and clears previous preview on failed regeneration", async () => {
    const writeText = clipboard();
    mocks.api.runtimeDiagnostics
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(["/synthetic/private"]);
    render(checking);
    await click(button("Diagnostics"));
    await click(button("Generate preview"));
    expect(preview()?.textContent).toBe("");
    expect(document.body.textContent).toContain("No runtime diagnostics recorded");
    await click(button("Copy runtime diagnostics"));
    expect(writeText).toHaveBeenCalledWith("");
    await click(button("Generate preview"));
    expect(preview()).toBeNull();
    expect(copyButton()).toBeUndefined();
    expect(document.body.textContent).toContain("Could not generate runtime diagnostics");
    expect(document.body.textContent).not.toContain("/synthetic/private");
    mocks.api.runtimeDiagnostics.mockRejectedValueOnce(new Error("synthetic error detail"));
    await click(button("Generate preview"));
    expect(document.body.textContent).not.toContain("synthetic error detail");
  });
  it("invalidates pending generation across section changes and dialog closure", async () => {
    let resolve!: (value: unknown) => void;
    mocks.api.runtimeDiagnostics.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(checking);
    await click(button("Diagnostics"));
    await click(button("Generate preview"));
    expect(button("Generate preview").disabled).toBe(true);
    await click(button("Generate preview"));
    expect(mocks.api.runtimeDiagnostics).toHaveBeenCalledTimes(1);
    await click(button("Appearance"));
    await click(button("Diagnostics"));
    await act(async () => resolve(["unexpected_exit"]));
    expect(preview()).toBeNull();
    mocks.api.runtimeDiagnostics.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    await click(button("Generate preview"));
    render(checking, false);
    expect(preview()).toBeNull();
    render(checking, true);
    await click(button("Diagnostics"));
    await act(async () => resolve(["unexpected_exit"]));
    expect(preview()).toBeNull();
  });
  it("reports clipboard failure generically and suppresses stale feedback after close", async () => {
    const writeText = clipboard();
    mocks.api.runtimeDiagnostics.mockResolvedValueOnce(["malformed_record"]);
    writeText.mockRejectedValueOnce(new Error("synthetic private error"));
    render(checking);
    await click(button("Diagnostics"));
    await click(button("Generate preview"));
    await click(button("Copy runtime diagnostics"));
    expect(mocks.toast.error).toHaveBeenCalledWith("Could not access the clipboard");
    let resolve!: () => void;
    writeText.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    await click(button("Copy runtime diagnostics"));
    render(checking, false);
    expect(preview()).toBeNull();
    await act(async () => resolve());
    expect(mocks.toast.success).not.toHaveBeenCalled();
  });
});
