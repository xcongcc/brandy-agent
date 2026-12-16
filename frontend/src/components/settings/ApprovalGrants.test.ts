import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../../lib/i18n";
import type { ApprovalGrants as Grants, Grant } from "../../mygo";
import { ApprovalGrants } from "./ApprovalGrants";

const mocks = vi.hoisted(() => ({
  api: {
    approvalGrants: vi.fn<() => Promise<Grants>>(),
    revokeApprovalGrant: vi.fn<(grant: Grant) => Promise<void>>(async () => {}),
    clearApprovalGrants: vi.fn<() => Promise<void>>(async () => {}),
  },
  toast: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));
vi.mock("../../lib/api", () => ({ api: mocks.api }));
vi.mock("../../lib/toast", () => ({ toast: mocks.toast }));

const grant = (workspace: string, command: string, tool = "bash"): Grant => ({
  workspace,
  tool,
  command,
  created: "2026-12-01T00:00:00Z",
});

let root: Root | null = null;
let host: HTMLDivElement;

async function render() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(createElement(ApprovalGrants)));
}

const flush = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

function buttonNamed(name: string) {
  const button = [...host.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === name || el.textContent === name,
  );
  if (!button) throw new Error(`no button ${name}`);
  return button;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setLocale("en");
  mocks.api.approvalGrants.mockReset();
  mocks.api.revokeApprovalGrant.mockClear();
  mocks.api.clearApprovalGrants.mockClear();
  mocks.toast.error.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

describe("ApprovalGrants", () => {
  it("lists saved commands by project and says when there are none", async () => {
    mocks.api.approvalGrants.mockResolvedValueOnce({
      grants: [
        grant("/Users/you/atlas", "npm install"),
        grant("/Users/you/relay", "pnpm add -D vitest"),
        grant("/Users/you/atlas", "Get-ChildItem C:\\x", "powershell"),
      ],
    });
    await render();
    const sections = [...host.querySelectorAll("section")];
    expect(sections.map((el) => el.getAttribute("aria-label"))).toEqual(["atlas", "relay"]);
    expect([...sections[0]!.querySelectorAll("code")].map((el) => el.textContent)).toEqual([
      "npm install",
      "powershell: Get-ChildItem C:\\x",
    ]);
    expect(sections[0]!.textContent).toContain("/Users/you/atlas");

    act(() => root?.unmount());
    host.remove();
    mocks.api.approvalGrants.mockResolvedValueOnce({ grants: [] });
    await render();
    expect(host.textContent).toContain("No commands are always allowed.");
    expect(host.textContent).not.toContain("Remove all");
  });

  it("removes one exact grant and keeps focus in the list", async () => {
    const a = grant("/w/atlas", "npm install");
    const b = grant("/w/atlas", "npm ci");
    mocks.api.approvalGrants.mockResolvedValueOnce({ grants: [a, b] });
    await render();
    mocks.api.approvalGrants.mockResolvedValueOnce({ grants: [b] });
    const remove = buttonNamed("Remove npm install");
    expect(remove.textContent).toBe("Remove");
    remove.focus();
    await act(async () => remove.click());
    await flush();
    expect(mocks.api.revokeApprovalGrant).toHaveBeenCalledWith(a);
    expect([...host.querySelectorAll("code")].map((el) => el.textContent)).toEqual(["npm ci"]);
    expect(document.activeElement).toBe(buttonNamed("Remove npm ci"));
  });

  it("shows a damaged file and resets it only after confirmation", async () => {
    setLocale("zh");
    mocks.api.approvalGrants.mockResolvedValueOnce({
      grants: [],
      damaged: "saved approvals are damaged: unknown version 2",
    });
    await render();
    expect(host.textContent).toContain("brandy 无法读取已保存的授权，因此全部不生效。");
    expect(host.textContent).toContain("unknown version 2");
    expect(host.textContent).not.toContain("没有始终允许的命令。");
    await act(async () => buttonNamed("重置已保存的授权").click());
    expect(mocks.api.clearApprovalGrants).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    expect(dialog?.textContent).toContain("重置已保存的授权？");
    mocks.api.approvalGrants.mockResolvedValueOnce({ grants: [] });
    const confirm = [...dialog!.querySelectorAll("button")].find((el) => el.textContent === "重置");
    await act(async () => confirm!.click());
    expect(mocks.api.clearApprovalGrants).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("没有始终允许的命令。");
  });

  it("reports a failed removal and keeps the row", async () => {
    mocks.api.approvalGrants.mockResolvedValueOnce({ grants: [grant("/w/a", "npm install")] });
    await render();
    mocks.api.revokeApprovalGrant.mockRejectedValueOnce(new Error("approvals.json: in use"));
    await act(async () => buttonNamed("Remove npm install").click());
    expect(mocks.toast.error).toHaveBeenCalledWith("approvals.json: in use");
    expect(host.querySelector("code")?.textContent).toBe("npm install");
  });
});
