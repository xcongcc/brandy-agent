import { beforeEach, expect, it, vi } from "vitest";

const workspace = "/Users/you/Projects/atlas";
let api: typeof import("./api").api;

beforeEach(async () => {
  vi.resetModules();
  ({ api } = await import("./api"));
});

it("edits personal entries without changing an untrusted project entry of the same name", async () => {
  const listing = await api.mcpList(workspace);
  const projectEntries = listing.servers.filter((server) => server.source === "project");
  expect(projectEntries).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "docs", untrusted: true })]),
  );
  const personal = async () => {
    const { servers } = await api.mcpList(workspace);
    expect(servers.filter((server) => server.source === "project")).toEqual(projectEntries);
    return servers.find((server) => server.name === "docs" && server.source === "user");
  };

  await api.mcpAdd(workspace, {
    name: " docs ",
    url: " https://example.com/personal ",
    command: "unused",
    args: ["unused"],
    local: false,
  });
  expect(await personal()).toEqual({
    name: "docs",
    source: "user",
    kind: "http",
    url: "https://example.com/personal",
    enabled: true,
  });
  expect((await api.mcpList("/another-workspace")).servers).toContainEqual(await personal());
  await api.mcpSetEnabled(workspace, "docs", false, false);
  expect(await personal()).toMatchObject({ enabled: false });
  await api.mcpSetEnabled(workspace, "docs", true, false);
  expect(await personal()).toMatchObject({ enabled: true });
  await api.mcpRemove(workspace, "docs", false);
  expect(await personal()).toBeUndefined();
  expect(await api.mcpList(workspace)).toEqual(listing);
});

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
  await expect(edit()).rejects.toThrow(error);
  expect(await api.mcpList(workspace)).toEqual(before);
});
