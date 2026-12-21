import { defineConfig, devices } from '@playwright/test';

import { buildPageScript } from './scripts/build-page-script';

// Here and not in an npm script, so that `npx playwright test` never tests an old copy.
buildPageScript();

export default defineConfig({
  testDir: 'tests/browser',
  forbidOnly: true,
  reporter: 'list',
  use: {
    // WebKit is the engine behind the app's web view on iPhone.
    ...devices['iPhone 15'],
    serviceWorkers: 'block',
    // Tests answer every request themselves. If one is missed, this stops it from leaving.
    proxy: { server: 'http://127.0.0.1:9' },
  },
});
