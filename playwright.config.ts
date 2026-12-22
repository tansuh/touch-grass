import { defineConfig, devices } from '@playwright/test';

import { buildPageScript } from './scripts/build-page-script';

// Here and not in an npm script, so that `npx playwright test` never tests an old copy.
buildPageScript();

export default defineConfig({
  testDir: 'tests/browser',
  forbidOnly: true,
  reporter: 'list',
  use: {
    serviceWorkers: 'block',
    // Tests answer every request themselves. If one is missed, this stops it from leaving.
    proxy: { server: 'http://127.0.0.1:9' },
  },
  // The engines behind the app's web view: WebKit on iPhone, Chromium on Android.
  projects: [
    { name: 'iphone', use: devices['iPhone 15'] },
    { name: 'android', use: devices['Pixel 7'] },
  ],
});
