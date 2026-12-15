import { beforeEach, describe, expect, it, vi } from "vitest";

const workspace = "/Users/you/Projects/atlas";
let api: typeof import("./api").api;

beforeEach(async () => {
  vi.resetModules();
  ({ api } = await import("./api"));
});

const signal = () => new AbortController().signal;
const search = (query = "cache") => api.searchSessions(workspace, query, 10, signal());

describe("browser preview session history", () => {
  it("keeps a renamed history record across reads and a fresh start", async () => {
    const [original] = await api.listSessions(workspace, 1);
    if (!original) throw new Error("Missing mock history fixture");
    expect(original.title).toBe("Fix cache invalidation on rename");
    expect(await api.listSessions("/other-project", 1)).toEqual([]);
    const first = await api.startSession({ path: original.path });
    await api.setName(first.id, "Review history");
    await api.closeSession(first.id);

    const [renamed] = await api.listSessions(workspace, 1);
    expect(renamed).toMatchObject({
      id: original.id,
      path: original.path,
      title: "Review history",
    });
    expect(await api.summarySession(original.path)).toEqual(renamed);
    const newest = await api.readSession(original.path, signal());
    expect(newest).toMatchObject({ id: original.id, path: original.path, name: "Review history" });
    if (!newest.earlier) throw new Error("Missing earlier fixture page");
    const older = await api.readSessionEarlier(original.path, newest.earlier, signal());
    expect(older.entries[0]?.id).toBe("p3-u0");
    expect(await api.readSessionAt(original.path, "a3", signal())).toMatchObject({
      name: "Review history",
    });
    expect((await search("review")).find((hit) => hit.path === original.path)).toMatchObject({
      title: "Review history",
      titleOnly: true,
    });
    expect((await search()).some((hit) => hit.path === original.path)).toBe(false);

    const reopened = await api.startSession({ path: original.path });
    expect(reopened).toMatchObject({ file: original.path, name: "Review history" });
    expect(reopened.id).not.toBe(first.id);
  });

  it("reads the requested fixture leaf instead of the newest page", async () => {
    const [original] = await api.listSessions(workspace, 1);
    if (!original) throw new Error("Missing mock history fixture");
    const newest = await api.readSession(original.path, signal());
    expect(await api.readSessionAt(original.path, "", signal())).toEqual(newest);
    expect(await api.readSessionAt(original.path, "a3", signal())).toEqual(newest);
    expect(await api.readSessionAt(original.path, "a1", signal())).toEqual({
      ...newest,
      leafId: "a1",
      entries: newest.entries.slice(0, 2),
    });
    if (!newest.earlier) throw new Error("Missing earlier fixture page");
    const older = await api.readSessionEarlier(original.path, newest.earlier, signal());
    expect(await api.readSessionAt(original.path, "p3-a0", signal())).toEqual({
      ...newest,
      ...older,
      leafId: "p3-a0",
      entries: older.entries.slice(0, 2),
    });
    if (!older.earlier) throw new Error("Missing earlier fixture cursor");
    const middle = await api.readSessionEarlier(original.path, older.earlier, signal());
    if (!middle.earlier) throw new Error("Missing root fixture cursor");
    const root = await api.readSessionEarlier(original.path, middle.earlier, signal());
    const rootLeaf = await api.readSessionAt(original.path, "p1-u0", signal());
    expect(rootLeaf.leafId).toBe("p1-u0");
    expect(rootLeaf.entries).toEqual(root.entries.slice(0, 1));
    expect(rootLeaf.earlier).toBeUndefined();
    expect(await api.readSession(original.path, signal())).toEqual(newest);
  });

  it("rejects leaves absent from the requested fixture", async () => {
    const [original] = await api.listSessions(workspace, 1);
    if (!original) throw new Error("Missing mock history fixture");
    await expect(api.readSessionAt(original.path, "missing", signal())).rejects.toThrow(
      "session leaf is not in the session file",
    );
    const other = (await search()).find((hit) => hit.path !== original.path);
    if (!other) throw new Error("Missing untitled search fixture");
    await expect(api.readSessionAt(other.path, "a3", signal())).rejects.toThrow(
      "session leaf is not in the session file",
    );
    expect(await api.readSessionAt(other.path, "", signal())).toEqual(
      await api.readSession(other.path, signal()),
    );
  });

  it("refreshes the selected fixture leaf through the chat store", async () => {
    const { useChat } = await import("../store/chat");
    const [source] = await api.listSessions(workspace, 1);
    if (!source) throw new Error("Missing mock history fixture");
    await useChat.getState().openSummary(source);
    const key = useChat.getState().activeKey!;
    const other = await api.startSession({ cwd: workspace });
    const newest = await api.readSession(source.path, signal());
    type Node = { entry: (typeof newest.entries)[number]; children: Node[] };
    const initialTree = (await api.getTree(key)) as { tree: Node[]; leafId: string };
    expect(initialTree.leafId).toBe("a3");
    const flatten = (nodes: Node[]): typeof newest.entries =>
      nodes.flatMap(({ entry, children }) => [entry, ...flatten(children)]);
    const allEntries = [...newest.entries];
    let cursor = newest.earlier;
    while (cursor) {
      const page = await api.readSessionEarlier(source.path, cursor, signal());
      allEntries.unshift(...page.entries);
      cursor = page.earlier;
    }
    expect(flatten(initialTree.tree)).toEqual(allEntries);
    for (const leaf of ["a1", "p3-a0", "a3"]) {
      await useChat.getState().navigateTree(key, leaf, false);
      const expected = await api.readSessionAt(source.path, leaf, signal());
      expect(useChat.getState().sessions[key]).toMatchObject({ entries: expected.entries });
      expect(useChat.getState().sessions[key]?.earlier).toEqual(expected.earlier);
      expect(await api.getEntries(key)).toMatchObject({ leafId: leaf });
      expect(await api.getTree(key)).toEqual({ ...initialTree, leafId: leaf });
      expect(await api.getEntries(other.id)).toMatchObject({ leafId: "a3" });
      expect(await api.getTree(other.id)).toMatchObject({ leafId: "a3" });
    }
    await useChat.getState().navigateTree(key, "a1", false);
    const before = useChat.getState().sessions[key];
    await expect(useChat.getState().navigateTree(key, "missing", false)).rejects.toThrow(
      "session leaf is not in the session file",
    );
    expect(await api.getEntries(key)).toMatchObject({ leafId: "a1" });
    expect(await api.getTree(key)).toEqual({ ...initialTree, leafId: "a1" });
    // The failed move keeps the shown history; only the navigation's own state changed.
    const after = useChat.getState().sessions[key]!;
    expect(after.entries).toBe(before?.entries);
    expect(after.earlier).toBe(before?.earlier);
    expect(after.navigating).toBeUndefined();
    const copy = await api.cloneSession(key);
    expect(copy.id).toBe(key);
    expect(await api.getEntries(key)).toMatchObject({ leafId: "a3" });
    await api.navigateTree(other.id, "a1", false);
    await api.closeSession(other.id);
    await expect(api.getEntries(other.id)).rejects.toThrow("Mock session is not open");
  });

  it("returns an empty tree and leaf for the empty fixture", async () => {
    const other = (await search()).find((hit) => !hit.title);
    if (!other) throw new Error("Missing untitled search fixture");
    const live = await api.startSession({ path: other.path });
    expect(await api.getTree(live.id)).toEqual({ tree: [], leafId: null });
    expect(await api.getEntries(live.id)).toMatchObject({ leafId: null });
    await expect(api.navigateTree(live.id, "a3", false)).rejects.toThrow(
      "session leaf is not in the session file",
    );
    expect(await api.getEntries(live.id)).toMatchObject({ leafId: null });
  });

  it.each(["clone", "fork"])("renames the %s instead of its source history", async (kind) => {
    const [source] = await api.listSessions(workspace, 1);
    if (!source) throw new Error("Missing mock history fixture");
    const live = await api.startSession({ path: source.path });
    const copy =
      kind === "clone" ? await api.cloneSession(live.id) : await api.forkSession(live.id, "a3");
    expect(copy.id).toBe(live.id);
    expect(copy.file).not.toBe(source.path);
    await api.setName(live.id, "Name only the copy");
    expect(await api.readSession(copy.file, signal())).toMatchObject({
      name: "Name only the copy",
    });
    expect(await api.summarySession(source.path)).toEqual(source);
    await api.closeSession(live.id);
    expect(await api.listSessions(workspace, 10)).toEqual([source]);
    await expect(api.readSession(copy.file, signal())).rejects.toThrow("Mock session not found");
  });

  it("removes just the deleted history record and will not recreate it", async () => {
    const [original] = await api.listSessions(workspace, 1);
    if (!original) throw new Error("Missing mock history fixture");
    const other = (await search()).find((hit) => hit.path !== original.path);
    if (!other) throw new Error("Missing untitled search fixture");
    expect(other.title).toBe("");
    const { earlier } = await api.readSession(original.path, signal());
    if (!earlier) throw new Error("Missing earlier fixture page");
    await api.deleteSession(original.path);

    expect(await api.listSessions(workspace, 1)).toEqual([]);
    expect(await search()).toEqual([other]);
    await expect(api.summarySession(original.path)).rejects.toThrow("Mock session not found");
    await expect(api.readSession(original.path, signal())).rejects.toThrow(
      "Mock session not found",
    );
    await expect(api.readSessionAt(original.path, "a3", signal())).rejects.toThrow(
      "Mock session not found",
    );
    await expect(api.readSessionEarlier(original.path, earlier, signal())).rejects.toThrow(
      "Mock session not found",
    );
    await expect(api.startSession({ path: original.path })).rejects.toThrow(
      "Mock session not found",
    );
    expect(await api.readSession(other.path, signal())).toMatchObject({
      id: other.id,
      path: other.path,
      name: "",
      firstMessage: "",
    });
    expect(await api.startSession({ path: other.path })).toMatchObject({
      file: other.path,
      name: "",
    });
  });
});
