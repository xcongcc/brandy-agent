import { Check, ShieldAlert, ShieldCheck, ShieldHalf, ShieldOff } from "lucide-react";
import { useState } from "react";

import * as Menu from "@/components/ui/menu-compat";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "../lib/cn";
import { t } from "../lib/i18n";
import type { PermissionOff } from "../lib/permission-mode";
import { PERMISSION_MODES, type PermissionPolicy } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

export function permissionModeLabel(mode: PermissionPolicy): string {
  if (mode === "allow") return t("Full access");
  if (mode === "auto") return t("Auto");
  return t("Default");
}

export function permissionModeDescription(mode: PermissionPolicy): string {
  if (mode === "allow") return t("No built-in approval prompts.");
  if (mode === "auto") {
    return t(
      "An AI check approves low-risk calls; high-risk or unclear calls, and calls it cannot check, ask you.",
    );
  }
  return t("Asks before risky commands, sensitive files, and changes outside the project.");
}

const MODE_ICONS = { smart: ShieldCheck, auto: ShieldHalf, allow: ShieldAlert };

/** The risk text shown before Full access is chosen, after a one-line lead. */
export function fullAccessWarning(lead: string): string {
  return [
    lead,
    t("brandy will not ask before shell commands, file edits, or reads of credential files."),
    t("Plan mode and project trust stay as they are."),
    t("This is not a sandbox: tools run with your account's permissions."),
  ].join("\n\n");
}

/**
 * The composer control for a session's permission mode. Choosing Full access
 * asks for confirmation every time; Default applies at once. Without a mode,
 * built-in approvals are off and the chip only explains where to change that.
 *
 * Only Full access is named in the toolbar, and only at composer stages 0 and
 * 1: it is the one mode that never asks. Default, Auto, and the off states are
 * a bare shield at every width; their name is in the `aria-label` and the
 * tooltip.
 */
export function PermissionChip({
  mode,
  off,
  disabled,
  stage,
  onChange,
}: {
  mode?: PermissionPolicy;
  off?: PermissionOff;
  disabled?: boolean;
  /** The composer width stage (0, 1, or 2). */
  stage: number;
  onChange?: (mode: PermissionPolicy) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const iconOnly = mode !== "allow" || stage === 2;
  const chip =
    "flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-label transition-colors";

  if (!mode) {
    const label = off === "other-guard" ? t("Other guard") : t("Approvals off");
    return (
      <Tooltip>
        <TooltipTrigger
          render={<button type="button" aria-disabled="true" />}
          aria-label={label}
          className={cn(chip, "cursor-default text-faint")}
        >
          <ShieldOff aria-hidden="true" size={12} />
        </TooltipTrigger>
        <TooltipContent>
          <span className="block font-medium">{label}</span>
          {off === "other-guard"
            ? t("Another guard handles approvals. Change this in Settings → Approvals.")
            : t("Built-in approvals are off. Change this in Settings → Approvals.")}
        </TooltipContent>
      </Tooltip>
    );
  }

  const label = permissionModeLabel(mode);
  const Icon = MODE_ICONS[mode];
  return (
    <>
      <Menu.Root>
        <Tooltip>
          <TooltipTrigger
            render={<Menu.Trigger disabled={disabled} />}
            aria-label={iconOnly ? label : undefined}
            data-permission-mode={mode}
            className={cn(
              chip,
              mode === "allow"
                ? "bg-warning/10 text-warning hover:bg-warning/15"
                : "text-subtle hover:bg-surface-2 hover:text-fg",
            )}
          >
            <Icon aria-hidden="true" size={12} />
            {iconOnly ? null : label}
          </TooltipTrigger>
          <TooltipContent>
            <span className="block font-medium">{label}</span>
            {t("Permissions for this session")}
          </TooltipContent>
        </Tooltip>
        <Menu.Content
          align="start"
          className="z-50 w-64 rounded-lg border border-border-strong bg-surface p-1 shadow-popover"
        >
          <Menu.RadioGroup
            value={mode}
            onValueChange={(next: PermissionPolicy) => {
              if (next === mode) return;
              if (next === "allow") setConfirming(true);
              else onChange?.(next);
            }}
          >
            {PERMISSION_MODES.map((value) => (
              <Menu.RadioItem
                key={value}
                value={value}
                className="flex cursor-default items-start gap-2 rounded-md px-2 py-1.5 text-subtle outline-none data-[highlighted]:bg-surface-2 data-[highlighted]:text-fg"
              >
                <span className="mt-0.5 flex size-3 shrink-0 items-center justify-center">
                  <Menu.RadioItemIndicator>
                    <Check size={12} />
                  </Menu.RadioItemIndicator>
                </span>
                <span className="min-w-0">
                  <span
                    className={cn(
                      "block text-label",
                      value === "allow" ? "text-warning" : "text-fg",
                    )}
                  >
                    {permissionModeLabel(value)}
                  </span>
                  <span className="block text-micro leading-4 text-faint">
                    {permissionModeDescription(value)}
                  </span>
                </span>
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.Content>
      </Menu.Root>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("Use Full access in this session?")}
        message={fullAccessWarning(t("Tool calls in this session will run without asking."))}
        confirmLabel={t("Use Full access")}
        danger
        onConfirm={() => {
          setConfirming(false);
          onChange?.("allow");
        }}
      />
    </>
  );
}
