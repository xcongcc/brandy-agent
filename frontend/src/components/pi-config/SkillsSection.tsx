import { TextInput } from "@/components/ui/field";
import { FormSection } from "@/components/ui/form-section";
import { ExternalLink, Search } from "lucide-react";
import { useMemo, useRef } from "react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import type { Resource } from "../../mygo";
import { ConfiguredPaths } from "./ConfiguredPaths";
import type { PiConfigActions } from "./use-pi-config";

export function SkillsSection({
  skills,
  query,
  onQuery,
  path,
  onPath,
  divided,
  actions,
}: {
  skills: Resource[];
  query: string;
  onQuery: (query: string) => void;
  path: string;
  onPath: (path: string) => void;
  divided: boolean;
  actions: PiConfigActions;
}) {
  const section = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return skills;
    return skills.filter((item) =>
      `${item.name} ${item.path} ${item.description ?? ""}`.toLowerCase().includes(term),
    );
  }, [skills, query]);
  return (
    <FormSection
      divided={divided}
      title={t("Skills")}
      focusRef={section}
      description={t(
        "Skills pi discovers in its folders and the paths configured in settings.json.",
      )}
    >
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search
            size={12}
            className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-faint"
          />
          <TextInput
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            placeholder={t("Search skills…")}
            aria-label={t("Search skills…")}
            className="pl-7 text-label"
          />
        </div>
        <a
          href="https://www.skills.sh/"
          target="_blank"
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            void api.openExternal("https://www.skills.sh/");
          }}
          className="flex h-8 shrink-0 items-center gap-1 rounded-md border border-control px-2.5 text-label text-subtle hover:bg-surface-2 hover:text-fg"
        >
          <ExternalLink size={11} />
          skills.sh
        </a>
      </div>
      <ConfiguredPaths
        kind="skills"
        items={visible}
        value={path}
        onChange={onPath}
        label={t("Skill path")}
        placeholder={t("Path to a skill file or folder")}
        button={t("Add skill path")}
        empty={query.trim() ? t("No skills match.") : t("No skills found.")}
        section={section}
        actions={actions}
      />
    </FormSection>
  );
}
