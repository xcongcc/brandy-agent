import type { LucideIcon } from "lucide-react";
import { Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import * as Dialog from "@/components/ui/dialog-compat";
import { DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { TextInput } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { SectionLabel } from "@/components/ui/section-label";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import { t, type MessageKey } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import { summaryTitle } from "../lib/session-title";
import type { SearchHit, Summary } from "../mygo";

export type PaletteAction = {
  id: string;
  group: MessageKey;
  icon?: LucideIcon;
  shortcut?: string;
  detail?: string;
  run: () => void;
} & (
  | { label: MessageKey; translate?: undefined }
  /** false: the label is user content (a session title) and is shown as is. */
  | { label: string; translate: false }
);

function shownLabel(action: PaletteAction): string {
  return action.translate === false ? action.label : t(action.label);
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  workspace,
  onOpenSession,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  actions: PaletteAction[];
  workspace?: string;
  onOpenSession?: (summary: Summary) => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  // Bumped only by ArrowUp/ArrowDown, so hovering a row never scrolls the list.
  const [keyboardMoves, setKeyboardMoves] = useState(0);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) =>
      [a.label, shownLabel(a), a.group, t(a.group)].some((text) => text.toLowerCase().includes(q)),
    );
  }, [actions, query]);

  const sessionActions = useMemo<PaletteAction[]>(
    () =>
      hits.map((hit) => ({
        id: `session-hit-${hit.id}`,
        label: summaryTitle(hit),
        translate: false,
        group: "Session text",
        icon: Search,
        detail: hit.snippet,
        run: () => onOpenSession?.(hit),
      })),
    [hits, onOpenSession],
  );

  // Rows render grouped in first-seen group order; `visible` follows that same
  // order so the keyboard index, the highlighted row, and Enter always agree.
  const sections = useMemo(() => {
    const all = [...filtered, ...sessionActions];
    let start = 0;
    return [...new Set(all.map((a) => a.group))].map((group) => {
      const items = all.filter((a) => a.group === group);
      const section = { group, items, start };
      start += items.length;
      return section;
    });
  }, [filtered, sessionActions]);

  const visible = useMemo(() => sections.flatMap((section) => section.items), [sections]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelected(0);
      setHits([]);
    }
  }, [open]);

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const term = query.trim();
    if (!open || !workspace || term.length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .searchSessions(workspace, term, 8)
        .then((next) => {
          if (alive) setHits(next);
        })
        .catch(() => {
          if (alive) setHits([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, query, workspace]);

  useEffect(() => {
    if (keyboardMoves > 0) selectedRow.current?.scrollIntoView({ block: "nearest" });
  }, [keyboardMoves]);

  useEffect(() => {
    if (selected >= visible.length) {
      setSelected(Math.max(0, visible.length - 1));
    }
  }, [selected, visible.length]);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="md" className="top-[18%] translate-y-0" initialFocus={input}>
          <Dialog.Title className="sr-only">{t("Command palette")}</Dialog.Title>
          <div className="flex flex-col">
            <div className="flex items-center gap-2 border-b border-border px-3">
              <Search size={14} className="shrink-0 text-faint" />
              <TextInput
                ref={input}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setSelected((v) => (visible.length ? (v + 1) % visible.length : 0));
                    setKeyboardMoves((n) => n + 1);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setSelected((v) =>
                      visible.length ? (v - 1 + visible.length) % visible.length : 0,
                    );
                    setKeyboardMoves((n) => n + 1);
                  } else if (e.key === "Enter" && !isImeEnter(e)) {
                    e.preventDefault();
                    const action = visible[selected];
                    if (action) {
                      onOpenChange(false);
                      action.run();
                    }
                  }
                }}
                placeholder={t("Search commands, sessions, and settings…")}
                aria-label={t("Search commands, sessions, and settings…")}
                className="h-11 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2"
              />
              <Kbd>esc</Kbd>
            </div>
            <div className="max-h-[320px] overflow-y-auto scroll-thin p-1.5">
              {visible.length === 0 && !searching ? (
                <div className="px-3 py-8 text-center text-label text-faint">
                  {t("Nothing found.")}
                </div>
              ) : (
                sections.map(({ group, items, start }) => (
                  <div key={group}>
                    <SectionLabel className="px-2 pb-1 pt-2">{t(group)}</SectionLabel>
                    {items.map((action, offset) => {
                      const { id, icon: Icon, shortcut, detail, run } = action;
                      const index = start + offset;
                      return (
                        <button
                          key={id}
                          ref={index === selected ? selectedRow : undefined}
                          type="button"
                          onMouseEnter={() => setSelected(index)}
                          onClick={() => {
                            onOpenChange(false);
                            run();
                          }}
                          className={cn(
                            "flex w-full cursor-default items-start gap-2.5 rounded-md px-2 py-2 text-left text-label",
                            index === selected
                              ? "bg-surface-2 text-fg"
                              : "text-subtle hover:bg-surface-2 hover:text-fg",
                          )}
                        >
                          {Icon ? <Icon size={13} className="mt-0.5 shrink-0 text-faint" /> : null}
                          <span className="min-w-0 flex-1">
                            <span className="block truncate">{shownLabel(action)}</span>
                            {detail ? (
                              <span className="mt-0.5 block truncate text-micro text-faint">
                                {detail}
                              </span>
                            ) : null}
                          </span>
                          {shortcut ? <Kbd className="mt-0.5">{shortcut}</Kbd> : null}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
              {searching ? (
                <div className="flex items-center gap-2 px-3 py-2 text-micro text-faint">
                  <Loader2 size={11} className="animate-spin" />
                  {t("Searching session text…")}
                </div>
              ) : null}
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
