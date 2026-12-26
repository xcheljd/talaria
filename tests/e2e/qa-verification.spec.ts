/**
 * QA Verification — Talaria
 *
 * Tests all 8 critical paths from the QA checklist. Every step is required: if
 * a control is missing or renamed the test must fail, so never guard a step
 * with "if visible".
 * Run: npx playwright test tests/e2e/qa-verification.spec.ts --project=chromium --reporter=list
 */

import { test, expect, Download, Page } from '@playwright/test';

const PROFILE = {
  storeName: 'Test Store',
  storeLocation: 'the Test Outlets',
  storeAddress: '123 Test St, Austin, TX',
  storePhone: '702-555-0000',
  storeEmail: 'test@store.com',
  storeHours: 'Mon-Sat: 10AM-8PM',
};

const BASE = 'http://localhost:5173';

/**
 * Poll until the debounced auto-save (500ms) has flushed `needle` into the
 * persisted promotion state. The store writes the whole builder state to
 * localStorage[promotionBuilderState] on save (see promotion-store.ts
 * persistState), so polling that key is the observable "save completed"
 * signal — it replaces fixed waits before reloads and downloads.
 */
async function expectPersisted(page: Page, needle: string) {
  await expect
    .poll(
      () =>
        page.evaluate(
          (n) =>
            (localStorage.getItem('promotionBuilderState') || '').includes(n),
          needle
        ),
      { timeout: 10000 }
    )
    .toBe(true);
}

/** The recipient list as stored in IndexedDB ('' when there is none). */
function savedRecipients(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open('Talaria');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result
            .transaction('bulkEmailRecipients')
            .objectStore('bulkEmailRecipients')
            .getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            open.result.close();
            resolve(all.result.map((r) => r.data).join('\n'));
          };
        };
      })
  );
}

async function readDownload(download: Download): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await download.createReadStream())
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf-8');
}

async function downloadDraft(page: Page): Promise<string> {
  const button = page.locator('button:has-text("Download Email Draft")');
  await expect(button).toBeEnabled({ timeout: 15000 });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 25000 }),
    button.click(),
  ]);
  expect(download.suggestedFilename()).toContain('.eml');
  return readDownload(download);
}

/** Add one discount entry, so subject suggestions have content to work with. */
async function addDiscount(page: Page, line: string) {
  await clickToolbarIcon(page, 'discountEntriesCard');
  const card = page.locator('[data-card-id="discountEntriesCard"]');
  await card.locator('button:has-text("Add Entry")').click();
  await card.getByRole('textbox', { name: /Promotion Line/ }).fill(line);
}

const toast = (page: Page, text: string | RegExp) =>
  page.locator('[data-sonner-toast]').filter({ hasText: text });

const preview = (page: Page) =>
  page.frameLocator('iframe[title="Email Preview"]').locator('body');

async function seedProfile(page: Page) {
  await page.goto(BASE);
  // Without a profile, /promotion redirects to /settings; wait for the
  // redirect chain to settle before writing localStorage (observable state
  // replaces the old fixed boot sleep).
  await page.waitForURL('**/settings', { timeout: 15000 });
  await page.evaluate((profile) => {
    localStorage.setItem('userProfile', JSON.stringify(profile));
  }, PROFILE);
}

async function goToPromotion(page: Page) {
  // Navigate to base first to ensure we have a page context with localStorage access
  await page.goto(BASE);
  // Ensure profile is set
  await page.evaluate((profile) => {
    if (!localStorage.getItem('userProfile')) {
      localStorage.setItem('userProfile', JSON.stringify(profile));
    }
  }, PROFILE);
  // Dev mode gates the Email Theme / Accessibility / Outlook cards (see
  // useDevMode.ts); QA Item 8's regression sweep exercises those cards, so
  // this suite always needs it on. No test here asserts the gated-off state.
  await page.evaluate(() => {
    localStorage.setItem('dev.mode', 'true');
  });
  await page.goto(`${BASE}/promotion`);
  await page.waitForSelector('[data-testid="icon-toolbar"]', {
    timeout: 20000,
  });
}

async function fillBasics(page: Page) {
  const trigger = page.locator('[data-testid="promo-date-range-trigger"]');
  await clickToolbarIcon(page, 'basicDetailsCard');
  await expect(trigger).toBeVisible({ timeout: 5000 });
  // Date range is a shadcn Calendar popover: page to June 2026, click 15 → 30.
  await trigger.first().click();
  const day = (label: RegExp) =>
    page
      .locator('[data-slot="popover-content"] td:not([data-outside]) button')
      .filter({ hasText: /^\d+$/ })
      .and(page.getByRole('button', { name: label }));
  const goBack = new Date() > new Date(2026, 5, 30);
  const nav = page.getByRole('button', {
    name: goBack ? /previous month/i : /next month/i,
  });
  for (let i = 0; i < 36 && !(await day(/^15 .*June 15, 2026/).count()); i++) {
    await nav.click();
  }
  await day(/^15 .*June 15, 2026/).click();
  await day(/^30 .*June 30, 2026/).click();
  await page
    .locator('[data-testid="promo-title"]')
    .fill('Summer Sale Extravaganza');
}

async function clickToolbarIcon(page: Page, cardId: string) {
  // The toolbar is a selector: clicking an icon shows that tool's card as the
  // single card in the left column. Callers assert the resulting card state,
  // which polls — no fixed wait needed here.
  await page.locator(`[data-testid="toolbar-icon-${cardId}"]`).click();
}

// ═══════════════════════════════════════════════════════════════════
// QA Item 1 — Layout switching
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 1 — Layout switching', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
  });

  test('desktop layout at >=1024px', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator('[data-testid="desktop-layout"]')).toBeVisible();
    await expect(
      page.locator('[data-testid="mobile-layout"]')
    ).not.toBeVisible();
  });

  test('mobile layout at <1024px', async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(page.locator('[data-testid="mobile-layout"]')).toBeVisible();
    await expect(
      page.locator('[data-testid="desktop-layout"]')
    ).not.toBeVisible();
  });

  test('live resize swaps layout, data survives, no console errors', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);
    // Auto-save must flush before the reload below — poll the persisted state.
    await expectPersisted(page, 'Summer Sale Extravaganza');

    // Resize to mobile
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(page.locator('[data-testid="mobile-layout"]')).toBeVisible();

    // Reload → data should survive
    await page.reload();
    await page.waitForSelector('[data-testid="mobile-layout"]', {
      timeout: 15000,
    });
    await expect(page.locator('[data-testid="promo-title"]')).toHaveValue(
      'Summer Sale Extravaganza'
    );

    // Back to desktop
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator('[data-testid="desktop-layout"]')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('icon toolbar works — clicking an icon shows that tool card', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    // Click the Discounts tool — its card becomes the visible one.
    await clickToolbarIcon(page, 'discountEntriesCard');
    const addEntryBtn = page.locator(
      '[data-card-id="discountEntriesCard"] button:has-text("Add Entry")'
    );
    await expect(addEntryBtn).toBeVisible({ timeout: 5000 });

    // Also verify icon toolbar in mobile layout
    await page.setViewportSize({ width: 800, height: 900 });
    await expect(page.locator('[data-testid="icon-toolbar"]')).toBeVisible();
  });

  test('selecting a different toolbar icon swaps the visible card', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    await clickToolbarIcon(page, 'howToShopCard');
    const addItemBtn = page.locator(
      '[data-card-id="howToShopCard"] button:has-text("Add Item")'
    );
    await expect(addItemBtn).toBeVisible({ timeout: 5000 });

    // Picking another tool replaces the card — How to Shop unmounts.
    await clickToolbarIcon(page, 'discountEntriesCard');
    const addEntryBtn = page.locator(
      '[data-card-id="discountEntriesCard"] button:has-text("Add Entry")'
    );
    await expect(addEntryBtn).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-card-id="howToShopCard"]')).toHaveCount(0);
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 2 — Auto-save completeness
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 2 — Auto-save completeness', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('preheader text persists across reload', async ({ page }) => {
    await clickToolbarIcon(page, 'subjectCard');
    const preheader = page.locator('#preheader-input');
    await preheader.fill('Limited time offer - shop now!');
    // Debounced auto-save must flush before reload — poll the persisted state.
    await expectPersisted(page, 'Limited time offer - shop now!');

    await page.reload();
    await clickToolbarIcon(page, 'subjectCard');
    await expect(preheader).toHaveValue('Limited time offer - shop now!');
  });

  test('email theme color persists across reload', async ({ page }) => {
    await clickToolbarIcon(page, 'emailThemeCard');
    const picker = page.locator('[data-testid="theme-picker-footerBg"]');
    await picker.fill('#447799');
    await expectPersisted(page, '#447799');

    await page.reload();
    await clickToolbarIcon(page, 'emailThemeCard');
    await expect(picker).toHaveValue('#447799');
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 3 — Bulk email generation
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 3 — Bulk email generation', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);
    // Let the debounced auto-save flush so generation sees persisted state.
    await expectPersisted(page, 'Summer Sale Extravaganza');
  });

  test('Generate without opening Bulk Email Tools shows "Add recipient" toast', async ({
    page,
  }) => {
    await page.locator('button:has-text("Generate Email Batches")').click();
    await page.locator('button:has-text("Generate Anyway")').click();
    await expect(toast(page, 'Add recipient emails')).toBeVisible();
  });

  test('bulk email counts and badges correct with mixed valid/invalid', async ({
    page,
  }) => {
    await clickToolbarIcon(page, 'bulkEmailCard');
    const card = page.locator('[data-card-id="bulkEmailCard"]');
    await card
      .locator('textarea')
      .fill(
        'good1@test.com\ngood2@test.com\ngood3@test.com\ngood4@test.com\ngood5@test.com\nbademail\nnotan@email'
      );
    await expect(card.getByText('5 valid', { exact: true })).toBeVisible();
    await expect(card.getByText('2 invalid', { exact: true })).toBeVisible();
    await expect(card.getByText('Total: 7', { exact: true })).toBeVisible();
  });

  test('recipients survive a reload, and stay deleted once deleted', async ({
    page,
  }) => {
    await clickToolbarIcon(page, 'bulkEmailCard');
    const ta = page.locator('[data-card-id="bulkEmailCard"] textarea');
    await ta.fill('good1@test.com\ngood2@test.com');
    await expect.poll(() => savedRecipients(page)).toContain('good2@test.com');

    await page.reload();
    await clickToolbarIcon(page, 'bulkEmailCard');
    await expect(ta).toHaveValue('good1@test.com\ngood2@test.com');

    // ControlOrMeta: select-all is Cmd+A on macOS and Ctrl+A on Linux CI.
    await ta.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect.poll(() => savedRecipients(page)).toBe('');

    await page.reload();
    await clickToolbarIcon(page, 'bulkEmailCard');
    await expect(ta).toBeVisible();
    // The list loads from IndexedDB just after the page does.
    await page.waitForTimeout(1000);
    await expect(ta).toHaveValue('');
  });

  test('double-click Generate Anyway only runs once', async ({ page }) => {
    const downloads: Download[] = [];
    page.on('download', (d) => downloads.push(d));
    await clickToolbarIcon(page, 'bulkEmailCard');
    await page
      .locator('[data-card-id="bulkEmailCard"] textarea')
      .fill('good1@test.com\ngood2@test.com');
    await page.locator('button:has-text("Generate Email Batches")').click();
    await page
      .locator('button:has-text("Generate Anyway")')
      .click({ clickCount: 2 });

    await expect.poll(() => downloads.length, { timeout: 15000 }).toBe(1);
    // Give a second run time to show up before counting again.
    await page.waitForTimeout(2000);
    expect(downloads).toHaveLength(1);
    const eml = await readDownload(downloads[0]);
    expect(eml).toContain('good1@test.com');
    expect(eml).toContain('good2@test.com');
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 4 — Single email draft download (EML correctness)
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 4 — Single email draft download', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);
    // Let the debounced auto-save flush so the draft reflects the edits.
    await expectPersisted(page, 'Summer Sale Extravaganza');
  });

  test('Download Email Draft → valid EML with QP wrapping and multipart structure', async ({
    page,
  }) => {
    const eml = await downloadDraft(page);

    // Structural checks — single drafts are MIME messages, not delivery-ready emails
    expect(eml).toContain('MIME-Version: 1.0');
    expect(eml).toContain('Content-Type: multipart/alternative');
    expect(eml).toContain('Content-Transfer-Encoding: quoted-printable');
    // HTML part is present
    expect(eml).toContain('Content-Type: text/html');

    // Encoded lines may be at most 76 characters (RFC 2045)
    const tooLong = eml
      .split('\r\n')
      .filter((line) => line.length > 76 && !line.startsWith('Content-Type:'));
    expect(tooLong).toEqual([]);
  });

  test('non-ASCII subject → RFC 2047 encoded-words, each ≤75 chars', async ({
    page,
  }) => {
    const subject = "Vente d'été — économisez";
    await clickToolbarIcon(page, 'subjectCard');
    await page.locator('#selected-subject-input').fill(subject);
    await expectPersisted(page, subject);

    const eml = await downloadDraft(page);
    // The header may be folded over several lines.
    const header = /^Subject: (.*(?:\r\n[ \t].*)*)/m.exec(eml)![1];
    const words = header.split(/\s+/);
    for (const word of words) {
      expect(word).toMatch(/^=\?utf-8\?[BQ]\?[^?]*\?=$/i);
      expect(word.length).toBeLessThanOrEqual(75);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 5 — Import/export config
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 5 — Import/export config', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('export and re-import round-trips state', async ({ page }) => {
    await fillBasics(page);
    // Auto-save must flush so the export reflects the edits — poll persistence.
    await expectPersisted(page, 'Summer Sale Extravaganza');

    // Open the export-options dialog
    await page.locator('button[aria-label="Export"]').click();
    // Confirm export in the dialog → this is what triggers the download
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Export' })
        .click(),
    ]);

    const exportedJson = await readDownload(download);
    const exported = JSON.parse(exportedJson);
    expect(exported.title).toBe('Summer Sale Extravaganza');

    // Change the title first, so the import has something to bring back
    const title = page.locator('[data-testid="promo-title"]');
    await title.fill('Something else');

    // Re-import
    const fileInput = page.locator('[data-testid="import-config-input"]');
    await fileInput.setInputFiles({
      name: 'test-config.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportedJson),
    });

    await expect(title).toHaveValue('Summer Sale Extravaganza');
  });

  test('sanitized color and non-numeric entry ID import safely', async ({
    page,
  }) => {
    const badConfig = {
      dateRange: '2026-06-15 - 2026-06-30',
      year: '2026',
      title: 'Safe Title',
      promotionEntries: [
        {
          id: 'not-a-number',
          line: 'Clean entry',
          collections: '',
          callout: '',
        },
      ],
      specialHours: [],
      howToShopItems: [],
      importantNotesItems: [],
      newsletterVisible: false,
      newsletterHeading: '',
      newsletterBody: '',
      newsletterPosition: 'above',
      generatedSubjectLines: [],
      selectedSubjectLine: '',
      preheaderText: '',
      emailPalette: {
        footerBg: 'red; } body { display:none',
        text: '#123456',
      },
    };

    const fileInput = page.locator('[data-testid="import-config-input"]');
    await fileInput.setInputFiles({
      name: 'bad-config.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(badConfig)),
    });

    // The entry arrives, the injected CSS doesn't
    await expect(preview(page)).toContainText('Safe Title');
    await expect(preview(page)).toContainText('Clean entry');
    await expect(preview(page)).toBeVisible();
    await expect(preview(page)).not.toHaveAttribute('style', /display/);
    await expectPersisted(page, 'Clean entry');
    const saved = await page.evaluate(() =>
      localStorage.getItem('promotionBuilderState')
    );
    expect(saved).not.toContain('display:none');
    // ...while a valid color from the same file is kept
    expect(saved).toContain('#123456');
  });

  test('invalid JSON shows error toast, state untouched', async ({ page }) => {
    const title = page.locator('[data-testid="promo-title"]');
    await clickToolbarIcon(page, 'basicDetailsCard');
    await title.fill('Keep me');
    const fileInput = page.locator('[data-testid="import-config-input"]');
    await fileInput.setInputFiles({
      name: 'bad.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{ not valid json at all'),
    });

    await expect(toast(page, 'invalid JSON')).toBeVisible();
    await expect(title).toHaveValue('Keep me');
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 6 — Persistence & version history
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 6 — Persistence & version history', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('snapshot summary reflects just-typed edit', async ({ page }) => {
    await fillBasics(page);

    await clickToolbarIcon(page, 'versionHistoryCard');
    const card = page.locator('[data-card-id="versionHistoryCard"]');
    await card.getByRole('button', { name: 'Save', exact: true }).click();
    await card.getByText('Snapshot 1').click();
    await expect(
      page.locator('[data-testid="version-history-list"]')
    ).toContainText('Summer Sale Extravaganza');
  });

  test('Start Over warns that recipients are cleared, then clears data', async ({
    page,
  }) => {
    await fillBasics(page);

    await page.locator('button:has-text("Start Over")').click();

    const dialog = page.locator('[role="alertdialog"]');
    await expect(dialog).toBeVisible({ timeout: 3000 });
    const dialogText = await dialog.textContent();
    expect(dialogText).toContain('recipient list will be cleared');

    // Click Reset
    await page.locator('button:has-text("Reset")').click();

    await expect(page.locator('[data-testid="promo-title"]')).toHaveValue('');
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 7 — Newsletter editor
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 7 — Newsletter editor', () => {
  test.beforeEach(async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);
  });

  test('newsletter toggle, heading+body, dark-mode preview toggle, XSS safe', async ({
    page,
  }) => {
    await clickToolbarIcon(page, 'newsletterCard');

    // Start a newsletter from the empty state
    await page.getByRole('button', { name: 'Start a newsletter' }).click();

    // Typed markup must reach the email as plain text
    const typed = '<script>alert(1)</script> Safe Newsletter';
    const card = page.locator('[data-card-id="newsletterCard"]');
    await card.locator('.ProseMirror').click();
    await page.keyboard.type(typed);
    await expect(preview(page)).toContainText(typed);
    await expect(preview(page).locator('script')).toHaveCount(0);

    // The dark preview changes the colors, not the content
    const background = () =>
      preview(page).evaluate((body) => getComputedStyle(body).backgroundColor);
    const light = await background();
    await page.getByRole('radio', { name: 'Dark preview' }).click();
    await expect.poll(background).not.toBe(light);
    await expect(preview(page)).toContainText(typed);
  });

  test('newsletter position moves it below the promotions', async ({
    page,
  }) => {
    await addDiscount(page, 'DISCOUNT-LINE');
    await clickToolbarIcon(page, 'newsletterCard');
    await page.getByRole('button', { name: 'Start a newsletter' }).click();
    const card = page.locator('[data-card-id="newsletterCard"]');
    await card.locator('.ProseMirror').click();
    await page.keyboard.type('NEWS-BODY');

    await expect(preview(page)).toContainText(/NEWS-BODY[\s\S]*DISCOUNT-LINE/);
    await page.locator('[data-testid="newsletter-style-btn"]').click();
    await page.getByRole('button', { name: 'Position: Below' }).click();
    await expect(preview(page)).toContainText(/DISCOUNT-LINE[\s\S]*NEWS-BODY/);
  });
});

// ═══════════════════════════════════════════════════════════════════
// QA Item 8 — Regression sweep
// ═══════════════════════════════════════════════════════════════════
test.describe('QA Item 8 — Regression sweep', () => {
  test('Root redirects to the promotion builder', async ({ page }) => {
    await seedProfile(page);
    await page.goto(BASE);
    await expect(page).toHaveURL(/\/promotion$/, { timeout: 15000 });
    await page.waitForSelector('[data-testid="icon-toolbar"]', {
      timeout: 15000,
    });
  });

  test('Profile settings page loads with saved profile', async ({ page }) => {
    await seedProfile(page);
    await page.goto(`${BASE}/settings`);

    // Poll until the saved profile is rendered. Store Name left the form, so
    // check the shopping center (storeLocation), which the form still shows.
    await expect
      .poll(() => page.content(), { timeout: 15000 })
      .toContain('the Test Outlets');
  });

  test('Theme toggle persists across reload', async ({ page }) => {
    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });

    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByRole('switch', { name: 'Switch to dark mode' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');

    await page.reload();
    await expect(page.locator('[data-testid="icon-toolbar"]')).toBeVisible();
    await expect(html).toHaveAttribute('data-theme', 'dark');
  });

  test('Subject line generator produces suggestions and fills subject', async ({
    page,
  }) => {
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);
    await addDiscount(page, '50% off watches');
    await clickToolbarIcon(page, 'subjectCard');
    const card = page.locator('[data-card-id="subjectCard"]');
    await card.getByRole('button', { name: 'Generate suggestions' }).click();
    await card.locator('#subject-suggestion-select').click();
    const option = page.getByRole('option').first();
    const suggestion = (await option.textContent())!.trim();
    expect(suggestion).not.toBe('');
    await option.click();

    await expect(card.locator('#selected-subject-input')).toHaveValue(
      suggestion
    );
    // The inbox preview shortens long subjects
    await expect(card.locator('[data-testid="inbox-preview"]')).toContainText(
      suggestion.slice(0, 40)
    );
  });

  test('Accessibility Check card scans and reports issues', async ({
    page,
  }) => {
    // AccessibilityChecker gates on a non-empty newsletterBody in the
    // promotion store. Typing into the TipTap editor from Playwright is
    // unreliable (contenteditable + ProseMirror dispatch), so seed the
    // persisted store state before app boot instead — same approach as
    // seedProfile. Missing fields fall back to store defaults on load.
    await page.goto(BASE);
    await page.evaluate(() => {
      localStorage.setItem(
        'promotionBuilderState',
        JSON.stringify({
          newsletterBody:
            '<h2>Newsletter</h2><p>Test content</p><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">',
          newsletterVisible: true,
        })
      );
    });

    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);

    await clickToolbarIcon(page, 'accessibilityCard');
    // Click "Run Accessibility Scan" button — hard assertion: if the scan
    // button never appears (empty-content gate), fail loudly here instead of
    // silently skipping and timing out at the result check below.
    const scanBtn = page.locator('button:has-text("Run Accessibility Scan")');
    await expect(scanBtn).toBeVisible({ timeout: 10000 });
    await scanBtn.click();

    // The newsletter has an image without a description, so the scan must say so
    await expect(
      page.locator('[data-testid="a11y-issues-list"]')
    ).toContainText(/alt|description/i);
  });

  test('Outlook Compatibility card scans and reports issues', async ({
    page,
  }) => {
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);

    await clickToolbarIcon(page, 'outlookCard');
    // Click "Scan for Outlook Issues" button
    const scanBtn = page.locator('button:has-text("Scan for Outlook Issues")');
    await scanBtn.click();

    // After the scan: an issues list or the all-clear message
    await expect(
      page
        .locator('[data-testid="outlook-issues-list"]')
        .or(page.getByText('No Outlook compatibility issues found'))
    ).toBeVisible();
  });

  test('Print button is enabled when content exists', async ({ page }) => {
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);

    // Print button should be enabled after content is generated
    const printBtn = page.locator('button[aria-label="Print email"]');
    await expect(printBtn).toBeEnabled();
  });
});

// ═══════════════════════════════════════════════════════════════════
// Console error monitoring
// ═══════════════════════════════════════════════════════════════════
test.describe('Console errors', () => {
  test('no unexpected console errors during promotion page usage', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });

    await seedProfile(page);
    await goToPromotion(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await fillBasics(page);

    // Resize to mobile and back
    await page.setViewportSize({ width: 800, height: 900 });
    await page.setViewportSize({ width: 1280, height: 900 });

    // Click toolbar icons (each click auto-waits for actionability)
    for (const icon of [
      'subjectCard',
      'howToShopCard',
      'newsletterCard',
      'emailThemeCard',
    ]) {
      await page.locator(`[data-testid="toolbar-icon-${icon}"]`).click();
    }

    expect(errors).toEqual([]);
  });
});
