/**
 * Version History storage: saved copies of the promotion state in localStorage.
 * A copy lists its PDFs by id only; the files themselves live in IndexedDB and
 * must stay there for as long as a copy uses them (see `snapshotPDFIds`).
 */

import { StorageKeys } from '@/lib/storage-keys';

// ===== Types =====

export interface Snapshot {
  id: string;
  name: string;
  timestamp: string;
  auto: boolean;
  /** Serialized promotion state JSON */
  data: string;
  /** Quick summary of what was in the state */
  summary: string;
}

// ===== Constants =====

export const MAX_SNAPSHOTS = 20;

// ===== Helpers =====

export function loadSnapshots(): Snapshot[] {
  try {
    const raw = localStorage.getItem(StorageKeys.promotionVersionHistory);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

/** Persist snapshots to localStorage. Returns false on failure (e.g. quota). */
export function persistSnapshots(snapshots: Snapshot[]): boolean {
  try {
    localStorage.setItem(
      StorageKeys.promotionVersionHistory,
      JSON.stringify(snapshots)
    );
    return true;
  } catch (error) {
    console.warn('Failed to persist version history snapshots:', error);
    return false;
  }
}

/**
 * Add a version (newest first) and trim the list. Versions the user named come
 * first: they take up to MAX_SNAPSHOTS places and auto-saves share what is
 * left. The newest auto-save always stays, as a safety net.
 */
export function addSnapshot(
  snapshot: Snapshot,
  existing: Snapshot[]
): Snapshot[] {
  const all = [snapshot, ...existing];
  const named = all.filter((s) => !s.auto).slice(0, MAX_SNAPSHOTS);
  const autos = all
    .filter((s) => s.auto)
    .slice(0, Math.max(1, MAX_SNAPSHOTS - named.length));
  const keep = new Set([...named, ...autos]);
  return all.filter((s) => keep.has(s));
}

export function buildSummary(data: string): string {
  try {
    const state = JSON.parse(data);
    const parts: string[] = [];
    if (state.promoDateRange) parts.push(state.promoDateRange);
    if (state.promoTitle) parts.push(state.promoTitle);
    const entryCount = state.promotionEntries?.length ?? 0;
    if (entryCount > 0) parts.push(`${entryCount} entries`);
    const hasNewsletter =
      state.newsletterBody &&
      state.newsletterBody.trim() !== '' &&
      state.newsletterBody.trim() !== '<p></p>';
    if (hasNewsletter) parts.push('newsletter');
    return parts.join(' · ') || 'Empty state';
  } catch {
    return 'Unknown state';
  }
}

/** Ids of every PDF a saved version uses. Their files must not be deleted. */
export function snapshotPDFIds(): Set<string> {
  const ids = new Set<string>();
  for (const snapshot of loadSnapshots()) {
    try {
      const state = JSON.parse(snapshot.data);
      for (const pdf of state.attachedPDFs ?? []) ids.add(pdf.id);
    } catch {
      // An unreadable version can't be restored, so it needs no files
    }
  }
  return ids;
}
