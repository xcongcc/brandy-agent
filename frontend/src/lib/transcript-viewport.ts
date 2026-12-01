const BOTTOM_THRESHOLD = 100;

export function bindTranscriptViewport(
  viewport: HTMLElement,
  content: HTMLElement,
  onFollowingChange: (following: boolean) => void,
) {
  const document = viewport.ownerDocument;
  let following = true;
  let lastTop = viewport.scrollTop;
  let pressedPointer: number | null = null;
  let selecting = false;

  const setFollowing = (next: boolean) => {
    if (next === following) return;
    following = next;
    onFollowingChange(next);
  };

  const bottomOffset = () => Math.max(0, viewport.scrollHeight - viewport.clientHeight);

  const sampleScroll = () => {
    const top = viewport.scrollTop;
    const bottom = bottomOffset();
    // Layout can clamp the previous offset to a new bottom without reader input.
    const moved = top !== Math.min(lastTop, bottom);
    lastTop = top;
    if (moved) setFollowing(bottom - top <= BOTTOM_THRESHOLD);
  };

  const scrollToBottom = () => {
    const bottom = bottomOffset();
    if (bottom - viewport.scrollTop > 1) viewport.scrollTop = bottom;
    lastTop = viewport.scrollTop;
  };

  const isSelecting = () => {
    if (pressedPointer !== null) return true;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) return false;
    for (let i = 0; i < selection.rangeCount; i++) {
      if (selection.getRangeAt(i).intersectsNode(content)) return true;
    }
    return false;
  };

  const reconcile = () => {
    // A manual scroll may already have moved the viewport before its event arrives.
    sampleScroll();
    selecting = isSelecting();
    if (following && !selecting) scrollToBottom();
  };

  const onSelectionChange = () => {
    const wasSelecting = selecting;
    selecting = isSelecting();
    if (wasSelecting && !selecting) reconcile();
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return;
    pressedPointer = event.pointerId;
    selecting = true;
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (event.pointerId !== pressedPointer) return;
    pressedPointer = null;
    onSelectionChange();
  };

  const onBlur = () => {
    pressedPointer = null;
    onSelectionChange();
  };

  content.addEventListener("pointerdown", onPointerDown, true);
  document.addEventListener("pointerup", onPointerEnd, true);
  document.addEventListener("pointercancel", onPointerEnd, true);
  document.addEventListener("selectionchange", onSelectionChange);
  window.addEventListener("blur", onBlur);
  viewport.addEventListener("scroll", sampleScroll, { passive: true });

  const observer = new ResizeObserver(reconcile);
  observer.observe(viewport);
  observer.observe(content);
  reconcile();

  return {
    adjustScroll(write: () => void) {
      sampleScroll();
      write();
      lastTop = viewport.scrollTop;
    },
    scrollToLatest() {
      setFollowing(true);
      scrollToBottom();
    },
    disconnect() {
      observer.disconnect();
      viewport.removeEventListener("scroll", sampleScroll);
      content.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerEnd, true);
      document.removeEventListener("pointercancel", onPointerEnd, true);
      document.removeEventListener("selectionchange", onSelectionChange);
      window.removeEventListener("blur", onBlur);
    },
  };
}
