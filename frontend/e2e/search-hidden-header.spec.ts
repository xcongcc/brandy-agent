import { expect, test } from "@playwright/test";

test("find reveals the code comment instead of the hidden language label", async ({ page }) => {
  await page.goto("/?platform=linux&lang=en");
  await expect(
    page.getByRole("textbox", { name: "Ask pi to inspect, change, or explain…" }),
  ).toBeVisible();
  const fixture = [
    "```javascript",
    ...Array.from({ length: 65 }, (_, i) => `// fixture line ${i}`),
    "// javascript visible target",
    "```",
  ].join("\n");
  const probe = await page.evaluateHandle(
    async ({ moduleUrl, fixture }) => {
      type Api = typeof import("../src/lib/api").api;
      type AgentMessage = import("../src/lib/pi-types").AgentMessage;
      const { api } = (await import(moduleUrl)) as { api: Pick<Api, "readSession"> };
      const { readSession } = api;
      api.readSession = async (path, signal) => {
        const transcript = await readSession.call(api, path, signal);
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
    await page.getByRole("treeitem", { name: "Fix cache invalidation on rename" }).click();
    const block = page
      .locator('[data-streamdown="code-block"]')
      .filter({ hasText: "javascript visible target" });
    const body = block.locator('[data-streamdown="code-block-body"]');
    // Wait for highlighted code, not the raw fallback that lazy highlighting replaces.
    await expect(
      body
        .locator('code > span > span:not([style*="--sdm-c: inherit"])')
        .filter({ hasText: "javascript visible target" }),
    ).toBeVisible();
    await block.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    await expect(block.locator('[data-streamdown="code-block-header"]')).toHaveCSS("opacity", "0");
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBe(0);
    await page.keyboard.press("Control+f");
    await page.getByRole("textbox", { name: "Find in chat" }).fill("javascript");
    await expect(page.locator('[data-slot="find-count"]')).toHaveText("1 of 1");
    await expect
      .poll(() =>
        body.evaluate((el) => {
          const registry = CSS.highlights;
          const current = [...(registry.get("transcript-find-current") ?? [])][0];
          const matches = [...(registry.get("transcript-find") ?? [])];
          const bounds = el.getBoundingClientRect();
          const target = current instanceof Range ? current.getBoundingClientRect() : undefined;
          return {
            currentInBody: !!current && el.contains(current.startContainer),
            matchCount: matches.length,
            scrolled: el.scrollTop > 0,
            targetVisible: !!target && target.top >= bounds.top && target.bottom <= bounds.bottom,
          };
        }),
      )
      .toEqual({ currentInBody: true, matchCount: 1, scrolled: true, targetVisible: true });

    const input = page.getByRole("textbox", { name: "Find in chat" });
    for (const action of ["absent", "empty", "close"] as const) {
      await input.fill("javascript");
      await expect
        .poll(() =>
          page.evaluate(() => [
            CSS.highlights.get("transcript-find")?.size,
            CSS.highlights.get("transcript-find-current")?.size,
          ]),
        )
        .toEqual([1, 1]);
      const registered = await page.evaluateHandle(() => [
        CSS.highlights.get("transcript-find")!,
        CSS.highlights.get("transcript-find-current")!,
      ]);
      try {
        if (action === "close") await page.getByRole("button", { name: "Close find" }).click();
        else await input.fill(action === "absent" ? "no such fixture target" : "");
        if (action === "close") await expect(input).toBeHidden();
        else
          await expect(page.locator('[data-slot="find-count"]')).toHaveText(
            action === "absent" ? "No results" : "",
          );
        await expect
          .poll(
            () =>
              registered.evaluate((sets) => ({
                sizes: sets.map((set) => set.size),
                registered: [
                  CSS.highlights.has("transcript-find"),
                  CSS.highlights.has("transcript-find-current"),
                ],
              })),
            action,
          )
          .toEqual({ sizes: [0, 0], registered: [false, false] });
      } finally {
        await registered.dispose();
      }
    }
  } finally {
    await probe.evaluate((restore) => restore());
    await probe.dispose();
  }
});
