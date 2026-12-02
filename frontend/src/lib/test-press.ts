import { act } from "react";

/**
 * Presses a Base UI menu or select trigger with the mouse in a test, in the
 * order a browser sends the events: pointerdown, mousedown, mouseup, click.
 *
 * Base UI opens these popups one animation frame after a mouse `mousedown`
 * and ignores the `click` that ends the same press. The press therefore waits
 * for that frame inside `act`. A press without `pointerdown` would open the
 * popup twice, at once from `click` and again from the frame; when the frame
 * runs after a later step has closed the popup, it reopens it.
 */
export async function pressWithMouse(el: HTMLElement) {
  await act(async () => {
    el.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
    );
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  });
}
