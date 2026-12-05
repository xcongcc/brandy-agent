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
