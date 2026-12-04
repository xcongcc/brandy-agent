import type { AddRequest, Listing, Server } from "../mygo";

const personal = new Map<string, Server>([
  [
    "filesystem",
    {
      name: "filesystem",
      source: "user",
      kind: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
      description: "Project files",
      enabled: true,
    },
  ],
]);

const project: Server[] = [
  {
    name: "filesystem",
    source: "project",
    kind: "stdio",
    command: "node",
    args: ["./tools/fs-server.js"],
    description: "Project file tools",
    enabled: true,
    untrusted: true,
  },
  {
    name: "docs",
    source: "project",
    kind: "http",
    url: "https://example.com/mcp",
    description: "Documentation search",
    enabled: false,
    untrusted: true,
  },
];

export function mockMcpList(workspace: string): Listing {
  const servers = [...personal.values(), ...(workspace.trim() ? project : [])];
  // Stable sort preserves personal-before-project order for a shared name.
  servers.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { projectTrusted: false, servers: structuredClone(servers) };
}

function requirePersonal(local: boolean) {
  if (local) throw new Error("trust this project before editing its .pi/mcp.json");
}

export function mockMcpSetEnabled(name: string, enabled: boolean, local: boolean): void {
  requirePersonal(local);
  const server = personal.get(name);
  if (!server) throw new Error(`MCP server ${JSON.stringify(name)} not found`);
  server.enabled = enabled;
}

export function mockMcpRemove(name: string, local: boolean): void {
  requirePersonal(local);
  if (!personal.delete(name)) throw new Error(`MCP server ${JSON.stringify(name)} not found`);
}

export function mockMcpAdd(req: AddRequest): void {
  const name = req.name.trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
    throw new Error("server name may contain letters, digits, _ and - only");
  }
  const url = req.url?.trim();
  const command = req.command?.trim();
  if (!url && !command) throw new Error("a command or URL is required");
  requirePersonal(req.local);
  if (personal.has(name)) throw new Error(`MCP server ${JSON.stringify(name)} already exists`);
  const description = req.description?.trim();
  const transport = url
    ? ({ kind: "http", url } as const)
    : ({ kind: "stdio", command, ...(req.args?.length ? { args: [...req.args] } : {}) } as const);
  personal.set(name, {
    name,
    source: "user",
    enabled: true,
    ...(description ? { description } : {}),
    ...transport,
  });
}
