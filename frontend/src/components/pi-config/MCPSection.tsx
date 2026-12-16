import { Button } from "@/components/ui/button";
import { FormSection } from "@/components/ui/form-section";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import type { Server } from "../../mygo";
import { InactiveBadge, SourceBadge } from "./ResourceList";

/** A read-only summary of pi's MCP servers; the MCP dialog edits them. */
export function MCPSection({
  servers,
  trusted,
  divided,
  onOpenMCP,
}: {
  servers: Server[];
  trusted: boolean;
  divided: boolean;
  onOpenMCP?: () => void;
}) {
  return (
    <FormSection
      divided={divided}
      title={t("MCP servers")}
      description={t("Servers from pi's mcp.json. pi connects enabled servers at session start.")}
      actions={
        onOpenMCP ? (
          <Button size="xs" variant="outline" onClick={onOpenMCP}>
            {t("Open MCP servers")}
          </Button>
        ) : null
      }
    >
      <p className="mb-2 text-micro leading-4 text-faint">
        {t("Servers use pi's mcp.json format.")}{" "}
        <a
          href="https://pi.dev/docs/latest/mcp"
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            void api.openExternal("https://pi.dev/docs/latest/mcp");
          }}
          className="text-subtle underline underline-offset-2 hover:text-fg"
        >
          {t("MCP documentation")}
        </a>
      </p>
      {servers.length ? (
        <ul className="space-y-1">
          {servers.map((server) => (
            <li
              key={`${server.source}:${server.name}`}
              className="flex items-center gap-2 rounded-md bg-surface-2/40 px-2.5 py-1.5"
            >
              <span className="text-label">{server.name}</span>
              <SourceBadge source={server.source} />
              <span className="text-micro uppercase tracking-label text-faint">{server.kind}</span>
              {!server.enabled ? (
                <span className="text-micro text-faint">{t("disabled")}</span>
              ) : null}
              {server.source === "project" && !trusted ? <InactiveBadge /> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-label text-faint">{t("No MCP servers configured.")}</p>
      )}
    </FormSection>
  );
}
