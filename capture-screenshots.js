import { chromium } from 'playwright';

const url = 'http://localhost:5173';
const outDir = 'docs/screenshots';

// The promotion builder is behind a profile gate (PromotionPage redirects to
// /settings when localStorage has no `userProfile`). Seed a clearly fictional
// profile — example.com domains and 555 numbers only — so the capture shows
// the real builder instead of the redirect target.
const DEMO_PROFILE = {
  companyName: 'Fernlight Eyewear',
  storeLocation: 'Example Town Center',
  storeAddress: '123 Example Street, Anytown, USA 00000',
  storeDirections: 'Entrance B, next to the food court',
  storePhone: '(555) 555-0187',
  storeEmail: 'hello@fernlight.example',
  storeHours: 'Mon–Sat 10am–7pm, Sun 11am–5pm',
  productNoun: 'sunglass',
  productNounPlural: 'sunglasses',
  brandKeywords: ['Fernlight', 'Quillmere'],
  collectionKeywords: ['Coastal', 'Glacier', 'Harbor'],
};

// A filled-in promotion so the builder screenshot shows a real email instead of
// the "Enter promotion details to see preview" placeholder. The shape is
// `PromotionPersistedState` (see persistState/restoreState in
// src/stores/promotion-store.ts); the preview only renders once
// `promoDateRange` is non-empty. `howToShopStyle`, `importantNotesStyle` and
// `emailPalette` are deliberately omitted — restoreState's sanitizer falls back
// to the app defaults, so the capture shows the stock palette.
//
// Each entry is one brand-level offer: line = brand + discount, collections =
// what it covers, callout = a highlight.
//
// Everything here is invented: the brands, the shopping center and the address
// are placeholders, phones are 555 and mail is .example. Keep it that way.
const DEMO_PROMOTION = {
  promoDateRange: 'June 5 - 18',
  promoYear: '2027',
  promoTitle: 'Summer Shades Event',
  promotionEntries: [
    {
      id: 1,
      line: 'FERNLIGHT - 40% OFF',
      collections: 'Coastal, Glacier',
      callout: 'Polarized lenses included',
    },
    {
      id: 2,
      line: 'FERNLIGHT - 60% OFF',
      collections: 'Dune, Summit',
      callout: 'Final Sale',
    },
    {
      id: 3,
      line: 'QUILLMERE - 30% OFF',
      collections: 'Harbor, Meadow, Drift',
      callout: '',
    },
  ],
  specialHours: [{ id: 1, day: 'Saturday, June 5', hours: '9am – 8pm' }],
  // The `autoField` lines are regenerated from the profile on load
  // (refreshAutoLines), so the seeded text below is only a placeholder for the
  // rendered "Email …" / "Call … for availability" / "Find us at …" lines.
  howToShopItems: [
    {
      id: 1,
      text: 'Reply to this email to reserve a pair before the event.',
      bold: false,
      italic: false,
      underline: false,
    },
    {
      id: 2,
      text: 'Email hello@fernlight.example',
      bold: false,
      italic: false,
      underline: false,
      autoField: 'storeEmail',
    },
    {
      id: 3,
      text: 'Call (555) 555-0187 for availability',
      bold: false,
      italic: false,
      underline: false,
      autoField: 'storePhone',
    },
  ],
  importantNotesItems: [
    {
      id: 1,
      text: 'Event pricing is in store only, June 5–18. Prescription lenses quoted separately.',
      bold: false,
      italic: false,
      underline: false,
    },
    {
      id: 2,
      text: 'Find us at Entrance B',
      bold: false,
      italic: false,
      underline: false,
      autoField: 'storeDirections',
    },
  ],
  attachedPDFs: [],
  generatedSubjectLines: [
    'Summer Shades Event: Up to 60% OFF',
    'Fernlight: Up to 60% OFF',
  ],
  selectedSubjectLine: 'Summer Shades Event: Up to 60% OFF',
  preheaderText: 'Polarized favorites, event pricing',
  newsletterHeading: 'Newsletter',
  newsletterBody: '',
  newsletterPosition: 'top',
  newsletterVisible: false,
};

(async () => {
  const browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  const screenshots = [];

  const capture = async (path, name, prepare) => {
    await page.goto(url + path);
    await page.waitForTimeout(2000);
    if (!page.url().includes(path)) {
      throw new Error(path + ' redirected to ' + page.url());
    }
    if (prepare) await prepare();
    await page.screenshot({ path: outDir + '/' + name, fullPage: false });
    screenshots.push(name);
    console.log('Captured: ' + name + ' (url: ' + page.url() + ')');
  };

  try {
    // Seed the profile (opens the builder's gate) and the builder state (fills
    // the preview) for every navigation, so both captures tell the same
    // Fernlight Eyewear story.
    await context.addInitScript((seed) => {
      localStorage.setItem('userProfile', JSON.stringify(seed.profile));
      localStorage.setItem(
        'promotionBuilderState',
        JSON.stringify(seed.promotion)
      );
    }, { profile: DEMO_PROFILE, promotion: DEMO_PROMOTION });

    await capture('/settings', 'profile-settings.png');

    // Show the discount editor next to the email it produces.
    await capture('/promotion', 'promotion-builder.png', async () => {
      await page.getByTestId('toolbar-icon-discountEntriesCard').click();
      await page
        .locator('[data-card-id="discountEntriesCard"]')
        .waitFor({ state: 'visible' });
      await page.mouse.move(640, 5);
      await page.waitForTimeout(800);
    });
    // The preview iframe renders a placeholder until the store hydrates a
    // non-empty promoDateRange — assert we captured a real email, not that.
    const previewText = await page
      .frameLocator('iframe')
      .first()
      .locator('body')
      .innerText();
    if (previewText.includes('Enter promotion details to see preview')) {
      throw new Error(
        'Preview still empty: the seeded `promotionBuilderState` did not hydrate ' +
          '— check it against PromotionPersistedState in src/stores/promotion-store.ts.'
      );
    }
    if (!previewText.includes('FERNLIGHT - 40% OFF')) {
      throw new Error(
        'Preview rendered without the seeded offers; got: ' +
          previewText.slice(0, 200)
      );
    }
  } finally {
    await browser.close();
  }

  console.log('Done: ' + screenshots.join(', '));
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
