import { ContextMenu as Primitive } from "@base-ui/react/context-menu";
import type { ReactNode } from "react";

export const ContextMenu = Primitive.Root;
export const ContextMenuTrigger = Primitive.Trigger;

export function ContextMenuContent({ children }: { children: ReactNode }) {
  return (
    <Primitive.Portal>
      <Primitive.Positioner className="z-50 outline-none">
        <Primitive.Popup className="min-w-36 rounded-lg border border-border-strong bg-surface p-1 shadow-dialog outline-none">
          <Primitive.Group>{children}</Primitive.Group>
        </Primitive.Popup>
      </Primitive.Positioner>
    </Primitive.Portal>
  );
}

export function ContextMenuItem(props: Omit<Primitive.Item.Props, "className">) {
  return (
    <Primitive.Item
      className="flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-label outline-none select-none data-highlighted:bg-surface-2"
      {...props}
    />
  );
}
