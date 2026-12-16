import { cn } from "../../lib/cn";
import type { ComponentProps, ReactNode } from "react";

const controlClass =
  "w-full rounded-md border border-control bg-canvas px-2.5 text-body text-fg transition-colors placeholder:text-faint focus:border-brand focus-visible:outline-offset-1 disabled:opacity-60";

export function Field({
  label,
  hint,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-label font-medium text-subtle">
        {label}
      </label>
      {children}
      {hint ? <p className="text-micro leading-4 text-faint">{hint}</p> : null}
    </div>
  );
}

/**
 * A compact settings field: the label text above its control, both inside one
 * `<label>`, so the control is named by the text without an id.
 */
export function StackedField({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex flex-col gap-1 text-micro text-subtle", className)}>
      {label}
      {children}
    </label>
  );
}

/** A settings field with the label text before its control on one row, inside one `<label>`. */
export function InlineField({
  label,
  children,
  className,
}: {
  label: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn("flex items-center gap-2", className)}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export function TextInput({ className, ...props }: ComponentProps<"input">) {
  return <input data-slot="text-input" className={cn(controlClass, "h-8", className)} {...props} />;
}

export function Textarea({ className, ...props }: ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(controlClass, "py-2 leading-5", className)}
      {...props}
    />
  );
}
