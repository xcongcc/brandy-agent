import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Entry, Hit, Info, Status } from "../mygo";
import { setLocale, t } from "../lib/i18n";
import { setPlatform } from "../lib/platform";
import type { ChatSession } from "../store/chat";
import { RightPanel } from "./RightPanel";

const api = vi.hoisted(() => ({
  workspaceTrust: vi.fn(),
  gitStatus: vi.fn(),
  listFiles: vi.fn(),
  searchFiles: vi.fn(),
  revertFile: vi.fn(),
  reveal: vi.fn(),
  readFile: vi.fn(),
  gitDiff: vi.fn(),
  gitHunks: vi.fn(),
  gitStageHunks: vi.fn(),
  gitUnstageHunks: vi.fn(),
  gitDiscardHunks: vi.fn(),
  gitStageFile: vi.fn(),
  gitUnstageFile: vi.fn(),
  gitCommit: vi.fn(),
  startReview: vi.fn(),
  cancelReview: vi.fn(),
}));
vi.mock("../lib/api", () => ({ api }));

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock("../lib/toast", () => ({ toast }));

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function workspace(path: string) {
  return { path, lastOpened: "" };
}

function status(...paths: string[]): Status {
  return {
    isRepo: true,
    root: "/repo",
    branch: "main",
    ahead: 0,
    behind: 0,
    needsTrust: false,
    files: paths.map((path) => ({
      path,
      status: "M",
      staged: false,
      unstaged: true,
      additions: 1,
      deletions: 0,
      binary: false,
    })),
  };
}

function trust(over: Partial<Info> = {}): Info {
  return {
    path: "/repo",
    requiresTrust: false,
    resources: [],
    decision: "trusted",
    source: "none",
    effective: true,
    changed: false,
    gitAllowed: true,
    gitRoot: "/repo",
    ...over,
  };
}

// jsdom has no ResizeObserver; tests trigger the callbacks themselves.
const resizeCallbacks: Array<() => void> = [];
class StubResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

let container: HTMLDivElement;
let root: Root;
const onRequestTrust = vi.fn();

function render(path: string | null, trustRevision = 0) {
  act(() =>
    root.render(
      createElement(RightPanel, {
        workspace: path ? workspace(path) : null,
        session: null,
        onClose: () => {},
        trustRevision,
        onRequestTrust,
      }),
    ),
  );
}

async function flush() {
  await act(async () => {});
}

function byLabel(label: string) {
  return (
    [...document.querySelectorAll<HTMLElement>("[aria-label]")].find(
      (el) => el.getAttribute("aria-label") === label,
    ) ?? null
  );
}

function fileRow(filePath: string) {
  const index = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  const expected =
    index >= 0 ? `${filePath.slice(index + 1)} ${filePath.slice(0, index + 1)}` : filePath;
  return (
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => !button.hasAttribute("aria-label") && button.textContent === expected,
    ) ?? null
  );
}

function buttonByText(text: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("element not found");
  act(() => element.click());
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resizeCallbacks.length = 0;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  for (const fn of [...Object.values(api), ...Object.values(toast), onRequestTrust]) {
    fn.mockReset();
  }
  api.workspaceTrust.mockResolvedValue(trust());
  api.listFiles.mockResolvedValue([] as Hit[]);
  api.searchFiles.mockResolvedValue([] as Hit[]);
  api.reveal.mockResolvedValue(undefined);
  api.gitHunks.mockImplementation(async (_ws: string, path: string) => ({
    path,
    unstaged: { hunks: [] },
    staged: { hunks: [] },
  }));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("closes a pending revert confirmation when the project changes", async () => {
  api.gitStatus.mockResolvedValueOnce(status("a.ts"));
  render("/projects/a");
  await flush();
  click(byLabel("Revert a.ts"));
  expect(buttonByText("Revert file")).toBeDefined();

  api.gitStatus.mockReturnValueOnce(deferred<Status>().promise);
  render("/projects/b");
  await flush();

  expect(buttonByText("Revert file")).toBeUndefined();
  expect(api.revertFile).not.toHaveBeenCalled();
});

it("shows no rows from the previous project while the next one loads or fails", async () => {
  api.gitStatus.mockResolvedValueOnce(status("a.ts"));
  render("/projects/a");
  await flush();
  expect(container.textContent).toContain("a.ts");

  const next = deferred<Status>();
  api.gitStatus.mockReturnValueOnce(next.promise);
  render("/projects/b");
  await flush();
  expect(container.textContent).not.toContain("a.ts");
  expect(container.textContent).toContain("Reading changes…");

  next.reject(new Error("not readable"));
  await flush();
  expect(container.textContent).toContain("Git error");
  expect(container.textContent).not.toContain("a.ts");
});

it("ignores a late response from the previous project", async () => {
  const first = deferred<Status>();
  const second = deferred<Status>();
  api.gitStatus.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  render("/projects/a");
  await flush();
  render("/projects/b");
  await flush();

  first.resolve(status("a.ts"));
  await flush();
  expect(container.textContent).not.toContain("a.ts");

  second.resolve(status("b.ts"));
  await flush();
  expect(container.textContent).toContain("b.ts");
  expect(api.gitStatus).toHaveBeenLastCalledWith("/projects/b");
});

it("keeps the selected tab when the project changes", async () => {
  api.gitStatus.mockResolvedValue(status());
  render("/projects/a");
  await flush();
  click(buttonByText("Files"));
  expect(buttonByText("Files")?.getAttribute("aria-selected")).toBe("true");

  render("/projects/b");
  await flush();
  expect(buttonByText("Files")?.getAttribute("aria-selected")).toBe("true");
});

it("shows a loading line, not an empty list, while the next project's files load", async () => {
  api.gitStatus.mockResolvedValue(status());
  api.listFiles.mockResolvedValueOnce([{ path: "a.ts", name: "a.ts" }]);
  render("/projects/a");
  await flush();
  click(buttonByText("Files"));
  expect(container.textContent).toContain("a.ts");

  const next = deferred<Hit[]>();
  api.listFiles.mockReturnValueOnce(next.promise);
  render("/projects/b");
  await flush();
  expect(container.textContent).toContain("Reading files…");
  expect(container.textContent).not.toContain("No files");
  expect(container.textContent).not.toContain("0 files");
  expect(container.textContent).not.toContain("a.ts");

  next.resolve([{ path: "b.ts", name: "b.ts" }]);
  await flush();
  expect(container.textContent).toContain("b.ts");
  expect(container.textContent).toContain("1 files");
});

const projectFiles = Array.from({ length: 400 }, (_, i) => {
  const name = `file-${String(i).padStart(3, "0")}.ts`;
  return { path: `src/${name}`, name };
});

function typeQuery(value: string) {
  const input = byLabel("Filter files…") as HTMLInputElement | null;
  if (!input) throw new Error("search input not found");
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openFilesTab() {
  api.gitStatus.mockResolvedValue(status());
  api.listFiles.mockImplementation(async (_path: string, limit: number) =>
    projectFiles.slice(0, limit),
  );
  render("/projects/a");
  await flush();
  click(buttonByText("Files"));
}

describe("header", () => {
  // jsdom has no layout; these check the structure that keeps the header
  // inside narrow panels. The widths themselves are measured in a browser.
  const entries = [
    {
      id: "todos",
      type: "custom",
      data: {
        todos: [
          { id: "1", subject: "One", status: "completed" },
          { id: "2", subject: "Two", status: "pending" },
        ],
      },
    },
    {
      id: "calls",
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "s1", name: "subagent", arguments: { agent: "a" } }],
      },
    },
  ] as unknown as Entry[];

  async function renderHeader() {
    api.gitStatus.mockResolvedValue(status("a.ts", "b.ts", "c.ts"));
    act(() =>
      root.render(
        createElement(RightPanel, {
          workspace: workspace("/projects/a"),
          session: { entries, live: null, statuses: {} } as unknown as ChatSession,
          onClose: () => {},
        }),
      ),
    );
    await flush();
    return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  }

  it("keeps Refresh and Close from shrinking", async () => {
    const tabs = await renderHeader();
    expect(byLabel("Refresh panel")?.classList.contains("shrink-0")).toBe(true);
    expect(byLabel("Close panel")?.classList.contains("shrink-0")).toBe(true);
    const wrapper = tabs[0]!.parentElement!;
    expect(wrapper.classList.contains("min-w-0")).toBe(true);
    expect(wrapper.classList.contains("flex-1")).toBe(true);
    expect(wrapper.parentElement?.classList.contains("min-w-0")).toBe(true);
  });

  it.each([
    ["en", ["Changes 3", "Files", "Plan 1/2", "Agents 1"]],
    ["zh", ["更改 3", "文件", "计划 1/2", "代理 1"]],
  ])("names each tab with its label and count in %s", async (lang, expected) => {
    setLocale(lang);
    try {
      const tabs = await renderHeader();
      const names = tabs.map((tab) => {
        expect(tab.hasAttribute("aria-label")).toBe(false);
        return [...tab.querySelectorAll(":scope > span")].map((part) => part.textContent).join(" ");
      });
      expect(names).toEqual(expected);
    } finally {
      setLocale("en");
    }
  });

  function setWidth(element: Element, width: number) {
    element.getBoundingClientRect = () => ({ width }) as DOMRect;
  }

  function resize(row: number, space: number) {
    setWidth(container.querySelector('[data-slot="header-tabs-full"]')!, row);
    setWidth(container.querySelector('[data-slot="header-tabs"]')!, space);
    act(() => {
      for (const callback of resizeCallbacks) callback();
    });
  }

  it("collapses inactive labels only when the full row does not fit", async () => {
    const tabs = await renderHeader();
    const label = (tab: HTMLElement) => tab.querySelector(":scope > span")!;
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    // Labels truncate on one line instead of wrapping, including Chinese.
    for (const tab of tabs) {
      expect(label(tab).firstElementChild?.classList.contains("truncate")).toBe(true);
    }

    resize(300, 280);
    expect(label(tabs[0]!).classList.contains("sr-only")).toBe(false);
    for (const tab of tabs.slice(1)) expect(label(tab).classList.contains("sr-only")).toBe(true);

    resize(280, 280);
    for (const tab of tabs) expect(label(tab).classList.contains("sr-only")).toBe(false);
  });
});

describe("tabs", () => {
  async function renderTabs() {
    api.gitStatus.mockResolvedValue(status("a.ts"));
    render("/projects/a");
    await flush();
    return [...container.querySelectorAll<HTMLElement>('[role="tab"]')];
  }
  const selected = () =>
    [...container.querySelectorAll('[role="tab"][aria-selected="true"]')].map((tab) =>
      tab.textContent?.trim(),
    );

  it("is a named tablist whose panel is labelled by the selected tab", async () => {
    const tabs = await renderTabs();
    expect(container.querySelector("aside")?.getAttribute("aria-label")).toBe("Changes panel");
    expect(container.querySelector('[role="tablist"]')).not.toBeNull();
    expect(tabs.map((tab) => tab.textContent?.trim())).toEqual([
      "Changes1",
      "Files",
      "Plan",
      "Agents",
    ]);
    expect(selected()).toEqual(["Changes1"]);
    // One tab stop: the selected tab.
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
    const panel = container.querySelector('[role="tabpanel"]')!;
    expect(panel.getAttribute("aria-labelledby")).toBe(tabs[0]!.id);
    expect(panel.textContent).toContain("a.ts");
  });

  it("moves focus with the arrow keys and selects with Enter or Space", async () => {
    const tabs = await renderTabs();
    await act(() => userEvent.tab());
    expect(document.activeElement).toBe(tabs[0]);
    await act(() => userEvent.keyboard("{ArrowRight}"));
    expect(document.activeElement).toBe(tabs[1]);
    // Focus alone does not select.
    expect(selected()).toEqual(["Changes1"]);
    await act(() => userEvent.keyboard("{Enter}"));
    expect(selected()).toEqual(["Files"]);
    expect(container.querySelector('[role="tabpanel"]')?.getAttribute("aria-labelledby")).toBe(
      tabs[1]!.id,
    );
    expect(byLabel("Filter files…")).not.toBeNull();
    // Focus loops from the first tab to the last.
    await act(() => userEvent.keyboard("{ArrowLeft}{ArrowLeft}"));
    expect(document.activeElement).toBe(tabs[3]);
    await act(() => userEvent.keyboard(" "));
    expect(selected()).toEqual(["Agents"]);
    await act(() => userEvent.keyboard("{Home}"));
    expect(document.activeElement).toBe(tabs[0]);
  });
});

describe("file search", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => vi.useRealTimers());

  it.each(["linux", "windows"])(
    "shows names first and keeps duplicate paths distinct on %s",
    async (platform) => {
      setPlatform(platform);
      try {
        const separator = platform === "windows" ? "\\" : "/";
        const dirs = ["src/deep/nested/first/", "src/deep/nested/second/"].map((dir) =>
          dir.replaceAll("/", separator),
        );
        const hits = [
          ...dirs.map((dir) => ({ path: dir + "index.ts", name: "index.ts" })),
          { path: "README.md", name: "README.md" },
        ];
        api.gitStatus.mockResolvedValue(status());
        api.listFiles.mockResolvedValue(hits);
        api.searchFiles.mockResolvedValue(hits.slice(0, 2));
        api.readFile.mockResolvedValue({
          path: hits[1]!.path,
          text: "export {};",
          size: 10,
          truncated: false,
          binary: false,
        });
        render("/projects/a");
        await flush();
        click(buttonByText("Files"));
        await flush();
        const checkRows = () => {
          for (const [i, dir] of dirs.entries()) {
            const row = fileRow(hits[i]!.path);
            expect(row).not.toBeNull();
            expect(row?.textContent).toBe(`index.ts ${dir}`);
            expect(row?.querySelector("span span")?.textContent).toBe("index.ts");
            expect(row?.querySelector("span span + span")?.textContent).toBe(dir);
          }
        };
        checkRows();
        expect(fileRow("README.md")?.textContent).toBe("README.md");
        typeQuery("index.ts");
        await act(() => vi.advanceTimersByTimeAsync(100));
        checkRows();
        expect(fileRow("README.md")).toBeNull();
        click(fileRow(hits[1]!.path));
        await flush();
        expect(api.readFile).toHaveBeenCalledWith("/projects/a", hits[1]!.path);
      } finally {
        setPlatform("");
      }
    },
  );

  it("lists the first 300 files and says the list is longer", async () => {
    await openFilesTab();
    expect(api.listFiles).toHaveBeenCalledWith("/projects/a", 301);
    expect(container.textContent).toContain("First 300 files");
    expect(container.textContent).toContain("Showing the first 300 files. Search to find others.");
    expect(fileRow("src/file-299.ts")).not.toBeNull();
    expect(fileRow("src/file-300.ts")).toBeNull();
  });

  it("finds and opens a file beyond the listed ones", async () => {
    await openFilesTab();
    api.searchFiles.mockImplementation(async (_path: string, query: string) =>
      projectFiles.filter((file) => file.path.includes(query)),
    );
    api.readFile.mockResolvedValue({
      path: "src/file-300.ts",
      text: "export {};",
      size: 10,
      truncated: false,
      binary: false,
    });
    typeQuery("  file-300  ");
    expect(container.textContent).toContain("Searching files…");
    await act(() => vi.advanceTimersByTimeAsync(100));

    expect(api.searchFiles).toHaveBeenCalledWith("/projects/a", "file-300", 50);
    expect(container.textContent).toContain("1 match");
    expect(container.textContent).not.toContain("1 matches");
    click(fileRow("src/file-300.ts"));
    await flush();
    expect(api.readFile).toHaveBeenCalledWith("/projects/a", "src/file-300.ts");
  });

  it("shows only results for the current query", async () => {
    await openFilesTab();
    const first = deferred<Hit[]>();
    const second = deferred<Hit[]>();
    api.searchFiles.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    typeQuery("one");
    await act(() => vi.advanceTimersByTimeAsync(100));
    typeQuery("two");
    await act(() => vi.advanceTimersByTimeAsync(100));

    first.resolve(projectFiles.slice(1, 2));
    await flush();
    expect(fileRow("src/file-001.ts")).toBeNull();
    expect(container.textContent).toContain("Searching files…");

    second.resolve(projectFiles.slice(2, 3));
    await flush();
    expect(fileRow("src/file-002.ts")).not.toBeNull();
    expect(fileRow("src/file-001.ts")).toBeNull();
  });

  it("says when the search shows only the top matches", async () => {
    await openFilesTab();
    api.searchFiles.mockResolvedValue(projectFiles.slice(0, 50));
    typeQuery("file");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(container.textContent).toContain("50 matches");
    expect(container.textContent).toContain(
      "Showing the top 50 matches. Refine the search to narrow them.",
    );
  });

  it("reports a failed search and an empty one", async () => {
    await openFilesTab();
    api.searchFiles.mockRejectedValueOnce(new Error("git failed")).mockResolvedValueOnce([]);
    typeQuery("x");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(container.textContent).toContain("Search failed");
    expect(container.textContent).toContain("git failed");

    typeQuery("y");
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(container.textContent).toContain("No matching files");
  });
});

describe("ordinary file preview Copy readiness", () => {
  async function openPending() {
    const read = deferred<{
      path: string;
      text: string;
      size: number;
      truncated: boolean;
      binary: boolean;
    }>();
    api.gitStatus.mockResolvedValue(status());
    api.listFiles.mockResolvedValue([{ path: "synthetic.txt", name: "synthetic.txt" }]);
    api.readFile.mockReturnValueOnce(read.promise);
    render("/synthetic");
    await flush();
    click(buttonByText(t("Files")));
    click(buttonByText("synthetic.txt"));
    await flush();
    expect(api.readFile).toHaveBeenCalledWith("/synthetic", "synthetic.txt");
    expect(document.body.textContent).toContain("Reading file…");
    return read;
  }

  it("disables Copy while reading", async () => {
    const read = await openPending();
    try {
      expect(buttonByText("Copy")?.disabled).toBe(true);
      expect(buttonByText("Reveal")?.disabled).toBe(false);
    } finally {
      read.resolve({
        path: "synthetic.txt",
        text: "fixture",
        size: 7,
        truncated: false,
        binary: false,
      });
      await flush();
    }
    expect(buttonByText("Copy")?.disabled).toBe(false);
  });

  it("disables Copy after a read failure", async () => {
    const read = await openPending();
    read.reject(new Error("Synthetic read failure"));
    await flush();
    expect(document.body.textContent).toContain("Synthetic read failure");
    expect(buttonByText("Copy")?.disabled).toBe(true);
    expect(buttonByText("Reveal")?.disabled).toBe(false);
  });

  it("enables Copy after a successful empty text read", async () => {
    const read = await openPending();
    read.resolve({ path: "synthetic.txt", text: "", size: 0, truncated: false, binary: false });
    await flush();
    expect(document.body.textContent).not.toContain("Reading file…");
    expect(buttonByText("Copy")?.disabled).toBe(false);
  });

  it("keeps Copy enabled after a successful binary read", async () => {
    const read = await openPending();
    read.resolve({ path: "synthetic.txt", text: "", size: 1024, truncated: false, binary: true });
    await flush();
    expect(document.body.textContent).toContain("Binary file");
    expect(buttonByText("Copy")?.disabled).toBe(false);
    expect(buttonByText("Reveal")?.disabled).toBe(false);
  });
});

describe("Reveal", () => {
  async function openPreview() {
    api.gitStatus.mockResolvedValue(status());
    api.listFiles.mockResolvedValue([{ path: "src/x.ts", name: "x.ts" }]);
    api.readFile.mockResolvedValue({
      path: "src/x.ts",
      text: "export {};",
      size: 10,
      truncated: false,
      binary: false,
    });
    render("/projects/a");
    await flush();
    click(buttonByText(t("Files")));
    click(fileRow("src/x.ts"));
    await flush();
  }

  it("shows a previewed file in the file manager", async () => {
    await openPreview();
    expect(buttonByText("Open")).toBeUndefined();
    click(buttonByText("Reveal"));
    await flush();
    expect(api.reveal).toHaveBeenCalledWith("/projects/a/src/x.ts");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows a changed file from the repository root", async () => {
    api.gitStatus.mockResolvedValue(status("pkg/a.ts"));
    api.gitDiff.mockResolvedValue("");
    render("/repo/pkg");
    await flush();
    click(
      [...container.querySelectorAll("button")].find(
        (button) => !button.hasAttribute("aria-label") && button.textContent?.includes("pkg/a.ts"),
      ),
    );
    await flush();
    click(buttonByText("Reveal"));
    await flush();
    expect(api.reveal).toHaveBeenCalledWith("/repo/pkg/a.ts");
  });

  it("labels the button in Chinese", async () => {
    setLocale("zh");
    try {
      await openPreview();
      expect(buttonByText("显示")).toBeDefined();
      expect(buttonByText("Reveal")).toBeUndefined();
    } finally {
      setLocale("en");
    }
  });

  it("reports a failed reveal", async () => {
    await openPreview();
    api.reveal.mockRejectedValueOnce(new Error("no file manager"));
    click(buttonByText("Reveal"));
    await flush();
    expect(toast.error).toHaveBeenCalledWith("Could not reveal src/x.ts", {
      description: "no file manager",
    });
  });
});

describe("project trust", () => {
  it("runs no Git in an untrusted repository and offers Review trust", async () => {
    api.workspaceTrust.mockResolvedValue(
      trust({ gitAllowed: false, decision: "undecided", gitCommonDir: "/main/.git" }),
    );
    api.listFiles.mockResolvedValue([{ path: "a.ts", name: "a.ts" }]);
    render("/repo");
    await flush();

    expect(api.gitStatus).not.toHaveBeenCalled();
    expect(api.listFiles).toHaveBeenCalledWith("/repo", 301);
    expect(container.textContent).toContain("Changes need project trust");
    expect(container.textContent).toContain("in the repository at /repo only after you trust");
    expect(container.textContent).toContain("Its Git settings are in /main/.git.");
    click(buttonByText("Review trust"));
    expect(onRequestTrust).toHaveBeenCalledTimes(1);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      click(buttonByText("Files"));
      expect(container.textContent).toContain("a.ts");
      const input = byLabel("Filter files…") as HTMLInputElement;
      act(() => {
        input.setRangeText("a", 0, input.value.length, "end");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(api.searchFiles).toHaveBeenCalledWith("/repo", "a", 50);
    } finally {
      vi.useRealTimers();
    }
    expect(api.gitStatus).not.toHaveBeenCalled();
  });

  it("shows no Review trust outside a repository", async () => {
    api.workspaceTrust.mockResolvedValue(trust({ gitAllowed: false, gitRoot: undefined }));
    render("/plain");
    await flush();
    expect(container.textContent).toContain("Not a git repository");
    expect(buttonByText("Review trust")).toBeUndefined();
    expect(api.gitStatus).not.toHaveBeenCalled();
  });

  it("reads Git changes once a trust decision is saved", async () => {
    api.workspaceTrust.mockResolvedValueOnce(trust({ gitAllowed: false }));
    api.gitStatus.mockResolvedValue(status("a.ts"));
    render("/repo");
    await flush();
    expect(api.gitStatus).not.toHaveBeenCalled();

    // The session-start dialog and Review trust both bump the revision.
    render("/repo", 1);
    await flush();
    expect(api.workspaceTrust).toHaveBeenCalledTimes(2);
    expect(api.gitStatus).toHaveBeenCalledWith("/repo");
    expect(container.textContent).toContain("a.ts");
  });

  it("shows a trust read error, still lists files, and retries on Refresh", async () => {
    api.workspaceTrust.mockRejectedValueOnce(new Error("settings unreadable"));
    api.listFiles.mockResolvedValue([{ path: "a.ts", name: "a.ts" }]);
    api.gitStatus.mockResolvedValue(status("b.ts"));
    render("/repo");
    await flush();
    expect(container.textContent).toContain("Could not read project trust");
    expect(container.textContent).toContain("settings unreadable");
    expect(api.listFiles).toHaveBeenCalled();
    expect(api.gitStatus).not.toHaveBeenCalled();

    click(byLabel("Refresh panel"));
    await flush();
    expect(api.workspaceTrust).toHaveBeenCalledTimes(2);
    expect(api.gitStatus).toHaveBeenCalledWith("/repo");
    expect(container.textContent).toContain("b.ts");
  });

  it("shows the trust state when the backend reports it needs trust", async () => {
    api.gitStatus.mockResolvedValue({ ...status(), root: "/repo", needsTrust: true });
    render("/repo");
    await flush();
    expect(container.textContent).toContain("Changes need project trust");
    expect(buttonByText("Review trust")).toBeDefined();
  });

  it("shows the trust state in Chinese", async () => {
    setLocale("zh");
    try {
      api.workspaceTrust.mockResolvedValue(trust({ gitAllowed: false }));
      render("/repo");
      await flush();
      expect(container.textContent).toContain("查看更改需要信任项目");
      expect(buttonByText("检查信任")).toBeDefined();
    } finally {
      setLocale("en");
    }
  });
});

// History loads tail-first in pages (ADR-031).
describe("paged history", () => {
  const todoEntry = (id: string, subject: string) =>
    ({ id, type: "custom", data: { tasks: [{ id: "1", subject, status: "pending" }] } }) as Entry;

  function renderSession(session: Partial<ChatSession>, onLoadEarlier = vi.fn()) {
    api.gitStatus.mockResolvedValue(status());
    act(() =>
      root.render(
        createElement(RightPanel, {
          workspace: workspace("/projects/a"),
          session: { entries: [], live: null, statuses: {}, ...session } as unknown as ChatSession,
          onClose: () => {},
          onLoadEarlier,
        }),
      ),
    );
    return onLoadEarlier;
  }

  it("shows the todo snapshot from before the loaded page, and a newer set over it", async () => {
    renderSession({ todoSnapshot: todoEntry("old", "From an earlier page") });
    await flush();
    click(
      [...container.querySelectorAll<HTMLElement>('[role="tab"]')].find((tab) =>
        tab.textContent?.startsWith("Plan"),
      ),
    );
    expect(container.textContent).toContain("From an earlier page");

    renderSession({
      todoSnapshot: todoEntry("old", "From an earlier page"),
      entries: [todoEntry("new", "Loaded")],
    });
    await flush();
    expect(container.textContent).toContain("Loaded");
    expect(container.textContent).not.toContain("From an earlier page");
  });

  it("says the subagent list covers loaded messages and loads earlier ones", async () => {
    const earlier = { before: "a", offset: 10, header: "h" };
    const onLoadEarlier = renderSession({ earlier });
    await flush();
    click(buttonByText("Agents"));
    expect(container.textContent).toContain("Earlier messages are not loaded.");
    click(buttonByText("Load earlier"));
    expect(onLoadEarlier).toHaveBeenCalledOnce();

    renderSession({ earlier: undefined });
    await flush();
    expect(container.textContent).not.toContain("Earlier messages are not loaded.");
  });
});

describe("staging and commit", () => {
  const ID = (n: number) => String(n).repeat(64);

  function file(path: string, over: Partial<Status["files"][number]> = {}) {
    return {
      path,
      status: "M",
      staged: false,
      unstaged: true,
      additions: 1,
      deletions: 0,
      binary: false,
      ...over,
    };
  }

  function withFiles(...files: Status["files"]): Status {
    return { ...status(), files };
  }

  function checkbox(label: string) {
    const el = byLabel(label);
    if (!el || el.getAttribute("role") !== "checkbox") throw new Error(`no checkbox ${label}`);
    return el;
  }

  async function openDiff(path: string) {
    click(
      [...container.querySelectorAll("button")].find(
        (button) => !button.hasAttribute("aria-label") && button.textContent?.includes(path),
      ),
    );
    await flush();
  }

  const twoHunks = (path: string) => ({
    path,
    unstaged: {
      hunks: [
        {
          id: ID(1),
          header: "@@ -1,3 +1,4 @@ top",
          lines: [" a", "+b"],
          additions: 1,
          deletions: 0,
        },
        { id: ID(2), header: "@@ -20 +21 @@", lines: ["-y", "+z"], additions: 1, deletions: 1 },
      ],
    },
    staged: {
      hunks: [
        { id: ID(3), header: "@@ -8,2 +8,2 @@", lines: ["-c", "+d"], additions: 1, deletions: 1 },
      ],
    },
  });

  it("stages, unstages, and marks a partly staged file", async () => {
    api.gitStatus.mockResolvedValue(
      withFiles(
        file("new.ts"),
        file("done.ts", { staged: true, unstaged: false }),
        file("part.ts", { staged: true, unstaged: true }),
        file("conflict.ts", { status: "U", staged: true, unstaged: true }),
      ),
    );
    api.gitStageFile.mockResolvedValue(undefined);
    api.gitUnstageFile.mockResolvedValue(undefined);
    render("/repo");
    await flush();

    expect(checkbox("Stage new.ts").getAttribute("aria-checked")).toBe("false");
    expect(checkbox("Stage done.ts").getAttribute("aria-checked")).toBe("true");
    expect(checkbox("Stage part.ts").getAttribute("aria-checked")).toBe("mixed");
    expect(checkbox("Stage conflict.ts").hasAttribute("data-disabled")).toBe(true);

    const reads = api.gitStatus.mock.calls.length;
    click(checkbox("Stage new.ts"));
    await flush();
    expect(api.gitStageFile).toHaveBeenCalledWith("/repo", "new.ts");
    expect(api.gitStatus.mock.calls.length).toBeGreaterThan(reads);

    click(checkbox("Stage done.ts"));
    await flush();
    expect(api.gitUnstageFile).toHaveBeenCalledWith("/repo", "done.ts");

    click(checkbox("Stage part.ts"));
    await flush();
    expect(api.gitStageFile).toHaveBeenLastCalledWith("/repo", "part.ts");
    expect(api.gitUnstageFile).toHaveBeenCalledTimes(1);
  });

  it("stages only the chosen hunks by their ids and reads them again", async () => {
    api.gitStatus.mockResolvedValue(withFiles(file("a.ts", { staged: true })));
    api.gitDiff.mockResolvedValue("diff");
    api.gitHunks.mockResolvedValue(twoHunks("a.ts"));
    api.gitStageHunks.mockResolvedValue(undefined);
    render("/repo");
    await flush();
    await openDiff("a.ts");

    expect(byLabel("Unstaged hunk, Lines 1–4")).not.toBeNull();
    expect(byLabel("Unstaged hunk, Line 21")).not.toBeNull();
    expect(byLabel("Staged hunk, Lines 8–9")).not.toBeNull();
    expect(buttonByText("Stage selected")?.disabled).toBe(true);

    click(checkbox("Unstaged hunk, Line 21"));
    expect(checkbox("Select all unstaged hunks").getAttribute("aria-checked")).toBe("mixed");
    const reads = api.gitHunks.mock.calls.length;
    click(buttonByText("Stage selected"));
    await flush();
    await flush();
    expect(api.gitStageHunks).toHaveBeenCalledWith("/repo", "a.ts", [ID(2)]);
    expect(api.gitHunks.mock.calls.length).toBe(reads + 1);
    expect(toast.success).toHaveBeenCalledWith("Hunks staged");
    expect(checkbox("Unstaged hunk, Line 21").getAttribute("aria-checked")).toBe("false");

    click(checkbox("Select all staged hunks"));
    api.gitUnstageHunks.mockResolvedValue(undefined);
    click(buttonByText("Unstage selected"));
    await flush();
    expect(api.gitUnstageHunks).toHaveBeenCalledWith("/repo", "a.ts", [ID(3)]);
  });

  it("discards hunks only after confirmation", async () => {
    api.gitStatus.mockResolvedValue(withFiles(file("a.ts")));
    api.gitDiff.mockResolvedValue("diff");
    api.gitHunks.mockResolvedValue(twoHunks("a.ts"));
    api.gitDiscardHunks.mockResolvedValue(undefined);
    render("/repo");
    await flush();
    await openDiff("a.ts");

    click(checkbox("Select all unstaged hunks"));
    click(buttonByText("Discard selected"));
    await flush();
    expect(document.body.textContent).toContain("Discard 2 hunks?");
    expect(api.gitDiscardHunks).not.toHaveBeenCalled();
    click(buttonByText("Cancel"));
    await flush();
    expect(api.gitDiscardHunks).not.toHaveBeenCalled();

    click(buttonByText("Discard selected"));
    await flush();
    click(buttonByText("Discard hunks"));
    await flush();
    await flush();
    expect(api.gitDiscardHunks).toHaveBeenCalledWith("/repo", "a.ts", [ID(1), ID(2)]);
  });

  it("reports a stale choice and reads the hunks again", async () => {
    api.gitStatus.mockResolvedValue(withFiles(file("a.ts")));
    api.gitDiff.mockResolvedValue("diff");
    api.gitHunks.mockResolvedValue(twoHunks("a.ts"));
    api.gitStageHunks.mockRejectedValue(
      new Error("the file changed since its changes were shown; review them again"),
    );
    render("/repo");
    await flush();
    await openDiff("a.ts");
    click(checkbox("Unstaged hunk, Lines 1–4"));
    const reads = api.gitHunks.mock.calls.length;
    click(buttonByText("Stage selected"));
    await flush();
    await flush();
    expect(toast.error).toHaveBeenCalledWith(
      "the file changed since its changes were shown; review them again",
    );
    expect(api.gitHunks.mock.calls.length).toBe(reads + 1);
    expect(checkbox("Unstaged hunk, Lines 1–4").getAttribute("aria-checked")).toBe("false");
  });

  it("offers the whole file where hunks cannot be chosen", async () => {
    api.gitStatus.mockResolvedValue(withFiles(file("n.ts", { status: "??" })));
    api.gitDiff.mockResolvedValue("@@ -0,0 +1 @@\n+x\n");
    api.gitHunks.mockResolvedValue({
      path: "n.ts",
      unstaged: { hunks: [], whole: "untracked", patch: "@@ -0,0 +1 @@\n+x\n" },
      staged: { hunks: [] },
    });
    api.gitStageFile.mockResolvedValue(undefined);
    render("/repo");
    await flush();
    await openDiff("n.ts");
    expect(document.body.textContent).toContain(
      "This file is untracked. Stage the whole file to add it.",
    );
    expect(buttonByText("Stage selected")).toBeUndefined();
    click(buttonByText("Stage file"));
    await flush();
    expect(api.gitStageFile).toHaveBeenCalledWith("/repo", "n.ts");
  });

  it("commits the staged changes with the message", async () => {
    setPlatform("linux");
    api.gitStatus.mockResolvedValue(withFiles(file("a.ts")));
    render("/repo");
    await flush();
    const field = byLabel("Commit message") as HTMLTextAreaElement;
    const commit = () => buttonByText("Commit");
    expect(commit()?.disabled).toBe(true);
    expect(container.textContent).toContain("Stage changes to commit them.");

    api.gitStatus.mockResolvedValue(withFiles(file("a.ts", { staged: true })));
    click(buttonByText(t("Refresh panel")) ?? byLabel("Refresh panel"));
    await flush();
    expect(container.textContent).toContain("1 file staged. Ctrl+Enter commits.");
    expect(container.textContent).toContain("Hooks and commit signing do not run.");

    const user = userEvent.setup();
    await user.type(field, "fix: thing");
    expect(commit()?.disabled).toBe(false);

    api.gitCommit.mockRejectedValueOnce(new Error("nothing is staged"));
    await user.keyboard("{Control>}{Enter}{/Control}");
    await flush();
    expect(api.gitCommit).toHaveBeenCalledWith("/repo", "fix: thing");
    expect(toast.error).toHaveBeenCalledWith("nothing is staged");
    expect(field.value).toBe("fix: thing");

    api.gitCommit.mockResolvedValueOnce({ hash: "abc1234", subject: "fix: thing" });
    const reads = api.gitStatus.mock.calls.length;
    click(commit());
    await flush();
    expect(toast.success).toHaveBeenCalledWith("Committed abc1234", {
      description: "fix: thing",
    });
    expect(field.value).toBe("");
    expect(api.gitStatus.mock.calls.length).toBeGreaterThan(reads);
  });

  it("shows no commit box before trust", async () => {
    api.workspaceTrust.mockResolvedValue(trust({ gitAllowed: false }));
    render("/repo");
    await flush();
    expect(byLabel("Commit message")).toBeNull();
    expect(api.gitStatus).not.toHaveBeenCalled();
  });

  it("labels staging in Chinese", async () => {
    setLocale("zh");
    try {
      api.gitStatus.mockResolvedValue(withFiles(file("a.ts", { staged: true })));
      render("/repo");
      await flush();
      expect(byLabel("暂存 a.ts")).not.toBeNull();
      expect(byLabel("提交信息")).not.toBeNull();
      expect(buttonByText("提交")).toBeDefined();
    } finally {
      setLocale("en");
    }
  });
});

// Review mode (ADR-044): the panel starts a review in the chat beside it.
describe("review", () => {
  function renderReview(session: Partial<ChatSession> | null) {
    api.gitStatus.mockResolvedValue(status("a.ts"));
    act(() =>
      root.render(
        createElement(RightPanel, {
          workspace: workspace("/repo"),
          session: session
            ? ({ entries: [], live: null, statuses: {}, ...session } as unknown as ChatSession)
            : null,
          onClose: () => {},
        }),
      ),
    );
  }
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const start = () => buttonByText("Start review");

  it("starts a review of the uncommitted changes in the chat beside the panel", async () => {
    renderReview({ appId: "s1", streaming: false });
    await flush();
    click(buttonByText("Review…"));
    await flush();
    expect(dialog()?.textContent).toContain("Edits and commands that change files are blocked");
    // The dialog moves focus after it opens, not in the same task.
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("What to review"),
    );

    api.startReview.mockRejectedValueOnce(new Error("there are no changes to review"));
    click(start());
    await flush();
    expect(api.startReview).toHaveBeenCalledWith({ sessionId: "s1", target: "uncommitted" });
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(
      "there are no changes to review",
    );
    expect(dialog()).not.toBeNull();

    api.startReview.mockResolvedValueOnce({
      id: "r",
      files: 1,
      omittedCount: 3,
      skippedCount: 2,
      truncated: true,
    });
    click(start());
    await flush();
    // The size cut and the files that cannot be shown are told apart.
    expect(toast.warning.mock.calls).toEqual([
      [
        "The diff was too large and was cut short; pi was told the review covers part of the change.",
      ],
      ["2 untracked files are not shown: they are binary, not regular files, or unreadable."],
    ]);
    await flush();
    expect(dialog()).toBeNull();
  });

  it("sends the base of a branch review", async () => {
    renderReview({ appId: "s1", streaming: false });
    await flush();
    click(buttonByText("Review…"));
    await flush();
    const user = userEvent.setup();
    await act(() => user.click(byLabel("What to review")!));
    await flush();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent === "Branch changes",
    );
    // The open list can still carry `pointer-events: none` from opening; the click itself is real.
    await act(() => userEvent.setup({ pointerEventsCheck: 0 }).click(option!));
    await flush();
    const label = [...document.querySelectorAll("label")].find(
      (el) => el.textContent === "Base branch or commit",
    );
    const base = document.getElementById(label!.htmlFor) as HTMLInputElement | null;
    expect(base?.value).toBe("main");
    await act(() => user.clear(base!));
    expect(start()?.disabled).toBe(true);
    await act(() => user.type(base!, " origin/main "));
    api.startReview.mockResolvedValueOnce({
      id: "r",
      files: 2,
      omittedCount: 0,
      skippedCount: 0,
      truncated: false,
    });
    click(start());
    await flush();
    expect(api.startReview).toHaveBeenCalledWith({
      sessionId: "s1",
      target: "branch",
      base: "origin/main",
    });
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("says why a review cannot start", async () => {
    renderReview(null);
    await flush();
    click(buttonByText("Review…"));
    await flush();
    expect(dialog()?.textContent).toContain("Open a chat in this project to review its changes.");
    expect(start()?.disabled).toBe(true);
    act(() => root.unmount());
    root = createRoot(container);
    renderReview({ appId: "s1", streaming: true });
    await flush();
    click(buttonByText("Review…"));
    await flush();
    expect(dialog()?.textContent).toContain("Wait for the current run to finish");
    expect(start()?.disabled).toBe(true);
    expect(api.startReview).not.toHaveBeenCalled();
  });

  it("shows a review in progress and cancels one that is not running", async () => {
    renderReview({ appId: "s1", streaming: true, statuses: { "brandy-agent:review": "r" } });
    await flush();
    expect(container.textContent).toContain("Reviewing. pi can only read until the review ends.");
    expect(buttonByText("Cancel review")).toBeUndefined();
    renderReview({ appId: "s1", streaming: false, statuses: { "brandy-agent:review": "r" } });
    await flush();
    api.cancelReview.mockResolvedValueOnce(undefined);
    click(buttonByText("Cancel review"));
    await flush();
    expect(api.cancelReview).toHaveBeenCalledWith("s1");
  });
});
