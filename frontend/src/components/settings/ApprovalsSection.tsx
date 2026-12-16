import { useState } from "react";

import { cn } from "../../lib/cn";
import { t } from "../../lib/i18n";
import { PERMISSION_MODES, permissionModeOf, type Bootstrap } from "../../lib/types";
import { ConfirmDialog } from "../ConfirmDialog";
import {
  fullAccessWarning,
  permissionModeDescription,
  permissionModeLabel,
} from "../PermissionChip";
import { Button } from "../ui/button";
import { CheckboxField } from "../ui/checkbox";
import { FormSection } from "../ui/form-section";
import { SectionLabel } from "../ui/section-label";
import { ApprovalGrants } from "./ApprovalGrants";
import type { SavePreferences } from "./types";

export function ApprovalsSection({
  boot,
  savePref,
}: {
  boot: Bootstrap;
  savePref: SavePreferences;
}) {
  // Full access as the default asks first; the other modes save at once.
  const [confirmFull, setConfirmFull] = useState(false);
  return (
    <FormSection
      title={t("Approvals")}
      description={t(
        "brandy can ask before destructive or out-of-workspace actions. It never replaces an existing guard unless you enable it here.",
      )}
    >
      <SectionLabel>{t("Default for new sessions")}</SectionLabel>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {PERMISSION_MODES.map((value) => (
          <Button
            key={value}
            variant="outline"
            aria-pressed={boot.settings.permissions.policy === value}
            onClick={() => {
              if (value !== "allow") void savePref({ policy: value });
              else if (boot.settings.permissions.policy !== value) setConfirmFull(true);
            }}
            className={cn(
              "font-normal",
              boot.settings.permissions.policy === value
                ? "border-brand/40 bg-brand-soft text-brand-ink hover:bg-brand-soft"
                : "border-border text-subtle hover:text-fg",
            )}
          >
            {permissionModeLabel(value)}
          </Button>
        ))}
      </div>
      <p className="mt-1.5 text-micro leading-4 text-faint">
        {permissionModeDescription(permissionModeOf(boot.settings.permissions.policy) ?? "smart")}{" "}
        {t(
          "Each session keeps its own mode; change it with the shield button next to Plan in the composer.",
        )}
      </p>
      <ConfirmDialog
        open={confirmFull}
        onOpenChange={setConfirmFull}
        title={t("Start new sessions with Full access?")}
        message={fullAccessWarning(t("New sessions will start with Full access."))}
        confirmLabel={t("Use Full access")}
        danger
        onConfirm={() => {
          setConfirmFull(false);
          void savePref({ policy: "allow" });
        }}
      />
      <CheckboxField
        checked={boot.guard.active}
        onCheckedChange={(checked) =>
          void savePref({ guardDisabled: !checked, guardForce: checked })
        }
        className="mt-2.5 flex items-start gap-2 text-label leading-4 text-subtle"
        checkboxClassName="mt-0.5"
        ariaLabel={t("Use brandy approvals")}
      >
        <span>
          {t("Use brandy approvals")}
          <span className="block text-micro text-faint">
            {boot.guard.detected.length
              ? t(
                  "Another guard is present ({names}); built-in approvals stay off unless enabled.",
                  { names: boot.guard.detected.join(", ") },
                )
              : t(
                  "Destructive shell commands, sensitive files, and edits outside the project ask first.",
                )}{" "}
            {t("Changes apply to sessions started afterwards.")}
          </span>
        </span>
      </CheckboxField>
      {boot.guard.detected.length > 0 ? (
        <p className="mt-1.5 rounded-md border border-warning/25 bg-warning/5 px-2 py-1.5 text-micro leading-4 text-warning">
          {t("Detected: {names}. Both guards are never enabled by default.", {
            names: boot.guard.detected.join(", "),
          })}
        </p>
      ) : null}
      <ApprovalGrants />
    </FormSection>
  );
}
