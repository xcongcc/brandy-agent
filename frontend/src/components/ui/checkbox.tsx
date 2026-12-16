import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check, Minus } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/cn";

const box =
  "flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-control bg-canvas text-brand-fg transition-colors";

export function Checkbox({
  checked,
  indeterminate,
  onCheckedChange,
  disabled,
  className,
  ariaLabel,
  tabIndex,
  target,
}: {
  checked: boolean;
  /** Some, not all, of the choices it stands for are checked. */
  indeterminate?: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  /** -1 when an enclosing item carries the checked state and the focus. */
  tabIndex?: number;
  /**
   * Makes the control a 24 px target around the same box, for a checkbox
   * that stands on its own next to other controls (WCAG 2.5.8).
   */
  target?: boolean;
}) {
  const indicator = (
    <CheckboxPrimitive.Indicator className="data-unchecked:hidden">
      {indeterminate ? <Minus size={10} strokeWidth={3} /> : <Check size={10} strokeWidth={3} />}
    </CheckboxPrimitive.Indicator>
  );
  return (
    <CheckboxPrimitive.Root
      checked={checked}
      indeterminate={indeterminate}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      {...(tabIndex !== undefined && { tabIndex })}
      className={cn(
        target
          ? "group flex size-6 shrink-0 items-center justify-center rounded-md data-disabled:opacity-40"
          : cn(
              box,
              "data-checked:border-brand data-checked:bg-brand data-indeterminate:border-brand data-indeterminate:bg-brand disabled:opacity-40",
            ),
        className,
      )}
    >
      {target ? (
        <span
          className={cn(
            box,
            "group-data-checked:border-brand group-data-checked:bg-brand group-data-indeterminate:border-brand group-data-indeterminate:bg-brand",
          )}
        >
          {indicator}
        </span>
      ) : (
        indicator
      )}
    </CheckboxPrimitive.Root>
  );
}

/** A checkbox with its label in one row; a click anywhere in the row toggles it. */
export function CheckboxField({
  checked,
  indeterminate,
  onCheckedChange,
  disabled,
  className,
  ariaLabel,
  checkboxClassName,
  children,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
  ariaLabel: string;
  checkboxClassName?: string;
  children: ReactNode;
}) {
  return (
    <label
      className={className}
      onClick={(event) => {
        if ((event.target as Element).closest("[role=checkbox]")) return;
        event.preventDefault();
        event.currentTarget.querySelector<HTMLElement>("[role=checkbox]")?.focus();
        if (!disabled) onCheckedChange(!checked);
      }}
    >
      <Checkbox
        checked={checked}
        indeterminate={indeterminate}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        ariaLabel={ariaLabel}
        className={checkboxClassName}
      />
      {children}
    </label>
  );
}
