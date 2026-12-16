import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import { toast } from "../../lib/toast";
import { Button } from "../ui/button";
import { FormSection } from "../ui/form-section";

const codes = new Set([
  "oversized_record",
  "malformed_record",
  "malformed_response",
  "response_deadline",
  "unexpected_exit",
]);

export function runtimePreview(value: unknown): string | null {
  if (!Array.isArray(value) || value.length > 128) return null;
  for (const entry of value) {
    if (typeof entry !== "string" || !codes.has(entry)) return null;
  }
  return value.join("\n");
}

export function RuntimeDiagnosticsPreview() {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const pending = useRef(false);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const generate = async () => {
    if (!active.current || pending.current) return;
    pending.current = true;
    setBusy(true);
    setPreview(null);
    setFailed(false);
    try {
      const result = runtimePreview(await api.runtimeDiagnostics());
      if (active.current) {
        setPreview(result);
        setFailed(result === null);
      }
    } catch {
      if (active.current) setFailed(true);
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };

  const copy = async () => {
    if (!active.current || pending.current || preview === null) return;
    pending.current = true;
    setBusy(true);
    try {
      await navigator.clipboard.writeText(preview);
      if (active.current) toast.success(t("Runtime diagnostics copied"));
    } catch {
      if (active.current) toast.error(t("Could not access the clipboard"));
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };

  return (
    <FormSection
      divided
      title={t("Runtime diagnostics")}
      description={t(
        "Preview up to 128 recent RPC classifications. No paths, error text, or conversation data are included.",
      )}
    >
      <Button variant="outline" disabled={busy} onClick={generate}>
        {t("Generate preview")}
      </Button>
      {failed ? (
        <p role="status" className="mt-2 text-label text-danger">
          {t("Could not generate runtime diagnostics")}
        </p>
      ) : null}
      {preview !== null ? (
        <>
          <pre
            aria-label={t("Runtime diagnostics preview")}
            className="mt-2 max-h-48 overflow-auto rounded-lg border border-border bg-canvas p-3 font-mono text-micro leading-5 text-subtle"
          >
            {preview}
          </pre>
          {preview === "" ? (
            <p className="mt-1 text-label text-faint">{t("No runtime diagnostics recorded")}</p>
          ) : null}
          <Button className="mt-2" variant="outline" disabled={busy} onClick={copy}>
            {t("Copy runtime diagnostics")}
          </Button>
        </>
      ) : null}
    </FormSection>
  );
}
