import { expect, test } from '@playwright/test';
import { buildSync } from 'esbuild';

import type { app as App } from './native-stubs';

declare const app: typeof App;

const STUBS = './tests/browser/native-stubs.tsx';
const NATIVE = [
  'expo-router',
  'expo-router/react-navigation',
  'expo-sqlite/kv-store',
  'react-native',
  'react-native-safe-area-context',
  'react-native-webview',
];

test('starts Instagram again when another website opens, but not for a link that was refused', async ({ page }) => {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `import { InstagramView } from '@/instagram/instagram-view';
        import { app, show } from '${STUBS}';
        window.app = app;
        show(<InstagramView />);`,
      loader: 'tsx',
      resolveDir: '.',
    },
    alias: Object.fromEntries(NATIVE.map((name) => [name, STUBS])),
    bundle: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    jsx: 'automatic',
    write: false,
  });
  await page.setContent('<body></body>');
  await page.addScriptTag({ content: outputFiles[0].text });
  const webViews = () => page.evaluate(() => app.webViews);
  const back = () => page.evaluate(() => app.back());
  /** What the web view reports, in this order, when a page opens. A refused link only does the second. */
  const start = (url: string) => page.evaluate((to) => app.webView.onLoadStart({ nativeEvent: { url: to } }), url);
  const change = (url: string) => page.evaluate((to) => app.webView.onNavigationStateChange({ url: to, canGoBack: true }), url);

  await expect.poll(webViews).toBe(1);
  expect(await back()).toBe(false);
  await page.evaluate(() => app.webView.onMessage({ nativeEvent: { data: 'login:no' } }));
  for (const url of ['https://www.instagram.com/someone/', 'https://m.facebook.com/login.php', 'about:blank']) {
    await start(url);
    await change(url);
  }
  await change('https://evil.example/');
  await page.waitForTimeout(100);
  expect(await webViews()).toBe(1);
  expect(await back()).toBe(true);

  // Both events come from the old web view, before the new one is there.
  await page.evaluate((url) => {
    const { onLoadStart, onNavigationStateChange } = app.webView;
    onLoadStart({ nativeEvent: { url } });
    onNavigationStateChange({ url, canGoBack: true });
  }, 'https://evil.example/');
  await expect.poll(webViews).toBe(2);
  expect(await back()).toBe(false);
});
