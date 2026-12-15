import {
  ArrowUp,
  CornerDownLeft,
  FileText,
  LoaderCircle,
  Paperclip,
  Plus,
  Square,
  Target,
  Volume2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { localeTag, t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";
import { thinkingLevelLabel } from "../lib/thinking-levels";
import { toast } from "../lib/toast";

import {
  Attachment as AttachmentChip,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentMedia,
  AttachmentTitle,
} from "@/components/ui/attachment";
import { buttonVariants } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "../lib/api";
import { cn } from "../lib/cn";
import type { ContextBreakdown } from "../mygo";
import type { Attachment, CommandInfo } from "../lib/pi-types";
import { formatShortcut, matchesShortcut } from "../lib/platform";
import { useWidthStage } from "../lib/use-width-stage";
import type { PermissionPolicy } from "../lib/types";
import type { PermissionOff } from "../lib/permission-mode";
import { returnFocusTo } from "../lib/focus-return";
import { FocusReturn } from "./FocusReturn";
import { PermissionChip } from "./PermissionChip";

/**
 * Composer widths, in CSS px, below which the toolbar drops items. The width
 * is the composer's own `clientWidth` (P-076). Each threshold is the widest
 * toolbar the previous stage needs with the model label at 96 px: WebKit at
 * UI 11, where rem lengths are not zoomed, English, the longest send hint, a
 * thinking level, and the Plan button. The permission chip names only Full
 * access; every other state is a bare shield, so the send hint can stay
 * longer there. The tools threshold is measured with "Full access" and holds
 * for every chip. The measured numbers are in the composer notes in
 * docs-dev/ux.md.
 */
export const COMPOSER_HINT_BELOW = { full: 784, quiet: 711 } as const;
export const COMPOSER_TOOLS_BELOW = 580;

export type ComposerStage = 0 | 1 | 2;

/**
 * 0: everything shows. 1: the send hint hides. 2: the thinking level hides,
 * and the Plan button and permission chip show only their icons.
 */
export function composerStage(width: number, hintBelow: number): ComposerStage {
  if (width >= hintBelow) return 0;
  if (width >= COMPOSER_TOOLS_BELOW) return 1;
  return 2;
}

// Module-level so their identity is stable for useWidthStage.
const fullStage = (width: number) => composerStage(width, COMPOSER_HINT_BELOW.full);
const quietStage = (width: number) => composerStage(width, COMPOSER_HINT_BELOW.quiet);

export function Composer({
  draft,
  onDraft,
  onSubmit,
  running,
  submitting,
  held: heldFor,
  onCancelHeld,
  onStop,
  disabled,
  modelLabel,
  imageInput,
  thinking,
  contextUsage,
  contextBreakdown,
  compacting,
  onCompact,
  onCompactFocus,
  onSlim,
  onContextOpen,
  onOpenModelPicker,
  workspace,
  commands,
  attachments,
  onAddAttachment,
  onRemoveAttachment,
  planMode,
  externalPlanCommand,
  onTogglePlan,
  autoRead,
  onAutoRead,
  permissionMode,
  permissionOff,
  onPermissionMode,
  sendOnEnter = true,
  loginSupported = true,
  uiFontSize,
}: {
  draft: string;
  onDraft: (text: string) => void;
  onSubmit: () => void;
  running: boolean;
  submitting?: boolean;
  /**
   * The sent message waits for a compaction or a tree navigation to end. The
   * draft and its attachments are read only until it is sent or onCancelHeld
   * keeps it: files pasted, dropped, or picked meanwhile are refused.
   */
  held?: "compaction" | "navigation";
  onCancelHeld?: () => void;
  onStop: () => void;
  disabled: boolean;
  modelLabel: string;
  /** The current model's pi input modalities; absent before a model is known. */
  imageInput?: string[];
  thinking?: string;
  contextUsage?: {
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  } | null;
  contextBreakdown?: ContextBreakdown | null;
  compacting?: boolean;
  onCompact?: () => void;
  /** Opens the dialog that asks what the compaction summary must keep. */
  onCompactFocus?: () => void;
  /** Opens the dialog that slims old turns without a model call (ADR-040). */
  onSlim?: () => void;
  onContextOpen?: () => void;
  onOpenModelPicker?: () => void;
  workspace?: string;
  commands?: CommandInfo[];
  attachments?: Attachment[];
  onAddAttachment?: (attachment: Attachment) => void;
  onRemoveAttachment?: (id: string) => void;
  planMode?: boolean;
  /** Whether replies are read aloud without a click; absent while read aloud is off or not set up. */
  autoRead?: boolean;
  onAutoRead?: (on: boolean) => void;
  externalPlanCommand?: string;
  onTogglePlan?: () => void;
  /** The session's permission mode; absent while built-in approvals are off. */
  permissionMode?: PermissionPolicy;
  /** Why built-in approvals are off, when there is no mode. */
  permissionOff?: PermissionOff;
  /** Absent while the mode cannot be changed, for example during startup. */
  onPermissionMode?: (mode: PermissionPolicy) => void;
  sendOnEnter?: boolean;
  /** False on platforms where the in-app login terminal cannot run. */
  loginSupported?: boolean;
  /** Re-measures the composer when the interface size changes. */
  uiFontSize?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState(0);
  const [fileHits, setFileHits] = useState<{ path: string; name: string }[]>([]);
  const [fileLoading, setFileLoading] = useState(false);
  const held = heldFor !== undefined;
  const fileInput = useRef<HTMLInputElement>(null);
  // The wrapper's width comes from the page, not from the toolbar.
  const [widthRef, stage] = useWidthStage<HTMLDivElement, ComposerStage>(
    permissionMode === "allow" ? fullStage : quietStage,
    0,
    uiFontSize,
  );

  // pi returns null when it does not report the field; no hint then.
  const imagesOmitted =
    imageInput?.includes("image") === false &&
    !!attachments?.some((attachment) => attachment.kind === "image");
  const token = useToken(draft, cursor);
  const suggestions: Suggestion[] =
    token?.kind === "command"
      ? (commands ?? [])
          .filter((c) => {
            const q = token.query.toLowerCase();
            return (
              !q || c.name.toLowerCase().includes(q) || c.description?.toLowerCase().includes(q)
            );
          })
          .slice(0, 9)
          .map((c) => ({
            id: `cmd:${c.name}`,
            label: `/${c.name}`,
            description: c.description,
            badge: c.source,
            insert: `/${c.name} `,
          }))
      : token?.kind === "file"
        ? fileHits.slice(0, 9).map((f) => ({
            id: `file:${f.path}`,
            label: f.path,
            description: undefined,
            badge: "file",
            insert: `@${f.path} `,
          }))
        : [];

  useEffect(() => {
    if (token?.kind !== "file" || !workspace) {
      setFileHits([]);
      return;
    }
    let alive = true;
    setFileLoading(true);
    const id = window.setTimeout(() => {
      api
        .searchFiles(workspace, token.query, 9)
        .then((hits) => {
          if (alive) setFileHits(hits);
        })
        .catch(() => {
          if (alive) setFileHits([]);
        })
        .finally(() => {
          if (alive) setFileLoading(false);
        });
    }, 100);
    return () => {
      alive = false;
      window.clearTimeout(id);
    };
  }, [token?.kind, token?.query, workspace]);

  useEffect(() => {
    setSelected(0);
  }, [token?.kind, token?.query, suggestions.length]);

  const chooseSuggestion = (s: Suggestion) => {
    if (!token) return;
    const next = draft.slice(0, token.start) + s.insert + draft.slice(cursor);
    onDraft(next);
    const pos = token.start + s.insert.length;
    requestAnimationFrame(() => {
      const el = ref.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
        setCursor(pos);
      }
    });
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [draft]);

  const canSend =
    (draft.trim().length > 0 || (attachments?.length ?? 0) > 0) && !disabled && !submitting;
  const percentShown = Math.round(contextUsage?.percent ?? 0);
  const contextTotal = contextUsage?.tokens ?? null;
  // pi reports no size after a compaction until the next reply.
  const sizeUnknown = contextUsage != null && contextTotal == null;
  const percentText = sizeUnknown ? "?" : `${percentShown}%`;
  const contextWindow = contextUsage?.contextWindow ?? null;
  const systemTokens = contextBreakdown
    ? contextBreakdown.system +
      contextBreakdown.tools +
      contextBreakdown.skills +
      contextBreakdown.project
    : null;
  const messageTokens =
    contextTotal != null && systemTokens != null ? Math.max(0, contextTotal - systemTokens) : null;
  const freeTokens =
    contextTotal != null && contextWindow != null
      ? Math.max(0, contextWindow - contextTotal)
      : null;
  const totalLabel = sizeUnknown
    ? t("Context compacted; the size is known after the next reply")
    : contextTotal == null
      ? t("Waiting for usage data")
      : t("Context: {used} / {max} tokens ({percent}%)", {
          used: contextTotal.toLocaleString(localeTag()),
          max: contextWindow?.toLocaleString(localeTag()) ?? "?",
          percent: percentShown,
        });
  // The name starts with the percentage the button shows (WCAG 2.5.3); the
  // "?" shown while the size is unknown is a symbol, not a label.
  const contextButtonLabel = sizeUnknown
    ? t("Context used: unknown until the next reply")
    : contextTotal == null
      ? t("{percent}% context used: waiting for usage data", { percent: percentShown })
      : t("{percent}% context used: {used} / {max} tokens", {
          percent: percentShown,
          used: contextTotal.toLocaleString(localeTag()),
          max: contextWindow?.toLocaleString(localeTag()) ?? "?",
        });
  const breakdownRows = contextBreakdown
    ? [
        { label: t("System prompt"), value: contextBreakdown.system },
        { label: t("Tools"), value: contextBreakdown.tools },
        { label: t("Skills"), value: contextBreakdown.skills },
        { label: t("Project context"), value: contextBreakdown.project },
      ]
    : [];

  const readFiles = async (files: FileList | File[]) => {
    if (disabled) return;
    if (held) {
      toast(t("The message is waiting to send. Press Esc to change it, then attach."));
      return;
    }
    for (const file of Array.from(files)) {
      const id = crypto.randomUUID();
      if (file.type.startsWith("image/")) {
        if (file.size > 10 * 1024 * 1024) {
          toast.error(t("{name} is larger than 10 MB", { name: file.name }));
          continue;
        }
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") resolve(reader.result);
            else reject(new Error("image read did not return a data URL"));
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const comma = dataUrl.indexOf(",");
        onAddAttachment?.({
          id,
          kind: "image",
          name: file.name || "pasted image",
          mimeType: file.type,
          data: dataUrl.slice(comma + 1),
          size: file.size,
        });
      } else {
        if (file.size > 512 * 1024) {
          toast.error(t("{name} is larger than 512 KB", { name: file.name }));
          continue;
        }
        const text = await file.text();
        if (text.includes("\u0000")) {
          toast.error(t("{name} looks binary", { name: file.name }));
          continue;
        }
        onAddAttachment?.({
          id,
          kind: "text",
          name: file.name,
          mimeType: file.type || "text/plain",
          text,
          size: file.size,
        });
      }
    }
  };

  return (
    <div className="shrink-0 px-5 pb-5 pt-2">
      <div ref={widthRef} data-composer-stage={stage} className="mx-auto w-full max-w-chat">
        <div
          className={cn(
            "rounded-2xl border bg-surface shadow-float transition-colors",
            focused ? "border-border-strong" : "border-border",
          )}
        >
          <input
            ref={fileInput}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files) void readFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {attachments && attachments.length > 0 ? (
            <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
              {attachments.map((a) => (
                <AttachmentChip key={a.id} size="xs">
                  <AttachmentMedia variant={a.kind === "image" && a.data ? "image" : "icon"}>
                    {a.kind === "image" && a.data ? (
                      <img src={`data:${a.mimeType};base64,${a.data}`} alt={a.name} />
                    ) : (
                      <FileText />
                    )}
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle className="max-w-[150px]">{a.name}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentActions>
                    <AttachmentAction
                      disabled={held}
                      onClick={() => onRemoveAttachment?.(a.id)}
                      aria-label={t("Remove {name}", { name: a.name })}
                    >
                      <X />
                    </AttachmentAction>
                  </AttachmentActions>
                </AttachmentChip>
              ))}
            </div>
          ) : null}
          {imagesOmitted ? (
            <p className="px-3 pt-2 text-micro text-warning">
              {t(
                "This model declares text input only; pi will omit attached images. Add image input in Pi configuration.",
              )}
            </p>
          ) : null}
          <textarea
            ref={ref}
            value={draft}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.items)
                .filter((item) => item.kind === "file")
                .map((item) => item.getAsFile())
                .filter((f): f is File => Boolean(f));
              if (files.length) {
                e.preventDefault();
                void readFiles(files);
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              if (e.dataTransfer.files.length) {
                e.preventDefault();
                void readFiles(e.dataTransfer.files);
              }
            }}
            onChange={(e) => {
              onDraft(e.target.value);
              setCursor(e.target.selectionStart);
            }}
            onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
            onFocus={() => setFocused(true)}
            onBlur={() => setTimeout(() => setFocused(false), 120)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && isImeEnter(e)) return;
              if (suggestions.length > 0) {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSelected((v) => (v + 1) % suggestions.length);
                  return;
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSelected((v) => (v - 1 + suggestions.length) % suggestions.length);
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  setSelected(0);
                  setCursor(-1);
                  return;
                }
                if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                  e.preventDefault();
                  const s = suggestions[selected];
                  if (s) chooseSuggestion(s);
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                if (!sendOnEnter && !matchesShortcut(e.nativeEvent, "Mod+Enter")) return;
                e.preventDefault();
                if (canSend) onSubmit();
              }
            }}
            rows={1}
            placeholder={t("Ask pi to inspect, change, or explain…")}
            disabled={disabled}
            readOnly={held}
            className="max-h-[260px] min-h-[64px] w-full resize-none bg-transparent px-4 pb-1 pt-3.5 text-body leading-6 outline-none placeholder:text-faint disabled:opacity-60"
          />

          {suggestions.length > 0 && !disabled ? (
            <div className="mx-2 mb-1 max-h-[240px] overflow-y-auto scroll-thin rounded-lg border border-border bg-surface p-1 shadow-popover">
              <div className="flex items-center justify-between px-1.5 pb-1 pt-0.5 text-micro uppercase tracking-label text-faint">
                <span>{token?.kind === "command" ? t("Pi commands") : t("Files")}</span>
                {fileLoading ? <span>{t("searching…")}</span> : null}
              </div>
              {suggestions.map((s, i) => (
                <button
                  key={s.id}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => chooseSuggestion(s)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-md px-1.5 py-1.5 text-left transition-colors",
                    i === selected
                      ? "bg-surface-2 text-fg"
                      : "text-subtle hover:bg-surface-2 hover:text-fg",
                  )}
                >
                  <FileText size={11} className="mt-1 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-label">{s.label}</span>
                    {s.description ? (
                      <span className="mt-0.5 line-clamp-1 block text-micro text-faint">
                        {s.description}
                      </span>
                    ) : null}
                  </span>
                  <span className="mt-0.5 shrink-0 text-micro text-faint">{s.badge}</span>
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-1 gap-y-1.5 px-2.5 pb-2.5">
            <Tooltip>
              <TooltipTrigger
                render={<button type="button" disabled={disabled} />}
                onClick={() => {
                  if (disabled) return;
                  const el = ref.current;
                  const at = el ? el.selectionStart : draft.length;
                  const next = `${draft.slice(0, at)}@${draft.slice(at)}`;
                  onDraft(next);
                  requestAnimationFrame(() => {
                    el?.focus();
                    el?.setSelectionRange(at + 1, at + 1);
                    setCursor(at + 1);
                  });
                }}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
                aria-label={t("Mention a project file")}
              >
                <Plus size={15} />
              </TooltipTrigger>
              <TooltipContent>{t("Mention a project file")}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={<button type="button" disabled={disabled || held} />}
                onClick={() => {
                  if (!disabled && !held) fileInput.current?.click();
                }}
                className="flex size-7 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
                aria-label={t("Attach a file")}
              >
                <Paperclip size={14} />
              </TooltipTrigger>
              <TooltipContent>{t("Attach a file")}</TooltipContent>
            </Tooltip>

            <div className="ml-1 flex min-w-0 items-center gap-1">
              <Tooltip>
                <TooltipTrigger
                  onClick={onOpenModelPicker}
                  className="flex h-7 max-w-[240px] items-center gap-1.5 rounded-lg px-2 text-label text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  <span className="size-1.5 rounded-full bg-brand/70" />
                  <span className="truncate">{modelLabel}</span>
                </TooltipTrigger>
                <TooltipContent>{t("Model and thinking")}</TooltipContent>
              </Tooltip>
              {thinking ? (
                <Tooltip>
                  <TooltipTrigger
                    onClick={onOpenModelPicker}
                    className={cn(
                      "h-7 shrink-0 items-center gap-1 rounded-lg px-2 text-micro capitalize text-faint transition-colors hover:bg-surface-2 hover:text-fg",
                      stage === 2 ? "hidden" : "flex",
                    )}
                  >
                    {thinkingLevelLabel(thinking)}
                  </TooltipTrigger>
                  <TooltipContent>{t("Thinking level")}</TooltipContent>
                </Tooltip>
              ) : null}
              <Tooltip>
                <TooltipTrigger
                  render={<button type="button" disabled={disabled} />}
                  // Only the icon shows at stage 2; elsewhere the visible text names the button.
                  aria-label={stage === 2 ? t("Plan") : undefined}
                  aria-pressed={externalPlanCommand ? undefined : planMode}
                  onClick={() => {
                    if (disabled) return;
                    if (externalPlanCommand) {
                      const next = draft.trim()
                        ? `${draft.replace(/\s+$/, "")} /${externalPlanCommand} `
                        : `/${externalPlanCommand} `;
                      onDraft(next);
                      requestAnimationFrame(() => {
                        const el = ref.current;
                        if (el) {
                          el.focus();
                          el.setSelectionRange(next.length, next.length);
                          setCursor(next.length);
                        }
                      });
                    } else {
                      onTogglePlan?.();
                    }
                  }}
                  className={cn(
                    "flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-label transition-colors hover:bg-surface-2",
                    planMode ? "bg-brand-soft text-brand-ink" : "text-subtle hover:text-fg",
                  )}
                >
                  <Target aria-hidden="true" size={12} />
                  {stage !== 2 ? (planMode ? t("Planning") : t("Plan")) : null}
                </TooltipTrigger>
                <TooltipContent>
                  {externalPlanCommand
                    ? t("Use the installed /{command} command", { command: externalPlanCommand })
                    : t("Plan mode: read-only until you approve")}
                </TooltipContent>
              </Tooltip>
              {autoRead !== undefined ? (
                <Tooltip>
                  <TooltipTrigger
                    render={<button type="button" />}
                    aria-label={stage === 2 ? t("Auto read") : undefined}
                    aria-pressed={autoRead}
                    onClick={() => onAutoRead?.(!autoRead)}
                    className={cn(
                      "flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-label transition-colors hover:bg-surface-2",
                      autoRead ? "bg-brand-soft text-brand-ink" : "text-subtle hover:text-fg",
                    )}
                  >
                    <Volume2 aria-hidden="true" size={12} />
                    {stage !== 2 ? t("Auto read") : null}
                  </TooltipTrigger>
                  <TooltipContent>
                    {autoRead
                      ? t("Replies to the messages you send are read aloud")
                      : t("Read the replies to the messages you send from now on")}
                  </TooltipContent>
                </Tooltip>
              ) : null}
              <PermissionChip
                mode={permissionMode}
                off={permissionOff}
                disabled={disabled || !onPermissionMode}
                stage={stage}
                onChange={onPermissionMode}
              />
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span className={cn("text-micro text-faint", stage > 0 && "hidden")} role="status">
                {heldFor === "navigation"
                  ? t("Sends after moving in the session tree · Esc cancels")
                  : held
                    ? t("Sends after the compaction · Esc cancels")
                    : submitting
                      ? t("Sending…")
                      : running
                        ? t("Enter queues · Esc stops")
                        : sendOnEnter
                          ? t("Enter sends · Shift+Enter newline")
                          : t("{shortcut} sends · Enter newline", {
                              shortcut: formatShortcut("Mod+Enter"),
                            })}
              </span>
              <Popover onOpenChange={(open) => open && onContextOpen?.()}>
                <PopoverTrigger
                  aria-label={contextButtonLabel}
                  className="flex size-7 shrink-0 items-center justify-center rounded-full border border-border text-nano font-medium tabular-nums text-faint transition-colors hover:border-border-strong hover:bg-surface-2 hover:text-fg"
                >
                  {percentText}
                </PopoverTrigger>
                <PopoverContent className="w-72">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-label font-medium text-fg">{t("Context")}</span>
                    <span className="text-micro tabular-nums text-faint">{percentText}</span>
                  </div>
                  <div className="mt-0.5 text-micro tabular-nums text-faint">{totalLabel}</div>
                  {contextBreakdown ? (
                    <div className="mt-3 space-y-1 text-micro tabular-nums">
                      {breakdownRows.map((row) => (
                        <div key={row.label} className="flex items-center justify-between gap-3">
                          <span className="text-faint">{row.label}</span>
                          <span className="text-subtle">~{countLabel(row.value)}</span>
                        </div>
                      ))}
                      {messageTokens != null ? (
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-faint">{t("Messages")}</span>
                          <span className="text-subtle">~{countLabel(messageTokens)}</span>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="mt-2 text-micro leading-4 text-faint">
                      {t("Context breakdown is not available yet.")}
                    </p>
                  )}
                  {freeTokens != null ? (
                    <div className="mt-1.5 flex items-center justify-between border-t border-border/70 pt-1.5 text-micro tabular-nums">
                      <span className="text-faint">{t("Free space")}</span>
                      <span className="text-subtle">{countLabel(freeTokens)}</span>
                    </div>
                  ) : null}
                  {contextBreakdown ? (
                    <p className="mt-2 text-micro leading-4 text-faint">
                      {t("Category values are estimates.")}
                    </p>
                  ) : null}
                  <PopoverClose
                    onClick={onCompact}
                    disabled={!onCompact || compacting}
                    className={buttonVariants({
                      variant: "outline",
                      size: "sm",
                      className: "mt-3 w-full",
                    })}
                  >
                    {compacting ? t("Compacting…") : t("Compact context")}
                  </PopoverClose>
                  {onCompactFocus ? (
                    <PopoverClose
                      onClick={onCompactFocus}
                      disabled={compacting}
                      className={buttonVariants({
                        variant: "ghost",
                        size: "sm",
                        className: "mt-1 w-full",
                      })}
                    >
                      {t("Compact with focus…")}
                    </PopoverClose>
                  ) : null}
                  {onSlim ? (
                    <PopoverClose
                      onClick={onSlim}
                      disabled={compacting}
                      className={buttonVariants({
                        variant: "ghost",
                        size: "sm",
                        className: "mt-1 w-full",
                      })}
                    >
                      {t("Slim context…")}
                    </PopoverClose>
                  ) : null}
                </PopoverContent>
              </Popover>
              {running ? (
                <Tooltip>
                  <TooltipTrigger
                    onClick={onStop}
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-transform hover:scale-[1.03]"
                    aria-label={t("Stop run")}
                  >
                    <Square size={11} fill="currentColor" />
                  </TooltipTrigger>
                  <TooltipContent>{t("Stop")}</TooltipContent>
                </Tooltip>
              ) : held ? (
                // The button leaves once the hold ends, cancelled or sent;
                // focus returns to the message instead of falling to body.
                <FocusReturn onLeave={() => returnFocusTo(() => ref.current)}>
                  <Tooltip>
                    <TooltipTrigger
                      onClick={onCancelHeld}
                      className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-3 text-subtle transition-colors hover:text-fg"
                      aria-label={t("Cancel sending")}
                    >
                      <X size={15} />
                    </TooltipTrigger>
                    <TooltipContent>{t("Cancel sending; keep the message")}</TooltipContent>
                  </Tooltip>
                </FocusReturn>
              ) : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <button
                        type="button"
                        disabled={!canSend}
                        onClick={onSubmit}
                        aria-label={t("Send")}
                      />
                    }
                    className={cn(
                      "flex size-8 shrink-0 items-center justify-center rounded-full transition-all",
                      canSend ? "bg-fg text-canvas hover:scale-[1.03]" : "bg-surface-3 text-faint",
                    )}
                  >
                    {submitting ? (
                      <LoaderCircle size={15} className="animate-spin" />
                    ) : (
                      <ArrowUp size={15} strokeWidth={2.2} />
                    )}
                  </TooltipTrigger>
                  <TooltipContent>{submitting ? t("Sending…") : t("Send")}</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
        </div>
        <div className="mt-2 flex items-center justify-center gap-1.5 text-micro text-faint">
          <CornerDownLeft size={10} />
          <span>
            {disabled
              ? loginSupported
                ? t("Connect a provider to start")
                : t("Sign in to a provider from a terminal to start")
              : t("Pi can read, edit, and run commands in this project.")}
          </span>
        </div>
      </div>
    </div>
  );
}

function countLabel(value: number): string {
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

type Suggestion = {
  id: string;
  label: string;
  description?: string;
  badge?: string;
  insert: string;
};

type Token = { kind: "file" | "command"; start: number; query: string };

function useToken(text: string, cursor: number): Token | null {
  if (cursor < 0 || cursor > text.length) return null;
  const before = text.slice(0, cursor);
  if (/^\/[^\s]*$/.test(before)) {
    return { kind: "command", start: 0, query: before.slice(1) };
  }
  const at = before.lastIndexOf("@");
  if (at >= 0 && (at === 0 || /\s/.test(before[at - 1] ?? ""))) {
    const query = before.slice(at + 1);
    if (!/\s/.test(query)) return { kind: "file", start: at, query };
  }
  return null;
}
