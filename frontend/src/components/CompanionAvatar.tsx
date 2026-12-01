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
        <AvatarImage key={avatar} src={avatar} fallback={initial} />
      ) : (
        initial
      )}
    </span>
  );
}

function AvatarImage({ src, fallback }: { src: string; fallback: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    fallback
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
