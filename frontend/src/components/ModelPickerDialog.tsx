import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { TextInput } from "@/components/ui/field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Check, RefreshCw, Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { cn } from "../lib/cn";
import { t } from "../lib/i18n";
import { thinkingLevelLabel } from "../lib/thinking-levels";
import { toast } from "../lib/toast";
import type { Model } from "../mygo";
import type { SessionShell } from "../store/session-shell";
import { LoginUnsupportedNote } from "./LoginUnsupported";

export function ModelPickerDialog({
  open,
  onOpenChange,
  session,
  onChooseModel,
  onChooseThinking,
  onToggleAutoCompaction,
  onRefresh,
  onConnect,
  loginSupported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: SessionShell | null;
  onChooseModel: (model: Model) => Promise<void>;
  onChooseThinking: (level: string) => Promise<void>;
  onToggleAutoCompaction: (enabled: boolean) => Promise<void>;
  onRefresh: () => Promise<void>;
  onConnect: () => void;
  loginSupported: boolean;
}) {
  const started = Boolean(session?.appId);
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [thinkingBusy, setThinkingBusy] = useState<string | null>(null);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const models = (session?.models ?? []).filter(
      (m) =>
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q),
    );
    const groups = new Map<string, Model[]>();
    for (const m of models) {
      const list = groups.get(m.provider) ?? [];
      list.push(m);
      groups.set(m.provider, list);
    }
    return [...groups.entries()];
  }, [session?.models, query]);

  const choose = async (model: Model) => {
    setBusy(model.id);
    try {
      await onChooseModel(model);
    } finally {
      setBusy(null);
    }
  };

  const chooseThinking = async (level: string) => {
    setThinkingBusy(level);
    try {
      await onChooseThinking(level);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setThinkingBusy(null);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="md" initialFocus={input}>
          <DialogHeader
            title={t("Model & thinking")}
            description={t("Models come from your pi credentials and configuration.")}
            closeLabel={t("Close model picker")}
          />

          <div className="flex items-center gap-2 border-b border-border px-3">
            <Search size={13} className="text-faint" />
            <TextInput
              ref={input}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("Search models…")}
              aria-label={t("Search models…")}
              className="h-9 min-w-0 flex-1 rounded-sm border-0 bg-transparent px-1.5 focus-visible:-outline-offset-2 text-label"
            />
            <Tooltip>
              <TooltipTrigger
                render={<button type="button" disabled={!started || refreshing} />}
                onClick={async () => {
                  setRefreshing(true);
                  try {
                    await onRefresh();
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : String(err));
                  } finally {
                    setRefreshing(false);
                  }
                }}
                className="flex size-6 items-center justify-center rounded text-faint hover:bg-surface-2 hover:text-fg disabled:opacity-50"
                aria-label={t("Refresh models")}
              >
                <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
              </TooltipTrigger>
              <TooltipContent>{t("Refresh models")}</TooltipContent>
            </Tooltip>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto scroll-thin px-2 py-1.5">
            {!started || grouped.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-label leading-5 text-faint">
                {!started ? (
                  <>
                    <p>
                      {t(
                        "Open or start a session to view and select its models. You can connect a provider before starting a session.",
                      )}
                    </p>
                    {loginSupported ? (
                      <Button onClick={onConnect}>{t("Connect a provider")}</Button>
                    ) : (
                      <LoginUnsupportedNote refreshAvailable={false} />
                    )}
                  </>
                ) : session?.models.length ? (
                  <p>{t("No models match your search.")}</p>
                ) : (
                  <>
                    <p>
                      {t(
                        "No models to display. Connect or configure a provider, then try refreshing.",
                      )}
                    </p>
                    {loginSupported ? (
                      <Button onClick={onConnect}>{t("Connect a provider")}</Button>
                    ) : (
                      <LoginUnsupportedNote />
                    )}
                  </>
                )}
              </div>
            ) : (
              grouped.map(([provider, models]) => (
                <div key={provider} className="mb-1">
                  <div className="px-2 pb-1 pt-2 text-micro font-medium uppercase tracking-label text-faint">
                    {provider}
                  </div>
                  {models.map((model) => {
                    const active =
                      session?.model?.id === model.id && session.model?.provider === provider;
                    return (
                      <button
                        key={`${provider}/${model.id}`}
                        type="button"
                        onClick={() => void choose(model)}
                        disabled={busy !== null}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-2 text-left transition-colors disabled:opacity-60",
                          active
                            ? "bg-brand-soft/60 text-fg"
                            : "text-subtle hover:bg-surface-2 hover:text-fg",
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-label font-medium">
                            {model.name}
                          </span>
                          <span className="mt-0.5 block truncate text-micro text-faint">
                            {model.id}
                            {model.contextWindow
                              ? ` · ${Math.round(model.contextWindow / 1000)}k context`
                              : ""}
                          </span>
                        </span>
                        {busy === model.id ? (
                          <RefreshCw size={12} className="animate-spin text-subtle" />
                        ) : active ? (
                          <Check size={13} className="text-brand-ink" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>

          <div className="border-t border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-micro font-medium uppercase tracking-label text-faint">
                {t("Thinking")}
              </span>
              <div className="flex gap-1">
                {(session?.thinkingLevels.length
                  ? session.thinkingLevels
                  : ["off", "low", "medium", "high"]
                ).map((level) => (
                  <button
                    key={level}
                    type="button"
                    disabled={!started || !session?.model?.reasoning || thinkingBusy !== null}
                    aria-busy={thinkingBusy === level || undefined}
                    onClick={() => void chooseThinking(level)}
                    className={cn(
                      "flex h-6 items-center gap-1 rounded-md border px-2 text-micro capitalize transition-colors disabled:opacity-40",
                      session?.thinking === level
                        ? "border-brand/35 bg-brand-soft text-brand-ink"
                        : "border-border text-subtle hover:bg-surface-2 hover:text-fg",
                    )}
                  >
                    {thinkingBusy === level ? (
                      <RefreshCw size={10} className="animate-spin" />
                    ) : null}
                    {thinkingLevelLabel(level)}
                  </button>
                ))}
              </div>
              <CheckboxField
                disabled={!started}
                checked={session?.autoCompaction ?? true}
                onCheckedChange={(checked) => void onToggleAutoCompaction(checked)}
                className="ml-auto flex items-center gap-1.5 text-micro text-subtle"
                ariaLabel={t("Auto-compact")}
              >
                {t("Auto-compact")}
              </CheckboxField>
            </div>
            {thinkingBusy === "off" ? (
              <p role="status" className="mt-2 text-micro text-faint">
                {t("Checking how to turn thinking off for this model…")}
              </p>
            ) : null}
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
