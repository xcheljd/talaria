/**
 * Bulk email batch generation.
 *
 * Pure of any component state: reads recipients and promotion data from the
 * promotion store at call time, and batch size / download format from
 * localStorage. This lets the preview panel trigger generation even when the
 * Bulk Email Tools card has never been mounted (collapsed cards unmount their
 * content), and avoids stale state when the card is mounted in both the
 * desktop and mobile layouts.
 */

import { toast } from 'sonner';

import { usePromotionStore } from '@/stores/promotion-store';
import {
  isValidEmail,
  tokenizeEmailList,
  resolvePromoSubject,
  createBCCBatchEML,
  batchFilenamePrefix,
  type PDFAttachment,
} from '@/lib/emailUtils';
import { generatePromotionEmailHTML } from '@/lib/promotion-email-html';
import { buildPromotionEmailData } from '@/lib/newsletter-utils';
import { getRecommendedFormat } from '@/lib/ui-utils';
import {
  saveBlob,
  getSaveAsDialog,
  pickFolder,
  isInTauri,
} from '@/lib/file-save';
import { StorageKeys } from '@/lib/storage-keys';

// ===== Types =====

export interface EmailStats {
  total: number;
  valid: number;
  invalid: number;
  duplicates: number;
  validEmails: string[];
  invalidEmails: string[];
}

export type DownloadFormat = 'individual' | 'zip';

// ===== Recipient / batch helpers =====

/** Parse and analyze the raw email text, computing stats */
export function computeEmailStats(rawText: string): EmailStats {
  const rawTokens = tokenizeEmailList(rawText);
  const uniqueEmails = [...new Set(rawTokens)];
  const duplicateCount = rawTokens.length - uniqueEmails.length;
  const validEmails = uniqueEmails.filter(isValidEmail);
  const invalidEmails = uniqueEmails.filter((e) => !isValidEmail(e));

  return {
    total: uniqueEmails.length,
    valid: validEmails.length,
    invalid: invalidEmails.length,
    duplicates: duplicateCount,
    validEmails,
    invalidEmails,
  };
}

/** Clamp batch size within allowed range, stepping by 50 */
export function clampBatchSize(value: number): number {
  const clamped = Math.round(value / 50) * 50;
  return Math.min(Math.max(clamped, 50), 1000);
}

export const DEFAULT_BATCH_SIZE = 500;

/** Read the persisted batch size from localStorage (falls back to default). */
export function getSavedBatchSize(): number {
  const saved = localStorage.getItem(StorageKeys.bulkEmailBatchSize);
  if (saved) {
    const parsed = parseInt(saved, 10);
    if (!isNaN(parsed)) return clampBatchSize(parsed);
  }
  return DEFAULT_BATCH_SIZE;
}

/** Read the persisted download format from localStorage. */
export function getSavedDownloadFormat(): DownloadFormat {
  const saved = localStorage.getItem(StorageKeys.bulkEmailDownloadFormat);
  return saved === 'zip' ? 'zip' : 'individual';
}

// ===== Generation =====

/**
 * Generate and download the email batches from current store state.
 * Returns true if batches were generated, false if there was nothing to do.
 */
export async function generateEmailBatches(): Promise<boolean> {
  const store = usePromotionStore.getState();

  // Re-entrancy guard: the main button disables while generating, but the
  // warning dialog's "Generate Anyway" does not.
  if (store.bulkEmailGenerating) return false;

  const stats = computeEmailStats(store.bulkEmailRecipients);

  if (stats.valid === 0) {
    toast.warning('Add recipient emails in the Bulk Email Tools card first');
    return false;
  }

  const batchSize = getSavedBatchSize();
  const downloadFormat = getSavedDownloadFormat();
  const setBulkState = store.setBulkEmailGenerating;

  setBulkState(true, '0/0');

  try {
    const htmlContent = generatePromotionEmailHTML(
      buildPromotionEmailData(store)
    );
    const subject = resolvePromoSubject(
      store.selectedSubjectLine,
      store.promoTitle
    );

    // Get PDF attachments
    const pdfAttachments: PDFAttachment[] = store.attachedPDFs
      .filter((pdf) => pdf.data)
      .map((pdf) => ({ name: pdf.name, data: pdf.data }));

    // Split into batches
    const validEmails = stats.validEmails;
    const batches: string[][] = [];
    for (let i = 0; i < validEmails.length; i += batchSize) {
      batches.push(validEmails.slice(i, i + batchSize));
    }

    setBulkState(true, `0/${batches.length}`);

    const emailFormat = getRecommendedFormat();
    const useDialog = getSaveAsDialog();
    const filenamePrefix = batchFilenamePrefix(
      store.promoDateRange,
      store.promoYear
    );

    // For individual format with Save As enabled: pick the destination folder
    // once before generating so the user isn't prompted per-file.
    let batchFolder: string | null = null;
    if (useDialog && downloadFormat === 'individual' && isInTauri()) {
      batchFolder = await pickFolder();
      if (batchFolder === null) {
        // User cancelled the folder picker — abort generation.
        setBulkState(false, '');
        return false;
      }
    }

    if (downloadFormat === 'zip') {
      // Create ZIP file with all EML files
      const JSZip = (await import('jszip')).default;
      const zip = new JSZip();

      for (let i = 0; i < batches.length; i++) {
        setBulkState(true, `Creating ${i + 1}/${batches.length}`);
        const batch = batches[i];
        const emlContent = createBCCBatchEML(
          subject,
          htmlContent,
          batch,
          pdfAttachments,
          emailFormat,
          i + 1,
          filenamePrefix
        );
        zip.file(emlContent.filename, emlContent.data);
      }

      setBulkState(true, 'Zipping...');
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const savedPath = await saveBlob(zipBlob, `${filenamePrefix}.zip`, {
        dialog: useDialog,
      });
      // Desktop: no path means the user cancelled the Save As dialog.
      if (savedPath === null && isInTauri()) return false;
    } else {
      // Download individual files
      for (let i = 0; i < batches.length; i++) {
        setBulkState(true, `${i + 1}/${batches.length}`);
        const batch = batches[i];
        const emlContent = createBCCBatchEML(
          subject,
          htmlContent,
          batch,
          pdfAttachments,
          emailFormat,
          i + 1,
          filenamePrefix
        );

        const blob = new Blob([emlContent.data as BlobPart], {
          type: 'message/rfc822',
        });
        await saveBlob(
          blob,
          emlContent.filename,
          batchFolder ? { folder: batchFolder } : undefined
        );

        // Small delay between downloads to prevent browser issues
        if (i < batches.length - 1) {
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
      }
    }
    return true;
  } catch (error) {
    console.error('Error generating batches:', error);
    toast.error('Failed to generate email batches');
    return false;
  } finally {
    setBulkState(false, '');
  }
}
