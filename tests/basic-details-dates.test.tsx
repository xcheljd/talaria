/** The picker stores only the end year, so a New Year promo starts a year earlier. */
import { describe, it, expect } from 'vitest';

import { parseDateRange } from '@/components/promotion/BasicDetailsEditor';

describe('parseDateRange', () => {
  it('starts a promo that crosses New Year in the previous year', () => {
    expect(parseDateRange('December 30 - January 3', '2027')).toEqual({
      start: '2026-12-30',
      end: '2027-01-03',
    });
  });

  it('keeps both dates in one year otherwise', () => {
    expect(parseDateRange('March 28 - April 2', '2026')).toEqual({
      start: '2026-03-28',
      end: '2026-04-02',
    });
  });

  it('still reads an explicit year pair', () => {
    expect(parseDateRange('December 30 - January 3', '2026-2027')).toEqual({
      start: '2026-12-30',
      end: '2027-01-03',
    });
  });
});
