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
  listFiles: async () => [],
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
// Counts the renders of a region the App renders, to show that a drag renders only the handle.
const renders = vi.hoisted(() => ({ topBar: 0 }));
vi.mock("../components/TopBar", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../components/TopBar")>();
  const { createElement } = await import("react");
  return {
    ...mod,
    TopBar: (props: Parameters<typeof mod.TopBar>[0]) => {
      renders.topBar++;
      return createElement(mod.TopBar, props);
    },
  };
});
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
let clientWidth: PropertyDescriptor | undefined;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
const appRoot = () => document.querySelector<HTMLElement>("[data-layout-stage]")!;
const widths = () => [
  appRoot().style.getPropertyValue("--sidebar-width"),
  appRoot().style.getPropertyValue("--right-width"),
];
const separator = (name: string) =>
  document.querySelector<HTMLElement>(`[role="separator"][aria-label="${name}"]`);
const press = (el: HTMLElement, key: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
const command = (name: string) => act(async () => menu({ command: name }));
async function mount() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => {
    root = renderRoot(container);
  });
  expect(mocks.bootstrap).toHaveBeenCalledTimes(2);
  expect(widths()).toEqual(["320px", "360px"]);
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", Observer);
  // jsdom has no layout: every element is 1280 CSS px wide, so both panels dock.
  clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get: () => 1280,
  });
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
  initial.settings = {
    ...initial.settings,
    theme: "light",
    palette: "amber",
    sidebarWidth: 320,
    rightWidth: 360,
  };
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
  if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("shows a separator for each docked panel and saves a width chosen with the keyboard", async () => {
  await mount();
  const sidebar = separator("Resize sidebar")!;
  expect(sidebar.getAttribute("aria-valuenow")).toBe("320");
  expect(sidebar.getAttribute("aria-controls")).toBe("app-sidebar");
  expect(document.getElementById("app-sidebar")).not.toBeNull();
  // The right panel is closed, so it has no separator.
  expect(separator("Resize right panel")).toBeNull();
  await command("toggleChanges");
  const right = separator("Resize right panel")!;
  expect(right.getAttribute("aria-controls")).toBe("app-right-panel");
  expect(document.getElementById("app-right-panel")).not.toBeNull();

  await act(async () => sidebar.focus());
  await press(sidebar, "ArrowRight");
  expect(widths()).toEqual(["336px", "360px"]);
  expect(mocks.setPreferences).not.toHaveBeenCalled();
  await act(async () => sidebar.blur());
  expect(mocks.setPreferences).toHaveBeenCalledWith({ sidebarWidth: 336 });
  expect(widths()).toEqual(["336px", "360px"]);

  await press(right, "Enter");
  expect(mocks.setPreferences).toHaveBeenCalledTimes(1);
  await act(async () => right.focus());
  await press(right, "ArrowLeft");
  await act(async () => right.blur());
  expect(mocks.setPreferences).toHaveBeenLastCalledWith({ rightWidth: 376 });
  expect(widths()).toEqual(["336px", "376px"]);
});

it("puts the saved width back when the save fails", async () => {
  const save = deferred<void>();
  await mount();
  mocks.setPreferences.mockReturnValueOnce(save.promise);
  const sidebar = separator("Resize sidebar")!;
  await press(sidebar, "Enter");
  expect(mocks.setPreferences).toHaveBeenCalledWith({ sidebarWidth: 280 });
  expect(widths()).toEqual(["280px", "360px"]);
  await act(async () => save.reject(new Error("write failed")));
  expect(widths()).toEqual(["320px", "360px"]);
  expect(sidebar.getAttribute("aria-valuenow")).toBe("320");
  expect(toast.error).toHaveBeenCalledWith("write failed");
});

it("adopts reloaded widths only when no width save overlapped the reload", async () => {
  const stale = deferred<Bootstrap>();
  const save = deferred<void>();
  await mount();
  mocks.setPreferences.mockReturnValueOnce(save.promise);
  await press(separator("Resize sidebar")!, "Enter");
  mocks.bootstrap.mockReturnValueOnce(stale.promise);
  await command("openProject");
  await act(async () => save.resolve());
  await act(async () =>
    stale.resolve({ ...initial, settings: { ...initial.settings, sidebarWidth: 400 } }),
  );
  expect(widths()).toEqual(["280px", "360px"]);
  mocks.bootstrap.mockResolvedValueOnce({
    ...initial,
    settings: { ...initial.settings, sidebarWidth: 400, rightWidth: 9999 },
  });
  await command("openProject");
  // An out-of-range stored width loads as the default.
  expect(widths()).toEqual(["400px", "360px"]);
});

it("does not render the App again while a drag moves the edge", async () => {
  vi.stubGlobal("innerWidth", 1280);
  await mount();
  const sidebar = separator("Resize sidebar")!;
  const pointer = (type: string, clientX: number) =>
    act(async () => {
      sidebar.dispatchEvent(
        new PointerEvent(type, { bubbles: true, cancelable: true, clientX, pointerId: 1 }),
      );
    });
  await pointer("pointerdown", 320);
  const before = renders.topBar;
  for (let x = 324; x <= 360; x += 4) await pointer("pointermove", x);
  expect(widths()).toEqual(["360px", "360px"]);
  expect(renders.topBar).toBe(before);
  await pointer("pointerup", 360);
  expect(mocks.setPreferences).toHaveBeenCalledWith({ sidebarWidth: 360 });
});
