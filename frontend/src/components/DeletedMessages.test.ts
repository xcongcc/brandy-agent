import { getByRole, queryByRole } from "@testing-library/dom";
import userEvent from "@testing-library/user-event";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "../lib/i18n";
import type { ChatItem } from "../lib/transcript";
import { DeleteMessageDialog } from "./DeleteMessageDialog";
import { DeleteMessageButton, DeletedMessages } from "./DeletedMessages";

let root: Root | null = null;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  setLocale("en");
});

async function render(element: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(element));
  return container;
}

type UserRow = Extract<ChatItem, { kind: "user" }>;

const user = (id: string, extra: Partial<UserRow> = {}): UserRow => ({
  kind: "user",
  id,
  text: `text ${id}`,
  images: [],
  ...extra,
});

function group(state: "pending" | "permanent"): Extract<ChatItem, { kind: "deleted" }> {
  return {
    kind: "deleted",
    id: "deleted-u1",
    state,
    rows: [user("u1"), user("u2")],
    restore: "u1",
  };
}

describe("DeleteMessageButton", () => {
  it("asks to delete the message with its kind", async () => {
    const onDelete = vi.fn();
    const view = await render(createElement(DeleteMessageButton, { item: user("u1"), onDelete }));
    await userEvent.click(getByRole(view, "button", { name: "Delete message" }));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith({ id: "u1", kind: "user" });
  });

  it("does nothing for a message a compaction summarized", async () => {
    const onDelete = vi.fn();
    const view = await render(
      createElement(DeleteMessageButton, { item: user("u1", { compacted: true }), onDelete }),
    );
    const button = getByRole(view, "button", { name: "Delete message" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button);
    expect(onDelete).not.toHaveBeenCalled();
  });
});

describe("DeletedMessages", () => {
  it("folds the messages and opens to them without actions", async () => {
    const renderRow = vi.fn((row: ChatItem) => createElement("p", null, row.id));
    const view = await render(
      createElement(DeletedMessages, { item: group("pending"), renderRow, onRestore: vi.fn() }),
    );
    expect(view.textContent).toContain("2 messages deleted");
    expect(renderRow).not.toHaveBeenCalled();
    await userEvent.click(getByRole(view, "button", { name: /2 messages deleted/ }));
    expect(renderRow.mock.calls.map(([row]) => row.id)).toEqual(["u1", "u2"]);
    expect(view.textContent).toContain("You can undo this until you send the next message.");
  });

  it("offers Undo only while the deletion is pending and the chat is idle", async () => {
    const onRestore = vi.fn();
    const view = await render(
      createElement(DeletedMessages, { item: group("pending"), renderRow: () => null, onRestore }),
    );
    await userEvent.click(getByRole(view, "button", { name: "Undo deleting these messages" }));
    expect(onRestore).toHaveBeenCalledExactlyOnceWith(["u1"]);
    await act(async () =>
      root!.render(
        createElement(DeletedMessages, {
          item: group("permanent"),
          renderRow: () => null,
          onRestore,
        }),
      ),
    );
    expect(queryByRole(view, "button", { name: /Undo/ })).toBeNull();
    await act(async () =>
      root!.render(
        createElement(DeletedMessages, { item: group("pending"), renderRow: () => null }),
      ),
    );
    expect(queryByRole(view, "button", { name: /Undo/ })).toBeNull();
  });

  it("reads in Chinese", async () => {
    setLocale("zh");
    const view = await render(
      createElement(DeletedMessages, { item: group("permanent"), renderRow: () => null }),
    );
    expect(view.textContent).toContain("已删除 2 条消息");
  });
});

describe("DeleteMessageDialog", () => {
  it("says what a user message takes with it and that the file keeps it", async () => {
    const onConfirm = vi.fn();
    await render(
      createElement(DeleteMessageDialog, {
        request: { id: "u1", kind: "user" },
        busy: false,
        onCancel: vi.fn(),
        onConfirm,
      }),
    );
    const dialog = getByRole(document.body, "dialog");
    expect(dialog.textContent).toContain("Delete this message and its replies?");
    expect(dialog.textContent).toContain("this frees no disk space");
    await userEvent.click(getByRole(dialog, "button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalledExactlyOnceWith({ id: "u1", kind: "user" });
  });

  it("names a reply's tool results", async () => {
    await render(
      createElement(DeleteMessageDialog, {
        request: { id: "a1", kind: "assistant" },
        busy: false,
        onCancel: vi.fn(),
        onConfirm: vi.fn(),
      }),
    );
    const dialog = getByRole(document.body, "dialog");
    expect(dialog.textContent).toContain("Delete this reply?");
    expect(dialog.textContent).toContain("the results of its tool calls");
  });
});
