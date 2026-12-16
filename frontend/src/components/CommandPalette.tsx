import type { LucideIcon } from "lucide-react";
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Loader2, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { blockImeKeys } from "@/components/ui/combobox";
import * as Dialog from "@/components/ui/dialog-compat";
import { DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { TextInput } from "@/components/ui/field";
import { Kbd } from "@/components/ui/kbd";
import { api } from "../lib/api";
import { t, type MessageKey } from "../lib/i18n";
import { summaryTitle } from "../lib/session-title";
import type { SearchHit, Summary } from "../mygo";

export type PaletteAction = {
  id: string;
  group: MessageKey;
  icon?: LucideIcon;
  shortcut?: string;
  detail?: string;
  notice?: MessageKey;
  /**
   * Runs once the palette has closed and returned focus, so the action sees
   * the window as a shortcut would: the dialog under the palette, if any,
   * and the focus from before the palette opened.
   */
  afterClose?: boolean;
  run: () => void;
} & (
  | { label: MessageKey; translate?: undefined }
  /** false: the label is user content (a session title) and is shown as is. */
  | { label: string; translate: false }
);

function shownLabel(action: PaletteAction): string {
  return action.translate === false ? action.label : t(action.label);
}

type Section = { group: MessageKey; items: PaletteAction[] };

/** How long typing must pause before the result count is announced, as in find. */
const COUNT_PAUSE_MS = 600;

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
  const [result, setResult] = useState<{
    workspace: string;
    term: string;
    hits: SearchHit[];
  } | null>(null);
  const term = query.trim();
  const hits =
    open && result && result.workspace === workspace && result.term === term ? result.hits : null;
  const [searching, setSearching] = useState(false);
  const [announcement, setAnnouncement] = useState("");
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
      (hits ?? []).map((hit) => ({
        id: `session-hit-${hit.id}`,
        label: summaryTitle(hit),
        translate: false,
        group: "Session text",
        icon: Search,
        detail: hit.titleOnly ? undefined : hit.snippet,
        notice: hit.titleOnly ? "Title only: session exceeds the text search limit" : undefined,
        run: () => onOpenSession?.(hit),
      })),
    [hits, onOpenSession],
  );

  // Rows render grouped in first-seen group order. The same sections are the
  // autocomplete's items, so the arrow keys follow the rendered order.
  const sections = useMemo<Section[]>(() => {
    const all = [...filtered, ...sessionActions];
    return [...new Set(all.map((a) => a.group))].map((group) => ({
      group,
      items: all.filter((a) => a.group === group),
    }));
  }, [filtered, sessionActions]);
  const count = sections.reduce((total, section) => total + section.items.length, 0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setResult(null);
    }
  }, [open]);

  useEffect(() => {
    setResult(null);
    if (!open || !workspace || term.length < 2) {
      setSearching(false);
      return;
    }
    // A newer query, a closed palette, or another workspace aborts the
    // search, which stops the Go scan. alive also drops a result that
    // arrives after the abort.
    let alive = true;
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(() => {
      api
        .searchSessions(workspace, term, 8, controller.signal)
        .then((next) => {
          if (alive) setResult({ workspace, term, hits: next });
        })
        .catch(() => {
          if (alive) setResult(null);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 180);
    return () => {
      alive = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, term, workspace]);

  // The result count is announced once typing pauses; "Nothing found." is
  // announced by the empty state itself.
  useEffect(() => {
    setAnnouncement("");
    if (!open || !query.trim() || count === 0) return;
    const timer = setTimeout(
      () => setAnnouncement(t("{count} results", { count })),
      COUNT_PAUSE_MS,
    );
    return () => clearTimeout(timer);
  }, [open, query, count]);

  const afterClose = useRef<PaletteAction | null>(null);
  const run = (action: PaletteAction) => {
    afterClose.current = action.afterClose ? action : null;
    onOpenChange(false);
    if (!action.afterClose) action.run();
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(isOpen) => {
        const action = afterClose.current;
        afterClose.current = null;
        // The popup unmounts and Base UI returns focus after this callback,
        // in the same task; the next task sees both done.
        if (!isOpen && action) setTimeout(action.run, 0);
      }}
    >
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="md" className="top-[18%] translate-y-0" initialFocus={input}>
          <Dialog.Title className="sr-only">{t("Command palette")}</Dialog.Title>
          <Autocomplete.Root
            open
            inline
            items={sections}
            filteredItems={sections}
            itemToStringValue={shownLabel}
            autoHighlight="always"
            keepHighlight
            value={query}
            onValueChange={(next, details) => {
              // Only typing changes the query: a pick closes the palette, and
              // Esc closes it in one press instead of clearing the field first.
              if (details.reason === "input-change") setQuery(next);
            }}
          >
            <div className="flex flex-col">
              <div className="flex items-center gap-2 border-b border-border px-3">
                <Search size={14} className="shrink-0 text-faint" />
                <Autocomplete.Input
                  ref={input}
                  render={<TextInput />}
                  onKeyDown={blockImeKeys}
                  placeholder={t("Search commands, sessions, and settings…")}
                  aria-label={t("Search commands, sessions, and settings…")}
                  className="h-11 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2"
                />
                <Kbd>esc</Kbd>
              </div>
              <div className="max-h-[320px] overflow-y-auto scroll-thin p-1.5">
                <Autocomplete.Empty>
                  {searching ? null : (
                    <div className="px-3 py-8 text-center text-label text-faint">
                      {t("Nothing found.")}
                    </div>
                  )}
                </Autocomplete.Empty>
                <Autocomplete.List>
                  {(section: Section) => (
                    <Autocomplete.Group key={section.group} items={section.items}>
                      <Autocomplete.GroupLabel className="px-2 pb-1 pt-2 text-micro font-medium uppercase tracking-label text-faint">
                        {t(section.group)}
                      </Autocomplete.GroupLabel>
                      <Autocomplete.Collection>
                        {(action: PaletteAction) => {
                          const { id, icon: Icon, shortcut, detail, notice } = action;
                          return (
                            <Autocomplete.Item
                              key={id}
                              value={action}
                              onClick={() => run(action)}
                              className="flex w-full cursor-default items-start gap-2.5 rounded-md px-2 py-2 text-left text-label text-subtle data-highlighted:bg-surface-2 data-highlighted:text-fg"
                            >
                              {Icon ? (
                                <Icon
                                  size={13}
                                  aria-hidden
                                  className="mt-0.5 shrink-0 text-faint"
                                />
                              ) : null}
                              <span className="min-w-0 flex-1">
                                <span className="block truncate">{shownLabel(action)}</span>
                                {notice ? (
                                  <span className="mt-0.5 block text-micro text-faint">
                                    {t(notice)}
                                  </span>
                                ) : null}
                                {detail ? (
                                  <span className="mt-0.5 block truncate text-micro text-faint">
                                    {detail}
                                  </span>
                                ) : null}
                              </span>
                              {shortcut ? <Kbd className="mt-0.5">{shortcut}</Kbd> : null}
                            </Autocomplete.Item>
                          );
                        }}
                      </Autocomplete.Collection>
                    </Autocomplete.Group>
                  )}
                </Autocomplete.List>
                {searching ? (
                  <div className="flex items-center gap-2 px-3 py-2 text-micro text-faint">
                    <Loader2 size={11} className="animate-spin" />
                    {t("Searching session text…")}
                  </div>
                ) : null}
              </div>
              <span aria-live="polite" className="sr-only">
                {announcement}
              </span>
            </div>
          </Autocomplete.Root>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
