/**
 * A download the user cancels in the desktop Save As dialog must not be
 * reported as finished. In the browser saveBlob always returns null, so there
 * null still means success.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { toast } from 'sonner';

import {
  selectPreviewStore,
  usePreviewActions,
} from '@/components/promotion/usePreviewActions';
import { isInTauri, saveBlob } from '@/lib/file-save';
import { usePromotionStore } from '@/stores/promotion-store';

vi.mock('@/lib/file-save', () => ({
  saveBlob: vi.fn(),
  getSaveAsDialog: () => true,
  pickFolder: vi.fn(),
  isInTauri: vi.fn(),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const actions = [
  'handleDownloadDraft',
  'handleDownloadHTML',
  'handleExportConfig',
] as const;

describe('preview downloads', () => {
  beforeEach(() => vi.clearAllMocks());

  const run = async (
    action: (typeof actions)[number],
    desktop: boolean,
    path: string | null
  ) => {
    vi.mocked(isInTauri).mockReturnValue(desktop);
    vi.mocked(saveBlob).mockResolvedValue(path);
    const { result } = renderHook(() =>
      usePreviewActions(
        '<p>Hi</p>',
        selectPreviewStore(usePromotionStore.getState())
      )
    );
    await act(() => result.current[action]());
    expect(saveBlob).toHaveBeenCalledOnce();
  };

  it.each(actions)('%s stays quiet when Save As is cancelled', async (a) => {
    await run(a, true, null);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each(actions)('%s confirms a desktop save', async (a) => {
    await run(a, true, '/tmp/file');
    expect(toast.success).toHaveBeenCalledOnce();
  });

  it.each(actions)('%s confirms a browser download', async (a) => {
    await run(a, false, null);
    expect(toast.success).toHaveBeenCalledOnce();
  });
});
