import * as React from "react";
import { cn } from "../../lib/cn";

function MessageGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-group"
      className={cn("flex min-w-0 flex-col gap-2", className)}
      {...props}
    />
  );
}

/**
 * One message as an article named by a visually hidden heading, so a screen
 * reader can tell who wrote it and move between messages by heading.
 */
function Message({
  className,
  align = "start",
  label,
  children,
  ...props
}: React.ComponentProps<"article"> & { align?: "start" | "end"; label: string }) {
  const headingId = React.useId();
  return (
    <article
      data-slot="message"
      data-align={align}
      aria-labelledby={headingId}
      className={cn(
        "group/message relative flex w-full min-w-0 gap-2 text-body-lg data-[align=end]:flex-row-reverse",
        className,
      )}
      {...props}
    >
      {/* Not selectable, so copying a stretch of the chat does not pick it up. */}
      <h2 id={headingId} className="sr-only select-none">
        {label}
      </h2>
      {children}
    </article>
  );
}

function MessageAvatar({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-avatar"
      className={cn(
        "flex w-fit min-w-8 shrink-0 items-center justify-center self-end overflow-hidden rounded-full bg-surface-2 group-has-data-[slot=message-footer]/message:-translate-y-8",
        className,
      )}
      {...props}
    />
  );
}

function MessageContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-content"
      className={cn(
        "flex w-full min-w-0 flex-col gap-2.5 wrap-break-word group-data-[align=end]/message:*:data-slot:self-end",
        className,
      )}
      {...props}
    />
  );
}

function MessageHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-header"
      className={cn(
        "flex max-w-full min-w-0 items-center px-3 text-label font-medium text-subtle group-has-data-[variant=ghost]/message:px-0",
        className,
      )}
      {...props}
    />
  );
}

function MessageFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="message-footer"
      className={cn(
        "flex max-w-full min-w-0 items-center px-3 text-label font-medium text-subtle group-has-data-[variant=ghost]/message:px-0 group-data-[align=end]/message:justify-end",
        className,
      )}
      {...props}
    />
  );
}

export { MessageGroup, Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader };
