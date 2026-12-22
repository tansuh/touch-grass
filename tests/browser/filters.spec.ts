import { expect, test as base, type Page } from '@playwright/test';

import type { FilterSettings } from '../../src/filters/settings';
import { buildFilterScript } from '../../src/instagram/filter-script';

const ORIGIN = 'https://www.instagram.com';
const MOST_LOADS = 20;
const OFF: FilterSettings = {
  blockReels: false,
  allowReelsFromFriends: true,
  followingOnly: false,
  blockVerified: false,
};
const BLOCK_REELS = { ...OFF, blockReels: true };
const NO_REELS_AT_ALL = { ...BLOCK_REELS, allowReelsFromFriends: false };
const FOLLOWING_ONLY = { ...OFF, followingOnly: true };
const BLOCK_VERIFIED = { ...OFF, blockVerified: true };

/** Serves the same stand-in page for every address, with the filter script ahead of its content. */
class Site {
  settings = OFF;
  body = '';
  /** Addresses of the pages that were loaded, and the bodies of the data requests that were sent. */
  loads: string[] = [];
  dataRequests: string[] = [];
  /** What the script told the app. */
  messages: string[] = [];

  constructor(readonly page: Page) {}

  async start() {
    await this.page.exposeFunction('postToApp', (message: string) => this.messages.push(message));
    await this.page.addInitScript('window.ReactNativeWebView = { postMessage: window.postToApp }');
    await this.page.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== ORIGIN) return route.abort();
      if (request.resourceType() !== 'document') {
        this.dataRequests.push(request.postData() ?? '');
        return route.fulfill({ json: {} });
      }
      this.loads.push(url.pathname);
      // A page that keeps loading must fail its test, not go on until the time is up.
      if (this.loads.length > MOST_LOADS) return route.abort();
      return route.fulfill({
        contentType: 'text/html',
        // Without the viewport tag, the page is zoomed out and Linux ignores a scroll of one pixel.
        body: `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
          <script>${buildFilterScript(this.settings)}</script><body>${this.body}</body>`,
      });
    });
  }

  async open(path: string, settings: FilterSettings, body: string) {
    this.settings = settings;
    this.body = body;
    await this.page.goto(ORIGIN + path);
  }

  /** In-page navigation, the way Instagram moves between most pages. */
  push(path: string) {
    return this.page.evaluate((to) => history.pushState(null, '', to), path);
  }
}

const test = base.extend<{ site: Site }>({
  site: async ({ page }, use) => {
    const site = new Site(page);
    await site.start();
    await use(site);
  },
});

test('hides Reels posts in the feed', async ({ site, page }) => {
  const body = `<main>
    <article id="reel">Caption <a href="/someone/reel/AAA/">Reel</a></article>
    <article id="post">Caption <a href="/someone/p/BBB/">Post</a></article>
  </main>`;
  await site.open('/', BLOCK_REELS, body);
  await expect(page.locator('#post')).toBeVisible();
  await expect(page.locator('#reel')).toBeHidden();

  await site.open('/', OFF, body);
  await expect(page.locator('#reel')).toBeVisible();
});

test('allows zooming, which Instagram turns off', async ({ site, page }) => {
  const viewport = page.locator('meta[name="viewport"]').last();
  const limits = 'width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, viewport-fit=cover';
  await site.open('/', OFF, `<meta name="viewport" content="${limits}"><input style="font-size: 12px">`);
  const allowed = 'width=device-width, initial-scale=1, minimum-scale=1, viewport-fit=cover';
  await expect(viewport).toHaveAttribute('content', allowed);
  // Safari zooms in on a text box with smaller text when it is tapped.
  await expect(page.locator('input')).toHaveCSS('font-size', '16px');

  await page.evaluate((content) => {
    const metas = document.querySelectorAll('meta[name="viewport"]');
    metas[metas.length - 1].setAttribute('content', content);
  }, `${limits}, user-scalable=no`);
  await site.push('/someone/');
  await expect(viewport).toHaveAttribute('content', allowed);
});

test('hides the Reels tab', async ({ site, page }) => {
  const body = `<nav>
    <a href="/">Home</a>
    <a class="reels" href="/reels/">Reels</a>
    <a class="reels" href="/reels/?source=tab">Reels</a>
    <a class="reels" href="/someone/reels/">Reels</a>
  </nav>`;
  await site.open('/', BLOCK_REELS, body);
  await expect(page.getByText('Home')).toBeVisible();
  await expect(page.locator('.reels').filter({ visible: true })).toHaveCount(0);

  await site.open('/', OFF, body);
  await expect(page.locator('.reels').filter({ visible: true })).toHaveCount(3);
});

test('ignores taps on links to blocked Reels', async ({ site, page }) => {
  // Like Instagram, the page handles taps itself.
  const body = `
    <a href="/reel/AAA/"><span>Reel</span></a>
    <a href="/p/BBB/"><span>Post</span></a>
    <script>
      window.taps = [];
      document.addEventListener('click', function (event) {
        event.preventDefault();
        taps.push(event.target.textContent);
      });
    </script>`;
  await site.open('/', BLOCK_REELS, body);
  await page.getByText('Reel').click();
  await page.getByText('Post').click();
  expect(await page.evaluate('taps')).toEqual(['Post']);
  expect(site.loads).toEqual(['/']);
});

/** A list of reels, the way Instagram shows them: each as tall as the screen. */
const slide = (id: string, extra = '') =>
  `<div style="height: 100%; position: relative; scroll-snap-align: start">
    <video id="${id}" style="width: 100%; height: 100%; display: block"></video>${extra}
  </div>`;
const viewer = (slides: string, style = 'scroll-snap-type: y mandatory') =>
  `<div id="viewer" style="position: fixed; inset: 0; overflow-y: scroll; ${style}">${slides}</div>`;
const COMMENTS = `<div id="comments"
  style="position: absolute; bottom: 0; width: 100%; height: 200px; overflow-y: auto">
  <p style="height: 2000px; margin: 0">Comments</p>
</div>`;
const REELS = viewer(slide('first', COMMENTS) + slide('second') + slide('third'));

/** A chat with small videos in it, and a button that opens something on top. */
const chat = (opens: string) => `
  <div id="chat" style="height: 600px; overflow-y: auto">
    <button>Open</button>
    ${'<video style="width: 200px; height: 350px; display: block"></video>'.repeat(4)}
  </div>
  <template>${opens}</template>
  <script>
    document.querySelector('button').onclick = function () {
      document.body.append(document.querySelector('template').content.cloneNode(true));
    };
  </script>`;

/** Starts a video. It has no source, so it never plays, but it does stop being paused. */
const play = (page: Page, selector: string) =>
  page.evaluate((video) => {
    document.querySelector<HTMLVideoElement>(video)!.play().catch(() => {});
  }, selector);
const isPaused = (page: Page, selector: string) =>
  page.evaluate((video) => document.querySelector<HTMLVideoElement>(video)!.paused, selector);
const scrollTop = (page: Page, selector: string) =>
  page.evaluate((box) => document.querySelector(box)!.scrollTop, selector);

/** Drags a finger up over an element. Playwright can do that for real only in Chromium. */
async function swipe(page: Page, selector: string) {
  const box = (await page.locator(selector).first().boundingBox())!;
  const x = box.x + box.width / 2;
  const y = Math.max(box.y, 0) + 150;
  if (page.context().browser()!.browserType().name() === 'chromium') {
    const devtools = await page.context().newCDPSession(page);
    const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: number) =>
      devtools.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: at === undefined ? [] : [{ x, y: at }],
      });
    await send('touchStart', y);
    for (let step = 1; step <= 10; step++) await send('touchMove', y - step * 14);
    await send('touchEnd');
  } else {
    // Otherwise send the events, and scroll like the browser would if the page allows it.
    await page.evaluate(
      ([target, from]) => {
        const element = document.querySelector(target as string)!;
        const touch = (type: string, clientY: number) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          return element.dispatchEvent(Object.assign(event, { touches: [{ clientX: 100, clientY }] }));
        };
        touch('touchstart', from as number);
        if (!touch('touchmove', (from as number) - 140)) return;
        let scroller: Element | null = element;
        while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) {
          scroller = scroller.parentElement;
        }
        (scroller ?? document.documentElement).scrollBy(0, 500);
      },
      [selector, y],
    );
  }
  // Time for the page to move, and for the script to put it back.
  await page.waitForTimeout(500);
}

test.describe('a reel opened on top of a chat, without its own address', () => {
  test('scrolls when Reels are not blocked', async ({ site, page }) => {
    await site.open('/direct/t/1/', { ...OFF, allowReelsFromFriends: false }, chat(REELS));
    await page.getByText('Open').click();
    await play(page, '#first');
    await swipe(page, '#first');
    expect(await scrollTop(page, '#viewer')).toBeGreaterThan(100);
    await play(page, '#second');
    await page.waitForTimeout(200);
    expect(await isPaused(page, '#second')).toBe(false);
    expect(site.loads).toEqual(['/direct/t/1/']);
  });

  test('closes when reels from friends are not allowed, without reloading again', async ({ site, page }) => {
    await site.open('/direct/t/1/', NO_REELS_AT_ALL, chat(REELS));
    await page.getByText('Open').click();
    await play(page, '#first');
    await expect(page.locator('#viewer')).toHaveCount(0);
    await expect(page.getByText('Open')).toBeVisible();
    // Even if the chat comes back with the reel still open, it loads only once.
    site.body = chat('') + REELS;
    await page.reload();
    await play(page, '#first');
    await page.waitForTimeout(500);
    expect(site.loads).toEqual(['/direct/t/1/', '/direct/t/1/', '/direct/t/1/']);
  });

  for (const [name, style] of [
    ['that snaps', 'scroll-snap-type: y mandatory'],
    ['that does not snap', ''],
  ]) {
    test(`stays on that reel when they are allowed, in a list ${name}`, async ({ site, page }) => {
      const reels = viewer(slide('first', COMMENTS) + slide('second'), style);
      await site.open('/direct/t/1/', BLOCK_REELS, chat(reels));
      await page.getByText('Open').click();
      await play(page, '#first');
      await swipe(page, '#first');
      expect(await scrollTop(page, '#viewer')).toBe(0);

      // Instagram adds the next reels later.
      await page.evaluate((html) => {
        document.querySelector('#viewer')!.insertAdjacentHTML('beforeend', html);
      }, slide('third'));
      await swipe(page, '#first');
      expect(await scrollTop(page, '#viewer')).toBe(0);

      for (const how of ['instant', 'smooth'] as const) {
        await page.evaluate((behavior) => {
          const box = document.querySelector('#viewer')!;
          box.scrollTo({ top: box.clientHeight, behavior });
        }, how);
        await page.waitForTimeout(500);
        expect(await scrollTop(page, '#viewer')).toBe(0);
      }

      await play(page, '#second');
      await expect.poll(() => isPaused(page, '#second')).toBe(true);
      expect(await isPaused(page, '#first')).toBe(false);

      // Otherwise the space bar presses the button again.
      await page.getByText('Open').blur();
      for (const key of ['ArrowDown', 'PageDown', 'End', ' ']) await page.keyboard.press(key);
      await page.waitForTimeout(300);
      expect(await scrollTop(page, '#viewer')).toBe(0);

      await swipe(page, '#comments');
      expect(await scrollTop(page, '#comments')).toBeGreaterThan(50);
      expect(await scrollTop(page, '#viewer')).toBe(0);
      expect(site.loads).toEqual(['/direct/t/1/']);
    });
  }

  test('ignores links to other reels, but not to its comments', async ({ site, page }) => {
    const links = `<div style="position: absolute; top: 100px">
      <a href="/p/BBB/">Next</a> <a href="/p/AAA/comments/">Comments</a></div>`;
    const listen = `<script>
      window.taps = [];
      document.addEventListener('click', function (event) {
        if (!event.target.closest('a')) return;
        event.preventDefault();
        taps.push(event.target.textContent);
      });
    </script>`;
    await site.open('/direct/t/1/', BLOCK_REELS, chat(viewer(slide('first', links) + slide('second'))) + listen);
    await page.getByText('Open').click();
    await page.getByText('Next').click();
    await page.getByText('Comments').click();
    expect(await page.evaluate('taps')).toEqual(['Comments']);
  });
});

test('a reel from a chat stays put at its own address, and the next address leaves it', async ({ site, page }) => {
  await site.open('/direct/t/1/', BLOCK_REELS, chat(REELS));
  await page.getByText('Open').click();
  await page.goto(`${ORIGIN}/reel/AAA/`);
  await page.getByText('Open').click();
  await play(page, '#first');
  await swipe(page, '#first');
  expect(await scrollTop(page, '#viewer')).toBe(0);
  expect(site.loads).toEqual(['/direct/t/1/', '/reel/AAA/']);
  await site.push('/reel/BBB/');
  await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
  await page.waitForTimeout(300);
  expect(site.loads).toEqual(['/direct/t/1/', '/reel/AAA/', '/direct/t/1/']);
});

for (const path of ['/reels/AAA/', '/reel/AAA/']) {
  test(`a reel that a chat opens at ${path} gets its own page, and going back returns to the chat`, async ({ site, page }) => {
    await site.open('/', BLOCK_REELS, chat(REELS));
    await page.goto(`${ORIGIN}/direct/t/1/`);
    await site.push(path);
    await expect.poll(() => site.loads).toEqual(['/', '/direct/t/1/', '/reel/AAA/']);
    await expect(page).toHaveURL(`${ORIGIN}/reel/AAA/`);
    await expect(page.getByText('Open')).toBeVisible();

    // Instagram may change the address of that page, or open the comments.
    await page.evaluate(() => history.replaceState(null, '', '/reels/AAA/'));
    await site.push('/reel/AAA/comments/');
    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/reels/AAA/`);
    await expect(page.getByText('Open')).toBeVisible();
    await page.waitForTimeout(300);
    expect(site.loads).toHaveLength(3);

    await page.goBack();
    await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
    await expect(page.getByText('Open')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
    expect(site.loads.filter((load) => load.startsWith('/reel'))).toEqual(['/reel/AAA/']);
  });
}

/** Sends some pages on to another address as soon as they have loaded, after a click that is no tap. */
const sendOn = (to: string) => `Page<script>
  addEventListener('load', function () {
    setTimeout(function () {
      document.body.click();
      var to = ${to};
      if (to) location.replace(to);
    }, 30);
  });
</script>`;

test('a login that continues to a blocked page ends on the homepage', async ({ site, page }) => {
  const body = sendOn(`new URLSearchParams(location.search).get('next')`);
  await site.open('/accounts/login/?next=/reels/', NO_REELS_AT_ALL, body);
  await page.waitForTimeout(1000);
  expect(site.loads).toEqual(['/accounts/login/', '/reels/', '/']);
});

test('any other page that leads to a blocked reel is not returned to forever', async ({ site, page }) => {
  await site.open('/someone/', NO_REELS_AT_ALL, sendOn(`location.pathname === '/someone/' && '/reel/AAA/'`));
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await page.waitForTimeout(500);
  expect(site.loads).toHaveLength(9);
  expect(site.loads.at(-1)).toBe('/');
});

test('every blocked reel that is tapped in a chat leads back to that chat', async ({ site, page }) => {
  // Instagram can change the address a few times while the chat is loading again.
  const body = `<button onclick="for (let i = 0; i < 5; i++) history.pushState(null, '', '/reel/AAA/')">
    Open</button>`;
  await site.open('/direct/t/1/', NO_REELS_AT_ALL, body);
  for (let taps = 1; taps <= 5; taps++) {
    await page.getByText('Open').click();
    await expect.poll(() => site.loads.length).toBe(taps + 1);
    await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
    await expect(page.getByText('Open')).toBeVisible();
  }
  expect(site.loads).toEqual(Array(6).fill('/direct/t/1/'));
});

test('comments that were loaded as a new page lead back to the reel', async ({ site, page }) => {
  await site.open('/direct/t/1/', BLOCK_REELS, 'Page');
  await page.goto(`${ORIGIN}/reel/AAA/`);
  await page.goto(`${ORIGIN}/reel/AAA/comments/`);
  await site.push('/reel/AAA/');
  await expect.poll(() => site.loads.at(-1)).toBe('/reel/AAA/');
  await expect(page.getByText('Page')).toBeVisible();
  expect(site.loads).toEqual(['/direct/t/1/', '/reel/AAA/', '/reel/AAA/comments/', '/reel/AAA/']);
});

test.describe("with the sizes of Instagram's own pages", () => {
  test.use({ viewport: { width: 402, height: 724 } });

  // Each video is taller than its place in the list, and covers the top of the next one.
  const reels = Array.from({ length: 7 }, (_, index) =>
    `<div style="height: 679px"><img alt="">
      <video id="reel-${index}" style="position: absolute; width: 402px; height: 724px"></video></div>`,
  ).join('');

  for (const height of [724, 679]) {
    for (const index of [0, 2]) {
      test(`stays on reel ${index} of a list that is ${height} high`, async ({ site, page }) => {
        const list = `<div id="viewer" style="position: fixed; top: 0; width: 402px; height: ${height}px;
          overflow-y: scroll">${reels}</div>`;
        await site.open('/direct/t/1/', BLOCK_REELS, chat(list));
        await page.getByText('Open').click();
        const top = index * 679;
        await page.evaluate((to) => document.querySelector('#viewer')!.scrollTo(0, to), top);
        await play(page, `#reel-${index}`);
        await swipe(page, `#reel-${index}`);
        expect(await scrollTop(page, '#viewer')).toBe(top);

        await page.evaluate(() => document.querySelector('#viewer')!.scrollBy(0, 679));
        await expect.poll(() => scrollTop(page, '#viewer')).toBe(top);
        await play(page, `#reel-${index + 1}`);
        await expect.poll(() => isPaused(page, `#reel-${index + 1}`)).toBe(true);
        expect(await isPaused(page, `#reel-${index}`)).toBe(false);
        expect(site.loads).toEqual(['/direct/t/1/']);
      });
    }
  }

  test('closes the list when reels from friends are not allowed', async ({ site, page }) => {
    const list = `<div id="viewer" style="position: fixed; inset: 0; overflow-y: scroll">${reels}</div>`;
    await site.open('/direct/t/1/', NO_REELS_AT_ALL, chat(list));
    await page.getByText('Open').click();
    await play(page, '#reel-0');
    await expect(page.locator('#viewer')).toHaveCount(0);
    expect(site.loads).toEqual(['/direct/t/1/', '/direct/t/1/']);
  });

  test("a reel's own page scrolls", async ({ site, page }) => {
    const body = `<main style="height: 868px">
      <video id="only" style="width: 402px; height: 503px; display: block"></video></main>`;
    await site.open('/direct/t/1/', BLOCK_REELS, body);
    await page.goto(`${ORIGIN}/reel/AAA/`);
    await play(page, '#only');
    await swipe(page, '#only');
    expect(await page.evaluate('scrollY')).toBeGreaterThan(50);
    expect(await isPaused(page, '#only')).toBe(false);
  });
});

test.describe('the reel that was tapped in a chat', () => {
  test.use({ viewport: { width: 402, height: 724 } });

  // The list as recorded on Instagram: in a box over the chat, with the slides two levels down. The
  // box is not as tall as the window, so the top of the next slide is inside the window.
  const reel = (id: string, height = 654) => `
    <div class="slide" id="slide-${id}" style="height: 654px; scroll-snap-align: start">
      <video id="${id}" style="width: 402px; height: ${height}px; display: block"></video></div>`;
  const wide = (id: string) => reel(id, 226);
  const picture = (id: string) =>
    `<div class="slide" id="slide-${id}" style="height: 654px; scroll-snap-align: start"></div>`;
  const list = (...slides: string[]) => `
    <div id="viewer" style="position: fixed; top: 0; width: 402px; height: 654px; overflow-y: scroll;
      scroll-snap-type: y mandatory"><div id="slides">${slides.join('')}</div></div>`;

  async function open(site: Site, page: Page, settings: FilterSettings, ...slides: string[]) {
    await site.open('/direct/t/1/', settings, chat(list(...slides)));
    await page.getByText('Open').click();
  }
  const add = (page: Page, where: 'afterbegin' | 'beforeend', ...slides: string[]) =>
    page.evaluate(
      ([position, html]) =>
        document.querySelector('#slides')!.insertAdjacentHTML(position as InsertPosition, html),
      [where, slides.join('')],
    );
  /** Puts the video in a slide that had only a picture. */
  const load = (page: Page, id: string, slide: string) =>
    page.evaluate(
      ([selector, html]) => {
        document.querySelector(selector)!.outerHTML = html;
      },
      [`#slide-${id}`, slide],
    );
  /** Starts a video and gives the script time to notice. */
  async function start(page: Page, id: string) {
    await play(page, `#${id}`);
    await page.waitForTimeout(200);
  }
  /** Scrolls to a reel like Instagram's own scripts do, without a touch. */
  const scrollTo = (page: Page, id: string) =>
    page.evaluate((reelId) => {
      const { offsetTop } = document.getElementById(`slide-${reelId}`)!;
      document.querySelector('#viewer')!.scrollTo({ top: offsetTop, behavior: 'instant' });
    }, id);
  /** The reel that fills the list. */
  const shown = (page: Page) =>
    page.evaluate(() => {
      const slides = Array.from(document.querySelectorAll('.slide'));
      const slide = slides.find((each) => Math.abs(each.getBoundingClientRect().top) <= 1);
      return slide?.id.replace('slide-', '');
    });
  /** Tries to get from the tapped reel, which is playing, to the next one. */
  async function expectToStay(page: Page, tapped: string, next: string) {
    await expect.poll(() => shown(page)).toBe(tapped);
    await swipe(page, `#slide-${tapped}`);
    expect(await shown(page)).toBe(tapped);
    await scrollTo(page, next);
    await expect.poll(() => shown(page)).toBe(tapped);
    await play(page, `#${next}`);
    await expect.poll(() => isPaused(page, `#${next}`)).toBe(true);
    expect(await isPaused(page, `#${tapped}`)).toBe(false);
    expect(await shown(page)).toBe(tapped);
  }

  test('stays when its video is wide, and so not as tall as the screen', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, wide('tapped'), reel('next'), reel('last'));
    await start(page, 'tapped');
    await expectToStay(page, 'tapped', 'next');
    expect(site.loads).toEqual(['/direct/t/1/']);
  });

  for (const late of [false, true]) {
    test(`closes when it is wide and not allowed, with others ${late ? 'added later' : 'below'}`, async ({ site, page }) => {
      const others = [reel('next'), reel('last')];
      await open(site, page, NO_REELS_AT_ALL, wide('tapped'), ...(late ? [] : others));
      // From inside the page, as it can close at any moment.
      await page.evaluate((html) => {
        document.querySelector<HTMLVideoElement>('#tapped')!.play().catch(() => {});
        setTimeout(() => document.querySelector('#slides')?.insertAdjacentHTML('beforeend', html), 300);
      }, late ? others.join('') : '');
      await expect(page.locator('#viewer')).toHaveCount(0);
      await expect(page.getByText('Open')).toBeVisible();
      await page.waitForTimeout(500);
      expect(site.loads).toEqual(['/direct/t/1/', '/direct/t/1/']);
    });
  }

  test('is shown when Instagram scrolls to it past other reels', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('suggested'), reel('tapped'), reel('next'));
    await start(page, 'suggested');
    await scrollTo(page, 'tapped');
    await start(page, 'tapped');
    expect(await shown(page)).toBe('tapped');
    expect(await isPaused(page, '#tapped')).toBe(false);
    await expectToStay(page, 'tapped', 'next');
  });

  test('is shown when it is added above others that already play', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('next'), reel('last'));
    await start(page, 'next');
    await add(page, 'afterbegin', reel('tapped'));
    // Already before it plays.
    await expect.poll(() => shown(page)).toBe('tapped');
    await start(page, 'tapped');
    await expect.poll(() => isPaused(page, '#next')).toBe(true);
    await expectToStay(page, 'tapped', 'next');
  });

  test('is still shown when Instagram adds reels above it', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('tapped'));
    await start(page, 'tapped');
    await add(page, 'beforeend', reel('next'));
    await add(page, 'afterbegin', reel('above-1'), reel('above-2'));
    await play(page, '#above-1');
    await expectToStay(page, 'tapped', 'next');
    await scrollTo(page, 'above-1');
    await expect.poll(() => shown(page)).toBe('tapped');
  });

  test('is shown again when its end moves on to the next one', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('tapped'), reel('next'));
    await start(page, 'tapped');
    await page.evaluate(() => document.querySelector('#tapped')!.dispatchEvent(new Event('ended')));
    await scrollTo(page, 'next');
    await expect.poll(() => shown(page)).toBe('tapped');
  });

  test('stays while more are added, and so does the next one that is tapped', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('tapped'));
    await start(page, 'tapped');
    await add(page, 'beforeend', reel('more-1'), reel('more-2'));
    await expectToStay(page, 'tapped', 'more-1');
    await add(page, 'beforeend', ...[3, 4, 5, 6, 7, 8].map((index) => reel(`more-${index}`)));
    await expectToStay(page, 'tapped', 'more-3');

    await page.evaluate((html) => {
      document.querySelector('#viewer')!.remove();
      document.querySelector('template')!.innerHTML = html;
    }, list(reel('other')));
    await swipe(page, '#chat video');
    expect(await scrollTop(page, '#chat')).toBeGreaterThan(50);
    await page.getByText('Open').click();
    await start(page, 'other');
    await add(page, 'beforeend', reel('more-1'), reel('more-2'));
    await expectToStay(page, 'other', 'more-1');
    expect(site.loads).toEqual(['/direct/t/1/']);
  });

  test('is not swapped for the one next to it while it is only a picture', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('above'), picture('tapped'), reel('next'));
    await scrollTo(page, 'tapped');
    await swipe(page, '#slide-tapped');
    expect(await shown(page)).toBe('tapped');
    await load(page, 'tapped', reel('tapped'));
    await start(page, 'tapped');
    await expectToStay(page, 'tapped', 'next');
  });

  test('keeps playing when a second video takes over in the same slide', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, reel('tapped'), reel('next'));
    await start(page, 'tapped');
    await swipe(page, '#slide-tapped');
    await page.evaluate(() => {
      const first = document.querySelector<HTMLVideoElement>('#tapped')!;
      const second = first.cloneNode() as HTMLVideoElement;
      second.id = 'second';
      first.after(second);
      first.style.display = 'none';
    });
    await start(page, 'second');
    expect(await isPaused(page, '#second')).toBe(false);
    await start(page, 'next');
    expect(await isPaused(page, '#next')).toBe(true);
    expect(await isPaused(page, '#second')).toBe(false);
    expect(await shown(page)).toBe('tapped');
  });

  test('plays when its wide video comes after that of the next one', async ({ site, page }) => {
    await open(site, page, BLOCK_REELS, picture('tapped'), reel('next'), reel('last'));
    await start(page, 'next');
    await load(page, 'tapped', wide('tapped'));
    await start(page, 'tapped');
    await expect.poll(() => isPaused(page, '#next')).toBe(true);
    await expectToStay(page, 'tapped', 'next');
  });
});

for (const [when, started] of [
  ['once it plays', true],
  ['before it plays', false],
] as const) {
  test(`a mouse wheel cannot move on from a reel ${when}`, async ({ site, page, browserName }) => {
    test.skip(browserName === 'webkit', 'Playwright has no mouse wheel in mobile WebKit');
    await site.open('/direct/t/1/', BLOCK_REELS, chat(REELS));
    await page.getByText('Open').click();
    if (started) await play(page, '#first');
    await page.mouse.move(150, 150);
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(500);
    expect(await scrollTop(page, '#viewer')).toBe(0);
  });
}

test('blocking Reels leaves other pages with videos scrolling', async ({ site, page }) => {
  const video = '<video style="width: 100%; height: 600px; display: block"></video>';
  const posts = `<main><article id="post">${video}<p>Caption</p></article>${video.repeat(3)}</main>`;
  for (const settings of [BLOCK_REELS, NO_REELS_AT_ALL]) {
    await site.open('/direct/t/1/', settings, chat(''));
    await play(page, '#chat video');
    await swipe(page, '#chat video');
    expect(await scrollTop(page, '#chat')).toBeGreaterThan(50);

    for (const path of ['/', '/p/PPP/']) {
      await site.open(path, settings, posts);
      await play(page, 'video');
      await swipe(page, '#post');
      expect(await page.evaluate('scrollY')).toBeGreaterThan(50);
    }
  }
  expect(site.loads).toEqual(['/direct/t/1/', '/', '/p/PPP/', '/direct/t/1/', '/', '/p/PPP/']);
});

test('the homepage scrolls when it is drawn in the box that held a reel', async ({ site, page }) => {
  await site.open('/direct/t/1/', BLOCK_REELS, REELS);
  await play(page, '#first');
  await swipe(page, '#first');
  expect(await scrollTop(page, '#viewer')).toBe(0);

  await page.evaluate(() => {
    const video = '<video style="width: 100%; height: 600px; display: block"></video>';
    const box = document.querySelector<HTMLElement>('#viewer')!;
    box.style.scrollSnapType = 'none';
    box.innerHTML = `<div id="post">${video}</div>${video}`;
  });
  await site.push('/');
  await swipe(page, '#post');
  expect(await scrollTop(page, '#viewer')).toBeGreaterThan(50);
  expect(site.loads).toEqual(['/direct/t/1/']);
});

test('a list in a chat that snaps, with one small video, still scrolls', async ({ site, page }) => {
  const message = '<p style="height: 300px; margin: 0; scroll-snap-align: start">Message</p>';
  const body = `<button>Tap</button>
    <div id="list" style="height: 600px; overflow-y: auto; scroll-snap-type: y mandatory">
    <video id="small" style="width: 200px; height: 300px; display: block; scroll-snap-align: start"></video>
    ${message.repeat(8)}</div>`;
  for (const settings of [BLOCK_REELS, NO_REELS_AT_ALL]) {
    await site.open('/direct/t/1/', settings, body);
    await page.getByText('Tap').click();
    await play(page, '#small');
    await page.waitForTimeout(200);
    await swipe(page, '#small');
    expect(await scrollTop(page, '#list')).toBeGreaterThan(50);
    expect(await isPaused(page, '#small')).toBe(false);
  }
  expect(site.loads).toEqual(['/direct/t/1/', '/direct/t/1/']);
});

test("a friend's own full-screen video still opens in a chat", async ({ site, page }) => {
  const video = `<div id="viewer" style="position: fixed; inset: 0; overflow-y: auto">
    <video id="first" style="width: 100%; height: 100%; display: block"></video></div>`;
  for (const settings of [BLOCK_REELS, NO_REELS_AT_ALL]) {
    await site.open('/direct/t/1/', settings, chat(video));
    await page.getByText('Open').click();
    await play(page, '#first');
    await page.waitForTimeout(300);
    await expect(page.locator('#first')).toBeVisible();
    expect(await isPaused(page, '#first')).toBe(false);
  }
  expect(site.loads).toEqual(['/direct/t/1/', '/direct/t/1/']);
});

test('does nothing when it runs a second time, as it does on Android', async ({ site, page }) => {
  await site.open('/', BLOCK_REELS, 'Page');
  const messages = site.messages.length;
  const unchanged = await page.evaluate((script) => {
    const state = () => [
      history.pushState,
      history.replaceState,
      JSON.parse,
      XMLHttpRequest.prototype.send,
      document.adoptedStyleSheets.length,
    ];
    const before = state();
    (0, eval)(script);
    return state().every((value, index) => value === before[index]);
  }, buildFilterScript({ ...BLOCK_REELS, followingOnly: true }));
  expect(unchanged).toBe(true);
  expect(site.messages).toHaveLength(messages);
});

const EXPLORE = `<main>
  <input placeholder="Search" />
  <a href="/someone/">Account</a>
  <a class="post" href="/p/AAA/">Post</a>
  <a class="post" href="/someone/reel/BBB/">Reel</a>
</main>`;

test('hides Explore posts but not search', async ({ site, page }) => {
  await site.open('/explore/', FOLLOWING_ONLY, EXPLORE);
  await expect(page.getByPlaceholder('Search')).toBeVisible();
  await expect(page.getByText('Account')).toBeVisible();
  await expect(page.locator('.post').filter({ visible: true })).toHaveCount(0);

  await site.open('/explore/', OFF, EXPLORE);
  await expect(page.locator('.post').filter({ visible: true })).toHaveCount(2);
});

for (const path of ['/explore/tags/cats/', '/explore/search/keyword/?q=cats', '/explore/locations/1/bath/']) {
  test(`hides posts but not search on ${path}`, async ({ site, page }) => {
    await site.open(path, FOLLOWING_ONLY, EXPLORE);
    await expect(page.getByPlaceholder('Search')).toBeVisible();
    await expect(page.getByText('Account')).toBeVisible();
    await expect(page.locator('.post').filter({ visible: true })).toHaveCount(0);
  });
}

test('says that posts are hidden instead of showing a spinner for more', async ({ site, page }) => {
  // The rows of posts keep their space when hidden, and the spinner stays until the page is scrolled.
  const body = (posts: string) => `<main>
    <nav>#cats</nav>
    <div><div>
      <div id="grid" style="height: 800px">${posts}</div>
      <div><div id="spinner" role="progressbar">Loading</div></div>
    </div></div>
  </main>`;
  const message = () =>
    page.evaluate(() => getComputedStyle(document.querySelector('nav + div')!, '::before').content);

  await site.open('/explore/search/keyword/?q=cats', FOLLOWING_ONLY, body('<a href="/p/AAA/">Post</a>'));
  await expect(page.getByText('#cats')).toBeVisible();
  await expect(page.locator('#spinner')).toBeHidden();
  await expect(page.locator('#grid')).toBeHidden();
  expect(await message()).toContain('Only people I follow');

  // Before any posts arrive, the page really is loading.
  await site.open('/explore/search/keyword/?q=cats', FOLLOWING_ONLY, body(''));
  await expect(page.locator('#spinner')).toBeVisible();
  expect(await message()).toBe('none');

  await site.open('/explore/search/keyword/?q=cats', OFF, body('<a href="/p/AAA/">Post</a>'));
  await expect(page.locator('#spinner')).toBeVisible();
  expect(await message()).toBe('none');
});

test('going back applies the filters for that page', async ({ site, page }) => {
  await site.open('/explore/', FOLLOWING_ONLY, EXPLORE);
  await site.push('/someone/');
  await expect(page.getByText('Post')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${ORIGIN}/explore/`);
  await expect(page.getByText('Post')).toBeHidden();
  expect(site.loads).toEqual(['/explore/']);
});

test('going back to a page that is now blocked leaves it', async ({ site, page }) => {
  await site.open('/', OFF, 'Page');
  await site.push('/reels/');
  await site.push('/someone/');
  site.settings = BLOCK_REELS;
  await page.reload();
  await page.goBack();
  await expect(page).toHaveURL(`${ORIGIN}/someone/`);
});

const HOME = `
  <div><div><span>All caught up</span></div><div><span>Nothing new</span></div></div>
  <div id="heading"><span>Suggested posts</span></div>
  <article style="height: 3000px">Followed post</article>`;

/** A homepage with no new posts. It reads its data the way Instagram does, and `draw` shows it. */
const CAUGHT_UP = `
  <main></main>
  <script>
    var data = JSON.parse('${JSON.stringify({
      xdt_api__v1__feed__timeline__connection: {
        edges: [{ node: { end_of_feed_demarcator: { title: 'All caught up', subtitle: 'Nothing new' } } }],
        page_info: { has_next_page: true, end_cursor: 'home-position' },
      },
    })}');
    function draw() {
      document.querySelector('main').innerHTML = ${JSON.stringify(HOME)};
    }
  </script>`;

test('hides the "Suggested posts" heading, also after a redraw', async ({ site, page }) => {
  await site.open('/', FOLLOWING_ONLY, `${CAUGHT_UP}<script>draw()</script>`);
  await expect(page.getByText('Followed post')).toBeVisible();
  await expect(page.getByText('All caught up')).toBeVisible();
  await expect(page.locator('#heading')).toBeHidden();

  await page.evaluate('draw()');
  await expect(page.locator('#heading')).toBeHidden();

  await site.open('/', OFF, `${CAUGHT_UP}<script>draw()</script>`);
  await expect(page.locator('#heading')).toBeVisible();
});

test('hides the "Suggested posts" heading when it is in the page before its data', async ({ site, page }) => {
  await site.open('/', FOLLOWING_ONLY, HOME + CAUGHT_UP);
  await expect(page.getByText('Followed post')).toBeVisible();
  await expect(page.locator('#heading')).toBeHidden();
});

test('loads more on the homepage without waiting for a touch', async ({ site, page }) => {
  // Instagram asks for more posts only after the first scroll.
  const body = `${CAUGHT_UP}<script>
    draw();
    addEventListener('scroll', function () {
      var variables = { after: 'home-position', variant: 'home', data: { pagination_source: 'feed_recs' } };
      var request = new XMLHttpRequest();
      request.open('POST', '/graphql/query');
      request.send(new URLSearchParams({ variables: JSON.stringify(variables) }).toString());
    }, { once: true });
  </script>`;
  await site.open('/', FOLLOWING_ONLY, body);
  await expect.poll(() => site.dataRequests.length).toBe(1);
  const sent = JSON.parse(new URLSearchParams(site.dataRequests[0]).get('variables') ?? '');
  expect(sent).toEqual({ after: null, variant: 'following', data: { pagination_source: 'following' } });
  expect(await page.evaluate('scrollY')).toBeLessThan(5);
});

test('loads more when the first posts are all from verified accounts', async ({ site, page }) => {
  const media = { id: '1', code: 'AAA', product_type: 'feed', user: { pk: '7', is_verified: true } };
  const friend = { id: '2', code: 'BBB', product_type: 'feed', user: { pk: '8', is_verified: false } };
  const data = (post: object) =>
    JSON.stringify({ xdt_api__v1__feed__timeline__connection: { edges: [{ node: { media: post } }] } });
  const body = `<main><p>Stories</p><article>Celebrity <a href="/star/p/AAA/">Post</a></article>
    <div style="height: 3000px"></div></main>
    <script>
      JSON.parse('${data(media)}');
      addEventListener('scroll', function () {
        var request = new XMLHttpRequest();
        request.open('POST', '/graphql/query');
        request.onload = function () { JSON.parse('${data(friend)}'); };
        request.send('more');
      }, { once: true });
    </script>`;
  await site.open('/', BLOCK_VERIFIED, body);
  await expect(page.getByText('Stories')).toBeVisible();
  await expect(page.locator('article')).toBeHidden();
  await expect.poll(() => site.dataRequests).toEqual(['more']);
  await page.waitForTimeout(1500);
  expect(await page.evaluate('scrollY')).toBeLessThan(3);
});

test.describe('a blocked post that stays on the homepage', () => {
  const by = (code: string, is_verified: boolean) => ({
    node: { media: { id: code, code, product_type: 'feed', user: { pk: `u-${code}`, is_verified } } },
  });
  const data = (...edges: object[]) =>
    JSON.stringify({ xdt_api__v1__feed__timeline__connection: { edges } });
  const receive = (page: Page, ...edges: object[]) =>
    page.evaluate((text) => void JSON.parse(text), data(...edges));
  const body = `<main><p>Stories</p><article><a href="/star/p/AAA/">Post</a></article></main>
    <script>JSON.parse('${data(by('AAA', true))}');</script>`;

  /** Asks for the homepage from the top, without the page getting the reply. */
  const refresh = (page: Page) =>
    page.evaluate(() => {
      const variables = { after: null, variant: 'home', data: { pagination_source: 'feed_recs' } };
      const request = new XMLHttpRequest();
      request.open('POST', '/graphql/query');
      request.send(new URLSearchParams({ variables: JSON.stringify(variables) }).toString());
    });

  for (const more of [false, true]) {
    test(`stays hidden during a refresh${more ? ', also after more posts' : ''}`, async ({ site, page }) => {
      await site.open('/', BLOCK_VERIFIED, body);
      if (more) await receive(page, by('BBB', true), by('CCC', false));
      await refresh(page);
      await site.push('/someone/');
      await expect(page.locator('article')).toBeVisible();
      await site.push('/');
      await expect(page.getByText('Stories')).toBeVisible();
      await expect(page.locator('article')).toBeHidden();
    });
  }

  test('is shown once the filters allow it', async ({ site, page }) => {
    await site.open('/', BLOCK_VERIFIED, body);
    await refresh(page);
    await expect(page.locator('article')).toBeHidden();
    await receive(page, by('AAA', false));
    await expect(page.locator('article')).toBeVisible();
  });
});

test.describe('homepage posts without feed data', () => {
  const POST = '<article><a href="/someone/p/AAA/">Post</a></article>';

  async function messagesAfterAWhile(site: Site, path: string, settings: FilterSettings, body: string) {
    await site.page.clock.install();
    await site.open(path, settings, body);
    await site.page.clock.runFor(30_000);
    return site.messages.filter((message) => message.startsWith('filter-problem:'));
  }

  test('are reported once', async ({ site }) => {
    expect(await messagesAfterAWhile(site, '/', BLOCK_REELS, POST)).toEqual(['filter-problem:feed-missing']);
  });

  test('are fine when the feed data was seen', async ({ site }) => {
    expect(await messagesAfterAWhile(site, '/', BLOCK_REELS, POST + CAUGHT_UP)).toEqual([]);
  });

  test('are fine when no filter is on', async ({ site }) => {
    expect(await messagesAfterAWhile(site, '/', OFF, POST)).toEqual([]);
  });

  test('are not expected on other pages', async ({ site }) => {
    expect(await messagesAfterAWhile(site, '/someone/p/AAA/', BLOCK_REELS, POST)).toEqual([]);
  });

  test('are not expected on a homepage that shows no posts, such as the login page', async ({ site }) => {
    expect(await messagesAfterAWhile(site, '/', BLOCK_REELS, '<form><input /></form>')).toEqual([]);
  });
});
