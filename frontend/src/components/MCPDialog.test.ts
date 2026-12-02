import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import { MCPDialog } from "./MCPDialog";

const mcpList = vi.hoisted(() =>
  vi.fn(async () => ({ servers: [] as unknown[], projectTrusted: true })),
);
const mcpAdd = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/api", () => ({ api: { mcpList, mcpAdd } }));
vi.mock("../lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  mcpList.mockClear();
  mcpAdd.mockClear();
  setLocale("en");
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

async function open() {
  await act(async () => {
    root.render(createElement(MCPDialog, { open: true, onOpenChange: () => {}, workspace: "/p" }));
  });
  return [...document.querySelectorAll<HTMLInputElement>("input[data-slot=text-input]")];
}

function labelOf(input: HTMLInputElement) {
  return input.id ? document.querySelector(`label[for="${CSS.escape(input.id)}"]`) : null;
}

function type(input: HTMLInputElement, value: string) {
  act(() => {
    input.setRangeText(value, 0, input.value.length, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const addButton = () =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
    b.textContent?.includes("Add server"),
  )!;

describe("MCPDialog add form", () => {
  it.each([
    ["en", ["Name", "Description (optional)", "Command (stdio)", "Arguments", "Or URL (HTTP)"]],
    ["zh", ["名称", "描述（可选）", "命令（stdio）", "参数", "或 URL（HTTP）"]],
  ])("labels every field apart from its example placeholder in %s", async (locale, labels) => {
    setLocale(locale as "en" | "zh");
    const inputs = await open();
    expect(inputs.map((input) => labelOf(input)?.textContent)).toEqual(labels);
    for (const input of inputs) {
      expect(input.placeholder).not.toBe("");
      expect(input.placeholder).not.toBe(labelOf(input)?.textContent);
    }
  });

  it("enables Add once a name and a command are typed and sends long values unchanged", async () => {
    const [name, , command, args] = await open();
    expect(addButton().disabled).toBe(true);
    type(name!, "filesystem");
    expect(addButton().disabled).toBe(true);
    type(command!, "npx");
    expect(addButton().disabled).toBe(false);
    const longArg = `--root ${"/very/long/path".repeat(20)}`;
    type(args!, `-y server ${longArg}`);
    expect(args!.value).toBe(`-y server ${longArg}`);
    await act(async () => addButton().click());
    expect(mcpAdd).toHaveBeenCalledWith("/p", {
      name: "filesystem",
      command: "npx",
      args: ["-y", "server", ...longArg.split(" ")],
      url: "",
      description: "",
      local: false,
    });
  });
});
