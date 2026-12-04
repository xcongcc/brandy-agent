import { beforeEach, expect, it, vi } from "vitest";

const workspace = "/Users/you/Projects/atlas";
let api: typeof import("./api").api;

beforeEach(async () => {
  vi.resetModules();
  ({ api } = await import("./api"));
});

it("inspects MCP fixtures for the requested workspace without changing the personal fingerprint", async () => {
  const personal = await api.mcpList("");
  const withoutWorkspace = await api.piConfigInspect("");
  expect(withoutWorkspace.mcp).toEqual(personal.servers);
  expect(withoutWorkspace.userMcp).toEqual(personal.servers);

  for (const path of [workspace, "/another-workspace"]) {
    const listing = await api.mcpList(path);
    const snapshot = await api.piConfigInspect(path);
    expect(listing.projectTrusted).toBe(false);
    expect(snapshot.trusted).toBe(listing.projectTrusted);
    expect(snapshot.mcp).toEqual(listing.servers);
    expect(snapshot.userMcp).toEqual(personal.servers);
    expect(snapshot.fingerprint).toBe(withoutWorkspace.fingerprint);
  }
});

it("edits personal entries without changing an untrusted project entry of the same name", async () => {
  const listing = await api.mcpList(workspace);
  const projectEntries = listing.servers.filter((server) => server.source === "project");
  expect(projectEntries).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "docs", untrusted: true })]),
  );
  const initial = await api.piConfigInspect(workspace);
  const inspect = async () => {
    const snapshot = await api.piConfigInspect(workspace);
    expect(snapshot.mcp).toEqual((await api.mcpList(workspace)).servers);
    expect(snapshot.mcp.filter((server) => server.source === "project")).toEqual(projectEntries);
    expect(snapshot.userMcp).toEqual((await api.mcpList("")).servers);
    expect(snapshot.fingerprint).toBe((await api.piConfigInspect("")).fingerprint);
    return {
      personal: snapshot.userMcp.find((server) => server.name === "docs"),
      fingerprint: snapshot.fingerprint,
    };
  };

  await api.mcpAdd(workspace, {
    name: " docs ",
    url: " https://example.com/personal ",
    command: "unused",
    args: ["unused"],
    local: false,
  });
  const added = await inspect();
  expect(added.personal).toEqual({
    name: "docs",
    source: "user",
    kind: "http",
    url: "https://example.com/personal",
    enabled: true,
  });
  expect((await api.mcpList("/another-workspace")).servers).toContainEqual(added.personal);
  expect(added.fingerprint).not.toBe(initial.fingerprint);
  await api.mcpSetEnabled(workspace, "docs", false, false);
  const disabled = await inspect();
  expect(disabled.personal).toMatchObject({ enabled: false });
  expect(disabled.fingerprint).not.toBe(added.fingerprint);
  await api.mcpSetEnabled(workspace, "docs", true, false);
  expect(await inspect()).toEqual(added);
  await api.mcpRemove(workspace, "docs", false);
  expect((await inspect()).personal).toBeUndefined();
  expect(await api.mcpList(workspace)).toEqual(listing);
  expect(await api.piConfigInspect(workspace)).toEqual(initial);
});

it.each([
  [{ url: "https://example.com/mcp?token=first" }, "https://example.com/mcp?token=second"],
  [{ command: "node", args: ["first"] }, "second"],
])(
  "includes transport edits in the fingerprint without storing the raw value",
  async (config, value) => {
    const request = { name: "transport-test", local: false };
    await api.mcpAdd(workspace, { ...request, ...config });
    const before = (await api.piConfigInspect(workspace)).fingerprint;
    await api.mcpRemove(workspace, request.name, false);
    await api.mcpAdd(workspace, {
      ...request,
      ...("url" in config ? { url: value } : { command: config.command, args: [value] }),
    });
    const after = (await api.piConfigInspect(workspace)).fingerprint;
    expect(after).not.toBe(before);
    expect(after).not.toContain(value);
  },
);

it.each<[string, () => Promise<void>, string]>([
  [
    "duplicate personal name",
    () => api.mcpAdd(workspace, { name: "filesystem", command: "node", local: false }),
    "already exists",
  ],
  [
    "project addition",
    () => api.mcpAdd(workspace, { name: "new", command: "node", local: true }),
    "trust this project",
  ],
  [
    "project toggle",
    () => api.mcpSetEnabled(workspace, "filesystem", false, true),
    "trust this project",
  ],
  ["project removal", () => api.mcpRemove(workspace, "filesystem", true), "trust this project"],
  [
    "invalid name",
    () => api.mcpAdd(workspace, { name: "bad name", command: "node", local: false }),
    "server name may contain",
  ],
  [
    "missing transport",
    () => api.mcpAdd(workspace, { name: "empty", local: false }),
    "a command or URL is required",
  ],
  [
    "toggle with only a project match",
    () => api.mcpSetEnabled(workspace, "docs", true, false),
    "not found",
  ],
  ["removal with only a project match", () => api.mcpRemove(workspace, "docs", false), "not found"],
])("rejects %s without changing the list", async (_name, edit, error) => {
  const before = await api.mcpList(workspace);
  const beforeSummary = await api.piConfigInspect(workspace);
  await expect(edit()).rejects.toThrow(error);
  expect(await api.mcpList(workspace)).toEqual(before);
  expect(await api.piConfigInspect(workspace)).toEqual(beforeSummary);
});
