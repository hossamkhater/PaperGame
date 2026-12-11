/**
 * Returns true on desktop/laptop devices with a fine pointer and sufficient width
 * for comfortable 2-player local split-screen gameplay.
 */
export function isTwoPlayerSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const finePointer =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: fine)').matches
      : true;
  return finePointer && window.innerWidth >= 768;
}
