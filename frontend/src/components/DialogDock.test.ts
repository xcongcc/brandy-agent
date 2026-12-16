import { getAllByRole, getByRole } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseApprovalRequest } from "../lib/approval";
import { setLocale } from "../lib/i18n";
import { setPlatform } from "../lib/platform";
import type { ExtensionDialog } from "../lib/pi-types";
import { DialogDock, DialogDockBoundary } from "./DialogDock";

afterEach(() => {
  document.body.innerHTML = "";
  setLocale("en");
  setPlatform("");
});

async function render(dialog: ExtensionDialog) {
  const onRespond = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(DialogDock, { dialog, pending: 1, onRespond }));
  });
  const options = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) =>
    button.querySelector(".tabular-nums"),
  );
  return { container, onRespond, options, unmount: () => act(async () => root.unmount()) };
}

const OPTIONS = ["Allow once", "Allow for this session", "Deny"];

const approval = (request: Record<string, unknown>): ExtensionDialog =>
  ({
    type: "extension_ui_request",
    id: "d1",
    method: "select",
    title: `brandy-agent:approval\n${JSON.stringify(request)}`,
    options: OPTIONS,
  }) as ExtensionDialog;

describe("DialogDock approvals", () => {
  it("renders a structured approval with translated reasons and answers with protocol values", async () => {
    const view = await render(
      approval({
        tool: "bash",
        command: "rm -rf build",
        risks: ["destructive:recursive_removal", "outside_command"],
        floor: [],
      }),
    );
    const text = view.container.textContent ?? "";
    expect(text).toContain("Approval needed");
    expect(text).toContain("Allow bash?");
    expect(text).toContain("$ rm -rf build");
    expect(text).toContain("The command removes files recursively.");
    expect(text).toContain("The command reaches outside the project.");
    expect(text).not.toContain("brandy-agent:approval");
    expect(view.container.querySelector("input")).toBeNull();
    expect(view.options.map((button) => button.textContent?.replace(/^\d/, ""))).toEqual(OPTIONS);
    await act(async () => view.options[1]!.click());
    expect(view.onRespond).toHaveBeenCalledWith({ value: "Allow for this session" });
    await view.unmount();
  });

  it("labels Always allow as this project only and answers with its protocol value", async () => {
    setLocale("zh");
    const view = await render({
      ...approval({
        tool: "bash",
        command: "npm install left-pad",
        risks: ["destructive:package_change"],
        floor: [],
      }),
      options: ["Allow once", "Allow for this session", "Always allow", "Deny"],
    } as ExtensionDialog);
    expect(view.options.map((button) => button.textContent?.replace(/^\d/, ""))).toEqual([
      "只允许这一次",
      "本会话内允许",
      "在此项目中始终允许",
      "拒绝",
    ]);
    await act(async () => view.options[2]!.click());
    expect(view.onRespond).toHaveBeenCalledWith({ value: "Always allow" });
    await view.unmount();
    setLocale("en");
  });

  it("translates the reason for an option that runs a program", async () => {
    const dialog = approval({
      tool: "bash",
      command: "rg --pre sh x .",
      risks: ["destructive:option_runs_program"],
      floor: [],
    });
    const en = await render(dialog);
    expect(en.container.textContent).toContain(
      "The command runs a program named in one of its options.",
    );
    await en.unmount();
    setLocale("zh");
    const zh = await render(dialog);
    expect(zh.container.textContent).toContain("命令会运行其选项中指定的程序。");
    await zh.unmount();
  });

  it("shows the floor, the AI check's note, and its reason as data", async () => {
    const floor = await render(
      approval({
        tool: "bash",
        command: "sudo ls",
        risks: ["destructive:privilege"],
        floor: ["privilege"],
      }),
    );
    expect(floor.container.textContent).toContain("Auto always asks before elevated privileges.");
    await floor.unmount();

    for (const [judge, line] of [
      [
        { status: "ask", risk: "medium", reason: "<b>Changes</b> the lockfile." },
        "The AI check left this to you (medium risk).",
      ],
      [{ status: "timeout" }, "AI check timed out."],
      [{ status: "no_model" }, "No model for the AI check."],
      [{ status: "too_long" }, "Too long for the AI check."],
      [
        { status: "unavailable", failure: "error" },
        "AI check unavailable: the provider returned an error.",
      ],
      [
        { status: "unavailable", failure: "length" },
        "AI check unavailable: the answer was cut off.",
      ],
      [{ status: "unavailable", failure: "empty" }, "AI check unavailable: the answer was empty."],
      [
        { status: "unavailable", failure: "invalid" },
        "AI check unavailable: the answer was not in the expected format.",
      ],
    ] as const) {
      const view = await render(
        approval({
          tool: "bash",
          command: "bun install",
          risks: ["destructive:package_change"],
          floor: [],
          judge,
        }),
      );
      expect(view.container.textContent).toContain(line);
      if (judge.status === "ask") {
        const reason = view.container.querySelector("[data-judge-reason]")!;
        expect(reason.textContent).toContain("<b>Changes</b> the lockfile.");
        expect(reason.querySelector("b")).toBeNull();
      }
      await view.unmount();
    }
  });

  it("translates the request but not the AI check's reason", async () => {
    setLocale("zh");
    const view = await render(
      approval({
        tool: "bash",
        command: "bun install",
        risks: ["destructive:package_change"],
        floor: [],
        judge: { status: "ask", risk: "high", reason: "Not what the user asked." },
      }),
    );
    const text = view.container.textContent ?? "";
    expect(text).toContain("需要审批");
    expect(text).toContain("允许 bash？");
    expect(text).toContain("命令会安装、移除或发布软件包。");
    expect(text).toContain("AI 判断交由你确认（高风险）。");
    expect(text).toContain("Not what the user asked.");
    expect(view.options.map((button) => button.textContent?.replace(/^\d/, ""))).toEqual([
      "只允许这一次",
      "本会话内允许",
      "拒绝",
    ]);
    await act(async () => view.options[0]!.click());
    expect(view.onRespond).toHaveBeenCalledWith({ value: "Allow once" });
    await view.unmount();
  });

  it("drops a malformed AI check note and still renders the approval", async () => {
    const valid = { status: "ask", risk: "high", reason: "Production." };
    expect(
      parseApprovalRequest(
        approval({ tool: "bash", command: "ls", risks: [], floor: [], judge: valid }),
      )?.judge,
    ).toEqual(valid);
    for (const judge of [
      { status: "ask", reason: {} },
      { status: "ask", risk: "extreme", reason: "x" },
      { status: "ask", risk: "high" },
      { status: "unavailable", failure: "boom" },
      { status: "later" },
      "ask",
    ]) {
      const dialog = approval({ tool: "bash", command: "ls", risks: [], floor: [], judge });
      const request = parseApprovalRequest(dialog);
      expect(request?.tool, JSON.stringify(judge)).toBe("bash");
      expect(request?.judge, JSON.stringify(judge)).toBeUndefined();
      const view = await render(dialog);
      const text = view.container.textContent ?? "";
      expect(text, JSON.stringify(judge)).toContain("Allow bash?");
      expect(view.container.querySelector("[data-judge-reason]")).toBeNull();
      await view.unmount();
    }
  });

  it("treats an unmarked Allow once/Deny select as an ordinary question", async () => {
    const view = await render({
      type: "extension_ui_request",
      id: "q1",
      method: "select",
      title: "Allow bash?",
      options: ["Allow once", "Deny"],
    } as ExtensionDialog);
    const text = view.container.textContent ?? "";
    expect(text).toContain("Choose an answer");
    expect(text).not.toContain("Approval needed");
    expect(text).toContain("Allow bash?");
    expect(view.container.querySelector("[data-approval-request]")).toBeNull();
    expect(view.container.querySelector("input")).not.toBeNull();
    await view.unmount();
  });

  it("treats a marker with broken JSON as an ordinary question", async () => {
    const view = await render({
      type: "extension_ui_request",
      id: "q2",
      method: "select",
      title: "brandy-agent:approval\n{not json",
      options: OPTIONS,
    } as ExtensionDialog);
    expect(view.container.textContent).toContain("Choose an answer");
    expect(view.container.querySelector("input")).not.toBeNull();
    await view.unmount();
  });
});

describe("DialogDock text answers", () => {
  it.each([
    ["darwin", { metaKey: true }, { ctrlKey: true }],
    ["linux", { ctrlKey: true }, { metaKey: true }],
  ])("sends with the platform Mod+Enter only (%s)", async (platform, modifier, other) => {
    setPlatform(platform);
    const view = await render({
      type: "extension_ui_request",
      id: "e1",
      method: "editor",
      title: "Edit the plan",
    } as ExtensionDialog);
    const textarea = view.container.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
        textarea,
        "new plan",
      );
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const press = (init: KeyboardEventInit) =>
      act(async () => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
      });
    await press(other);
    await press({ ...modifier, altKey: true });
    expect(view.onRespond).not.toHaveBeenCalled();
    await press(modifier);
    expect(view.onRespond).toHaveBeenCalledWith({ value: "new plan" });
    await view.unmount();
  });
});

describe("DialogDock keyboard and focus", () => {
  let slotRoot: Root;
  let host: HTMLDivElement;
  let composer: HTMLTextAreaElement;
  let onRespond: ReturnType<typeof vi.fn<(response: unknown) => void>>;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    const stage = document.createElement("div");
    stage.dataset.composerStage = "";
    composer = document.createElement("textarea");
    stage.append(composer);
    document.body.append(host, stage);
    slotRoot = createRoot(host);
    onRespond = vi.fn();
  });

  afterEach(() => {
    act(() => slotRoot.unmount());
    vi.unstubAllGlobals();
  });

  /** Renders the dock slot with `dialog` as the request on screen, the way App does. */
  function show(dialog: ExtensionDialog | null) {
    act(() =>
      slotRoot.render(
        createElement(
          "div",
          { "data-dock-slot": "" },
          dialog
            ? createElement(DialogDockBoundary, {
                key: dialog.id,
                dialog,
                pending: 1,
                onRespond,
              })
            : null,
        ),
      ),
    );
  }

  const request = () => host.querySelector<HTMLElement>("[data-dock-request]");
  const nextFrame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const keyboard = (keys: string) => act(() => userEvent.keyboard(keys));
  const withId = (dialog: ExtensionDialog, id: string) => ({ ...dialog, id }) as ExtensionDialog;
  const bash = approval({ tool: "bash", command: "ls", risks: ["outside_command"], floor: [] });

  it("is a region named by its heading and described by the request", () => {
    show(bash);
    const region = getByRole(host, "region", { name: "Approval needed" });
    expect(region).toBe(request());
    expect(getByRole(host, "heading", { level: 2 }).textContent).toBe("Approval needed");
    const details = document.getElementById(region.getAttribute("aria-describedby")!);
    expect(details?.textContent).toContain("Allow bash?");
    expect(details?.textContent).toContain("$ ls");
    expect(details?.textContent).toContain("The command reaches outside the project.");
  });

  it("puts the options in a group named by the question, without the ordinals", () => {
    show(bash);
    const group = getByRole(host, "group", { name: "Allow bash?" });
    expect(
      getAllByRole(group, "button").map((button) => button.getAttribute("aria-label") ?? ""),
    ).toEqual(["", "", ""]);
    for (const name of OPTIONS) expect(getByRole(group, "button", { name })).toBeTruthy();
    expect(
      [...group.querySelectorAll(".tabular-nums")].every(
        (digit) => digit.getAttribute("aria-hidden") === "true",
      ),
    ).toBe(true);
  });

  it("takes focus on the request, not an option, so a stray Enter or Space answers nothing", async () => {
    expect(document.activeElement).toBe(document.body);
    show(bash);
    expect(document.activeElement).toBe(request());
    await keyboard("{Enter}");
    await keyboard(" ");
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("leaves focus in the composer while the user types there", async () => {
    composer.focus();
    show(bash);
    expect(document.activeElement).toBe(composer);
    show(null);
    show({
      type: "extension_ui_request",
      id: "q1",
      method: "input",
      title: "Name?",
    } as ExtensionDialog);
    expect(document.activeElement).toBe(composer);
  });

  it("focuses the field of a text request that takes focus", () => {
    show({
      type: "extension_ui_request",
      id: "q1",
      method: "editor",
      title: "Edit",
    } as ExtensionDialog);
    expect(document.activeElement).toBe(host.querySelector("textarea"));
  });

  it("moves focus to the composer after an answer, and to the next request when it arrives", async () => {
    show(bash);
    await act(async () => getByRole(host, "button", { name: "Allow once" }).click());
    expect(onRespond).toHaveBeenCalledWith({ value: "Allow once" });
    // The store drops the answered request; a queued one takes its place at once.
    show(withId(bash, "d2"));
    await nextFrame();
    expect(document.activeElement).toBe(request());
    // No request is queued: focus goes to the composer.
    show(null);
    await nextFrame();
    expect(document.activeElement).toBe(composer);
    // The run continues and asks again; the user has not typed or moved since.
    show(withId(bash, "d3"));
    expect(document.activeElement).toBe(request());
  });

  it("keeps focus in the composer when the user typed after the answer", async () => {
    show(bash);
    await act(async () => getByRole(host, "button", { name: "Deny" }).click());
    show(null);
    await nextFrame();
    expect(document.activeElement).toBe(composer);
    await act(() => userEvent.type(composer, "also check"));
    show(withId(bash, "d2"));
    expect(document.activeElement).toBe(composer);
    expect(composer.value).toBe("also check");
  });

  it("keeps focus where the user moved it after the answer", async () => {
    const other = document.createElement("button");
    document.body.append(other);
    show(bash);
    await act(async () => getByRole(host, "button", { name: "Deny" }).click());
    show(null);
    await nextFrame();
    other.focus();
    show(withId(bash, "d2"));
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("moves focus to the composer on Esc and leaves the request pending", async () => {
    show(bash);
    const seen: boolean[] = [];
    const onWindowKey = (e: KeyboardEvent) => seen.push(e.defaultPrevented);
    window.addEventListener("keydown", onWindowKey);
    await keyboard("{Escape}");
    window.removeEventListener("keydown", onWindowKey);
    // The window handler skips an Escape whose default is prevented, so the run is not stopped.
    expect(seen).toEqual([true]);
    await nextFrame();
    expect(document.activeElement).toBe(composer);
    expect(onRespond).not.toHaveBeenCalled();
    expect(request()).not.toBeNull();
  });

  it("ignores an Escape that belongs to an input method composition", async () => {
    show({
      type: "extension_ui_request",
      id: "q1",
      method: "input",
      title: "Name?",
    } as ExtensionDialog);
    const field = host.querySelector("textarea")!;
    expect(document.activeElement).toBe(field);
    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => field.dispatchEvent(event));
    await nextFrame();
    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(field);
  });
});
