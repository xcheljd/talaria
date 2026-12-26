/**
 * Edits an editor is briefly holding back (e.g. the newsletter's typing
 * debounce) before they reach the store. Whoever saves the store on the way
 * out calls `flushPendingEdits()` first, so nothing is left behind no matter
 * which component unmounts first.
 */
const flushers = new Set<() => void>();

/** Register a flush callback. Returns the unregister function. */
export function registerPendingEdit(flush: () => void): () => void {
  flushers.add(flush);
  return () => {
    flushers.delete(flush);
  };
}

export function flushPendingEdits(): void {
  flushers.forEach((flush) => flush());
}
