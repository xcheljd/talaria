/**
 * Edits made just before leaving a card, the page or the app must be saved:
 * a stale recipient list would send the next export to the wrong people.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from '@testing-library/react';

import { BulkEmailTools } from '@/components/promotion/BulkEmailTools';
import { useAutoSave } from '@/components/promotion/promotion-page-hooks';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  clearBulkEmailRecipientsFromIndexedDB,
  saveBulkEmailRecipientsToIndexedDB,
} from '@/lib/db';
import { registerPendingEdit } from '@/lib/pending-edits';
import { StorageKeys } from '@/lib/storage-keys';
import { usePromotionStore } from '@/stores/promotion-store';

// The stored list, as IndexedDB would hold it.
const db = vi.hoisted(() => ({ recipients: '' }));
vi.mock('@/lib/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db')>()),
  saveBulkEmailRecipientsToIndexedDB: vi.fn(async (text: string) => {
    db.recipients = text;
  }),
  clearBulkEmailRecipientsFromIndexedDB: vi.fn(async () => {
    db.recipients = '';
  }),
  getBulkEmailRecipientsFromIndexedDB: vi.fn(async () => db.recipients),
}));

const INITIAL = usePromotionStore.getState();
const savedTitle = () =>
  JSON.parse(localStorage.getItem(StorageKeys.promotionBuilderState) ?? '{}')
    .promoTitle;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  localStorage.clear();
  db.recipients = '';
  usePromotionStore.setState({ ...INITIAL, isInitializing: false }, true);
});
afterEach(() => vi.useRealTimers());

describe('recipient list', () => {
  const setup = () =>
    render(
      <TooltipProvider>
        <BulkEmailTools />
      </TooltipProvider>
    );
  const type = (value: string) =>
    fireEvent.change(screen.getByRole('textbox'), { target: { value } });

  it('keeps the new list when the card closes right away', async () => {
    db.recipients = 'old@example.com';
    usePromotionStore.getState().setBulkEmailRecipients('old@example.com');
    const { unmount } = setup();
    type('new@example.com');
    unmount();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(db.recipients).toBe('new@example.com');
  });

  it('stays cleared after Clear all right after a paste', async () => {
    setup();
    type('a@example.com');
    fireEvent.click(screen.getByRole('button', { name: /clear all/i }));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(clearBulkEmailRecipientsFromIndexedDB).toHaveBeenCalled();
    expect(db.recipients).toBe('');
  });

  it('writes nothing late that could undo a Start Over', async () => {
    setup();
    type('a@example.com');
    await act(() => vi.advanceTimersByTimeAsync(0));
    const writes = vi.mocked(saveBulkEmailRecipientsToIndexedDB).mock.calls;
    expect(writes).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(writes).toHaveLength(1);
  });
});

describe('builder auto-save', () => {
  const start = () => {
    const hook = renderHook(() => useAutoSave());
    act(() => vi.advanceTimersByTime(1000)); // let the save-on-load finish
    return hook;
  };
  const edit = (promoTitle: string) =>
    act(() => usePromotionStore.setState({ promoTitle }));

  it('saves the last edit when leaving the page', () => {
    const { unmount } = start();
    edit('Last second');
    unmount();
    expect(savedTitle()).toBe('Last second');
  });

  it('saves the last edit when the tab closes', () => {
    start();
    edit('Closing');
    window.dispatchEvent(new Event('pagehide'));
    expect(savedTitle()).toBe('Closing');
  });

  it('includes edits an editor is still holding', () => {
    const { unmount } = start();
    const unregister = registerPendingEdit(() =>
      usePromotionStore.setState({ promoTitle: 'Held back' })
    );
    unmount();
    unregister();
    expect(savedTitle()).toBe('Held back');
  });

  it('writes nothing on leaving when nothing changed', () => {
    // Another tab may have saved newer work since.
    const { unmount } = start();
    localStorage.setItem(
      StorageKeys.promotionBuilderState,
      '{"promoTitle":"Other tab"}'
    );
    unmount();
    expect(savedTitle()).toBe('Other tab');
  });

  it('never saves half-loaded state', () => {
    const { unmount } = start();
    edit('Edited');
    localStorage.setItem(
      StorageKeys.promotionBuilderState,
      '{"promoTitle":"Snapshot"}'
    );
    act(() => usePromotionStore.setState({ isInitializing: true }));
    unmount();
    expect(savedTitle()).toBe('Snapshot');
  });
});
