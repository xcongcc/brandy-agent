/**
 * Reports whether a keydown belongs to an input method composition, such as the Enter that
 * confirms a Chinese or Japanese candidate. Check it before treating Enter as submit.
 *
 * Some WebViews (WebKit) end the composition before the confirming keydown, so `isComposing`
 * is already false; that keydown still carries the IME keyCode 229.
 */
export function isImeEnter(event: { nativeEvent: KeyboardEvent }): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}
