import { expect, test, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';

import type { setFilter as SetFilter } from '../../src/filters/settings';
import type { app as App } from './native-stubs';

declare const app: typeof App;
declare const setFilter: typeof SetFilter;

const STUBS = './tests/browser/native-stubs.tsx';
const NATIVE = [
  'expo-router',
  'expo-router/react-navigation',
  'expo-sqlite/kv-store',
  'react-native',
  'react-native-reanimated',
  'react-native-safe-area-context',
  'react-native-webview',
];

async function open(page: Page, os = 'android') {
  const { outputFiles } = buildSync({
    stdin: {
      contents: `import { InstagramView } from '@/instagram/instagram-view';
        import { setFilter } from '@/filters/settings';
        import { app, Platform, show } from '${STUBS}';
        Platform.OS = '${os}';
        Object.assign(window, { app, setFilter });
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
  await expect.poll(() => page.evaluate(() => app.webViews)).toBe(1);
}

test('starts Instagram again when another website opens, but not for a link that was refused', async ({ page }) => {
  await open(page);
  const webViews = () => page.evaluate(() => app.webViews);
  const back = () => page.evaluate(() => app.back());
  /** What the web view reports, in this order, when a page opens. A refused link only does the second. */
  const start = (url: string) => page.evaluate((to) => app.webView.onLoadStart({ nativeEvent: { url: to } }), url);
  const change = (url: string) => page.evaluate((to) => app.webView.onNavigationStateChange({ url: to, canGoBack: true }), url);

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

test('covers the page until it is ready, has loaded or failed', async ({ page }) => {
  await open(page);
  const cover = page.locator('progress');
  const send = (name: string, nativeEvent: object) =>
    page.evaluate(([event, data]) => app.webView[event as string]({ nativeEvent: data }), [name, nativeEvent] as const);
  const url = 'https://m.facebook.com/login.php';
  const reload = () => page.evaluate(() => app.webView.onContentProcessDidTerminate({}));

  await expect(cover).toBeAttached();
  await send('onMessage', { data: 'login:no' });
  // Android reports the end of a page that only sent the user on.
  await send('onLoadStart', { url });
  await send('onLoadEnd', { url: 'https://www.instagram.com/' });
  await send('onLoadProgress', { progress: 0.9 });
  await page.waitForTimeout(100);
  await expect(cover).toBeAttached();

  for (const [name, nativeEvent] of [
    ['onMessage', { data: 'page:ready' }],
    ['onLoadEnd', { url }],
    ['onLoadProgress', { progress: 1 }],
    ['onLoadEnd', { url }],
    ['onLoadEnd', { url: '', code: -2, description: 'No connection' }],
    ['onLoadEnd', { url: '', code: -2, description: 'Still no connection' }],
  ] as const) {
    await send(name, nativeEvent);
    await expect(cover).not.toBeAttached();
    // A page that moves on by itself is not covered.
    await send('onLoadStart', { url });
    await page.waitForTimeout(50);
    await expect(cover).not.toBeAttached();
    await reload();
    await expect(cover).toBeAttached();
    // Android reports the load that this cancelled as finished. An error still shows "Try again".
    if (!('code' in nativeEvent)) {
      await send('onLoadEnd', { url });
      await send('onLoadProgress', { progress: 1 });
      await page.waitForTimeout(50);
      await expect(cover).toBeAttached();
      await send('onLoadStart', { url });
    }
  }

  await send('onMessage', { data: 'page:ready' });
  await expect(cover).not.toBeAttached();
  await page.evaluate(() => app.webView.onRenderProcessGone({}));
  await expect(cover).toBeAttached();
  expect(await page.evaluate(() => app.webViews)).toBe(2);
});

test('applies changed filters once, behind the filters or when the user comes back sooner', async ({ page }) => {
  await page.clock.install();
  await open(page);
  const reloads = () => page.evaluate(() => app.reloads);
  const focus = (focused: boolean) => page.evaluate((value) => app.setFocused(value), focused);
  const set = async (key: 'allowReelsFromFriends' | 'followingOnly', value: boolean) => {
    await page.evaluate(([name, on]) => setFilter(name, on), [key, value] as const);
    await page.clock.runFor(300);
  };
  await focus(false);
  await set('allowReelsFromFriends', false);
  await set('followingOnly', true);
  await set('allowReelsFromFriends', true);
  await page.clock.runFor(500);
  expect(await reloads()).toBe(0);
  await page.clock.runFor(300);
  expect(await reloads()).toBe(1);
  await focus(true);
  await page.clock.runFor(2000);
  expect(await reloads()).toBe(1);

  // Switched back in time.
  await focus(false);
  await set('allowReelsFromFriends', false);
  await set('allowReelsFromFriends', true);
  await page.clock.runFor(2000);
  await focus(true);
  await page.clock.runFor(100);
  expect(await reloads()).toBe(1);

  await focus(false);
  await set('allowReelsFromFriends', false);
  await focus(true);
  await page.clock.runFor(16);
  expect(await reloads()).toBe(2);
  await page.clock.runFor(2000);
  expect(await reloads()).toBe(2);
});

test('covers the page on iPhone until it is ready, has loaded or failed', async ({ page }) => {
  await open(page, 'ios');
  const cover = page.locator('progress');
  const send = (name: string, nativeEvent: object) =>
    page.evaluate(([event, data]) => app.webView[event as string]({ nativeEvent: data }), [name, nativeEvent] as const);
  const reload = () => page.evaluate(() => app.webView.onContentProcessDidTerminate({}));
  const url = 'https://m.facebook.com/login.php';

  // The page can end at another address than where it started.
  await send('onLoadStart', { url });
  await send('onLoadProgress', { progress: 1 });
  await page.waitForTimeout(50);
  await expect(cover).toBeAttached();
  await send('onLoadEnd', { url: url + '?next' });
  await expect(cover).not.toBeAttached();

  // The end of the last page, just after the reload.
  await reload();
  await send('onLoadEnd', { url });
  await page.waitForTimeout(50);
  await expect(cover).toBeAttached();
  await send('onLoadStart', { url });
  await send('onMessage', { data: 'page:ready' });
  await expect(cover).not.toBeAttached();

  await reload();
  await send('onLoadEnd', { url: '', code: -1009, description: 'No connection' });
  await expect(cover).not.toBeAttached();
});

/** Runs what the web view was told to, like a page would, and gives the page's answers to the app. */
const run = (page: Page) =>
  page.evaluate(() => {
    const said: string[] = [];
    window.ReactNativeWebView = { postMessage: (message) => said.push(message) };
    const scripts = app.scripts.splice(0);
    for (const script of scripts) if (script !== 'reload') (0, eval)(script);
    for (const data of said) app.webView.onMessage({ nativeEvent: { data } });
    return scripts.map((script) => (script === 'reload' ? script : 'script'));
  });

for (const os of ['ios', 'android']) {
  test(`has the background of the app, unless the page has none of its own, on ${os}`, async ({ page }) => {
    await open(page, os);
    const send = (name: string, nativeEvent: object) =>
      page.evaluate(([event, data]) => app.webView[event as string]({ nativeEvent: data }), [name, nativeEvent] as const);
    const style = () => page.evaluate(() => (app.webView as Record<string, unknown>).style);
    const url = 'https://www.instagram.com/';
    const themed = { backgroundColor: '#fff' };

    for (const [css, result] of [
      ['', false],
      ['html { background: #000 }', themed],
      ['body { background: rgb(1 2 3) }', themed],
      ['html, body { background: rgb(1 2 3 / 0) }', false],
    ] as const) {
      await page.evaluate((text) => {
        document.head.innerHTML = `<style>${text}</style>`;
      }, css);
      await send('onLoadStart', { url });
      await send('onMessage', { data: 'page:ready' });
      await expect(page.locator('progress')).not.toBeAttached();
      expect(await style()).toEqual(themed);
      await send('onLoadEnd', { url });
      await run(page);
      await expect.poll(style).toEqual(result);
      await page.evaluate(() => app.webView.onContentProcessDidTerminate({}));
      await expect.poll(style).toEqual(themed);
    }
  });
}

test('hides the old page before it applies changed filters, and shows it again after an error', async ({ page }) => {
  await open(page);
  const opacity = () => page.evaluate(() => document.body.style.opacity);

  // A page that has stopped is not told anything.
  await page.evaluate(() => app.webView.onContentProcessDidTerminate({}));
  expect(await run(page)).toEqual(['reload']);

  await page.evaluate(() => setFilter('followingOnly', true));
  await expect.poll(() => page.evaluate(() => app.reloads)).toBe(2);
  expect(await run(page)).toEqual(['script', 'reload']);
  expect(await opacity()).toBe('0');

  await page.evaluate(() => app.webView.onLoadEnd({ nativeEvent: { url: '', code: -2, description: 'No connection' } }));
  expect(await run(page)).toEqual(['script']);
  expect(await opacity()).toBe('');
});
