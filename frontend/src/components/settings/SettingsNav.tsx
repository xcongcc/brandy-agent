import { Search, X } from "lucide-react";

import { cn } from "../../lib/cn";
import { t } from "../../lib/i18n";
import { Button } from "../ui/button";
import { TextInput } from "../ui/field";
import { SectionLabel } from "../ui/section-label";
import type { SettingsSection } from "./sections";

/** The settings search field and the section list, grouped into General and Pi configuration. */
export function SettingsNav({
  query,
  onQuery,
  sections,
  current,
  onSelect,
}: {
  query: string;
  onQuery: (query: string) => void;
  /** The sections that match the search. */
  sections: SettingsSection[];
  current: string;
  onSelect: (id: string) => void;
}) {
  return (
    <nav className="flex w-52 shrink-0 flex-col border-r border-border">
      <div className="p-3">
        <div className="relative">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint"
          />
          <TextInput
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={t("Search settings…")}
            aria-label={t("Search settings…")}
            className="pl-7 pr-7 text-label"
          />
          {query ? (
            <Button
              variant="quiet"
              size="icon-xs"
              onClick={() => onQuery("")}
              aria-label={t("Clear search")}
              className="absolute inset-y-0 right-1.5 my-auto text-faint"
            >
              <X className="size-3" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-2 pb-3">
        {(["general", "pi"] as const).map((group) => {
          const entries = sections.filter((entry) => entry.group === group);
          if (entries.length === 0) return null;
          return (
            <div key={group} className="mb-3">
              <SectionLabel className="px-2 pb-1">
                {t(group === "general" ? "General" : "Pi configuration")}
              </SectionLabel>
              <ul className="space-y-0.5">
                {entries.map((entry) => (
                  <li key={entry.id}>
                    <Button
                      variant="ghost"
                      onClick={() => onSelect(entry.id)}
                      aria-current={entry.id === current ? "true" : undefined}
                      className={cn(
                        "h-auto w-full justify-start px-2 py-1.5 text-left font-normal",
                        entry.id === current && "bg-surface-2 font-medium text-fg",
                      )}
                    >
                      <span className="min-w-0 truncate">{t(entry.label)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        {sections.length === 0 ? (
          <p className="px-2 py-3 text-label leading-4 text-faint">{t("No settings match")}</p>
        ) : null}
      </div>
    </nav>
  );
}
