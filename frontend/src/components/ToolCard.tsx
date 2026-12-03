import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  FileText,
  FolderSearch,
  HelpCircle,
  Pencil,
  Search,
  ShieldHalf,
  SquareTerminal,
  Wrench,
} from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ApprovalBadge } from "../lib/approval";
import { cn } from "../lib/cn";
import { crashCheck } from "../lib/crash-switch";
import { t, type MessageKey } from "../lib/i18n";
import { parseAnswers, parseQuestions, type Question } from "../lib/questions";
import type { AssistantBlock, ToolBlock, ToolResultView } from "../lib/transcript";
import { toolTarget } from "../lib/transcript";
import { DiffView } from "./DiffView";

/** `stopped`: the message ended (stopped or failed), so a call without a result is not running. */
export function ToolCard({ tool, stopped = false }: { tool: ToolBlock; stopped?: boolean }) {
  crashCheck("tool", tool.id);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const bodyId = useId();
  const outputId = useId();
  const questions = tool.name === "ask_user_question" ? parseQuestions(tool.args) : [];
  if (questions.length > 0) return <QuestionCard tool={tool} questions={questions} />;
  const result = tool.result;
  const run = tool.run;
  const unfinished = !result && (!run || run.running);
  const running = unfinished && !stopped;
  const halted = unfinished && stopped;
  const failed = result?.isError || run?.isError;
  const output = result?.text || run?.text || "";
  const details = result?.details as { diff?: string; patch?: string } | undefined;
  const diff = details?.diff || details?.patch || "";
  const target = toolTarget(tool.name, tool.args);
  const label = labelFor(tool.name);
  const Icon = iconFor(tool.name);
  const hasBody = Boolean(output || diff || result?.images.length || Object.keys(tool.args).length);
  const longOutput = output.length > 900 || output.split("\n").length > 12;
  // The icon alone does not tell a screen reader whether the call failed.
  const status = running
    ? t("Running")
    : halted
      ? t("Stopped")
      : failed
        ? t("Failed")
        : t("Completed");
  const header = (
    <>
      <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border bg-canvas text-subtle">
        <Icon size={11} />
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="shrink-0 whitespace-nowrap text-label font-medium">
          {label ? t(label) : tool.name}
        </span>
        {target ? (
          <span className="min-w-0 truncate font-mono text-micro text-subtle">{target}</span>
        ) : null}
      </span>
      <span className="flex shrink-0 items-center gap-1.5 text-micro text-faint">
        {running ? (
          <span className="size-2.5 animate-spin rounded-full border border-border-strong border-t-brand" />
        ) : halted ? (
          <span aria-hidden="true">{status}</span>
        ) : failed ? (
          <CircleAlert size={12} className="text-danger" />
        ) : (
          <Check size={12} className="text-success" />
        )}
        {/* Not selectable, so copying the chat does not pick up the status. */}
        <span data-tool-status className="sr-only select-none">
          {status}
        </span>
        {result?.durationMs != null ? <span>{result.durationMs}ms</span> : null}
        {hasBody ? open ? <ChevronDown size={12} /> : <ChevronRight size={12} /> : null}
      </span>
    </>
  );

  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-border/80 bg-surface/70">
      {/* The card clips its overflow, so the full-width header draws its focus ring inside. */}
      <div className="flex items-center">
        {hasBody ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? bodyId : undefined}
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2 text-left transition-colors hover:bg-surface-2/60 focus-visible:-outline-offset-2"
          >
            {header}
          </button>
        ) : (
          // Nothing to expand: not a control, so not a tab stop.
          <div className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-2">{header}</div>
        )}
        {tool.approval ? <AutoApprovedBadge approval={tool.approval} /> : null}
      </div>

      {open ? (
        <div id={bodyId} className="border-t border-border/70 px-2.5 py-2">
          {diff ? <DiffView diff={diff} /> : null}
          {!diff && output ? (
            <>
              <div className="relative">
                <pre
                  id={outputId}
                  className={cn(
                    "scroll-thin whitespace-pre-wrap break-words rounded-md border border-border bg-canvas px-2.5 py-2 font-mono code-text-dense leading-[1.55] text-subtle",
                    longOutput && !expanded
                      ? "max-h-48 overflow-hidden"
                      : "max-h-[max(12rem,calc(var(--transcript-height)*0.7))] overflow-auto",
                  )}
                >
                  {output}
                </pre>
                {longOutput && !expanded ? (
                  <div className="pointer-events-none absolute inset-x-px bottom-px h-10 rounded-b-md bg-gradient-to-t from-canvas to-transparent" />
                ) : null}
              </div>
              {longOutput ? (
                <button
                  type="button"
                  aria-expanded={expanded}
                  aria-controls={outputId}
                  onClick={() => setExpanded((v) => !v)}
                  className="mt-1 flex h-6 w-full items-center justify-center rounded-md text-micro text-subtle transition-colors hover:bg-surface-2 hover:text-fg"
                >
                  {expanded ? t("Show less") : t("Show all")}
                </button>
              ) : null}
            </>
          ) : null}
          {result?.images.length ? (
            <div className="mt-2 grid grid-cols-2 gap-2">
              {result.images.map((img, i) => (
                <img
                  key={i}
                  src={`data:${img.mimeType};base64,${img.data}`}
                  alt={t("Tool result")}
                  className="max-h-[260px] w-full rounded-md border border-border object-contain"
                />
              ))}
            </div>
          ) : null}
          {!output && !diff && !result?.images.length && Object.keys(tool.args).length ? (
            <pre className="max-h-[260px] overflow-auto scroll-thin whitespace-pre-wrap rounded-md border border-border bg-canvas px-2.5 py-2 font-mono code-text-dense leading-[1.55] text-subtle">
              {JSON.stringify(tool.args, null, 2)}
            </pre>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function QuestionCard({ tool, questions }: { tool: ToolBlock; questions: Question[] }) {
  const answers = parseAnswers(tool.result?.details);
  const [page, setPage] = useState(0);
  const index = Math.min(page, questions.length - 1);
  const question = questions[index];
  if (!question) return null;
  const answer = answers.find((item) => item.questionIndex === index)?.answer;
  return (
    <div className="my-1.5 overflow-hidden rounded-lg border border-brand/25 bg-surface/70">
      <div className="flex items-center gap-2 border-b border-border/70 bg-brand-soft/30 px-2.5 py-2">
        <span className="flex size-5 items-center justify-center rounded-md border border-brand/25 bg-surface text-brand-ink">
          <HelpCircle size={11} />
        </span>
        <span className="text-label font-medium">{t("Question")}</span>
        <span className="ml-auto text-micro text-faint">
          {tool.result ? t("Answered") : t("Waiting for answer")}
        </span>
      </div>
      <div className="px-2.5 py-2">
        {question.header ? (
          <div className="text-micro font-medium uppercase tracking-label text-faint">
            {question.header}
          </div>
        ) : null}
        <div className="mt-0.5 text-label leading-5 text-subtle">{question.question}</div>
        {question.options.length ? (
          <ul className="mt-1.5 space-y-1">
            {question.options.map((option) => {
              const selected = answer === option.label;
              return (
                <li
                  key={option.label}
                  className={cn(
                    "flex items-start gap-2 rounded-md border px-2 py-1.5 text-micro leading-4",
                    selected
                      ? "border-brand/40 bg-brand-soft/50 text-fg"
                      : "border-border/70 text-subtle",
                  )}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex size-3 shrink-0 items-center justify-center rounded-full border",
                      selected ? "border-brand bg-brand text-brand-fg" : "border-border-strong",
                    )}
                  >
                    {selected ? <Check size={8} /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block">{option.label}</span>
                    {option.description ? (
                      <span className="mt-0.5 block text-micro text-faint">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
      {questions.length > 1 ? (
        <div className="flex items-center justify-between border-t border-border/70 px-1.5 py-1">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("Previous question")}
            disabled={index === 0}
            onClick={() => setPage(index - 1)}
          >
            <ChevronLeft size={12} />
          </Button>
          <span className="text-micro tabular-nums text-faint">
            {index + 1} / {questions.length}
          </span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={t("Next question")}
            disabled={index === questions.length - 1}
            onClick={() => setPage(index + 1)}
          >
            <ChevronRight size={12} />
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function iconFor(name: string) {
  switch (name) {
    case "bash":
      return SquareTerminal;
    case "read":
      return FileText;
    case "edit":
    case "write":
      return Pencil;
    case "grep":
      return Search;
    case "find":
    case "ls":
      return FolderSearch;
    default:
      return Wrench;
  }
}

/** The label key of a built-in tool; other tools show their own name. */
function labelFor(name: string): MessageKey | undefined {
  switch (name) {
    case "bash":
      return "Shell";
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "write":
      return "Write";
    case "grep":
      return "Search";
    case "find":
      return "Find";
    case "ls":
      return "List";
    case "todo":
      return "Todo";
    case "ask_user_question":
      return "Question";
    case "subagent":
      return "Subagent";
    default:
      return undefined;
  }
}

export type { AssistantBlock, ToolResultView };

/** Marks a call the AI check approved in Auto mode; the reason is model output. */
function AutoApprovedBadge({ approval }: { approval: ApprovalBadge }) {
  return (
    <Tooltip>
      <TooltipTrigger
        data-auto-approved
        aria-label={
          approval.reason
            ? t("Auto-approved: {reason}", { reason: approval.reason })
            : t("Auto-approved")
        }
        className="mr-2 flex h-5 min-w-0 max-w-[45%] shrink items-center gap-1 rounded-md border border-border bg-canvas px-1.5 text-micro text-subtle focus-visible:outline-offset-1"
      >
        <ShieldHalf aria-hidden="true" size={10} className="shrink-0" />
        <span className="shrink-0">{t("Auto-approved")}</span>
        {approval.reason ? (
          <span className="min-w-0 truncate text-faint">· {approval.reason}</span>
        ) : null}
      </TooltipTrigger>
      <TooltipContent>
        <span className="block font-medium">{t("Auto-approved")}</span>
        {approval.reason ? <span className="block">{approval.reason}</span> : null}
        <span className="mt-1 block text-faint">
          {approval.cached
            ? t("The AI check approved the same call earlier in this session.")
            : t("Approved by the AI check ({model}).", { model: approval.model })}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
