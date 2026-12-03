import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { Check, ChevronsUpDown } from "lucide-react";
import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";

import { cn } from "../../lib/cn";
import { isImeEnter } from "../../lib/ime";

// Shared by Combobox and Autocomplete (autocomplete.tsx) so both fields and their lists look alike.
export const comboboxInputClass =
  "h-8 w-full rounded-md border border-control bg-canvas px-2 pr-7 text-label text-fg placeholder:text-faint focus:border-brand focus-visible:outline-offset-1";
export const comboboxTriggerClass =
  "absolute inset-y-0 right-0 flex w-7 items-center justify-center rounded-r-md text-faint transition-colors hover:text-fg";
export const comboboxPopupClass =
  "flex w-[var(--anchor-width)] max-w-[var(--available-width)] flex-col overflow-hidden rounded-lg border border-border-strong bg-surface p-1 shadow-popover outline-none";
export const comboboxListClass =
  "max-h-[min(22rem,var(--available-height))] overflow-y-auto scroll-thin";
export const comboboxItemClass =
  "flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-label text-subtle outline-none select-none data-highlighted:bg-surface-2 data-highlighted:text-fg data-selected:text-fg";

/**
 * Keeps Base UI from handling a keydown that belongs to an IME composition, so the Enter that
 * confirms a candidate does not pick the highlighted item. Base UI then skips every key during
 * the composition, Escape and the arrows included; the IME owns those keys until it finishes.
 */
export function blockImeKeys(
  event: KeyboardEvent<HTMLInputElement> & {
    preventBaseUIHandler: () => void;
  },
) {
  if (isImeEnter(event)) event.preventBaseUIHandler();
}

export type ComboboxOption = {
  value: string;
  label: string;
  detail?: string;
};

/** Matches an option whose label or detail contains the query, ignoring case. */
export function comboboxFilter(option: ComboboxOption, query: string): boolean {
  return `${option.label} ${option.detail ?? ""}`.toLowerCase().includes(query.toLowerCase());
}

/** One list row: a check indicator, the label, and the detail below it. */
function ComboboxOptionItem({ option }: { option: ComboboxOption }) {
  return (
    <ComboboxPrimitive.Item value={option} className={comboboxItemClass}>
      <span className="flex w-3 shrink-0 justify-center">
        <ComboboxPrimitive.ItemIndicator className="text-brand-ink">
          <Check size={12} />
        </ComboboxPrimitive.ItemIndicator>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate">{option.label}</span>
        {option.detail ? (
          <span className="block truncate text-micro text-faint">{option.detail}</span>
        ) : null}
      </span>
    </ComboboxPrimitive.Item>
  );
}

/** A single-select combobox. Type in the field to filter the list. */
export function Combobox({
  value,
  options,
  onValueChange,
  ariaLabel,
  placeholder,
  emptyLabel,
  disabled,
  className,
  popupClassName,
  popupStart,
  onOpenChange,
}: {
  value: ComboboxOption | null;
  options: ComboboxOption[];
  onValueChange: (option: ComboboxOption) => void;
  ariaLabel: string;
  placeholder?: string;
  emptyLabel: string;
  disabled?: boolean;
  className?: string;
  popupClassName?: string;
  popupStart?: ReactNode;
  onOpenChange?: (open: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <ComboboxPrimitive.Root
      items={options}
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next);
      }}
      onOpenChange={(next) => {
        onOpenChange?.(next);
        // Select the current label so typing starts a search instead of appending to it.
        if (next) requestAnimationFrame(() => inputRef.current?.select());
      }}
      itemToStringLabel={(option) => option.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      filter={comboboxFilter}
      disabled={disabled}
    >
      <div className={cn("relative", className)}>
        <ComboboxPrimitive.Input
          ref={inputRef}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onKeyDown={blockImeKeys}
          className={comboboxInputClass}
        />
        <ComboboxPrimitive.Trigger aria-label={ariaLabel} className={comboboxTriggerClass}>
          <ChevronsUpDown size={12} />
        </ComboboxPrimitive.Trigger>
      </div>
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner sideOffset={4} className="z-[60]">
          <ComboboxPrimitive.Popup className={cn(comboboxPopupClass, popupClassName)}>
            <div className="flex min-h-0">
              {popupStart}
              <div className="min-w-0 flex-1 overflow-hidden">
                <ComboboxPrimitive.Empty className="text-center text-label text-faint">
                  <span className="block px-2 py-4">{emptyLabel}</span>
                </ComboboxPrimitive.Empty>
                <ComboboxPrimitive.List className={comboboxListClass}>
                  {(option: ComboboxOption) => (
                    <ComboboxOptionItem key={option.value} option={option} />
                  )}
                </ComboboxPrimitive.List>
              </div>
            </div>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}

/**
 * A multi-select combobox: the field searches, and each item toggles. It
 * shares Combobox's rows and filter. With `limit`, the list shows that many
 * matches and `limitLabel` says how many matched in all.
 */
export function MultiCombobox({
  values,
  options,
  onValuesChange,
  ariaLabel,
  placeholder,
  emptyLabel,
  limit,
  limitLabel,
  disabled,
  inputRef,
  open,
  onOpenChange,
  className,
}: {
  values: readonly string[];
  options: ComboboxOption[];
  onValuesChange: (values: string[]) => void;
  ariaLabel: string;
  placeholder?: string;
  emptyLabel: string;
  limit?: number;
  limitLabel?: (shown: number, total: number) => string;
  disabled?: boolean;
  inputRef?: Ref<HTMLInputElement>;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const selected = useMemo(() => {
    const chosen = new Set(values);
    return options.filter((option) => chosen.has(option.value));
  }, [options, values]);
  const matches = useMemo(
    () =>
      limit === undefined ? 0 : options.filter((option) => comboboxFilter(option, query)).length,
    [limit, options, query],
  );

  return (
    <ComboboxPrimitive.Root
      multiple
      items={options}
      value={selected}
      onValueChange={(next: ComboboxOption[]) => onValuesChange(next.map((option) => option.value))}
      inputValue={query}
      onInputValueChange={setQuery}
      open={open}
      onOpenChange={(next) => onOpenChange?.(next)}
      itemToStringLabel={(option: ComboboxOption) => option.label}
      isItemEqualToValue={(a: ComboboxOption, b: ComboboxOption) => a.value === b.value}
      filter={comboboxFilter}
      limit={limit}
      disabled={disabled}
    >
      <div className={cn("relative", className)}>
        <ComboboxPrimitive.Input
          ref={inputRef}
          aria-label={ariaLabel}
          placeholder={placeholder}
          onKeyDown={blockImeKeys}
          className={comboboxInputClass}
        />
        <ComboboxPrimitive.Trigger aria-label={ariaLabel} className={comboboxTriggerClass}>
          <ChevronsUpDown size={12} />
        </ComboboxPrimitive.Trigger>
      </div>
      <ComboboxPrimitive.Portal>
        <ComboboxPrimitive.Positioner sideOffset={4} className="z-[60]">
          <ComboboxPrimitive.Popup className={comboboxPopupClass}>
            <ComboboxPrimitive.Empty className="text-center text-label text-faint">
              <span className="block px-2 py-4">{emptyLabel}</span>
            </ComboboxPrimitive.Empty>
            <ComboboxPrimitive.List className={comboboxListClass}>
              {(option: ComboboxOption) => (
                <ComboboxOptionItem key={option.value} option={option} />
              )}
            </ComboboxPrimitive.List>
            {/* Stays mounted so screen readers announce a change of its text. */}
            <ComboboxPrimitive.Status className="border-t border-border px-2 pt-1.5 pb-1 text-micro text-faint empty:hidden">
              {limit !== undefined && limitLabel && matches > limit
                ? limitLabel(limit, matches)
                : null}
            </ComboboxPrimitive.Status>
          </ComboboxPrimitive.Popup>
        </ComboboxPrimitive.Positioner>
      </ComboboxPrimitive.Portal>
    </ComboboxPrimitive.Root>
  );
}
