# Playwright End-to-End Tests

Browser tests of the whole app, in Chromium, Firefox and WebKit.

- `qa-verification.spec.ts`: layout, auto-save, bulk batches, email drafts,
  import/export, version history, newsletter, settings and theme.
- `patterns.e2e.test.js`: palettes and their CSS variables.

## Running

```bash
npm run test:e2e                          # all browsers, against the dev server
npm run test:e2e -- --project=chromium    # one browser
CI=1 npm run test:e2e                     # against the built app, as CI does
npm run test:e2e:ui                       # inspector
```

`CI=1` builds first and needs port 5173 free, so stop `npm run dev`.

## Writing tests

A test must fail when the thing it covers breaks. Don't wrap steps in "if this
button is visible", and don't log a problem instead of asserting it: a renamed
button then turns the test into one that always passes.
