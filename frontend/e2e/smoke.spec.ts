import AxeBuilder from "@axe-core/playwright";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

// Ctrl shortcuts (the preview defaults to macOS) and a fixed language.
const start = "/?platform=linux&lang=en";

/** Fails the test on any console error or uncaught page error. Warnings pass. */
const test = base.extend<{ page: Page }>({
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(`console: ${message.text()}`);
    });
    page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
    await use(page);
    expect(errors, errors.join("\n")).toEqual([]);
  },
});

/** Presses Tab until the target has focus, at most ten times. */
async function tabTo(page: Page, target: Locator) {
  for (let presses = 0; presses < 10; presses++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target).toBeFocused();
}

const composer = (page: Page) =>
  page.getByRole("textbox", { name: "Ask pi to inspect, change, or explain…" });

test("edits personal MCP entries in the browser preview", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  const dialog = page.getByRole("dialog", { name: "MCP servers", exact: true });
  const open = async () => {
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("Manage MCP servers");
    await palette.getByText("Manage MCP servers…", { exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  const close = async () => {
    await dialog.getByRole("button", { name: "Close MCP servers" }).click();
    await expect(dialog).toBeHidden();
  };
  const row = (name: string) => dialog.getByRole("listitem").filter({ hasText: name });
  const checkSummary = async (state: "enabled" | "disabled" | "removed") => {
    await close();
    await page.keyboard.press("Control+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "MCP servers", exact: true }).click();
    const summaryRow = (name: string) =>
      settings.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    const entry = summaryRow("preview-mcp");
    if (state === "removed") {
      await expect(summaryRow("docs")).toBeVisible();
      await expect(entry).toHaveCount(0);
    } else {
      await expect(entry).toBeVisible();
      await expect(entry.getByText("disabled", { exact: true })).toHaveCount(
        state === "disabled" ? 1 : 0,
      );
    }
    await page.keyboard.press("Escape");
    await expect(settings).toBeHidden();
    await open();
  };
  const add = async (name: string) => {
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await dialog.getByRole("textbox", { name: "Command (stdio)" }).fill("test-command");
    await dialog.getByRole("button", { name: "Add server" }).click();
  };

  await open();
  await expect(row("Documentation search").getByRole("checkbox")).toBeDisabled();
  await add("preview-mcp");
  const enabled = row("preview-mcp").getByRole("checkbox");
  await expect(enabled).toBeChecked();
  await checkSummary("enabled");
  await enabled.click();
  await expect(enabled).not.toBeChecked();
  await checkSummary("disabled");
  await expect(enabled).toBeVisible();
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(enabled).toBeChecked();
  await checkSummary("enabled");

  await add("preview-mcp");
  await expect(page.getByText('MCP server "preview-mcp" already exists')).toBeVisible();
  await expect(row("preview-mcp")).toHaveCount(1);
  await row("preview-mcp").getByRole("button", { name: "Remove preview-mcp" }).click();
  await page
    .getByRole("dialog", { name: "Remove preview-mcp?" })
    .getByRole("button", { name: "Remove", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Remove preview-mcp?" })).toBeHidden();
  await checkSummary("removed");
  await expect(row("Documentation search")).toBeVisible();
  await expect(row("preview-mcp")).toHaveCount(0);

  await add("preview-mcp");
  await expect(enabled).toBeChecked();
  await page.reload();
  await expect(composer(page)).toBeVisible();
  await open();
  await expect(row("Documentation search")).toBeVisible();
  await expect(row("preview-mcp")).toHaveCount(0);
});

test("switches a chat, streams a reply, answers an approval, and opens Settings in Chinese", async ({
  page,
}) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();

  // Switch to another chat.
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();

  // Send a message and wait for the canned reply to finish streaming.
  const main = page.getByRole("main");
  await composer(page).fill("Check the rename path again");
  await composer(page).press("Enter");
  await expect(main.getByText("Working", { exact: true })).toBeVisible();
  // The dev server runs development React, and each event also renders the app
  // around the transcript (#25), so the 84-update mock reply takes about 5–7 s
  // on a 2-vCPU host instead of the 2 s it takes in a production build.
  await expect(main.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(main.getByRole("article").last()).toContainText("The old path alone was not enough");

  // An approval takes focus only when focus is nowhere, in the dock, or in the
  // composer; clicking the state pill leaves focus on the body.
  await main.getByText("Ready", { exact: true }).click();
  await expect(page.locator("body")).toBeFocused();
  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.keyboard.type("Preview approval");
  await page.keyboard.press("Enter");
  await expect(palette).toBeHidden();
  const approval = page.getByRole("region", { name: "Approval needed" });
  await expect(approval).toBeFocused();
  const deny = approval.getByRole("button", { name: "Deny" });
  await tabTo(page, deny);
  await page.keyboard.press("Enter");
  await expect(approval).toHaveCount(0);
  await expect(composer(page)).toBeFocused();

  // Settings by keyboard, then switch the language to Chinese.
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "中文" }).click();
  const settings = page.getByRole("dialog", { name: "设置" });
  await expect(settings).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();
  await expect(page.getByRole("textbox", { name: "让 pi 检查、修改或解释…" })).toBeVisible();
});

test("shows an overflow recovery, its failure, and compacting from the banner", async ({
  page,
}) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");

  // The mock follows pi: the failed reply leaves the context, pi compacts and
  // retries once, and the retry overflows again.
  await page.keyboard.press("Control+K");
  await expect(
    page.getByRole("combobox", { name: "Search commands, sessions, and settings…" }),
  ).toBeFocused();
  await page.keyboard.type("Preview context overflow");
  await page.keyboard.press("Enter");
  await expect(main.getByText("Compacting context", { exact: true })).toBeVisible();
  await expect(main.locator("[data-compaction-reason]")).toHaveText(
    "The last request did not fit in the context window; pi is compacting and will try again",
  );
  const banner = main.locator("[data-session-error]");
  await expect(banner).toContainText("still too long for the model after pi compacted it");
  await expect(banner.getByRole("button", { name: "Close" })).toHaveCount(0);
  // Once pi settles, the page reads the file and folds the reply pi removed.
  await expect(main.locator("[data-removed-failure]")).toHaveCount(1);
  await expect(main.getByText("Failed reply, removed from context")).toBeVisible();

  // By keyboard: focus moves to the composer before the button is disabled,
  // and stays there when the banner leaves.
  await banner.getByRole("button", { name: "Compact context" }).focus();
  await page.keyboard.press("Enter");
  await expect(composer(page)).toBeFocused();
  await expect(main.locator("[data-compaction-reason]")).toHaveText(
    "Compacting the context as requested",
  );
  await expect(page.locator("[data-session-announcer]")).toContainText(
    "Compacting the context as requested",
  );
  await expect(banner).toBeHidden();
  await expect(composer(page)).toBeFocused();
  await expect(page.getByText("Context compacted", { exact: true }).last()).toBeVisible();
  // pi reports no size until the next reply.
  await expect(
    main.getByRole("button", { name: "Context used: unknown until the next reply" }),
  ).toHaveText("?");
});

test("deletes a turn after confirming, folds it, and undoes it", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");
  const question = main.getByText("The cache invalidation is wrong when a file is renamed.");
  await question.hover();
  await main.getByRole("button", { name: "Delete message" }).last().click();
  const dialog = page.getByRole("dialog", { name: "Delete this message and its replies?" });
  await expect(dialog).toContainText("this frees no disk space");
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog).toBeHidden();

  // The turn folds into one row; the row it came from is gone, so focus is
  // in the composer.
  const deleted = main.locator("[data-deleted-messages]");
  await expect(deleted).toHaveCount(1);
  await expect(deleted).toContainText("5 messages deleted");
  await expect(question).toHaveCount(0);
  await expect(composer(page)).toBeFocused();
  await deleted.getByRole("button", { name: "5 messages deleted" }).click();
  await expect(deleted.locator("[data-deleted-rows]")).toContainText(
    "The cache invalidation is wrong when a file is renamed.",
  );
  // Deleted messages cannot be forked from or deleted again.
  await expect(deleted.getByRole("button", { name: "Fork from here" })).toHaveCount(0);
  await expect(deleted.getByRole("button", { name: "Delete message" })).toHaveCount(0);

  await deleted.getByRole("button", { name: "Undo deleting these messages" }).click();
  await expect(deleted).toHaveCount(0);
  await expect(question).toBeVisible();
  await expect(composer(page)).toBeFocused();
});

test("compacts with a focus from the context panel", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");

  const contextButton = main.getByRole("button", { name: /context used/i });
  await contextButton.click();
  await page.getByRole("button", { name: "Compact with focus…" }).click();
  const dialog = page.getByRole("dialog", { name: "Compact with focus" });
  const field = dialog.getByRole("textbox", { name: "Focus" });
  await expect(field).toBeFocused();
  const compact = dialog.getByRole("button", { name: "Compact", exact: true });
  await expect(compact).toBeDisabled();
  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map((violation) => `${violation.id} (${violation.impact})`);
  expect(report, report.join("\n")).toEqual([]);

  // Enter is a new line; Ctrl+Enter compacts and closes the dialog.
  await page.keyboard.type("the failing tests");
  await page.keyboard.press("Enter");
  await page.keyboard.type("重命名的缓存");
  await page.keyboard.press("Control+Enter");
  await expect(dialog).toBeHidden();
  await expect(contextButton).toBeFocused();
  await expect(main.locator("[data-compaction-reason]")).toHaveText(
    "Compacting the context as requested",
  );
  await expect(page.getByText("Context compacted", { exact: true }).last()).toBeVisible();
});

test("slims old turns from the context panel", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");

  const contextButton = main.getByRole("button", { name: /context used/i });
  await contextButton.click();
  await page.getByRole("button", { name: "Slim context…" }).click();
  const dialog = page.getByRole("dialog", { name: "Slim context" });
  const keep = dialog.getByRole("combobox", { name: "Keep intact" });
  await expect(keep).toBeFocused();
  // The mock preview: the default keeps the last 2 turns.
  const preview = dialog.locator("[data-slim-preview]");
  await expect(preview).toContainText("7 tool outputs, 1 image, 5 thinking blocks");
  await expect(preview).toContainText("about 24k tokens");
  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map((violation) => `${violation.id} (${violation.impact})`);
  expect(report, report.join("\n")).toEqual([]);

  await keep.click();
  await page.getByRole("option", { name: "The last turn" }).click();
  await expect(preview).toContainText("9 tool outputs, 1 image, 6 thinking blocks");
  await dialog.getByRole("button", { name: "Slim", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(contextButton).toBeFocused();
  const row = main.locator("[data-slimmed]");
  await expect(row).toContainText("Context slimmed");
  await expect(row).toContainText("last turn kept");

  // Nothing is left before the kept turn.
  await contextButton.click();
  await page.getByRole("button", { name: "Slim context…" }).click();
  await expect(dialog.locator("[data-slim-preview]")).toHaveText(
    "Nothing to slim before the turns you keep.",
  );
  await expect(dialog.getByRole("button", { name: "Slim", exact: true })).toBeDisabled();
});

test("reviews a plan before approving: edits, notes, and the model", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "Plan", exact: true }).click();
  await expect(main.getByRole("button", { name: "Planning", exact: true })).toBeVisible();
  await composer(page).fill("Plan the rename fix");
  await composer(page).press("Enter");
  const card = page.getByRole("region", { name: "Plan ready" });
  await expect(card).toBeVisible({ timeout: 30_000 });

  // The review starts from the plan reply; Esc closes it without approving.
  const edit = card.getByRole("button", { name: "Edit plan…" });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Review the plan" });
  const plan = dialog.getByRole("textbox", { name: "Plan", exact: true });
  await expect(plan).toBeFocused();
  await expect(plan).toHaveValue(/The old path alone was not enough/);
  const { violations } = await new AxeBuilder({ page })
    .include('[role="dialog"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map((violation) => `${violation.id} (${violation.impact})`);
  expect(report, report.join("\n")).toEqual([]);
  await page.keyboard.press("End");
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("4. Ship the fix");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  await expect(card).toBeVisible();

  // Opened again for the same plan, the draft is still there.
  await edit.click();
  await expect(plan).toHaveValue(/4\. Ship the fix$/);
  await dialog.getByRole("textbox", { name: "Notes for the implementation" }).fill("Keep the API");
  await dialog.getByRole("combobox", { name: "Model for the implementation" }).first().click();
  await page.getByRole("option", { name: /GPT-5\.2/ }).click();
  await dialog.getByRole("button", { name: "Approve and start" }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toHaveCount(0);
  await expect(composer(page)).toBeFocused();

  const approved = main.locator("[data-plan-review]");
  await expect(approved).toContainText("Plan approved. Starting.");
  await expect(approved).toContainText("Keep the API");
  await approved.getByRole("button", { name: "Edited plan" }).click();
  await expect(approved).toContainText("4. Ship the fix");
  await expect(main.getByRole("button", { name: /GPT-5\.2/ })).toBeVisible();
  await expect(main.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
});

test("holds a message sent during a compaction and refuses files meanwhile", async ({ page }) => {
  const draft = "Send this after the compaction";
  await page.goto(start);
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const main = page.getByRole("main");
  const input = composer(page);

  // The page's own store receives pi's events, so the compaction lasts until
  // the test ends it.
  const compaction = (type: "compaction_start" | "compaction_end") =>
    page.evaluate(
      async ({ moduleUrl, type }) => {
        const { useChat } = (await import(moduleUrl)) as typeof import("../src/store/chat");
        const appId = useChat.getState().activeSession()!.appId!;
        useChat.getState().applyEvent({
          sessionId: appId,
          kind: "event",
          raw: { type, reason: "manual", ...(type === "compaction_end" ? { aborted: true } : {}) },
        });
      },
      { moduleUrl: "/src/store/chat.ts", type },
    );
  await compaction("compaction_start");
  await expect(main.locator("[data-compaction-reason]")).toHaveText(
    "Compacting the context as requested",
  );
  await input.fill(draft);
  await input.press("Enter");
  const hint = main.getByRole("status").filter({ hasText: "Sends after the compaction" });
  await expect(hint).toHaveText("Sends after the compaction · Esc cancels");
  await expect(input).toHaveAttribute("readonly", "");
  await expect(main.getByRole("button", { name: "Attach a file" })).toBeDisabled();

  // A pasted image is refused with a notice instead of staying behind unsent.
  const pasted = await input.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "shot.png", { type: "image/png" }));
    const event = new ClipboardEvent("paste", {
      clipboardData: data,
      bubbles: true,
      cancelable: true,
    });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(pasted).toBe(true);
  await expect(
    page.getByText("The message is waiting to send. Press Esc to change it, then attach."),
  ).toBeVisible();
  await expect(main.getByRole("button", { name: "Remove shot.png" })).toHaveCount(0);

  // The compaction ends and the message goes.
  await compaction("compaction_end");
  await expect(hint).toHaveCount(0);
  await expect(input).toHaveValue("");
  await expect(
    main.getByRole("article", { name: /^You(?:,|$)/ }).filter({ hasText: draft }),
  ).toHaveCount(1);
});

test("keeps a failed send as a draft and sends it once on retry", async ({ page }) => {
  const draft = "Check the preview send failure path";
  const failure = "Injected preview prompt rejection";
  const input = composer(page);
  const main = page.getByRole("main");
  const error = main.getByText(failure, { exact: true });
  const message = main.getByRole("article", { name: /^You(?:,|$)/ }).filter({
    has: page.getByText(draft, { exact: true }),
  });
  await page.goto(start);
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(main.getByText("Ready", { exact: true })).toBeVisible();

  const probe = await page.evaluateHandle(
    async ({ moduleUrl, draft, failure }) => {
      type Prompt = typeof import("../src/lib/api").api.prompt;
      const { api } = (await import(moduleUrl)) as { api: { prompt: Prompt } };
      const prompt = api.prompt;
      let matchingCalls = 0;
      api.prompt = async (request) => {
        if (request.message === draft && ++matchingCalls === 1) {
          throw new Error(failure);
        }
        return prompt.call(api, request);
      };
      return {
        count: () => matchingCalls,
        restore() {
          api.prompt = prompt;
        },
      };
    },
    { moduleUrl: "/src/lib/api.ts", draft, failure },
  );
  try {
    await input.fill(draft);
    await input.press("Enter");
    await expect(error).toBeVisible();
    await expect(input).toHaveValue(draft);
    await expect(message).toHaveCount(0);

    await input.press("Enter");
    await expect(input).toHaveValue("");
    await expect(error).toBeHidden();
    await expect(message).toHaveCount(1);
    expect(await probe.evaluate((probe) => probe.count())).toBe(2);
  } finally {
    await probe.evaluate((probe) => probe.restore());
  }
});

test("connects from the unstarted model picker without consuming the draft", async ({ page }) => {
  await page.goto(start);
  const input = composer(page);
  await input.fill("Keep my unsent draft");
  await page.keyboard.press("Control+Shift+M");
  const picker = page.getByRole("dialog", { name: "Model & thinking" });
  await expect(picker.getByRole("textbox", { name: "Search models…" })).toBeFocused();
  await expect(picker.getByRole("button", { name: "Refresh models" })).toBeDisabled();
  await picker.getByRole("button", { name: "Connect a provider" }).click();
  const login = page.getByRole("dialog", { name: "Connect a provider" });
  await expect(picker).toBeHidden();
  await expect(login).toBeVisible();
  await login.getByRole("button", { name: "Close login" }).click();
  await expect(login).toBeHidden();
  await expect(input).toHaveValue("Keep my unsent draft");
  await expect(input).toBeFocused();
});

test("retries the first send after a rejected preview session start", async ({ page }) => {
  const draft = "Check the preview session startup failure path";
  const failure = "Injected preview session start rejection";
  const input = composer(page);
  const send = page.getByRole("button", { name: "Send", exact: true });
  const messages = page.getByRole("main").getByRole("article", { name: /^You(?:,|$)/ });
  await page.goto(start);
  await expect(input).toHaveValue("");
  await expect(messages).toHaveCount(0);

  const probe = await page.evaluateHandle(
    async ({ moduleUrl, failure }) => {
      type Api = typeof import("../src/lib/api").api;
      type Event =
        | { kind: "start-attempt" }
        | { kind: "start-success"; sessionId: string }
        | { kind: "prompt"; sessionId: string; message: string };
      const { api } = (await import(moduleUrl)) as { api: Pick<Api, "startSession" | "prompt"> };
      const { startSession, prompt } = api;
      const retry = Promise.withResolvers<void>();
      const events: Event[] = [];
      let attempts = 0;
      api.startSession = async (request) => {
        events.push({ kind: "start-attempt" });
        if (++attempts === 1) throw new Error(failure);
        if (attempts === 2) await retry.promise;
        const info = await startSession.call(api, request);
        events.push({ kind: "start-success", sessionId: info.id });
        return info;
      };
      api.prompt = (request) => {
        events.push({ kind: "prompt", sessionId: request.sessionId, message: request.message });
        return prompt.call(api, request);
      };
      return {
        events: () => events,
        release: () => retry.resolve(),
        restore() {
          api.startSession = startSession;
          api.prompt = prompt;
          retry.resolve();
        },
      };
    },
    { moduleUrl: "/src/lib/api.ts", failure },
  );
  const events = () => probe.evaluate((probe) => probe.events());
  const attempt = { kind: "start-attempt" };
  try {
    await input.fill(draft);
    await input.press("Enter");
    await expect(page.getByText(failure, { exact: true })).toBeVisible();
    await expect(input).toHaveValue(draft);
    await expect(messages).toHaveCount(0);
    expect(await events()).toEqual([attempt]);

    await input.press("Enter");
    await expect(input).toBeDisabled();
    await expect(send).toBeDisabled();
    await expect(input).toHaveValue(draft);
    await expect(messages).toHaveCount(0);
    expect(await events()).toEqual([attempt, attempt]);

    await probe.evaluate((probe) => probe.release());
    await expect(messages).toHaveCount(1);
    await expect(messages.getByText(draft, { exact: true })).toBeVisible();
    await expect(input).toHaveValue("");
    const calls = await events();
    const sessionId = calls.find((event) => event.kind === "start-success")?.sessionId;
    expect(sessionId).toBeTruthy();
    expect(calls).toEqual([
      attempt,
      attempt,
      { kind: "start-success", sessionId },
      { kind: "prompt", sessionId, message: draft },
    ]);
  } finally {
    await probe.evaluate((probe) => probe.restore());
    await probe.dispose();
  }
});

/**
 * The children of every code block and diagram in `root`. The toolbar CSS in
 * `styles.css` selects them by order instead of `:has()` (P-109), so a
 * Streamdown upgrade that changes the order must fail here.
 */
function blockLayouts(root: Element) {
  const actions =
    ':scope > :is([data-streamdown="code-block-actions"], [data-streamdown="mermaid-block-actions"])';
  return [
    ...root.querySelectorAll('[data-streamdown="code-block"], [data-streamdown="mermaid-block"]'),
  ].map((block) =>
    [...block.children].map((child, index) =>
      child.querySelector(actions)
        ? "actions"
        : index === 0 && child.querySelector(":scope > span")
          ? "header"
          : child.matches('[data-streamdown="code-block-body"]') ||
              (block.matches('[data-streamdown="mermaid-block"]') &&
                child.querySelector('[role="img"]'))
            ? "body"
            : child.outerHTML.slice(0, 80),
    ),
  );
}
const LAYOUT = ["header", "actions", "body"];

test("shows compact Markdown actions on hover and keyboard focus", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 1101, height: 850 });
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await page.locator('[data-panel-toggle="changes"]').click();
  const short = page.locator('[data-streamdown="code-block"]').filter({
    hasText: "invalidate(event.path)",
  });
  const shortActions = short.locator('[data-streamdown="code-block-actions"]');
  const shortBody = short.locator('[data-streamdown="code-block-body"]');

  async function checkOverlay(block: Locator, toolbar: Locator, body: Locator) {
    await block.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    await expect(toolbar).toHaveCSS("opacity", "0");
    await expect(block).toHaveCSS("border-top-width", "0px");
    await expect(block).toHaveCSS("border-radius", "0px");
    await expect(block).toHaveCSS("padding", "0px");
    await expect(block).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(body).toHaveCSS("border-top-width", "1px");
    const before = await body.boundingBox();
    const blockBefore = await block.boundingBox();
    const tools = (await toolbar.boundingBox())!;
    expect(before).not.toBeNull();
    expect(tools.y).toBeCloseTo(before!.y, 0);
    expect(tools.x + tools.width).toBeLessThanOrEqual(before!.x + before!.width + 1);
    expect(
      await body.evaluate((el, box) => {
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit !== null && el.contains(hit);
      }, tools),
    ).toBe(true);
    await block.hover();
    await expect(toolbar).toHaveCSS("opacity", "1");
    await expect(toolbar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(toolbar).toHaveCSS("border-top-width", "0px");
    expect(await body.boundingBox()).toEqual(before);
    expect(await block.boundingBox()).toEqual(blockBefore);
    await page.mouse.move(1, 1);
    await expect(toolbar).toHaveCSS("opacity", "0");
  }

  // Wait for real highlighting, not the raw fallback that also renders token spans.
  await expect(
    shortBody
      .locator('code > span:has(> span:not([style*="--sdm-c: inherit"]))')
      .filter({ hasText: "invalidate(event.path)" }),
  ).toBeVisible();
  await checkOverlay(short, shortActions, shortBody);
  const download = short.getByRole("button", { name: "Download file" });
  const copy = short.getByRole("button", { name: "Copy code" });
  await download.focus();
  await page.keyboard.press("Tab");
  await expect(copy).toBeFocused();
  await expect(shortActions).toHaveCSS("opacity", "1");
  await page.evaluate(() => navigator.clipboard.writeText("before code copy"));
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("invalidate(event.path)");
  const file = page.waitForEvent("download");
  await download.click();
  expect(await (await file).failure()).toBeNull();
  await composer(page).focus();
  await page.mouse.move(1, 1);
  await expect(shortActions).toHaveCSS("opacity", "0");

  const main = page.getByRole("main");
  // The open code block shows only while its fence streams, about 0.4 s of
  // the mock reply, so check it on every frame: the retries of `toHaveCSS`
  // back off to 1 s and can miss it.
  const streamingBlock = page.evaluate(
    () =>
      new Promise<{ display: string; actionsAt: number; children: number }>((resolve) => {
        const check = () => {
          const block = document.querySelector(
            'main [data-streamdown="code-block"][data-language="go"][data-incomplete]',
          );
          if (!block) return void requestAnimationFrame(check);
          const children = [...block.children];
          resolve({
            display: getComputedStyle(block).display,
            actionsAt: children.findIndex((child) =>
              child.querySelector(':scope > [data-streamdown="code-block-actions"]'),
            ),
            children: children.length,
          });
        };
        check();
      }),
  );
  await composer(page).fill("Check the rename path again");
  await composer(page).press("Enter");
  await expect(main.getByText("Working", { exact: true })).toBeVisible();
  // The open block already has its toolbar second, as the CSS expects.
  expect(await streamingBlock).toEqual({ display: "grid", actionsAt: 1, children: 3 });
  await expect(main.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
  const diagram = main.locator('[data-streamdown="mermaid-block"]');
  const diagramBody = diagram.locator(":scope > :last-child");
  await expect(diagramBody.getByRole("img", { name: "Mermaid chart" }).locator("svg")).toBeVisible({
    timeout: 30_000,
  });
  const layouts = await main.evaluate(blockLayouts);
  expect(layouts.length).toBeGreaterThanOrEqual(3);
  for (const layout of layouts) expect(layout).toEqual(LAYOUT);
  await checkOverlay(
    diagram,
    diagram.locator('[data-streamdown="mermaid-block-actions"]'),
    diagramBody,
  );
  await page.evaluate(() => navigator.clipboard.writeText("before diagram copy"));
  await diagram.getByRole("button", { name: "Download diagram", exact: true }).focus();
  await page.keyboard.press("Tab");
  await expect(diagram.getByRole("button", { name: "Copy code" })).toBeFocused();
  await expect(diagram.locator('[data-streamdown="mermaid-block-actions"]')).toHaveCSS(
    "opacity",
    "1",
  );
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("flowchart LR");
  await diagram.getByRole("button", { name: "Download diagram", exact: true }).click();
  const diagramFile = page.waitForEvent("download");
  await diagram.getByRole("button", { name: "Download diagram as MMD" }).click();
  expect(await (await diagramFile).failure()).toBeNull();
  await expect(diagram.getByRole("button", { name: "Download diagram as MMD" })).toBeHidden();
  await diagram.hover();
  await expect(diagram.locator('[data-streamdown="mermaid-block-actions"]')).toHaveCSS(
    "opacity",
    "1",
  );
  await diagram.getByRole("button", { name: "View full screen" }).click();
  const fullscreen = page.getByRole("dialog", { name: "View full screen" });
  const chart = fullscreen.getByRole("img", { name: "Mermaid chart" }).locator("svg");
  await expect(chart).toBeVisible();
  const originalWidth = (await chart.boundingBox())!.width;
  await fullscreen.getByRole("button", { name: "Zoom in" }).click();
  await expect.poll(async () => (await chart.boundingBox())!.width).toBeGreaterThan(originalWidth);
  await fullscreen.getByRole("button", { name: "Reset zoom and pan" }).click();
  await expect
    .poll(async () => Math.round((await chart.boundingBox())!.width))
    .toBe(Math.round(originalWidth));
  await page.keyboard.press("Escape");
  await expect(fullscreen).toHaveCount(0);
  await expect(
    diagramBody.getByRole("img", { name: "Mermaid chart" }).locator("svg"),
  ).toBeVisible();

  const table = main.locator('[data-streamdown="table-wrapper"]');
  await composer(page).focus();
  await checkOverlay(
    table,
    table.locator(":scope > :first-child"),
    table.locator(":scope > :last-child"),
  );
  await page.evaluate(() => navigator.clipboard.writeText("before table copy"));
  const tableCopy = table.getByRole("button", { name: "Copy table", exact: true });
  await tableCopy.focus();
  await expect(table.locator(":scope > :first-child")).toHaveCSS("opacity", "1");
  await page.keyboard.press("Enter");
  await table.getByRole("button", { name: "CSV", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => navigator.clipboard.readText()))
    .toContain("Cache result");
  await table.getByRole("button", { name: "Download table", exact: true }).click();
  const tableFile = page.waitForEvent("download");
  await table.getByRole("button", { name: "CSV", exact: true }).click();
  expect(await (await tableFile).failure()).toBeNull();
  await table.getByRole("button", { name: "View full screen" }).click();
  const fullTable = fullscreen.locator('[data-streamdown="table-wrapper"]');
  await expect(fullTable).toBeVisible();
  await expect(fullTable.locator(":scope > :first-child")).toHaveCSS("position", "static");
  await page.keyboard.press("Escape");
  await expect(fullscreen).toHaveCount(0);
  await expect(table.locator(":scope > :first-child")).toHaveCSS("position", "absolute");

  await page.locator('[data-panel-toggle="changes"]').click();
  await page.locator('[data-panel-toggle="sidebar"]').click();
  await page.setViewportSize({ width: 344, height: 850 });
  await composer(page).focus();
  await checkOverlay(
    diagram,
    diagram.locator('[data-streamdown="mermaid-block-actions"]'),
    diagramBody,
  );
  await checkOverlay(
    table,
    table.locator(":scope > :first-child"),
    table.locator(":scope > :last-child"),
  );
});

test("keeps compact Markdown actions usable with long code and narrow zoomed content", async ({
  page,
}) => {
  await page.setViewportSize({ width: 344, height: 850 });
  await page.goto(`${start}&ui=22`);
  await expect(composer(page)).toBeVisible();
  const fixture = [
    "```ts",
    "const highlightReady = 1;",
    "```",
    "",
    "```synthetic-long-language-identifier-for-issue-176",
    ...Array.from({ length: 70 }, (_, i) => `line ${i}: ${"long text ".repeat(20)}`),
    "```",
    "",
    "```",
    "Plain code without a language",
    "```",
    "",
    "| Long column one | Long column two | Long column three | Long column four |",
    "| --- | --- | --- | --- |",
    "| unbreakable-first-column | unbreakable-second-column | unbreakable-third-column | unbreakable-fourth-column |",
    "",
    `![Fixture](${new URL("/markdown-fixture.svg", page.url())})`,
  ].join("\n");
  await page.route("**/markdown-fixture.svg", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="150" height="100"><rect width="150" height="100" fill="gray"/></svg>',
    }),
  );
  const probe = await page.evaluateHandle(
    async ({ moduleUrl, fixture }) => {
      type Api = typeof import("../src/lib/api").api;
      type AgentMessage = import("../src/lib/pi-types").AgentMessage;
      const { api } = (await import(moduleUrl)) as { api: Pick<Api, "readSession"> };
      const { readSession } = api;
      api.readSession = async (path, signal) => {
        const transcript = await readSession.call(api, path, signal);
        // Use the normal preview history and replace only its final answer.
        return {
          ...transcript,
          entries: transcript.entries.map((entry) =>
            entry.id === transcript.leafId && entry.role === "assistant"
              ? {
                  ...entry,
                  message: {
                    ...(entry.message as AgentMessage),
                    content: [{ type: "text", text: fixture }],
                  },
                }
              : entry,
          ),
        };
      };
      return () => {
        api.readSession = readSession;
      };
    },
    { moduleUrl: "/src/lib/api.ts", fixture },
  );
  try {
    await page.locator('[data-panel-toggle="sidebar"]').click();
    await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
    const plain = page
      .locator('[data-streamdown="code-block"]')
      .filter({ hasText: "Plain code without a language" });
    const long = page.locator('[data-streamdown="code-block"]').filter({ hasText: "line 69:" });
    const body = long.locator('[data-streamdown="code-block-body"]');
    const header = long.locator('[data-streamdown="code-block-header"]');
    const label = header.locator("span");
    const actions = long.locator('[data-streamdown="code-block-actions"]');
    await expect(page.getByRole("main").getByText("Ready", { exact: true })).toBeVisible();
    // The unknown language is highlighted as text; only the raw fallback has --sdm-c: inherit.
    await expect(
      body
        .locator('code > span > span:not([style*="--sdm-c: inherit"])')
        .filter({ hasText: "line 69:" }),
    ).toBeVisible();
    await long.hover({ position: { x: 20, y: 20 } });
    await expect(actions).toHaveCSS("opacity", "1");
    await expect(label).toHaveCSS("text-overflow", "ellipsis");
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    const labelBox = (await header.boundingBox())!;
    const actionsBox = (await actions.boundingBox())!;
    const bodyBox = (await body.boundingBox())!;
    expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(actionsBox.x);
    expect(actionsBox.x + actionsBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width + 1);
    const scroll = await body.evaluate(async (el) => {
      el.scrollTo({ left: 50, top: 50 });
      // Let the renderer commit the scrolling before changing hover state.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return { left: el.scrollLeft, top: el.scrollTop, maxHeight: getComputedStyle(el).maxHeight };
    });
    expect(scroll.left).toBeGreaterThan(0);
    expect(scroll.top).toBeGreaterThan(0);
    expect(scroll.maxHeight).toBe("420px");
    await page.mouse.move(1, 1);
    await expect(actions).toHaveCSS("opacity", "0");
    expect(await body.evaluate((el) => [el.scrollLeft, el.scrollTop])).toEqual([
      scroll.left,
      scroll.top,
    ]);

    await plain.hover();
    await expect(plain.locator('[data-streamdown="code-block-actions"]')).toHaveCSS("opacity", "1");
    const table = page
      .locator('[data-streamdown="table-wrapper"]')
      .filter({ hasText: "Long column one" });
    await table.hover();
    const tableBody = table.locator(":scope > :last-child");
    expect(
      await tableBody.evaluate((el) => {
        el.scrollLeft = 50;
        return el.scrollLeft;
      }),
    ).toBeGreaterThan(0);
    const image = page
      .locator('[data-streamdown="image-wrapper"]')
      .filter({ has: page.getByRole("img", { name: "Fixture" }) });
    await image.scrollIntoViewIfNeeded();
    const imageButton = image.getByRole("button", { name: "Download image" });
    await expect(imageButton).toHaveCSS("position", "absolute");
    await image.hover();
    await expect(imageButton).toHaveCSS("opacity", "1");
    const imageFile = page.waitForEvent("download");
    await imageButton.click();
    expect(await (await imageFile).failure()).toBeNull();
  } finally {
    await probe.evaluate((restore) => restore());
    await probe.dispose();
  }
});

test.describe("non-hover Markdown controls", () => {
  test.use({ hasTouch: true });

  test("keeps code actions visible without a mouse, including Chinese labels", async ({ page }) => {
    await page.goto("/?platform=linux&lang=zh");
    await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
    const block = page
      .locator('[data-streamdown="code-block"]')
      .filter({ hasText: "invalidate(event.path)" });
    await block.scrollIntoViewIfNeeded();
    await expect(block.locator('[data-streamdown="code-block-actions"]')).toHaveCSS("opacity", "1");
    await expect(block.getByRole("button", { name: "复制代码" })).toBeVisible();
    await expect(block.getByRole("button", { name: "下载文件" })).toBeVisible();
    const input = page.getByRole("textbox", { name: "让 pi 检查、修改或解释…" });
    await input.fill("Check the rename path again");
    await input.press("Enter");
    const main = page.getByRole("main");
    await expect(main.getByText("运行中", { exact: true })).toBeVisible();
    await expect(main.getByText("就绪", { exact: true })).toBeVisible({ timeout: 30_000 });
    const diagram = main.locator('[data-streamdown="mermaid-block-actions"]');
    await expect(diagram).toHaveCSS("opacity", "1");
    await expect(diagram.getByRole("button", { name: "下载图表" })).toBeVisible();
    const table = main.locator('[data-streamdown="table-wrapper"] > :first-child');
    await expect(table).toHaveCSS("opacity", "1");
    await expect(table.getByRole("button", { name: "复制表格" })).toBeVisible();
  });
});

test("renames and deletes a chat in mock history", async ({ page }) => {
  const original = "Fix cache invalidation on rename";
  const renamed = "Review cache history";
  const chat = (name: string) => page.getByRole("treeitem", { name });
  const actions = page.getByRole("button", { name: "Session actions" });
  await page.goto(start);
  await chat(original).click();
  await expect(page.getByRole("main").getByText("Ready", { exact: true })).toBeVisible();

  await actions.click();
  await page.getByRole("menuitem", { name: "Rename session…" }).click();
  const rename = page.getByRole("dialog", { name: "Rename session" });
  await rename.getByRole("textbox", { name: "Session name" }).fill(renamed);
  await rename.getByRole("button", { name: "Save", exact: true }).click();
  await expect(rename).toBeHidden();
  await expect(chat(renamed)).toBeVisible();

  await actions.click();
  await page.getByRole("menuitem", { name: "Close session" }).click();
  // The live sidebar row can hide stale history until the chat is closed.
  await expect(actions).toBeHidden();
  await expect(chat(original)).toHaveCount(0);
  await chat(renamed).click();
  await expect(page.getByRole("main").getByText("Ready", { exact: true })).toBeVisible();
  await expect(chat(renamed)).toBeVisible();

  await page.keyboard.press("Control+K");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.keyboard.type("Preview approval");
  await page.keyboard.press("Enter");
  const approval = page.getByRole("region", { name: "Approval needed" });
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "Deny" }).click();
  await expect(approval).toBeHidden();

  await chat(renamed).press("Delete");
  const trash = page.getByRole("button", { name: "Move to Trash" });
  await trash.click();
  await expect(trash).toBeHidden();
  await expect(chat(renamed)).toHaveCount(0);
  await expect(chat(original)).toHaveCount(0);
});

test("shows the full title-only search notice in a narrow preview", async ({ page }) => {
  await page.setViewportSize({ width: 344, height: 760 });
  for (const [locale, notice] of [
    ["en", "Title only: session exceeds the text search limit"],
    ["zh", "会话过大，仅匹配标题"],
  ] as const) {
    await page.goto(`/?platform=linux&lang=${locale}&ui=22`);
    await expect(page.locator("[data-layout-stage]")).toBeVisible();
    await page.keyboard.press("Control+K");
    const palette = page.getByRole("dialog");
    const input = palette.getByRole("combobox");
    await expect(input).toBeFocused();
    await page.keyboard.type("cache");
    const row = palette.getByRole("option").filter({ hasText: notice });
    const label = row.getByText(notice, { exact: true });
    await expect(label).toBeVisible();
    expect(await label.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(row).toHaveAttribute("data-highlighted", "");
    await page.keyboard.press("Enter");
    await expect(palette).toBeHidden();
  }
});

test("scales the settings label and top bar gaps with the interface size", async ({ page }) => {
  await page.setViewportSize({ width: 1320, height: 860 });
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Text and input", exact: true }).click();
  const size = dialog.getByRole("combobox", { name: "Interface size" });
  for (const fontSize of [11, 14, 22]) {
    const percentage = `${Math.round((fontSize / 14) * 100)}%`;
    await size.click();
    await page.getByRole("option", { name: percentage, exact: true }).click();
    await expect(size).toHaveText(percentage);
    for (const name of ["Code font size", "Interface size"]) {
      const control = dialog.getByRole("combobox", { name, exact: true });
      const label = dialog.getByText(name, { exact: true });
      await expect
        .poll(async () => {
          const text = await label.boundingBox();
          const button = await control.boundingBox();
          if (!text || !button) return Infinity;
          return Math.abs(button.x - (text.x + text.width) - (8 * fontSize) / 14);
        })
        .toBeLessThan(0.75);
      await control.click({ trial: true });
    }
    // The top bar stays at stage 0 (gap-1.5) at this window width for every size. The open
    // dialog hides it from the accessibility tree, so the buttons are found by their markup.
    // Chrome zooms rem gaps too, so this documents the expected gap but cannot catch #41; the
    // gap guard in use-width-stage.test.ts enforces the px gap steps.
    const commands = page.locator("[data-slot=topbar-actions] button", { hasText: "Commands" });
    const changes = page.locator("[data-panel-toggle=changes]");
    await expect(page.locator("header")).toHaveAttribute("data-topbar-stage", "0");
    await expect
      .poll(async () => {
        const left = await commands.boundingBox();
        const right = await changes.boundingBox();
        if (!left || !right) return Infinity;
        return Math.abs(right.x - (left.x + left.width) - (6 * fontSize) / 14);
      })
      .toBeLessThan(0.75);
  }
});

test("the start page has no WCAG 2.2 A or AA violations", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
  );
  expect(report, report.join("\n")).toEqual([]);
});

test("previews fixed runtime diagnostics before copying", async ({ page }) => {
  await page.addInitScript(() => {
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          writes.push(text);
        },
      },
    });
    Object.defineProperty(window, "runtimeDiagnosticWrites", { value: writes });
  });
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Diagnostics", exact: true }).click();
  const generate = settings.getByRole("button", { name: "Generate preview" });
  const copy = settings.getByRole("button", { name: "Copy runtime diagnostics" });
  const preview = settings.getByLabel("Runtime diagnostics preview");
  await expect(copy).toHaveCount(0);
  await generate.click();
  await expect(preview).toHaveText("response_deadline\nmalformed_response\nunexpected_exit");
  await copy.click();
  expect(await page.evaluate(() => Reflect.get(window, "runtimeDiagnosticWrites"))).toEqual([
    await preview.textContent(),
  ]);
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Diagnostics", exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(copy).toHaveCount(0);
});

test("stages hunks, discards one after confirming, and commits from the Changes panel", async ({
  page,
}) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  const panel = page.getByRole("complementary", { name: "Changes panel" });
  if (!(await panel.isVisible())) await page.keyboard.press("Control+Shift+G");
  await expect(panel).toBeVisible();

  const watch = panel.getByRole("checkbox", { name: "Stage src/cache/watch.ts" });
  await expect(watch).toHaveAttribute("aria-checked", "false");
  await expect(panel.getByRole("checkbox", { name: "Stage tests/cache.test.ts" })).toHaveAttribute(
    "aria-checked",
    "mixed",
  );
  const commitField = panel.getByRole("textbox", { name: "Commit message" });
  await expect(commitField).toBeVisible();
  const axe = async (selector: string) => {
    const { violations } = await new AxeBuilder({ page })
      .include(selector)
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
      .analyze();
    const report = violations.map(
      (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    );
    expect(report, report.join("\n")).toEqual([]);
  };
  await axe('aside[aria-label="Changes panel"]');

  // Choose a hunk with the keyboard and stage it.
  await panel.getByRole("button", { name: /^M src\/cache\/watch\.ts/ }).click();
  const dialog = page.getByRole("dialog", { name: "src/cache/watch.ts" });
  const first = dialog.getByRole("checkbox", { name: "Unstaged hunk, Lines 45–51" });
  await expect(first).toBeVisible();
  await axe('[role="dialog"]');
  await tabTo(page, first);
  await page.keyboard.press("Space");
  await expect(first).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "Stage selected" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Staged hunk, Lines 45–51" })).toBeVisible();
  await expect(first).toBeHidden();
  await expect(page.locator("body")).not.toBeFocused();

  // Discard asks first; Cancel keeps the hunk.
  const second = dialog.getByRole("checkbox", { name: "Unstaged hunk, Lines 62–65" });
  await second.click();
  await dialog.getByRole("button", { name: "Discard selected" }).click();
  const confirm = page.getByRole("dialog", { name: "Discard 1 hunk?" });
  await expect(confirm).toContainText("Staged changes are kept.");
  // Only the confirmation: the diff dialog behind its backdrop reads as low contrast.
  await confirm.evaluate((el) => el.setAttribute("data-axe", "confirm"));
  await axe('[data-axe="confirm"]');
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(second).toBeVisible();
  await dialog.getByRole("button", { name: "Discard selected" }).click();
  await confirm.getByRole("button", { name: "Discard hunks" }).click();
  await expect(second).toBeHidden();
  await expect(dialog.getByText("Unstaged", { exact: true })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(watch).toHaveAttribute("aria-checked", "true");

  // Stage a whole untracked file from its row; focus stays on the checkbox.
  const fixture = panel.getByRole("checkbox", { name: "Stage src/cache/rename-fixture.ts" });
  await fixture.focus();
  await page.keyboard.press("Space");
  await expect(fixture).toHaveAttribute("aria-checked", "true");
  await expect(fixture).toBeFocused();

  // Commit with the keyboard; focus stays in the field.
  await commitField.fill("fix: invalidate the new path on rename");
  await commitField.press("Control+Enter");
  await expect(page.getByText("Committed 4f1c2ab")).toBeVisible();
  await expect(commitField).toHaveValue("");
  await expect(commitField).toBeFocused();
  await expect(fixture).toBeHidden();
  await expect(watch).toBeHidden();
});

test("starts a read-only review from the Changes panel and shows its findings", async ({
  page,
}) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  const panel = page.getByRole("complementary", { name: "Changes panel" });
  if (!(await panel.isVisible())) await page.keyboard.press("Control+Shift+G");
  await expect(panel).toBeVisible();
  const axe = async (selector: string) => {
    const { violations } = await new AxeBuilder({ page })
      .include(selector)
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
      .analyze();
    const report = violations.map(
      (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    );
    expect(report, report.join("\n")).toEqual([]);
  };

  const open = panel.getByRole("button", { name: "Review…" });
  await open.click();
  const dialog = page.getByRole("dialog", { name: "Review changes" });
  const target = dialog.getByRole("combobox", { name: "What to review" });
  await expect(target).toBeFocused();
  await axe('[role="dialog"]');

  // A branch review takes a base; the mock refuses an option-like one in the dialog.
  await target.click();
  await page.getByRole("option", { name: "Branch changes" }).click();
  const base = dialog.getByRole("textbox", { name: "Base branch or commit" });
  await expect(base).toHaveValue("main");
  await base.fill("--output=x");
  await dialog.getByRole("button", { name: "Start review" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("the base must not start with -");
  await expect(page.locator("body")).not.toBeFocused();
  await base.fill("origin/main");
  await dialog.getByRole("button", { name: "Start review" }).click();
  await expect(dialog).toBeHidden();

  await expect(page.getByText(/Review requested: Branch changes since origin\/main/)).toBeVisible();
  const result = page.getByRole("region", { name: "Review result" }).last();
  await expect(result).toContainText("Changes requested");
  const findings = result.getByRole("list", { name: "Findings" });
  await expect(findings.getByRole("listitem")).toHaveCount(2);
  await expect(findings).toContainText("src/cache.ts:18");
  await result.evaluate((el) => el.setAttribute("data-axe", "review"));
  await axe('[data-axe="review"]');
  await expect(panel.getByRole("button", { name: "Cancel review" })).toBeHidden();
  await expect(open).toBeEnabled();
});

test("moves between replies by keyboard and from the palette", async ({ page }) => {
  await page.goto(start);
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const messages = page.getByRole("region", { name: "Messages" });
  const announcer = page.locator("[data-session-announcer]");
  const latest = page.getByRole("button", { name: "Scroll to latest" });
  const replyOffset = () =>
    messages.evaluate((el) => {
      const row = el.querySelector('[data-index="1"]');
      return row
        ? Math.round(row.getBoundingClientRect().top - el.getBoundingClientRect().top)
        : null;
    });

  // From the composer: the view moves, the draft and the caret stay.
  await composer(page).fill("draft stays");
  await page.keyboard.press("Control+[");
  await expect(announcer).toHaveText("Reply 1 of 1");
  await expect.poll(replyOffset).toBe(0);
  await expect(latest).toBeVisible();
  await expect(composer(page)).toBeFocused();
  await expect(composer(page)).toHaveValue("draft stays");

  // Past the last reply: back to the latest message, following again.
  await page.keyboard.press("Control+]");
  await expect(announcer).toHaveText("Showing the latest messages");
  await expect(latest).toBeHidden();
  await page.keyboard.press("Control+]");
  await expect(announcer).toHaveText("No later replies");

  // From the message list, focus moves to the reply, by key and from the palette.
  // Keys typed before the palette's input has focus go to the surface below it,
  // where a space presses the focused button (Close, in Settings).
  const runRow = async (label: string) => {
    await page.keyboard.press("Control+K");
    await expect(
      page.getByRole("combobox", { name: "Search commands, sessions, and settings…" }),
    ).toBeFocused();
    await page.keyboard.type(label);
    await page.keyboard.press("Enter");
  };
  await messages.focus();
  await page.keyboard.press("Control+[");
  await expect(messages.locator('[data-index="1"]')).toBeFocused();
  await runRow("Next reply");
  await expect(announcer).toHaveText("Showing the latest messages");
  await expect(latest).toBeHidden();
  await messages.focus();
  await runRow("Previous reply");
  await expect(messages.locator('[data-index="1"]')).toBeFocused();
  await expect(announcer).toHaveText("Reply 1 of 1");

  // Over another dialog, the palette row does not move the chat behind it.
  await composer(page).focus();
  await page.keyboard.press("Control+]");
  await expect(announcer).toHaveText("Showing the latest messages");
  await page.keyboard.press("Control+,");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await runRow("Previous reply");
  await expect(page.getByRole("dialog", { name: "Command palette" })).toBeHidden();
  await expect(latest).toBeHidden();
  await expect(announcer).toHaveText("Showing the latest messages");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Settings" })).toBeHidden();

  // Find from the palette opens the find bar once the palette has closed.
  await runRow("Find in chat…");
  await expect(page.getByRole("textbox", { name: "Find in chat" })).toBeFocused();
});

// Under reduced motion styles.css gives every transition 0.01ms; a transition
// on the list height or a row position would clamp the anchored scroll (P-111).
for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`keeps the row at the top in place when earlier messages load mid-transcript (${reducedMotion} motion)`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.goto(start);
    await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
    await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
    const messages = page.getByRole("region", { name: "Messages" });
    // The first row in view, by its text, and its offset from the top of the
    // view, read after two frames so the rows just rendered have been measured.
    const viewTop = () =>
      messages.evaluate(async (el) => {
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
        const top = el.getBoundingClientRect().top;
        const [first] = [...el.querySelectorAll<HTMLElement>("[data-index]")]
          .map((row) => ({ row, box: row.getBoundingClientRect() }))
          .filter(({ box }) => box.bottom > top + 1)
          .sort((a, b) => a.box.top - b.box.top);
        return first ? `${first.row.innerText.trim()} @ ${Math.round(first.box.top - top)}` : null;
      });
    const height = () => messages.evaluate((el) => el.scrollHeight);

    // The Load earlier action of the find bar loads a page wherever the view is.
    await page.keyboard.press("Control+f");
    const load = page.getByRole("button", { name: "Load earlier", exact: true });
    const first = await height();
    await load.click();
    await expect.poll(height).toBeGreaterThan(first);

    // Mock rows are shorter than the virtualizer's estimate: the page above is
    // placed by estimates until its rows render (#322).
    for (const offset of [366, 1066]) {
      await messages.evaluate((el, top) => el.scrollTo({ top }), offset);
      // Rows rendered by the scroll are measured, and the view keeps its row.
      let before = await viewTop();
      await expect.poll(async () => before === (before = await viewTop())).toBe(true);
      expect(before).toContain("Earlier");
      const was = await height();
      await load.click();
      await expect.poll(height).toBeGreaterThan(was);
      await expect.poll(viewTop).toBe(before);
      expect(await viewTop()).toBe(before);
    }
  });
}

test("glides to new lines of a streaming reply while following it", async ({ page }) => {
  await page.goto(start);
  await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
  await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
  const messages = page.getByRole("region", { name: "Messages" });
  // The distance left to the bottom at each scroll: a glide step leaves some,
  // a jump to the bottom leaves none.
  await messages.evaluate((el) => {
    const gaps: number[] = [];
    (window as unknown as { gaps: number[] }).gaps = gaps;
    el.addEventListener("scroll", () =>
      gaps.push(Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)),
    );
  });
  await composer(page).fill("Check the rename path again");
  await composer(page).press("Enter");
  const main = page.getByRole("main");
  await expect(main.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
  const gaps = await page.evaluate(() => (window as unknown as { gaps: number[] }).gaps);
  const steps = gaps.filter((gap) => gap > 1).length;
  // About 75 scrolls, nearly all glide steps (about 30 on a saturated CPU).
  // With the virtualizer pinning the bottom on resize (`scrollEndThreshold`),
  // 5 to 11 steps of about 25 scrolls.
  expect(steps, gaps.join(" ")).toBeGreaterThanOrEqual(10);
  expect(steps / gaps.length, gaps.join(" ")).toBeGreaterThan(0.6);
  await expect(page.getByRole("button", { name: "Scroll to latest" })).toBeHidden();
});

// A settling reply can shrink the list and grow it again before the scroll
// event of the clamp arrives; under reduced motion nothing hides it (P-111).
// These check the end state; the race itself rarely happens here, and the
// unit tests in lib/transcript-viewport.test.ts are its regression guard.
for (const loadEarlier of [false, true]) {
  test(`follows a streamed reply to the end with reduced motion${loadEarlier ? " after loading earlier messages" : ""}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(start);
    await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
    await expect(page.getByText("The rename branch invalidates only")).toBeVisible();
    const messages = page.getByRole("region", { name: "Messages" });
    // The offset and the bottom at each scroll, for the failure message.
    await messages.evaluate((el) => {
      const scrolls: string[] = [];
      (window as unknown as { scrolls: string[] }).scrolls = scrolls;
      el.addEventListener("scroll", () =>
        scrolls.push(`${el.scrollTop}/${el.scrollHeight - el.clientHeight}`),
      );
    });
    await composer(page).fill("Check the rename path again");
    await composer(page).press("Enter");
    const main = page.getByRole("main");
    await expect(main.getByText("Working", { exact: true })).toBeVisible();
    if (loadEarlier) {
      const height = await messages.evaluate((el) => el.scrollHeight);
      await page.keyboard.press("Control+f");
      await page.getByRole("button", { name: "Load earlier", exact: true }).click();
      await page.keyboard.press("Escape");
      await expect.poll(() => messages.evaluate((el) => el.scrollHeight)).toBeGreaterThan(height);
    }
    await expect(main.getByText("Ready", { exact: true })).toBeVisible({ timeout: 30_000 });
    const scrolls = () =>
      page.evaluate(() => (window as unknown as { scrolls: string[] }).scrolls.join(" "));
    await expect
      .poll(() => messages.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThanOrEqual(1);
    await expect(
      page.getByRole("button", { name: "Scroll to latest" }),
      await scrolls(),
    ).toBeHidden();
  });
}

test("resizes the docked panels by keyboard and pointer within the docking limits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  const root = page.locator("[data-layout-stage]");
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  const sidebarHandle = page.getByRole("separator", { name: "Resize sidebar" });
  const width = (panel: Locator) => panel.evaluate((el) => el.getBoundingClientRect().width);
  await expect(sidebarHandle).toHaveAttribute("aria-valuenow", "280");
  expect(await width(sidebar)).toBe(280);

  // Keyboard: a step, the widest width, and the default.
  await sidebarHandle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(sidebarHandle).toHaveAttribute("aria-valuenow", "296");
  expect(await width(sidebar)).toBe(296);
  await page.keyboard.press("End");
  await expect(sidebarHandle).toHaveAttribute("aria-valuenow", "440");
  await expect(sidebarHandle).toHaveAttribute("aria-valuemax", "440");

  // With both panels docked, the right panel can grow only while the transcript keeps 460 px.
  await page.keyboard.press("Control+Shift+G");
  const right = page.getByRole("complementary", { name: "Changes panel" });
  const rightHandle = page.getByRole("separator", { name: "Resize right panel" });
  await expect(rightHandle).toBeVisible();
  await expect(root).toHaveAttribute("data-layout-stage", "0");
  await rightHandle.focus();
  await page.keyboard.press("End");
  // 1400 - 440 - 460 - 1.
  await expect(rightHandle).toHaveAttribute("aria-valuenow", "499");
  await expect(root).toHaveAttribute("data-layout-stage", "0");
  await page.keyboard.press("Enter");
  await expect(rightHandle).toHaveAttribute("aria-valuenow", "360");

  const { violations } = await new AxeBuilder({ page })
    .include('[role="separator"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
  );
  expect(report, report.join("\n")).toEqual([]);

  // Pointer: dragging the right panel's edge to the left widens it.
  const box = (await rightHandle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 40, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(rightHandle).toHaveAttribute("aria-valuenow", "400");
  expect(await width(right)).toBe(400);

  // Narrowing the window past the wider sidebar's switch (440 + 620) overlays the panels.
  await page.setViewportSize({ width: 1060, height: 860 });
  await expect(root).toHaveAttribute("data-layout-stage", "2");
  await expect(page.getByRole("separator")).toHaveCount(0);
});

test("drags a panel edge in CSS px at a large interface size", async ({ page }) => {
  // UI 21 zooms by 1.5: the 1500 px window is a 1000 CSS px root.
  await page.setViewportSize({ width: 1500, height: 860 });
  await page.goto(`${start}&ui=21`);
  await expect(composer(page)).toBeVisible();
  const handle = page.getByRole("separator", { name: "Resize sidebar" });
  await expect(handle).toHaveAttribute("aria-valuenow", "280");
  // 1000 - 620 - 1 keeps the sidebar docked.
  await expect(handle).toHaveAttribute("aria-valuemax", "379");
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  // 60 window px are 40 CSS px.
  await expect(handle).toHaveAttribute("aria-valuenow", "320");
});

test("drops an unfinished drag when the window narrows to an overlay", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  const root = page.locator("[data-layout-stage]");
  const handle = page.getByRole("separator", { name: "Resize sidebar" });
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 100, box.y + box.height / 2, { steps: 4 });
  await page.setViewportSize({ width: 880, height: 860 });
  await expect(root).toHaveAttribute("data-layout-stage", "2");
  await page.mouse.up();
  await page.setViewportSize({ width: 1400, height: 860 });
  await expect(handle).toHaveAttribute("aria-valuenow", "280");
  await expect(handle).toHaveAttribute("aria-valuemax", "440");
  expect(
    await root.evaluate((el) => (el as HTMLElement).style.getPropertyValue("--sidebar-width")),
  ).toBe("280px");
  const sidebar = page.getByRole("complementary", { name: "Sidebar" });
  expect(await sidebar.evaluate((el) => el.getBoundingClientRect().width)).toBe(280);

  // The widest width follows the window.
  await page.setViewportSize({ width: 1000, height: 860 });
  await expect(handle).toHaveAttribute("aria-valuemax", "379");
});

test("lists and removes always allowed commands in Settings → Approvals", async ({ page }) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Approvals", exact: true }).click();
  const grants = settings.getByRole("group", { name: "Always allowed commands" });
  const project = grants.getByRole("region", { name: "atlas" });
  await expect(project.getByText("npm install", { exact: true })).toBeVisible();
  const { violations } = await new AxeBuilder({ page })
    .include("[data-approval-grants]")
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22a", "wcag22aa"])
    .analyze();
  const report = violations.map(
    (violation) =>
      `${violation.id} (${violation.impact}): ${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
  );
  expect(report, report.join("\n")).toEqual([]);

  // Removing a row by keyboard keeps focus on the next Remove button.
  const remove = grants.getByRole("button", { name: "Remove npm install" });
  await remove.focus();
  await page.keyboard.press("Enter");
  await expect(project.getByText("npm install", { exact: true })).toHaveCount(0);
  await expect(grants.getByRole("button", { name: "Remove pnpm add -D vitest" })).toBeFocused();

  await grants.getByRole("button", { name: "Remove all", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Remove all always allowed commands?" });
  await confirm.getByRole("button", { name: "Remove all", exact: true }).click();
  await expect(grants.getByText("No commands are always allowed.")).toBeVisible();
  // The emptied list keeps focus instead of dropping it to body.
  await expect(grants).toBeFocused();
});

test("writes the compaction threshold to pi and says how many models it applies to", async ({
  page,
}) => {
  await page.goto(start);
  await expect(composer(page)).toBeVisible();
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Sessions", exact: true }).click();
  const select = dialog.getByRole("combobox", { name: "Compact the context at" });
  await expect(select).toHaveText("Only when nearly full");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await select.click();
  await page.getByRole("option", { name: "80%", exact: true }).click();
  await expect(select).toHaveText("80%");
  await expect(dialog.getByRole("status")).toHaveText("Applied to 3 models.");
  if (process.env.BRANDY_AGENT_SMOKE_SHOT) {
    await dialog.screenshot({ path: process.env.BRANDY_AGENT_SMOKE_SHOT });
  }
  await select.click();
  await page.getByRole("option", { name: "Only when nearly full", exact: true }).click();
  await expect(select).toHaveText("Only when nearly full");
  await expect(dialog.getByRole("status")).toHaveCount(0);
});
