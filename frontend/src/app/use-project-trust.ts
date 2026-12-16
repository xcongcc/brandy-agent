import { useCallback, useRef, useState } from "react";

import { api } from "../lib/api";
import { t } from "../lib/i18n";
import { toast } from "../lib/toast";
import type { Workspace } from "../lib/types";
import type { Info as TrustInfo } from "../mygo";

/**
 * The project trust decision and its dialog. `ensureTrust` resolves whether a
 * session may start; the backend derives the trust it passes to pi from the
 * stored decision, and this only collects that decision. `requestTrust` opens
 * the dialog from Review trust, even for a folder without pi resources,
 * because trust also decides whether brandy runs Git there.
 */
export function useProjectTrust() {
  const [trustOpen, setTrustOpen] = useState(false);
  const [trustInfo, setTrustInfo] = useState<TrustInfo | null>(null);
  const trustResolver = useRef<((decided: boolean) => void) | null>(null);
  // "git" when Review trust opened the dialog, which changes the saved-toast.
  const trustOrigin = useRef<"git" | "session">("session");
  // Bumped after every trust dialog, so the panel and the worktree dialog
  // read the project's trust again.
  const [trustRevision, setTrustRevision] = useState(0);

  const ensureTrust = useCallback(async (ws: Workspace | null) => {
    if (!ws) return true;
    try {
      const info = await api.workspaceTrust(ws.path);
      if (!info.requiresTrust) return true;
      if (info.decision === "trusted" || info.decision === "untrusted") return true;
      if (trustResolver.current) return false;
      return await new Promise<boolean>((resolve) => {
        trustResolver.current = resolve;
        setTrustInfo(info);
        setTrustOpen(true);
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, []);

  const settleTrust = useCallback((decided: boolean) => {
    const resolve = trustResolver.current;
    trustResolver.current = null;
    trustOrigin.current = "session";
    setTrustOpen(false);
    setTrustInfo(null);
    setTrustRevision((v) => v + 1);
    resolve?.(decided);
  }, []);

  // after runs once the dialog is closed, whatever was chosen.
  const requestTrust = useCallback(async (path: string, after?: () => void) => {
    try {
      if (trustResolver.current) return;
      const info = await api.workspaceTrust(path);
      if (trustResolver.current) return;
      await new Promise<boolean>((resolve) => {
        trustResolver.current = resolve;
        trustOrigin.current = "git";
        setTrustInfo(info);
        setTrustOpen(true);
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      after?.();
    }
  }, []);

  const chooseTrust = useCallback(
    async (trustedChoice: boolean) => {
      const info = trustInfo;
      if (!info) {
        settleTrust(false);
        return;
      }
      try {
        await api.setTrust(info.path, trustedChoice ? "trusted" : "untrusted");
        if (trustOrigin.current === "git" || !info.requiresTrust) {
          toast.success(
            trustedChoice
              ? t("Project trusted. brandy can now run Git in {root}.", {
                  root: info.gitRoot || info.path,
                })
              : t("Project set to untrusted. brandy will not run Git here."),
          );
        } else {
          toast.success(
            trustedChoice
              ? info.gitRoot
                ? t("Project trusted for new sessions. Git changes are shown too.")
                : t("Project trusted for new sessions")
              : t("Project set to untrusted"),
          );
        }
      } catch (err) {
        // Nothing was saved, so do not start a session as if it had been.
        toast.error(err instanceof Error ? err.message : String(err));
        settleTrust(false);
        return;
      }
      settleTrust(true);
    },
    [settleTrust, trustInfo],
  );

  /** Shows the dialog for made-up info, for the preview page's commands. */
  const previewTrust = useCallback((info: TrustInfo) => {
    setTrustInfo(info);
    setTrustOpen(true);
  }, []);

  return {
    trustOpen,
    trustInfo,
    trustRevision,
    ensureTrust,
    settleTrust,
    requestTrust,
    chooseTrust,
    previewTrust,
  };
}

export type ProjectTrust = ReturnType<typeof useProjectTrust>;
