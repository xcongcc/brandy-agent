const BOTTOM_THRESHOLD = 100;
/** Time constant of the follow glide: about 63% of the gap closes per this many ms. */
const FOLLOW_MS = 60;
/** A frame gap longer than this (a hidden window, a stall) is not eased over. */
const MAX_FRAME_MS = 100;

function reducedMotion(): boolean {
  return typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * Keeps the transcript at the latest output while the reader follows it, and
 * publishes the viewport's visible height as `--transcript-height`.
 *
 * Output that grows while the reader follows is followed with a glide, at
 * most one scroll write per animation frame, instead of a jump per line
 * (#301). A gap taller than the viewport, and every gap with reduced motion,
 * is closed at once. A reader who scrolls away during the glide stops it.
 *
 * The height is `clientHeight`, which is zoomed CSS px in Chrome and WebKit
 * (P-076), so descendants can size against the visible transcript instead of
 * viewport units. It is written only when it changes, so streamed content that
 * resizes the observed content does not touch the style. Call `remeasure()`
 * after an interface size change: WebKit may not report a zoom-only change to
 * a ResizeObserver. `reveal()` scrolls to content the reader asked for and
 * stops following.
 */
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

  let frame: number | null = null;
  let lastFrame = 0;
  const stopGlide = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    lastFrame = 0;
  };
  const glide = (now: number) => {
    frame = null;
    // The reader may have scrolled since the previous write.
    sampleScroll();
    const top = viewport.scrollTop;
    const bottom = bottomOffset();
    const gap = bottom - top;
    if (!following || selecting || gap <= 1) {
      lastFrame = 0;
      return;
    }
    const dt = lastFrame ? Math.min(now - lastFrame, MAX_FRAME_MS) : 16;
    lastFrame = now;
    const step = Math.ceil(gap * (1 - Math.exp(-dt / FOLLOW_MS)));
    const snap = reducedMotion() || gap > viewport.clientHeight || gap - step <= 1;
    viewport.scrollTop = snap ? bottom : top + step;
    lastTop = viewport.scrollTop;
    if (bottomOffset() - viewport.scrollTop > 1) frame = requestAnimationFrame(glide);
    else lastFrame = 0;
  };
  const followLatest = () => {
    if (frame === null && bottomOffset() - viewport.scrollTop > 1) {
      frame = requestAnimationFrame(glide);
    }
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

  let publishedHeight: number | null = null;
  const publishHeight = () => {
    const height = viewport.clientHeight;
    if (height === publishedHeight) return;
    publishedHeight = height;
    viewport.style.setProperty("--transcript-height", `${height}px`);
  };

  const reconcile = (smooth: boolean) => {
    publishHeight();
    // A manual scroll may already have moved the viewport before its event arrives.
    sampleScroll();
    selecting = isSelecting();
    if (!following || selecting) return;
    if (smooth) {
      followLatest();
    } else {
      stopGlide();
      scrollToBottom();
    }
  };
  const onResize = () => reconcile(true);

  const onSelectionChange = () => {
    const wasSelecting = selecting;
    selecting = isSelecting();
    if (wasSelecting && !selecting) reconcile(true);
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

  const observer = new ResizeObserver(onResize);
  observer.observe(viewport);
  observer.observe(content);
  reconcile(false);

  return {
    adjustScroll(write: () => void) {
      sampleScroll();
      write();
      lastTop = viewport.scrollTop;
    },
    /**
     * Writes a scroll position the reader asked for, such as a find result.
     * It leaves follow mode first, so later output does not pull the view
     * back to the latest message.
     */
    reveal(write: () => void) {
      sampleScroll();
      setFollowing(false);
      stopGlide();
      write();
      lastTop = viewport.scrollTop;
    },
    remeasure() {
      reconcile(false);
    },
    /**
     * Reads the offset after the page changed the content, before the next
     * frame. A list that shrinks clamps the offset to its new bottom, and it
     * can grow again before the scroll event of the clamp arrives; read then,
     * the clamp would look like the reader scrolling up (P-111).
     */
    contentChanged() {
      sampleScroll();
    },
    scrollToLatest() {
      setFollowing(true);
      stopGlide();
      scrollToBottom();
    },
    disconnect() {
      stopGlide();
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
