import * as Dialog from "@/components/ui/dialog-compat";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogOverlay, DialogSurface } from "@/components/ui/dialog-shell";
import { Field, TextInput } from "@/components/ui/field";
import { useEffect, useId, useRef, useState } from "react";

import { t } from "../lib/i18n";
import { isImeEnter } from "../lib/ime";

export function RenameDialog({
  open,
  onOpenChange,
  initial,
  placeholder,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** pi's explicit name; "" for an unnamed session. */
  initial: string;
  /** The title shown for an unnamed session; it is never a value to save. */
  placeholder?: string;
  onSave: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) setName(initial);
  }, [open, initial]);

  const save = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onSave(name);
      onOpenChange(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface width="sm" initialFocus={input}>
          <DialogHeader
            title={t("Rename session")}
            description={t("The name appears in pi's session selector and brandy.")}
            closeLabel={t("Close rename dialog")}
          />
          <div className="px-5 py-4">
            <Field label={t("Session name")} htmlFor={inputId}>
              <TextInput
                id={inputId}
                ref={input}
                value={name}
                placeholder={placeholder}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isImeEnter(e)) void save();
                }}
              />
            </Field>
            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="md">
                  {t("Cancel")}
                </Button>
              </Dialog.Close>
              <Button
                variant="primary"
                size="md"
                disabled={!name.trim() || busy}
                onClick={() => void save()}
              >
                {t("Save")}
              </Button>
            </div>
          </div>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
