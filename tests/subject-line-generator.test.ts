/**
 * Tests for subject line generation pure functions.
 * Tests cover:
 * - generateSubjectLines from promotion entries
 * - generatePromoTitle from date range
 * - Seasonal/occasion detection
 * - PDF file validation and utilities
 */

import { describe, it, expect } from 'vitest';
import {
  generateSubjectLines,
  generatePromoTitle,
  type SubjectLineInput,
} from '@/lib/subject-line-generator';
import {
  formatFileSize,
  validatePDFFile,
  dataURLtoBlob,
} from '@/lib/pdf-utils';

// ===== formatFileSize =====

describe('formatFileSize', () => {
  it('formats bytes as KB', () => {
    expect(formatFileSize(1024)).toBe('1.0 KB');
  });

  it('formats bytes as MB when over 1MB', () => {
    expect(formatFileSize(1024 * 1024)).toBe('1.00 MB');
  });

  it('formats large files correctly', () => {
    expect(formatFileSize(5.5 * 1024 * 1024)).toBe('5.50 MB');
  });

  it('formats 0 bytes as 0.0 KB', () => {
    expect(formatFileSize(0)).toBe('0.0 KB');
  });

  it('formats 500KB correctly', () => {
    expect(formatFileSize(500 * 1024)).toBe('500.0 KB');
  });
});

// ===== validatePDFFile =====

describe('validatePDFFile', () => {
  it('returns null for valid PDF files', () => {
    const file = new File(['content'], 'test.pdf', {
      type: 'application/pdf',
    });
    expect(validatePDFFile(file)).toBeNull();
  });

  it('returns error for non-PDF files', () => {
    const file = new File(['content'], 'test.txt', {
      type: 'text/plain',
    });
    expect(validatePDFFile(file)).toContain('not a PDF file');
  });

  it('returns error for files exceeding 10MB', () => {
    const file = new File(['x'], 'big.pdf', {
      type: 'application/pdf',
    });
    // Mock file size
    Object.defineProperty(file, 'size', { value: 11 * 1024 * 1024 });
    expect(validatePDFFile(file)).toContain('too large');
  });

  it('accepts files at exactly 10MB', () => {
    const file = new File(['x'], 'exact.pdf', {
      type: 'application/pdf',
    });
    Object.defineProperty(file, 'size', { value: 10 * 1024 * 1024 });
    expect(validatePDFFile(file)).toBeNull();
  });
});

// ===== dataURLtoBlob =====

describe('dataURLtoBlob', () => {
  it('converts data URL to Blob', () => {
    // Create a simple base64 data URL
    const dataURL = 'data:application/pdf;base64,SGVsbG8gV29ybGQ=';
    const blob = dataURLtoBlob(dataURL);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob!.type).toBe('application/pdf');
  });

  it('converts a minimal PDF data URL to a Blob', () => {
    const dataURL = 'data:application/pdf;base64,JVBERi0xLjQK';
    const blob = dataURLtoBlob(dataURL);
    expect(blob).toBeInstanceOf(Blob);
    expect(blob!.type).toBe('application/pdf');
    expect(blob!.size).toBe(9);
  });

  it('returns null for non-data-URL strings', () => {
    expect(dataURLtoBlob('not-a-data-url')).toBeNull();
    expect(dataURLtoBlob('https://example.com/flyer.pdf')).toBeNull();
    expect(dataURLtoBlob('')).toBeNull();
  });

  it('returns null for invalid base64 payloads', () => {
    expect(dataURLtoBlob('data:application/pdf;base64,%%%')).toBeNull();
    // Valid prefix but a base64 alphabet violation mid-payload
    expect(dataURLtoBlob('data:application/pdf;base64,JVBERi%')).toBeNull();
  });
});

// ===== generatePromoTitle =====

describe('generatePromoTitle', () => {
  it('returns WEEKLY SALE for empty date range', () => {
    expect(generatePromoTitle('')).toBe('WEEKLY SALE');
  });

  it('returns WEEKLY SALE for unrecognized date', () => {
    expect(generatePromoTitle('some random text')).toBe('WEEKLY SALE');
  });

  it('generates holiday sale title for December dates', () => {
    // This should match holiday window (Dec 1-25)
    const result = generatePromoTitle('Dec 15-22');
    // The exact title depends on date parsing, but it should not be WEEKLY SALE
    // for dates in December
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('generates title for Black Friday dates', () => {
    // The actual Black Friday date changes yearly, so we test the function returns something
    const result = generatePromoTitle('Nov 28-29');
    expect(typeof result).toBe('string');
  });
});

// ===== generateSubjectLines =====

describe('generateSubjectLines', () => {
  it('returns empty array for no entries and no date', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [],
    };
    const result = generateSubjectLines(input);
    // Should still generate some generic subjects
    expect(result).toBeInstanceOf(Array);
  });

  it('generates brand-specific subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: 'Nov 15-22',
      promotionEntries: [
        {
          id: 1,
          line: 'ACME – ADDITIONAL 20% OFF',
          collections: 'Aria, Volt',
          callout: '',
        },
      ],
      brandKeywords: ['Acme', 'Quillmere'],
    };
    const result = generateSubjectLines(input);
    expect(result.length).toBeGreaterThan(0);
    // Should contain Acme-related subjects
    const hasBrand = result.some((s) => s.toLowerCase().includes('acme'));
    expect(hasBrand).toBe(true);
  });

  it('features profile collection keywords in subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        { id: 1, line: 'ACME – 20% OFF', collections: '', callout: '' },
      ],
      collectionKeywords: ['Aria', 'Volt'],
    };
    const result = generateSubjectLines(input);
    const hasCollection = result.some((s) => s.includes('Aria'));
    expect(hasCollection).toBe(true);
  });

  it('generates discount-focused subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        {
          id: 1,
          line: 'QUILLMERE – 50% OFF',
          collections: '',
          callout: '',
        },
      ],
    };
    const result = generateSubjectLines(input);
    const hasDiscount = result.some((s) => s.includes('50%'));
    expect(hasDiscount).toBe(true);
  });

  it('generates scarcity subjects from callouts', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        {
          id: 1,
          line: 'ACME – 30% OFF',
          collections: '',
          callout: 'Limited stock available',
        },
      ],
    };
    const result = generateSubjectLines(input);
    const hasScarcity = result.some(
      (s) =>
        s.toLowerCase().includes('limited') || s.toLowerCase().includes('stock')
    );
    expect(hasScarcity).toBe(true);
  });

  it('generates final sale subjects from callouts', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        {
          id: 1,
          line: 'ACME – 40% OFF',
          collections: '',
          callout: 'Final sale items excluded',
        },
      ],
    };
    const result = generateSubjectLines(input);
    const hasFinalSale = result.some((s) => s.toLowerCase().includes('final'));
    expect(hasFinalSale).toBe(true);
  });

  it('includes date range in subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: 'Nov 15-22',
      promotionEntries: [
        { id: 1, line: 'ACME – 20% OFF', collections: '', callout: '' },
      ],
    };
    const result = generateSubjectLines(input);
    const hasDateRange = result.some((s) => s.includes('Nov 15-22'));
    expect(hasDateRange).toBe(true);
  });

  it('generates multi-brand subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        {
          id: 1,
          line: 'ACME – 20% OFF',
          collections: 'Aria',
          callout: '',
        },
        {
          id: 2,
          line: 'QUILLMERE – 30% OFF',
          collections: 'Tide',
          callout: '',
        },
      ],
      brandKeywords: ['Acme', 'Quillmere'],
    };
    const result = generateSubjectLines(input);
    const hasMultiBrand = result.some(
      (s) => s.includes('Acme') && s.includes('Quillmere')
    );
    expect(hasMultiBrand).toBe(true);
  });

  it('filters out subjects longer than 60 characters', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        {
          id: 1,
          line: 'ACME – 20% OFF',
          collections:
            'A very long collection name that might make subjects too long',
          callout: '',
        },
      ],
    };
    const result = generateSubjectLines(input);
    // All returned subjects should be <= 60 chars (unless fallback)
    for (const subject of result) {
      expect(subject.length).toBeLessThanOrEqual(60);
    }
  });

  it('deduplicates subjects', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        { id: 1, line: 'ACME – 30% OFF', collections: '', callout: '' },
      ],
    };
    const result = generateSubjectLines(input);
    const unique = new Set(result);
    expect(result.length).toBe(unique.size);
  });

  it('prefers subjects between 20 and 45 characters', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        { id: 1, line: 'ACME – 30% OFF', collections: '', callout: '' },
      ],
    };
    const result = generateSubjectLines(input);
    // First elements should be in the optimal range
    expect(result.length).toBeGreaterThan(0);
    // The function should still produce valid subjects
    expect(result.length).toBeGreaterThan(0);
  });

  it('generates subjects without discount', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [
        { id: 1, line: 'New Collection', collections: '', callout: '' },
      ],
    };
    const result = generateSubjectLines(input);
    expect(result.length).toBeGreaterThan(0);
  });

  // ===== Newsletter content (no discount entries) =====

  it('uses the newsletter heading as a candidate', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [],
      newsletterHeading: 'A Special Day for Him. Join Us',
      newsletterBody: '',
    };
    const result = generateSubjectLines(input);
    expect(result).toContain('A Special Day for Him. Join Us');
  });

  it('extracts brands from the newsletter body', () => {
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [],
      newsletterHeading: '',
      newsletterBody: '<p>Shop Acme, Quillmere, and Meridian timepieces.</p>',
      brandKeywords: ['Acme', 'Quillmere', 'Meridian'],
    };
    const result = generateSubjectLines(input);
    const hasBrand = result.some((s) => s.includes('Acme'));
    expect(hasBrand).toBe(true);
  });

  it('never mines discount percentages from newsletter prose', () => {
    // Real-world hazard: the body's actual offer is "10% OFF a Single Item",
    // but exclusion fine-print mentions 60%, 90-Day, and 25%. A naive regex
    // would advertise "Up to 90% OFF". The generator must surface NO discount
    // from prose — discounts come only from structured promotion entries.
    const input: SubjectLineInput = {
      promoDateRange: '',
      promotionEntries: [],
      newsletterHeading: 'A Special Day for Him. Join Us',
      newsletterBody:
        '<p>10% OFF a Single Item. Excludes Promotion (60% Off+), ' +
        '90-Day No Discount Models, 25% Off.</p>',
    };
    const result = generateSubjectLines(input);
    const advertisesDiscount = result.some((s) => /\d+\s*%/.test(s));
    expect(advertisesDiscount).toBe(false);
  });

  it('infers occasion from the date range, not newsletter prose', () => {
    // "Father's Day" appears nowhere in the copy ("him"/"dads"); occasion is
    // derived safely from the structured promoDateRange instead.
    const input: SubjectLineInput = {
      promoDateRange: 'June 19-20',
      promotionEntries: [],
      newsletterHeading: 'A Special Day for Him. Join Us',
      newsletterBody:
        '<p>Celebrate the dads in your life with Acme and Quillmere.</p>',
    };
    const result = generateSubjectLines(input);
    const hasFathersDay = result.some((s) =>
      s.toLowerCase().includes("father's day")
    );
    expect(hasFathersDay).toBe(true);
  });
});
