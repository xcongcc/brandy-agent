import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { pathName } from "../../lib/paths";
import { toast } from "../../lib/toast";
import type { ApprovalGrants as Grants, Grant } from "../../mygo";
import { ConfirmDialog } from "../ConfirmDialog";
import { Button } from "../ui/button";
import { SectionLabel } from "../ui/section-label";

/** Grants grouped by project, in the order they were saved. */
function byProject(grants: Grant[]): [string, Grant[]][] {
  const groups = new Map<string, Grant[]>();
  for (const grant of grants) {
    const list = groups.get(grant.workspace) ?? [];
    list.push(grant);
    groups.set(grant.workspace, list);
  }
  return [...groups];
}

/**
 * Settings → Approvals: the commands saved with "Always allow" (ADR-043),
 * by project, each with Remove. A damaged file applies nothing and offers a
 * reset that keeps it as a backup.
 */
export function ApprovalGrants() {
  const [state, setState] = useState<Grants | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      setState(await api.approvalGrants());
      setLoadError("");
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Before a focused row leaves, focus moves to the Remove button that takes
  // its place (the next one, or the previous one at the end), or to the list
  // when none is left. Moving it first keeps the settings dialog from
  // catching focus that fell to body.
  const moveFocusFrom = (index: number) => {
    const el = root.current;
    if (!el?.contains(document.activeElement)) return;
    const buttons = el.querySelectorAll<HTMLButtonElement>("[data-grant-remove]");
    (buttons[index + 1] ?? buttons[index - 1] ?? el).focus();
  };

  // Buttons stay enabled while a change runs: disabling the focused one
  // would drop focus. A second click waits for the first.
  const running = useRef(false);
  const change = async (action: () => Promise<void>, index: number) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await action();
      if (index >= 0) moveFocusFrom(index);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  const revoke = (grant: Grant, index: number) =>
    change(() => api.revokeApprovalGrant(grant), index);
  const clear = () => {
    setConfirm(false);
    return change(() => api.clearApprovalGrants(), -1);
  };

  const grants = state?.grants ?? [];
  // Each row's place in the whole list, for moveFocusFrom.
  let position = 0;
  const groups = byProject(grants).map(
    ([workspace, list]) => [workspace, list.map((grant) => ({ grant, at: position++ }))] as const,
  );
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="mt-4 outline-none"
      role="group"
      aria-labelledby="approval-grants-label"
      data-approval-grants
    >
      <div className="flex items-center justify-between gap-2">
        <SectionLabel>
          <span id="approval-grants-label">{t("Always allowed commands")}</span>
        </SectionLabel>
        {grants.length > 0 ? (
          <Button variant="ghost" size="xs" onClick={() => setConfirm(true)}>
            {t("Remove all")}
          </Button>
        ) : null}
      </div>
      <p className="mt-1 text-micro leading-4 text-faint">
        {t(
          "Always allow saves one exact package command for one trusted project: npm, pnpm, yarn, or bun install, add, or remove inside the project. Every other command asks every time, including commands that reach outside the project, global installs, and elevated, destructive, or credential commands. Removing a command applies from the next call, also in open chats.",
        )}
      </p>
      {state?.damaged ? (
        <div className="mt-1.5 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
          <p>{t("brandy could not read the saved approvals, so none of them apply.")}</p>
          <p className="mt-1 break-all font-mono text-faint">{state.damaged}</p>
          <Button variant="outline" size="xs" className="mt-1.5" onClick={() => setConfirm(true)}>
            {t("Reset saved approvals")}
          </Button>
        </div>
      ) : null}
      {loadError ? <p className="mt-1.5 text-micro leading-4 text-danger">{loadError}</p> : null}
      {state && !state.damaged && grants.length === 0 ? (
        <p className="mt-1.5 text-label text-subtle">{t("No commands are always allowed.")}</p>
      ) : null}
      {grants.length > 0 ? (
        <div className="mt-1.5 space-y-2">
          {groups.map(([workspace, list]) => (
            <section key={workspace} aria-label={pathName(workspace)}>
              <div className="text-label font-medium text-fg">{pathName(workspace)}</div>
              <div className="break-all text-micro text-faint">{workspace}</div>
              <ul className="mt-1 space-y-1">
                {list.map(({ grant, at }) => {
                  return (
                    <li
                      key={`${grant.tool}\u0000${grant.command}`}
                      className="flex items-center gap-2 rounded-md border border-border px-2 py-1"
                    >
                      <code className="min-w-0 flex-1 whitespace-pre-wrap break-all font-mono text-label text-fg">
                        {grant.tool === "bash" ? grant.command : `${grant.tool}: ${grant.command}`}
                      </code>
                      <Button
                        variant="ghost"
                        size="xs"
                        data-grant-remove
                        aria-label={t("Remove {name}", { name: grant.command })}
                        onClick={() => void revoke(grant, at)}
                      >
                        {t("Remove")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={
          state?.damaged ? t("Reset saved approvals?") : t("Remove all always allowed commands?")
        }
        message={
          state?.damaged
            ? t(
                "brandy keeps the damaged file as a backup next to it and starts an empty list. Approvals ask again until you choose Always allow.",
              )
            : t(
                "Every saved command asks again from its next call, also in open chats. This cannot be undone.",
              )
        }
        confirmLabel={state?.damaged ? t("Reset") : t("Remove all")}
        danger
        busy={busy}
        onConfirm={clear}
        finalFocus={root}
      />
    </div>
  );
}
