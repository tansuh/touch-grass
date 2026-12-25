import { expect, test, type Page } from '@playwright/test';
import { buildSync } from 'esbuild';

import type { setFilter as SetFilter } from '../../src/filters/settings';
import type * as Store from '../../src/screen-time/store';
import type { app as App } from './native-stubs';

declare const app: typeof App;
declare const setFilter: typeof SetFilter;
declare const store: typeof Store;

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
        import * as store from '@/screen-time/store';
        import { app, Platform, show } from '${STUBS}';
        Platform.OS = '${os}';
        Object.assign(window, { app, setFilter, store });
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

test.describe('screen time', () => {
  const HOLD = 'window.__touchGrassApp?.hold(true); true;';
  const LET_GO = 'window.__touchGrassApp?.hold(false); true;';
  const LEAVE = 'window.__touchGrassApp?.leaveReels(); true;';
  const send = (page: Page, name: string, nativeEvent: object) =>
    page.evaluate(([event, data]) => app.webView[event as string]({ nativeEvent: data }), [name, nativeEvent] as const);
  const say = async (page: Page, ...messages: string[]) => {
    for (const data of messages) await send(page, 'onMessage', { data });
  };
  /** The scripts that the page got since the last time, without the check of its background. */
  const scripts = (page: Page) =>
    page.evaluate(() => app.scripts.splice(0).filter((script) => script.includes('__touchGrassApp')));
  const minutes = (page: Page, count: number) => page.clock.runFor(count * 60_000);
  /** The seconds that are saved for Instagram and for Reels. */
  const usage = (page: Page) =>
    page.evaluate(() => {
      const { used } = JSON.parse(app.saved['screen-time-usage']);
      return [Math.round(used.instagram / 1000), Math.round(used.reels / 1000)];
    });
  const anyCover = (page: Page) => page.getByText("Time's up");
  const cover = (page: Page, name: string) => page.getByText(`Time's up for ${name}`);
  const URL = 'https://www.instagram.com/';

  /** Opens the app at noon with these limits, on a page that is ready. */
  async function start(page: Page, instagram: number | null, reels: number | null, os = 'android') {
    await page.clock.install({ time: new Date(2026, 2, 3, 12) });
    await open(page, os);
    await page.evaluate(
      ([all, some]) => {
        store.setLimit('instagram', all);
        store.setLimit('reels', some);
      },
      [instagram, reels],
    );
    await say(page, 'login:no', 'reels:off', 'page:ready');
    await page.clock.runFor(50);
  }

  test('counts reels for both limits, and the rest only for Instagram', async ({ page }) => {
    await start(page, null, null);
    await minutes(page, 1);
    await say(page, 'reels:on');
    await minutes(page, 2);
    await say(page, 'reels:off');
    await minutes(page, 1);
    await page.evaluate(() => app.setAppState('inactive'));
    const [all, reels] = await usage(page);
    expect(Math.abs(all - 240)).toBeLessThan(3);
    expect(Math.abs(reels - 120)).toBeLessThan(3);
    // Nothing covers the page without a limit, and nothing is said to it.
    await expect(anyCover(page)).toHaveCount(0);
    expect(await scripts(page)).toEqual([]);
  });

  const reload = (page: Page) => page.evaluate(() => app.webView.onContentProcessDidTerminate({}));
  for (const [name, stop, goOn] of [
    [
      'in the settings',
      (page: Page) => page.evaluate(() => app.setFocused(false)),
      (page: Page) => page.evaluate(() => app.setFocused(true)),
    ],
    [
      'in the background',
      (page: Page) => page.evaluate(() => app.setAppState('background')),
      (page: Page) => page.evaluate(() => app.setAppState('active')),
    ],
    ['in a login', (page: Page) => say(page, 'login:yes'), (page: Page) => say(page, 'login:no')],
    ['before the page is ready', reload, (page: Page) => say(page, 'page:ready')],
  ] as const) {
    test(`counts nothing ${name}`, async ({ page }) => {
      await start(page, 5, 5);
      await say(page, 'reels:on');
      await page.clock.runFor(10_000);
      await stop(page);
      await page.clock.runFor(100);
      const before = await usage(page);
      await minutes(page, 30);
      expect(await usage(page)).toEqual(before);
      await goOn(page);
      await page.clock.runFor(20_000);
      await expect(anyCover(page)).toHaveCount(0);
      const [all, reels] = await usage(page);
      for (const [now, then] of [[all, before[0]], [reels, before[1]]]) {
        expect(now - then).toBeGreaterThan(10);
        expect(now - then).toBeLessThan(25);
      }
    });
  }

  test('a phone that suspends the app without a word adds at most a few seconds', async ({ page }) => {
    await start(page, 5, null);
    // The time jumps, and each timer runs once.
    await page.clock.fastForward(60 * 60_000);
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
    await page.evaluate(() => app.setAppState('background'));
    expect((await usage(page))[0]).toBeLessThan(10);
  });

  for (const os of ['ios', 'android']) {
    test(`covers and stops Instagram when its time runs out, without loading it again, on ${os}`, async ({ page }) => {
      await start(page, 5, null, os);
      await minutes(page, 4.9);
      await expect(anyCover(page)).toHaveCount(0);
      await expect(page.locator('[inert] main')).toHaveCount(0);
      expect(await scripts(page)).toEqual([]);

      await minutes(page, 0.2);
      await expect(cover(page, 'Instagram')).toBeVisible();
      await expect(page.getByText('You have reached your limit of 5 min for today.')).toBeVisible();
      await expect(page.getByText('Back to Instagram')).toHaveCount(0);
      await expect(page.locator('[inert] main')).toHaveCount(1);
      expect(await scripts(page)).toEqual([HOLD]);
      // Android's button leaves the app, also if the page could go back.
      await page.evaluate(() => app.webView.onNavigationStateChange({ canGoBack: true }));
      expect(await page.evaluate(() => app.back())).toBe(false);
      // The time while it is covered does not count.
      const before = await usage(page);
      await minutes(page, 30);
      expect(await usage(page)).toEqual(before);

      await page.getByText('Ignore for 5 minutes').click();
      await page.clock.runFor(100);
      await expect(anyCover(page)).toHaveCount(0);
      await expect(page.locator('[inert] main')).toHaveCount(0);
      expect(await scripts(page)).toEqual([LET_GO]);
      expect(await page.evaluate(() => app.back())).toBe(true);
      await minutes(page, 4.9);
      await expect(anyCover(page)).toHaveCount(0);
      await minutes(page, 0.2);
      await expect(cover(page, 'Instagram')).toBeVisible();

      await page.getByText('Ignore for today').click();
      await minutes(page, 60);
      await expect(anyCover(page)).toHaveCount(0);
      expect(await page.evaluate(() => [app.webViews, app.reloads])).toEqual([1, 0]);
    });

    test(`shows "Try again" and counts nothing after a failed load, until a page has loaded, on ${os}`, async ({ page }) => {
      await start(page, 5, null, os);
      const fail = async () => {
        await page.evaluate(() => {
          app.hasError = true;
        });
        await send(page, 'onLoadEnd', { url: '', code: -2, description: 'No connection' });
        await page.clock.runFor(100);
      };
      const tryAgain = async () => {
        await page.getByRole('button', { name: 'Try again' }).click();
        await page.evaluate(() => {
          app.hasError = false;
        });
        await send(page, 'onLoadStart', { url: URL });
        await page.clock.runFor(100);
      };
      const recoveries = [() => say(page, 'page:ready'), () => send(page, 'onLoadEnd', { url: URL })];

      await minutes(page, 1);
      for (const recover of recoveries) {
        await fail();
        await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
        const before = await usage(page);
        await minutes(page, 30);
        await tryAgain();
        await minutes(page, 1);
        expect(await usage(page)).toEqual(before);
        await recover();
        await page.clock.runFor(20_000);
        const counted = (await usage(page))[0] - before[0];
        expect(counted).toBeGreaterThan(10);
        expect(counted).toBeLessThan(25);
      }

      await minutes(page, 5);
      await expect(cover(page, 'Instagram')).toBeVisible();
      for (const recover of recoveries) {
        await scripts(page);
        await fail();
        await expect(anyCover(page)).toHaveCount(0);
        await expect(page.locator('[inert]')).toHaveCount(0);
        const reloads = await page.evaluate(() => app.reloads);
        await tryAgain();
        expect(await page.evaluate(() => app.reloads)).toBe(reloads + 1);
        if (os === 'android') await send(page, 'onLoadEnd', { url: `${URL}old/` });
        await page.clock.runFor(2000);
        await expect(anyCover(page)).toHaveCount(0);
        // The old page behind the error stays silent.
        expect(await scripts(page)).not.toContain(LET_GO);
        await recover();
        await page.clock.runFor(100);
        await expect(cover(page, 'Instagram')).toBeVisible();
        expect(await scripts(page)).toContain(HOLD);
      }
    });
  }

  test('covers only reels when their time runs out, and leads back to Instagram', async ({ page }) => {
    await start(page, null, 5);
    await minutes(page, 20);
    await say(page, 'reels:on');
    await minutes(page, 5.1);
    await expect(cover(page, 'Reels')).toBeVisible();
    expect(await scripts(page)).toEqual([HOLD]);
    await page.getByText('Back to Instagram').click();
    expect(await scripts(page)).toEqual([LEAVE]);
    expect(await page.evaluate(() => app.back())).toBe(true);
    expect(await scripts(page)).toEqual([LEAVE]);
    // Until the next page is there.
    await expect(cover(page, 'Reels')).toBeVisible();
    await say(page, 'reels:off');
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
    await say(page, 'reels:on');
    await page.clock.runFor(100);
    await expect(cover(page, 'Reels')).toBeVisible();
  });

  test('shows the limit of Instagram first, and each is ignored on its own', async ({ page }) => {
    await start(page, 5, 5);
    await say(page, 'reels:on');
    await minutes(page, 5.1);
    await expect(cover(page, 'Instagram')).toBeVisible();
    await expect(cover(page, 'Reels')).toHaveCount(0);
    await page.getByText('Ignore for today').click();
    await page.clock.runFor(100);
    await expect(cover(page, 'Reels')).toBeVisible();
    await page.getByText('Ignore for today').click();
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
  });

  test('stays silent behind the settings after a higher limit, until the user is back', async ({ page }) => {
    await start(page, null, 5);
    await say(page, 'reels:on');
    await minutes(page, 5.1);
    await expect(cover(page, 'Reels')).toBeVisible();
    expect(await scripts(page)).toEqual([HOLD]);
    await page.evaluate(() => app.setFocused(false));
    await page.evaluate(() => store.setLimit('reels', 30));
    await page.clock.runFor(2000);
    await expect(anyCover(page)).toHaveCount(0);
    expect(await scripts(page)).toEqual([]);
    await page.evaluate(() => app.setFocused(true));
    await page.clock.runFor(100);
    expect(await scripts(page)).toEqual([LET_GO]);

    // A lower limit stops the page at once, also behind the settings.
    await page.evaluate(() => app.setFocused(false));
    await page.evaluate(() => store.setLimit('reels', 5));
    await page.clock.runFor(100);
    expect(await scripts(page)).toEqual([HOLD]);
  });

  test('holds each page that loads while it is covered', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 5.1);
    expect(await scripts(page)).toEqual([HOLD]);
    await send(page, 'onLoadStart', { url: URL });
    for (const message of ['login:no', 'reels:off', 'page:ready']) {
      await say(page, message);
      expect(await scripts(page), message).toEqual([HOLD]);
    }
    await send(page, 'onLoadEnd', { url: URL });
    expect(await scripts(page)).toEqual([HOLD]);
  });

  test('never covers a login', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 5.1);
    await expect(cover(page, 'Instagram')).toBeVisible();
    await say(page, 'login:yes');
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
    expect((await scripts(page)).at(-1)).toBe(LET_GO);
    await say(page, 'login:no');
    await page.clock.runFor(100);
    await expect(cover(page, 'Instagram')).toBeVisible();
  });

  test('not allowing to ignore for a day hides that button and ends it', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 5.1);
    await page.getByText('Ignore for today').click();
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
    await page.evaluate(() => store.setAllowIgnoreForDay(false));
    await page.clock.runFor(100);
    await expect(cover(page, 'Instagram')).toBeVisible();
    await expect(page.getByText('Ignore for 5 minutes')).toBeVisible();
    await expect(page.getByText('Ignore for today')).toHaveCount(0);
    // Allowing it again brings back the button, but not what was ignored.
    await page.evaluate(() => store.setAllowIgnoreForDay(true));
    await page.clock.runFor(100);
    await expect(page.getByText('Ignore for today')).toBeVisible();
  });

  test('a changed limit applies at once, also when the old one was ignored', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 5.1);
    await page.getByText('Ignore for today').click();
    await minutes(page, 6);
    await expect(anyCover(page)).toHaveCount(0);
    const setLimit = async (limit: number | null) => {
      await page.evaluate((value) => store.setLimit('instagram', value), limit);
      await page.clock.runFor(100);
    };
    await setLimit(10);
    await expect(page.getByText('You have reached your limit of 10 min for today.')).toBeVisible();
    await setLimit(15);
    await expect(anyCover(page)).toHaveCount(0);
    await setLimit(5);
    await expect(cover(page, 'Instagram')).toBeVisible();
    await setLimit(null);
    await expect(anyCover(page)).toHaveCount(0);
  });

  test('a cover goes away at midnight', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 5.1);
    await page.clock.fastForward(11.9 * 60 * 60_000);
    await page.clock.runFor(100);
    // 23:59 or so.
    await expect(cover(page, 'Instagram')).toBeVisible();
    await minutes(page, 2);
    await expect(anyCover(page)).toHaveCount(0);
  });

  test('saves limits and time while it counts, and goes on when it cannot', async ({ page }) => {
    await start(page, 5, null);
    await minutes(page, 1);
    // The phone can stop the app at any time.
    expect((await usage(page))[0]).toBeGreaterThan(50);
    expect(JSON.parse(await page.evaluate(() => app.saved['screen-time-settings']))).toEqual({
      limits: { instagram: 5, reels: null },
      allowIgnoreForDay: true,
    });
    const errors: Error[] = [];
    page.on('pageerror', (error) => errors.push(error));
    await page.evaluate(() => {
      app.isDiskFull = true;
    });
    await minutes(page, 4.2);
    await expect(cover(page, 'Instagram')).toBeVisible();
    await page.getByText('Ignore for 5 minutes').click();
    await page.clock.runFor(100);
    await expect(anyCover(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
