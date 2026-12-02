import { Autocomplete as AutocompletePrimitive } from "@base-ui/react/autocomplete";
import { ChevronsUpDown } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/cn";
import {
  blockImeKeys,
  comboboxInputClass,
  comboboxItemClass,
  comboboxListClass,
  comboboxPopupClass,
  comboboxTriggerClass,
} from "./combobox";

function matches(suggestions: readonly string[], query: string | null): readonly string[] {
  if (!query) return suggestions;
  const needle = query.toLowerCase();
  return suggestions.filter((item) => item.toLowerCase().includes(needle));
}

/**
 * A free-text field with a list of suggestions: the value is any string, and picking a
 * suggestion only fills it in. Opening the list with the trigger or Down shows every
 * suggestion; typing filters them. Escape closes the list and never clears the field.
 */
export function Autocomplete({
  value,
  suggestions,
  onValueChange,
  ariaLabel,
  placeholder,
  disabled,
  className,
  inputClassName,
  spellCheck,
}: {
  value: string;
  suggestions: readonly string[];
  onValueChange: (value: string) => void;
  ariaLabel: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  spellCheck?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // The typed text that filters the list; null shows every suggestion.
  const [query, setQuery] = useState<string | null>(null);
  const filtered = matches(suggestions, query);

  return (
    <AutocompletePrimitive.Root
      items={suggestions}
      filteredItems={filtered}
      value={value}
      // `open` is controlled so the list counts as closed when nothing matches: aria-expanded
      // turns false and no empty popup is left behind. A custom value is valid, so there is no
      // "nothing found" row. Base UI would otherwise keep the popup open and expect CSS to hide it.
      open={open && filtered.length > 0}
      onOpenChange={(next, details) => {
        if (details.reason === "input-change") {
          // Typing opens the list after the value change; stay closed when the text matches nothing.
          const typed = (details.event.target as HTMLInputElement).value;
          setOpen(next && matches(suggestions, typed).length > 0);
          return;
        }
        setOpen(next);
        setQuery(null);
      }}
      onValueChange={(next, details) => {
        // With the list closed, Base UI clears the field on Escape. Keep the value and let the
        // key reach the enclosing dialog. The query stays too, so no list opens on its own.
        if (details.reason === "escape-key") {
          details.cancel();
          return;
        }
        if (details.reason === "input-change") {
          setQuery(next);
          // Base UI sees the list as closed while nothing matches and reports no close later
          // (Escape, Tab, autofill), so keep the local state closed; otherwise a later query
          // change would show the list without the user asking for it.
          if (matches(suggestions, next).length === 0) setOpen(false);
        } else {
          setQuery(null);
        }
        onValueChange(next);
      }}
      disabled={disabled}
    >
      <div className={cn("relative", className)}>
        <AutocompletePrimitive.Input
          aria-label={ariaLabel}
          placeholder={placeholder}
          spellCheck={spellCheck}
          onKeyDown={blockImeKeys}
          className={cn(comboboxInputClass, inputClassName)}
        />
        <AutocompletePrimitive.Trigger aria-label={ariaLabel} className={comboboxTriggerClass}>
          <ChevronsUpDown size={12} />
        </AutocompletePrimitive.Trigger>
      </div>
      <AutocompletePrimitive.Portal>
        <AutocompletePrimitive.Positioner sideOffset={4} className="z-[60]">
          <AutocompletePrimitive.Popup className={comboboxPopupClass}>
            <AutocompletePrimitive.List className={comboboxListClass}>
              {(item: string) => (
                <AutocompletePrimitive.Item key={item} value={item} className={comboboxItemClass}>
                  <span className="min-w-0 flex-1 truncate">{item}</span>
                </AutocompletePrimitive.Item>
              )}
            </AutocompletePrimitive.List>
          </AutocompletePrimitive.Popup>
        </AutocompletePrimitive.Positioner>
      </AutocompletePrimitive.Portal>
    </AutocompletePrimitive.Root>
  );
}
