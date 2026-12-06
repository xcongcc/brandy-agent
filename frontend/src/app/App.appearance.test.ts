import { act } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLocale, setLocale } from "../lib/i18n";
import { mockBootstrap } from "../lib/mock";
import { toast } from "../lib/toast";
import type { Bootstrap } from "../lib/types";
import { renderRoot } from "./root";

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn<() => Promise<Bootstrap>>(),
  chooseProject: vi.fn(),
  setTheme: vi.fn(),
  setPreferences: vi.fn(),
  onMenuCommand: vi.fn(),
  listSessions: async () => [],
}));
vi.mock("../lib/api", () => ({
  insideShell: false,
  api: new Proxy(mocks, {
    get: (target, name: string) =>
      Reflect.get(target, name) ?? (name.startsWith("on") ? () => () => {} : async () => undefined),
  }),
}));
vi.mock("../lib/toast", () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    promise: vi.fn(),
  }),
}));
class Observer {
  observe() {}
  unobserve() {}
  disconnect() {}
}
let root: Root | null = null;
let menu: (p: { command: string }) => void;
let initial: Bootstrap;
let locale: ReturnType<typeof getLocale>;
let htmlAttributes: [string, string | null][];
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function button(name: string) {
  const b = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);
  if (!b) throw Error("missing " + name);
  return b;
}
const appearance = () => [
  document.documentElement.style.colorScheme,
  document.documentElement.dataset.palette,
];
const command = (name: string) => act(async () => menu({ command: name }));
const dark = () => act(async () => button("Dark").click());
const teal = () =>
  act(async () => {
    const palette = document.querySelector<HTMLButtonElement>('button[data-palette="teal"]');
    expect(palette).not.toBeNull();
    palette!.click();
  });
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    root = renderRoot(container);
  });
  expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
  expect(appearance()).toEqual(["light", "amber"]);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", Observer);
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  locale = getLocale();
  htmlAttributes = ["style", "data-palette", "class", "lang"].map((name) => [
    name,
    document.documentElement.getAttribute(name),
  ]);
  initial = mockBootstrap();
  initial.settings = { ...initial.settings, theme: "light", palette: "amber" };
  mocks.bootstrap.mockReset().mockResolvedValue(initial);
  mocks.chooseProject.mockReset().mockResolvedValue({ path: "/synthetic", name: "synthetic" });
  mocks.setTheme.mockReset().mockResolvedValue(undefined);
  mocks.setPreferences.mockReset().mockResolvedValue(undefined);
  mocks.onMenuCommand.mockReset().mockImplementation((fn) => {
    menu = fn;
    return () => {};
  });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  setLocale(locale);
  for (const [name, value] of htmlAttributes) {
    if (value === null) document.documentElement.removeAttribute(name);
    else document.documentElement.setAttribute(name, value);
  }
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
for (const timing of ["before-save", "after-save"] as const)
  it(`keeps choices when a stale ordinary reload finishes ${timing}`, async () => {
    const stale = deferred<Bootstrap>();
    const themeSave = deferred<void>();
    const paletteSave = deferred<void>();
    await mount();
    mocks.bootstrap.mockReturnValueOnce(stale.promise);
    mocks.setTheme.mockReturnValueOnce(themeSave.promise);
    mocks.setPreferences.mockReturnValueOnce(paletteSave.promise);
    await command("openProject");
    expect(mocks.bootstrap).toHaveBeenCalledTimes(3);
    await command("settings");
    await dark();
    await teal();
    expect(mocks.setTheme).toHaveBeenCalledWith("dark");
    expect(mocks.setPreferences).toHaveBeenCalledWith({ palette: "teal" });
    expect(appearance()).toEqual(["dark", "teal"]);
    if (timing === "after-save")
      await act(async () => {
        themeSave.resolve();
        paletteSave.resolve();
      });
    await act(async () => stale.resolve(initial));
    expect(appearance()).toEqual(["dark", "teal"]);
    if (timing === "before-save")
      await act(async () => {
        themeSave.resolve();
        paletteSave.resolve();
      });
    expect(appearance()).toEqual(["dark", "teal"]);
  });

it("ignores a snapshot started during a save even after it settles, but adopts idle fields and locale", async () => {
  const stale = deferred<Bootstrap>();
  const save = deferred<void>();
  await mount();
  mocks.setTheme.mockReturnValueOnce(save.promise);
  await command("settings");
  await dark();
  mocks.bootstrap.mockReturnValueOnce(stale.promise);
  await command("openProject");
  expect(mocks.bootstrap).toHaveBeenCalledTimes(3);
  await act(async () => save.resolve());
  await act(async () =>
    stale.resolve({
      ...initial,
      language: "zh",
      settings: { ...initial.settings, palette: "ink" },
    }),
  );
  expect(appearance()).toEqual(["dark", "ink"]);
  expect(getLocale()).toBe("zh");
  mocks.bootstrap.mockResolvedValueOnce(initial);
  await command("openProject");
  expect(appearance()).toEqual(["light", "amber"]);
});

it("preserves the committed rollback value when a reload overlaps a failed save", async () => {
  const stale = deferred<Bootstrap>();
  const save = deferred<void>();
  await mount();
  mocks.bootstrap.mockReturnValueOnce(stale.promise);
  await command("openProject");
  await command("settings");
  mocks.setTheme.mockReturnValueOnce(save.promise);
  await dark();
  await act(async () =>
    stale.resolve({
      ...initial,
      settings: { ...initial.settings, theme: "system", palette: "ink" },
    }),
  );
  expect(appearance()).toEqual(["dark", "ink"]);
  await act(async () => save.reject(new Error("write failed")));
  expect(appearance()).toEqual(["light", "ink"]);
  expect(toast.error).toHaveBeenCalledWith("write failed");
});

for (const result of ["success", "failure"] as const)
  it(`ignores an older bootstrap ${result} after a newer success`, async () => {
    const earlier = deferred<Bootstrap>();
    const later = deferred<Bootstrap>();
    await mount();
    mocks.bootstrap.mockReturnValueOnce(earlier.promise).mockReturnValueOnce(later.promise);
    await command("openProject");
    await command("openProject");
    expect(mocks.bootstrap).toHaveBeenCalledTimes(4);
    await act(async () =>
      later.resolve({
        ...initial,
        settings: { ...initial.settings, theme: "dark", palette: "ink" },
      }),
    );
    await act(async () => {
      if (result === "success") earlier.resolve(initial);
      else earlier.reject(new Error("stale failure"));
    });
    expect(appearance()).toEqual(["dark", "ink"]);
    expect(document.body.textContent).not.toContain("stale failure");
  });

it("keeps the latest bootstrap error when an older success arrives, and retries normally", async () => {
  const earlier = deferred<Bootstrap>();
  const later = deferred<Bootstrap>();
  await mount();
  mocks.bootstrap.mockReturnValueOnce(earlier.promise).mockReturnValueOnce(later.promise);
  await command("openProject");
  await command("openProject");
  expect(mocks.bootstrap).toHaveBeenCalledTimes(4);
  await act(async () => later.reject(new Error("latest failure")));
  expect(document.body.textContent).toContain("latest failure");
  await act(async () => earlier.resolve(initial));
  expect(document.body.textContent).toContain("latest failure");
  await act(async () => button("Try again").click());
  expect(document.body.textContent).not.toContain("latest failure");
  expect(appearance()).toEqual(["light", "amber"]);
});
