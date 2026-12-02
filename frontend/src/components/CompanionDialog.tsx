import { ImagePlus, Sparkles } from "lucide-react";
import { useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";

import { AvatarError, companionAvatarAccept, readCompanionAvatar } from "../lib/companion-avatar";
import { t } from "../lib/i18n";
import type { Companion } from "../mygo";
import { CompanionAvatar } from "./CompanionAvatar";
import { Button } from "./ui/button";
import * as Dialog from "./ui/dialog-compat";
import { DialogHeader, DialogOverlay, DialogSurface } from "./ui/dialog-shell";
import { Field, Textarea, TextInput } from "./ui/field";

export function CompanionDialog({
  companion,
  onClose,
  onSave,
  onDelete,
}: {
  companion: Companion | null;
  onClose: () => void;
  onSave: (name: string, prompt: string, avatar: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(true);
  const [name, setName] = useState(companion?.name ?? "");
  const [prompt, setPrompt] = useState(companion?.prompt ?? "");
  const [avatar, setAvatar] = useState(companion?.avatar ?? "");
  const [readingAvatar, setReadingAvatar] = useState(false);
  const [avatarError, setAvatarError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  const avatarInput = useRef<HTMLInputElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const [opener] = useState(() => document.activeElement);
  const nameId = useId();
  const promptId = useId();

  async function chooseAvatar(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setReadingAvatar(true);
    setAvatarError("");
    try {
      setAvatar(await readCompanionAvatar(file));
    } catch (err) {
      setAvatarError(
        err instanceof AvatarError ? t(err.key) : err instanceof Error ? err.message : String(err),
      );
    } finally {
      setReadingAvatar(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || readingAvatar) return;
    if (!confirmDelete && (!name.trim() || !prompt.trim())) return;
    setBusy(true);
    setError("");
    try {
      if (confirmDelete && companion) await onDelete(companion.id);
      else await onSave(name, prompt, avatar);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) setOpen(false);
      }}
      onOpenChangeComplete={(next) => {
        if (!next) onClose();
      }}
    >
      <Dialog.Portal>
        <DialogOverlay />
        <DialogSurface
          width="md"
          initialFocus={nameInput}
          finalFocus={() => (opener instanceof HTMLElement && opener.isConnected ? opener : null)}
        >
          <DialogHeader
            title={t(
              confirmDelete ? "Delete companion" : companion ? "Edit companion" : "New companion",
            )}
            icon={<Sparkles size={16} aria-hidden />}
            description={
              confirmDelete
                ? t("Your chats stay in the project list but stop using this role prompt.")
                : t("Use a saved role prompt in any project.")
            }
          />
          <form className="flex min-h-0 flex-col" onSubmit={(event) => void submit(event)}>
            <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4 scroll-thin">
              {!confirmDelete ? (
                <>
                  <div
                    role="group"
                    aria-label={t("Companion avatar")}
                    className="flex flex-col gap-1.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <CompanionAvatar name={name} avatar={avatar} className="size-10" />
                      <input
                        ref={avatarInput}
                        type="file"
                        accept={companionAvatarAccept}
                        hidden
                        onChange={(event) => void chooseAvatar(event)}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy || readingAvatar}
                        onClick={() => avatarInput.current?.click()}
                      >
                        <ImagePlus aria-hidden />
                        {t("Choose avatar…")}
                      </Button>
                      {avatar ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={busy || readingAvatar}
                          onClick={() => {
                            setAvatar("");
                            setAvatarError("");
                          }}
                        >
                          {t("Remove avatar")}
                        </Button>
                      ) : null}
                    </div>
                    <p className="text-micro text-faint">{t("PNG, JPEG, or WebP · up to 8 MB")}</p>
                    {avatarError ? (
                      <p role="alert" className="text-label text-danger">
                        {avatarError}
                      </p>
                    ) : null}
                  </div>
                  <Field label={t("Companion name")} htmlFor={nameId}>
                    <TextInput
                      id={nameId}
                      ref={nameInput}
                      value={name}
                      disabled={busy}
                      onChange={(event) => setName(event.target.value)}
                      placeholder={t("e.g. Code reviewer")}
                    />
                  </Field>
                  <Field
                    label={t("Role prompt")}
                    htmlFor={promptId}
                    hint={t("Saved changes apply the next time a chat with this companion runs.")}
                  >
                    <Textarea
                      id={promptId}
                      className="min-h-36 resize-y"
                      rows={6}
                      value={prompt}
                      disabled={busy}
                      onChange={(event) => setPrompt(event.target.value)}
                      placeholder={t("Describe how this companion should respond.")}
                    />
                  </Field>
                </>
              ) : null}
              {error ? (
                <p role="alert" className="text-label text-danger">
                  {error}
                </p>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">
              {companion && !confirmDelete ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="mr-auto"
                  disabled={busy || readingAvatar}
                  onClick={() => {
                    setError("");
                    setConfirmDelete(true);
                  }}
                >
                  {t("Delete companion")}
                </Button>
              ) : null}
              {confirmDelete ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      setError("");
                      setConfirmDelete(false);
                    }}
                  >
                    {t("Cancel")}
                  </Button>
                  <Button type="submit" variant="destructive" disabled={busy}>
                    {t("Delete companion")}
                  </Button>
                </>
              ) : (
                <>
                  <Dialog.Close render={<Button type="button" variant="outline" disabled={busy} />}>
                    {t("Cancel")}
                  </Dialog.Close>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={busy || readingAvatar || !name.trim() || !prompt.trim()}
                  >
                    {t("Save")}
                  </Button>
                </>
              )}
            </div>
          </form>
        </DialogSurface>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
