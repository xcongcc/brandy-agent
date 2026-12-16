import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { Plus } from "lucide-react";

import { isImeEnter } from "../../lib/ime";

/** A path or package source field with its Add button; Enter adds, except an IME confirmation. */
export function PathForm({
  value,
  onChange,
  label,
  placeholder,
  button,
  busy,
  onAdd,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  button: string;
  busy: boolean;
  onAdd: () => void;
}) {
  return (
    <div className="mt-1.5 flex gap-1.5">
      <TextInput
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !isImeEnter(e)) onAdd();
        }}
        aria-label={label}
        placeholder={placeholder}
        className="min-w-0 flex-1 font-mono text-label"
        spellCheck={false}
      />
      <Button size="sm" disabled={busy || !value.trim()} onClick={onAdd}>
        <Plus size={11} />
        {button}
      </Button>
    </div>
  );
}
