import { useState } from "react";

import { cn } from "../lib/cn";

export function CompanionAvatar({
  name,
  avatar,
  className,
}: {
  name: string;
  avatar?: string;
  className?: string;
}) {
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase() || "?";
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full border border-brand/20 bg-brand/10 text-label font-semibold text-brand-ink",
        className,
      )}
    >
      {avatar?.startsWith("data:image/png;base64,") ? (
        <AvatarImage key={avatar} src={avatar} initial={initial} />
      ) : (
        <Initial initial={initial} />
      )}
    </span>
  );
}

/**
 * The initial is generated content, not page text, so it is not part of the
 * visible label of a control that shows the avatar (WCAG 2.5.3).
 */
function Initial({ initial }: { initial: string }) {
  return <span data-initial={initial} className="before:content-[attr(data-initial)]" />;
}

function AvatarImage({ src, initial }: { src: string; initial: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <Initial initial={initial} />
  ) : (
    <img
      src={src}
      alt=""
      draggable={false}
      className="size-full object-cover"
      onError={() => setFailed(true)}
    />
  );
}
