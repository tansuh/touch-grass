import { expect, test as base, type Page } from '@playwright/test';

import type { FilterSettings } from '../../src/filters/settings';
import { buildFilterScript } from '../../src/instagram/filter-script';

const ORIGIN = 'https://www.instagram.com';
const MOST_LOADS = 20;
const OFF: FilterSettings = {
  blockReels: false,
  allowReelsFromFriends: true,
  followingOnly: false,
};
const BLOCK_REELS = { ...OFF, blockReels: true };
const NO_REELS_AT_ALL = { ...BLOCK_REELS, allowReelsFromFriends: false };
const FOLLOWING_ONLY = { ...OFF, followingOnly: true };

/** A reply that is not just feed data, such as an error. */
class Raw {
  constructor(
    readonly body: string,
    readonly status = 200,
    readonly headers: Record<string, string> = {},
  ) {}
}
type Reply = object | 'fail';
type Variables = { after: string | null; variant: string; data: { pagination_source: string } };

/** Serves the same stand-in page for every address, with the filter script ahead of its content. */
class Site {
  settings = OFF;
  body = '';
  /** Addresses of the pages that were loaded, and the bodies of the data requests that were sent. */
  loads: string[] = [];
  dataRequests: string[] = [];
  /** The method and headers of those requests. */
  dataHeaders: Record<string, string>[] = [];
  /**
   * What the data requests get, in order. After the last one, it repeats. A promise is a slow reply. A
   * function makes a new reply each time, as every page of the real feed ends at another position.
   */
  replies: (Reply | Promise<Reply> | ((variables: Variables) => Reply | Promise<Reply>))[] = [{}];
  /** What the script told the app. */
  messages: string[] = [];

  constructor(readonly page: Page) {}

  async start() {
    await this.page.exposeFunction('postToApp', (message: string) => this.messages.push(message));
    await this.page.addInitScript('window.ReactNativeWebView = { postMessage: window.postToApp }');
    await this.page.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== ORIGIN) return route.abort();
      if (request.resourceType() !== 'document') {
        // A picture that never finishes.
        if (url.pathname === '/never.png') return;
        this.dataRequests.push(request.postData() ?? '');
        this.dataHeaders.push({ ...request.headers(), method: request.method() });
        const next = this.replies[Math.min(this.dataRequests.length, this.replies.length) - 1];
        const reply = await (typeof next === 'function' ? next(this.asked(-1)) : next);
        if (reply === 'fail') return route.abort();
        if (reply instanceof Raw) return route.fulfill({ contentType: 'text/plain', ...reply });
        return route.fulfill({ json: reply });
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
    // The page never finishes loading while one of its pictures does not.
    const waitUntil = body.includes('/never.png') ? 'domcontentloaded' : 'load';
    await this.page.goto(ORIGIN + path, { waitUntil });
  }

  /** What a data request asked for. */
  asked(index: number): Variables {
    return JSON.parse(new URLSearchParams(this.dataRequests.at(index)).get('variables') ?? '{}');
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

test('goes back to an address that looks like another website without leaving Instagram', async ({ site, page }) => {
  await site.open('//evil.example/x', BLOCK_REELS, '');
  await site.push('/reels/');
  await expect.poll(() => site.loads).toEqual(['//evil.example/x', '//evil.example/x']);
  expect(page.url()).toBe(`${ORIGIN}//evil.example/x`);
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
  await expect.poll(() => site.messages).toContain('page:ready');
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

for (const [name, change] of [
  ['the spinner', "heading.setAttribute('role', 'progressbar')"],
  ['a box with the spinner', `heading.innerHTML = '<div role="progressbar">Loading</div>'`],
]) {
  test(`does not hide ${name} right after the caught up message`, async ({ site, page }) => {
    const script = `<script>draw(); var heading = document.querySelector('#heading'); ${change};</script>`;
    await site.open('/', FOLLOWING_ONLY, CAUGHT_UP + script);
    await page.waitForTimeout(100);
    await expect(page.locator('#heading')).toBeVisible();
  });
}

test('puts its styles back when the page removes them, without applying the same ones again', async ({ site, page }) => {
  await site.open('/', BLOCK_REELS, '<a href="/reels/">Reels</a>');
  await page.evaluate(() => {
    const replace = CSSStyleSheet.prototype.replaceSync;
    (window as any).replaced = 0;
    CSSStyleSheet.prototype.replaceSync = function (css) {
      (window as any).replaced++;
      replace.call(this, css);
    };
    document.adoptedStyleSheets = [];
  });
  await expect(page.getByText('Reels')).toBeVisible();
  await site.push('/?again');
  await expect(page.getByText('Reels')).toBeHidden();
  expect(await page.evaluate('replaced')).toBe(0);
  await site.push('/direct/inbox/');
  expect(await page.evaluate('replaced')).toBe(1);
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

test('loads more when the first posts are all Reels', async ({ site, page }) => {
  const media = { id: '1', code: 'AAA', product_type: 'clips', user: { pk: '7' } };
  const friend = { id: '2', code: 'BBB', product_type: 'feed', user: { pk: '8' } };
  const data = (post: object) =>
    JSON.stringify({ xdt_api__v1__feed__timeline__connection: { edges: [{ node: { media: post } }] } });
  const body = `<main><p>Stories</p><article>Dance <a href="/star/p/AAA/">Post</a></article>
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
  await site.open('/', BLOCK_REELS, body);
  await expect(page.getByText('Stories')).toBeVisible();
  await expect(page.locator('article')).toBeHidden();
  await expect.poll(() => site.dataRequests).toEqual(['more']);
  await page.waitForTimeout(1500);
  expect(await page.evaluate('scrollY')).toBeLessThan(3);
});

test.describe('a blocked post that stays on the homepage', () => {
  const by = (code: string, isReel: boolean) => ({
    node: { media: { id: code, code, product_type: isReel ? 'clips' : 'feed', user: { pk: `u-${code}` } } },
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
      await site.open('/', BLOCK_REELS, body);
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
    await site.open('/', BLOCK_REELS, body);
    await refresh(page);
    await expect(page.locator('article')).toBeHidden();
    await receive(page, by('AAA', false));
    await expect(page.locator('article')).toBeVisible();
  });
});

test.describe('a homepage whose posts are blocked', () => {
  let made = 0;
  /**
   * Feed data with one post for each letter: r is a Reel, a an ad with a Reel, d another ad, f a friend,
   * s a stranger, e the end.
   */
  const feed = (posts: string) => ({
    xdt_api__v1__feed__timeline__connection: {
      edges: [...posts].map((kind) => {
        if (kind === 'e') return { node: { end_of_feed_demarcator: { title: 'All caught up' } } };
        const code = `${kind}${++made}`;
        const user = {
          pk: `u-${code}`,
          friendship_status: { following: kind !== 's' },
        };
        const media = { id: code, code, product_type: /[ra]/.test(kind) ? 'clips' : 'feed', user };
        return { node: /[ad]/.test(kind) ? { ad: { items: [media] } } : { media } };
      }),
      page_info: { has_next_page: true, end_cursor: `position-${++made}` },
    },
  });

  type Options = {
    delay?: number;
    height?: string;
    again?: boolean;
    extra?: string;
    postHeight?: number;
    variant?: string;
    fromTop?: boolean;
    method?: string;
  };
  /**
   * Like Instagram, asks for more only after the first scroll, and then when the spinner comes into
   * view. It notices that again after every reply only with `again`. With `fromTop` it starts over
   * instead of asking for more. Another `variant` makes its requests ones that the script does not
   * recognise. The script does not load ahead for requests with another `method` than POST.
   */
  const homepage = (
    posts: string | object,
    {
      delay = 0,
      height = '130vh',
      again = false,
      extra = '',
      postHeight = 900,
      variant = 'home',
      fromTop = false,
      method = 'POST',
    }: Options = {},
  ) => `
    <main style="min-height: ${height}"><p>Stories</p><div id="list"></div>
      <div id="spinner" role="progressbar" style="height: 60px">Loading</div></main>${extra}
    <script>
      var list = document.querySelector('#list'), spinner = document.querySelector('#spinner');
      var position, loading, watcher, scrolls = 0, nudges = 0, scrollPage = window.scrollBy;
      window.scrollBy = function (x, y) {
        if (y > 0) nudges++;
        scrollPage.call(window, x, y);
      };
      function show(text) {
        var feed = JSON.parse(text).xdt_api__v1__feed__timeline__connection;
        feed.edges.forEach(function (edge) {
          var media = edge.node.ad ? edge.node.ad.items[0] : edge.node.media;
          list.insertAdjacentHTML('beforeend', !media ? '<p>End</p>' :
            '<article style="height: ${postHeight}px"><a href="/x/' + (media.product_type === 'clips' ? 'reel/' : 'p/') +
            media.code + '/">' + media.code + '</a></article>');
        });
        position = feed.page_info.end_cursor;
        spinner.hidden = !feed.page_info.has_next_page;
      }
      function load(after) {
        if (loading || (after && spinner.hidden)) return;
        loading = true;
        var request = new XMLHttpRequest();
        request.open('${method}', '/graphql/query');
        request.onerror = function () { loading = false; };
        request.onload = function () {
          loading = false;
          if (!after) list.textContent = '';
          show(request.responseText);
          if (${again}) watch();
        };
        var variables = { after: after, variant: '${variant}', data: { pagination_source: 'feed_recs' } };
        request.send(new URLSearchParams({ variables: JSON.stringify(variables) }).toString());
      }
      function watch() {
        if (watcher) watcher.disconnect();
        watcher = new IntersectionObserver(function (seen) {
          if (seen[seen.length - 1].isIntersecting) load(${fromTop} ? null : position);
        });
        watcher.observe(spinner);
      }
      addEventListener('scroll', function () {
        scrolls++;
        if (!watcher) watch();
      });
      setTimeout(show, ${delay}, ${JSON.stringify(JSON.stringify(typeof posts === 'string' ? feed(posts) : posts))});
    </script>`;

  /** A reply that arrives when `answer` is called. */
  function slowReply() {
    let answer!: (reply: object | 'fail') => void;
    const reply = new Promise<object | 'fail'>((resolve) => (answer = resolve));
    return { reply, answer };
  }
  /** A reply that never arrives. */
  const never = () => new Promise<Reply>(() => {});
  /** Replies with these posts, each time with new ones and another position. */
  const always = (posts: string) => () => feed(posts);
  /** Makes the script leave the requests of the page alone, so that it looks for posts the slow way. */
  const NOT_AHEAD = { method: 'PUT' };

  const friend = (page: Page) => page.locator('article').filter({ hasText: /^f/ });
  /** Skips the time that the script leaves between nudges, and gives the page time to react. */
  async function nudge(page: Page, times: number) {
    for (let time = 0; time < times; time++) {
      await page.clock.fastForward(11_000);
      await page.waitForTimeout(200);
    }
  }

  for (const [name, posts, options] of [
    ['when its posts arrive late', 'rr', { delay: 2500 }],
    ['when it is too short to scroll', 'e', { height: '0' }],
    ['when a picture never finishes', 'rr', { extra: '<img src="/never.png">' }],
  ] as const) {
    test(`loads more ${name}`, async ({ site, page }) => {
      site.replies = [feed('f'), never];
      await site.open('/', { ...BLOCK_REELS, followingOnly: true }, homepage(posts, options));
      await expect(friend(page)).toBeVisible({ timeout: 6000 });
      await expect.poll(() => page.evaluate('scrollY')).toBe(0);
      // The second one loads ahead.
      expect(site.dataRequests).toHaveLength(2);
    });
  }

  test('loads more until there is a post to see, also after a refresh', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [feed('rr'), feed('rr'), feed('ff'), never, feed('rr'), feed('rr'), feed('f'), never];
    await site.open('/', BLOCK_REELS, homepage('rr', { height: '0' }));
    await nudge(page, 4);
    await expect(friend(page)).toHaveCount(2);
    // The last one loads ahead.
    expect(site.dataRequests).toHaveLength(4);

    const old = await friend(page).allTextContents();
    await page.evaluate('loading = false; load(null)');
    // The new one may already be there.
    for (const text of old) await expect(page.getByText(text, { exact: true })).toHaveCount(0);
    await nudge(page, 3);
    await expect(friend(page)).toBeVisible();
    expect(site.dataRequests).toHaveLength(8);
    expect(await page.evaluate('scrollY')).toBe(0);
  });

  test('loads more again when a refresh fails', async ({ site, page }) => {
    await page.clock.install();
    site.replies = ['fail', feed('f'), never];
    await site.open('/', BLOCK_REELS, homepage('rr'));
    await page.evaluate('load(null)');
    await expect.poll(() => site.dataRequests.length).toBe(1);
    await nudge(page, 2);
    await expect(friend(page)).toBeVisible();
  });

  test('loads more again when a request after the caught up message fails', async ({ site, page }) => {
    await page.clock.install();
    site.replies = ['fail', feed('f'), never];
    await site.open('/', FOLLOWING_ONLY, homepage('e'));
    await nudge(page, 3);
    await expect(friend(page)).toBeVisible();
  });

  test('loads more while its posts do not fill the screen, at most ten times', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [always('f'.repeat(10))];
    await site.open('/', BLOCK_REELS, homepage('f', { height: '0', postHeight: 100 }));
    await nudge(page, 4);
    expect(await page.evaluate('nudges')).toBe(1);
    // Those that load ahead reach a few screens below the first one.
    const requests = site.dataRequests.length;
    expect(requests).toBeLessThanOrEqual(5);
    await nudge(page, 4);
    expect(site.dataRequests).toHaveLength(requests);

    site.replies = [always('f')];
    for (const options of [NOT_AHEAD, {}]) {
      site.dataRequests = [];
      await site.open('/', BLOCK_REELS, homepage('f', { height: '0', postHeight: 1, ...options }));
      await nudge(page, 14);
      expect(await page.evaluate('nudges')).toBeLessThanOrEqual(11);
      // Ahead, at most 30 at once and then one every two seconds, in about 160 seconds.
      expect(site.dataRequests.length).toBeLessThanOrEqual(options === NOT_AHEAD ? 11 : 110);
    }
  });

  for (const [name, posts] of [
    ['Reels', 'r'],
    ['ads with Reels', 'a'],
    ['Reels, some in ads', 'arr'],
  ]) {
    test(`says so when they are all ${name}`, async ({ site, page }) => {
      await page.clock.install();
      site.replies = [always(posts + posts)];
      await site.open('/', BLOCK_REELS, homepage(posts, { again: true }));
      await nudge(page, 14);
      expect(site.dataRequests).toHaveLength(9);
      await expect(page.locator('#spinner')).toBeHidden();
      const kept = page.locator('article:visible');
      await expect(kept).toHaveCount(1);
      await expect(kept.locator('a')).toBeHidden();
      const text = await kept.evaluate((post) => getComputedStyle(post, '::before').content);
      expect(text).toContain('No posts to show');
      expect(await page.evaluate('scrollY')).toBe(0);

      // Also after a refresh that fails.
      site.replies = ['fail'];
      await page.evaluate('load(null)');
      await expect.poll(() => site.dataRequests.length).toBe(10);
      await site.push('/someone/');
      await site.push('/');
      await expect(kept).toHaveCount(1);
    });
  }

  test('asks only once for followed posts if its requests are not recognised', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [feed('fe')];
    await site.open('/', FOLLOWING_ONLY, homepage('fe', { postHeight: 100, variant: 'new' }));
    await nudge(page, 5);
    await page.clock.runFor(60 * 60 * 1000);
    await nudge(page, 2);
    expect(site.dataRequests).toHaveLength(1);
    expect(await page.evaluate('nudges')).toBeLessThanOrEqual(30);
  });

  test('looks for posts again when it is opened again after it ended', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [...Array(10).fill(always('r')), feed('f'), never];
    await site.open('/', BLOCK_REELS, homepage('r', { again: true }));
    await nudge(page, 4);
    await expect(page.locator('#spinner')).toBeHidden();
    expect(site.dataRequests).toHaveLength(9);

    await site.push('/someone/');
    await site.push('/');
    await page.evaluate('load(null)');
    await expect.poll(() => site.dataRequests.length).toBeGreaterThan(9);
    await nudge(page, 3);
    await expect(friend(page)).toBeVisible();
    expect(site.dataRequests).toHaveLength(12);
  });

  test('says something else below posts to see, also after a refresh that fails', async ({ site, page }) => {
    await page.clock.install();
    site.replies = ['fail', always('r')];
    await site.open('/', BLOCK_REELS, homepage('ff', { again: true }));
    await page.evaluate('load(null)');
    await expect.poll(() => site.dataRequests.length).toBe(1);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await nudge(page, 4);
    await expect(page.locator('#spinner')).toBeHidden();
    expect(site.dataRequests).toHaveLength(11);
    await expect(friend(page)).toHaveCount(2);
    await expect(page.locator('article:visible')).toHaveCount(2);
    const text = await friend(page).last().evaluate((post) => getComputedStyle(post, '::after').content);
    expect(text).toContain('No more posts to show');
  });

  test('is nudged at most thirty times until it is touched', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [feed('fe')];
    // It starts over at every nudge, and so never gets any further.
    await site.open('/', FOLLOWING_ONLY, homepage('fe', { postHeight: 100, fromTop: true }));
    await nudge(page, 36);
    expect(await page.evaluate('nudges')).toBe(30);
    const requests = site.dataRequests.length;
    expect(requests).toBeGreaterThan(20);

    await page.evaluate('load(null)');
    await expect.poll(() => site.dataRequests.length).toBe(requests + 1);
    await site.push('/someone/');
    await site.push('/');
    await page.evaluate(() => {
      scrollTo(0, 200);
      for (const name of ['touchstart', 'touchmove', 'touchend', 'wheel', 'keydown']) {
        document.body.dispatchEvent(new Event(name, { bubbles: true }));
      }
    });
    await nudge(page, 4);
    expect(await page.evaluate('nudges')).toBe(30);

    await page.touchscreen.tap(100, 20);
    await nudge(page, 4);
    expect(await page.evaluate('nudges')).toBeGreaterThan(30);
  });

  test('stops asking when every request fails', async ({ site, page }) => {
    await page.clock.install();
    site.replies = ['fail'];
    await site.open('/', BLOCK_REELS, homepage('rr'));
    await nudge(page, 14);
    expect(site.dataRequests).toHaveLength(10);
  });

  test('is left alone while it is touched or has posts to see', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [always('f')];
    await site.open('/', BLOCK_REELS, homepage('fff'));
    // Enough time to load ahead what is needed.
    await nudge(page, 12);
    // Only a few times, for a request to copy, and not on and on.
    expect(await page.evaluate('nudges')).toBeLessThanOrEqual(5);
    expect(await page.evaluate('scrollY')).toBe(0);
    const before = [await page.evaluate('scrolls'), site.dataRequests.length];
    await nudge(page, 5);
    expect([await page.evaluate('scrolls'), site.dataRequests.length]).toEqual(before);

    site.dataRequests = [];
    site.replies = [feed('f'), never];
    await site.open('/', BLOCK_REELS, homepage('rr', { delay: 100 }));
    for (let time = 0; time < 6; time++) {
      await page.evaluate(() => {
        const touches = [{ clientX: 9, clientY: 9 }];
        document.body.dispatchEvent(Object.assign(new Event('touchmove', { bubbles: true }), { touches }));
      });
      await page.clock.fastForward(600);
    }
    expect(await page.evaluate('scrolls')).toBe(0);
    await page.evaluate(() => {
      document.body.dispatchEvent(Object.assign(new Event('touchend', { bubbles: true }), { touches: [] }));
    });
    await page.clock.fastForward(1000);
    await expect(friend(page)).toBeVisible();
  });

  test('looks for posts again when touched after it gave up without a connection', async ({ site, page }) => {
    await page.clock.install();
    site.replies = ['fail'];
    await site.open('/', BLOCK_REELS, homepage('rr'));
    await nudge(page, 14);
    expect(site.dataRequests).toHaveLength(10);
    site.replies = [...Array(10).fill('fail'), feed('f'), never];
    await nudge(page, 3);
    expect(site.dataRequests).toHaveLength(10);

    await page.touchscreen.tap(100, 20);
    await nudge(page, 2);
    await expect(friend(page)).toBeVisible();
  });

  /** Asks for posts, also while the page already waits for others, and waits for the request. */
  async function load(site: Site, after: 'null' | 'position') {
    const before = site.dataRequests.length;
    await site.page.evaluate(`loading = false; load(${after})`);
    await expect.poll(() => site.dataRequests.length).toBe(before + 1);
  }

  for (const [name, order] of [
    ['before a next page', ['refresh', 'next']],
    ['after a next page', ['next', 'refresh']],
    ['after a next page that fails', ['fail', 'refresh']],
  ] as const) {
    test(`keeps a post when a refresh arrives ${name}`, async ({ site, page }) => {
      const [refresh, next] = [slowReply(), slowReply()];
      site.replies = [refresh.reply, next.reply, slowReply().reply];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await load(site, 'null');
      await load(site, 'position');
      for (const step of order) {
        if (step === 'refresh') refresh.answer(feed('r'));
        else next.answer(step === 'fail' ? 'fail' : feed('r'));
        // Without any post in its data, Instagram replaces the whole homepage.
        if (step === 'refresh') await expect(friend(page)).toHaveCount(0);
        else await page.waitForTimeout(300);
        await expect(page.locator('article')).not.toHaveCount(0);
      }
      await expect(page.getByText('Stories')).toBeVisible();
      await expect(page.locator('article:visible')).toHaveCount(0);
    });
  }

  test('keeps a post from each of two refreshes at once', async ({ site, page }) => {
    const [first, second] = [slowReply(), slowReply()];
    site.replies = [first.reply, second.reply, slowReply().reply];
    await site.open('/', BLOCK_REELS, homepage('ff'));
    await load(site, 'null');
    await load(site, 'null');
    first.answer(feed('r'));
    await expect(friend(page)).toHaveCount(0);
    const kept = await page.locator('article').textContent();
    second.answer(feed('r'));
    await expect(page.locator('article')).not.toHaveText(kept!);
    await expect(page.locator('article')).toHaveCount(1);
    await expect(page.locator('article')).toBeHidden();
  });

  test('says so also if the page ignores the older of two refreshes', async ({ site, page }) => {
    await page.clock.install();
    const [older, newer] = [slowReply(), slowReply()];
    site.replies = [older.reply, newer.reply, always('r')];
    await site.open('/', BLOCK_REELS, homepage('rr', { again: true }));
    // The page reads the older reply, but does not show it.
    await page.evaluate(() => {
      const variables = { after: null, variant: 'home', data: { pagination_source: 'feed_recs' } };
      const request = new XMLHttpRequest();
      request.open('POST', '/graphql/query');
      request.onload = () => ((window as any).ignored = JSON.parse(request.responseText));
      request.send(new URLSearchParams({ variables: JSON.stringify(variables) }).toString());
    });
    await expect.poll(() => site.dataRequests.length).toBe(1);
    await load(site, 'null');
    newer.answer(feed('r'));
    await expect(page.locator('article')).toHaveCount(1);
    older.answer(feed('r'));
    await expect.poll(() => page.evaluate('!!window.ignored')).toBe(true);
    await nudge(page, 14);
    await expect(page.locator('#spinner')).toBeHidden();
    const kept = page.locator('article:visible');
    await expect(kept).toHaveCount(1);
    const text = await kept.evaluate((post) => getComputedStyle(post, '::before').content);
    expect(text).toContain('No posts to show');
  });

  test.describe('below a post to see', () => {
    const SEARCHING = 'Looking for posts';
    const STOPPED = 'No more posts to show';
    const pages = (count: number, posts: string) => Array.from({ length: count }, () => feed(posts));
    const toEnd = async (page: Page) => {
      await expect(friend(page)).not.toHaveCount(0);
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    };
    /** What the script says below the posts, wherever that is. */
    const below = (page: Page) =>
      page.evaluate(() =>
        [...document.querySelectorAll('article,main')]
          .filter((element) => element.getClientRects().length)
          .map((element) => getComputedStyle(element, '::after').content)
          .filter((content) => content !== 'none')
          .join(),
      );
    /** Sends a touch event with this many fingers on the page. */
    const touch = (page: Page, type: string, fingers: number) =>
      page.evaluate(
        ([name, count]) => {
          const event = new Event(name as string, { bubbles: true });
          document.body.dispatchEvent(Object.assign(event, { touches: Array(Number(count)).fill({ clientX: 9, clientY: 9 }) }));
        },
        [type, fingers],
      );

    test('finds the next one after five blocked pages in a few seconds', async ({ site, page }) => {
      site.replies = [...pages(5, 'rrrr'), feed('f'), never];
      await site.open('/', BLOCK_REELS, homepage('fr'));
      await toEnd(page);
      await expect(friend(page)).toHaveCount(2, { timeout: 9000 });
      expect(site.dataRequests).toHaveLength(7);
    });

    test('finds the next one when the text pushes the spinner off the screen', async ({ site, page }) => {
      // Posts that grow with the text in them.
      const extra = '<style>article { height: auto !important; padding-top: 900px }</style>';
      site.replies = [feed('rrrr'), feed('f')];
      await site.open('/', BLOCK_REELS, homepage('fr', { extra, height: '0', ...NOT_AHEAD }));
      await toEnd(page);
      await expect(friend(page)).toHaveCount(2, { timeout: 9000 });
    });

    test('finds the next one when the user stops just before the end, but not far from it', async ({ site, page }) => {
      await page.clock.install();
      const extra = '<style>article { height: auto !important; padding-top: 900px } main { padding-bottom: 48px }</style>';
      for (const [distance, posts, requests] of [[60, 2, 3], [1500, 3, 1]]) {
        const first = slowReply();
        site.replies = [first.reply, feed('rrrr'), feed('f')];
        site.dataRequests = [];
        await site.open('/', BLOCK_REELS, homepage(posts === 2 ? 'frrr' : 'fff', { extra, height: '0', ...NOT_AHEAD }));
        await toEnd(page);
        await expect.poll(() => site.dataRequests.length).toBe(1);
        await page.evaluate((up) => scrollTo(0, document.documentElement.scrollHeight - innerHeight - up), distance);
        first.answer(feed('rrrr'));
        await expect.poll(() => below(page)).toContain(SEARCHING);
        await nudge(page, 5);
        await expect(friend(page)).toHaveCount(posts);
        expect(site.dataRequests).toHaveLength(requests);
      }
    });

    test('says that it is looking where the spinner is, without moving that', async ({ site, page }) => {
      await page.clock.install();
      const extra = '<style>article { height: auto !important; padding-top: 900px; overflow: hidden }</style>';
      site.replies = [feed('r'), slowReply().reply];
      await site.open('/', BLOCK_REELS, homepage('ff', { extra, height: '0', ...NOT_AHEAD }));
      await toEnd(page);
      const place = () =>
        page.evaluate(() => {
          const spinner = document.querySelector('#spinner')!.getBoundingClientRect();
          return [spinner.top + scrollY, document.documentElement.scrollHeight];
        });
      const before = await place();
      await expect.poll(() => below(page)).toContain(SEARCHING);
      expect(await place()).toEqual(before);
    });

    test('says that it is looking on the spinner, also when something else is above that', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [feed('r'), slowReply().reply];
      await site.open('/', BLOCK_REELS, homepage('ff', { height: '0', ...NOT_AHEAD }));
      await page.evaluate(() => {
        document.querySelector('#spinner')!.insertAdjacentHTML('beforebegin', '<h2>Suggested for you</h2>');
      });
      await toEnd(page);
      await expect.poll(() => below(page)).toContain(SEARCHING);
      const [middle, top, bottom, inPosts] = await page.evaluate(() => {
        const main = document.querySelector('main')!;
        const text = getComputedStyle(main, '::after');
        const spinner = document.querySelector('#spinner')!.getBoundingClientRect();
        const posts = [...document.querySelectorAll('article')].map((post) => getComputedStyle(post, '::after').content);
        const middle = main.getBoundingClientRect().bottom + parseFloat(text.top) + parseFloat(text.lineHeight) / 2;
        return [middle, spinner.top, spinner.bottom, posts.join()] as const;
      });
      expect(middle).toBeGreaterThan(top + 10);
      expect(middle).toBeLessThan(bottom - 10);
      expect(inPosts).toBe('none,none');
    });

    test('keeps the text that it is looking in place during a nudge', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [feed('r'), slowReply().reply];
      await site.open('/', BLOCK_REELS, homepage('ff', { height: '0', ...NOT_AHEAD }));
      await toEnd(page);
      await expect.poll(() => below(page)).toContain(SEARCHING);
      const top = () => page.evaluate(() => document.querySelector('#spinner')!.getBoundingClientRect().top + scrollY);
      const first = await top();
      // Far enough ahead that the clock is not past it by the time it pauses.
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 200));
      // Either moment can be during a nudge, but not both.
      const place = Math.min(first, await top());
      /** The top and bottom of the text in a picture of the spinner's place, as CSS cannot tell. */
      const textPlace = async () => {
        // A nudge scrolls by a pixel.
        const y = place - (await page.evaluate(() => scrollY));
        const picture = await page.screenshot({ clip: { x: 0, y, width: page.viewportSize()!.width, height: 50 } });
        return page.evaluate(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const { width, height } = image;
          const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d')!;
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, width, height).data;
          const rows = [...Array(height).keys()].filter((row) =>
            pixels.subarray(row * width * 4, (row + 1) * width * 4).some((value) => value < 180),
          );
          return rows.length ? [rows[0] / devicePixelRatio, rows[rows.length - 1] / devicePixelRatio] : null;
        }, picture.toString('base64'));
      };
      /** Lets the time go on in small steps until the spinner is there, or away. */
      const wait = async (isAway: boolean) => {
        for (let step = 0; step < 200 && (await top()) > place + 1000 !== isAway; step++) await page.clock.runFor(20);
        expect((await top()) > place + 1000).toBe(isAway);
      };

      await wait(false);
      const before = (await textPlace())!;
      expect(before[1] - before[0]).toBeGreaterThan(8);
      expect(site.dataRequests).toHaveLength(1);
      // Not to the pixel, as the browser rounds.
      const same = before.map((edge) => expect.closeTo(edge, 0));
      await wait(true);
      expect(await textPlace()).toEqual(same);
      await wait(false);
      expect(await textPlace()).toEqual(same);
      expect(await top()).toBe(place);
      await expect.poll(() => site.dataRequests.length).toBe(2);
    });

    test('stops saying that it is looking when it gives up, until it is touched', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [feed('r'), 'fail'];
      await site.open('/', BLOCK_REELS, homepage('f', NOT_AHEAD));
      await toEnd(page);
      await expect.poll(() => below(page)).toContain(SEARCHING);
      await expect(page.locator('#spinner')).toHaveCSS('opacity', '0');
      await nudge(page, 14);
      expect(await below(page)).toBe('');
      await expect(page.locator('#spinner')).toHaveCSS('opacity', '1');
      await page.touchscreen.tap(100, 20);
      expect(await below(page)).toContain(SEARCHING);
    });

    for (const [name, settings] of [
      ['Block Reels', BLOCK_REELS],
      ['Only people I follow', FOLLOWING_ONLY],
    ] as const) {
      for (const [kind, posts, more] of [
        ['an empty last page', '', false],
        ['a last page with only the caught up message', 'e', false],
        ['only the caught up message and more to come', 'e', true],
      ] as const) {
        test(`does not blame ${name} for ${kind}`, async ({ site, page }) => {
          await page.clock.install();
          const reply = feed(posts);
          reply.xdt_api__v1__feed__timeline__connection.page_info.has_next_page = more;
          site.replies = [reply, slowReply().reply];
          await site.open('/', settings, homepage('ff'));
          await toEnd(page);
          await expect.poll(() => page.evaluate('list.children.length + "," + loading')).toMatch(more ? /^[23],/ : /,false$/);
          await expect.poll(() => site.dataRequests.length).toBeGreaterThan(0);
          await page.waitForTimeout(200);
          expect(await below(page)).toBe('');
          await nudge(page, 1);
          expect(await below(page)).toBe('');
          await expect(page.locator('#spinner')).toHaveCSS('opacity', '1');
        });
      }
    }

    test('finds the next one while the user keeps swiping', async ({ site, page }) => {
      site.replies = [feed('rrrr'), feed('f'), never];
      await site.open('/', BLOCK_REELS, homepage('fr'));
      await toEnd(page);
      for (let time = 0; time < 10; time++) {
        await touch(page, 'touchstart', 1);
        await touch(page, 'touchmove', 1);
        await touch(page, 'touchend', 0);
        await page.waitForTimeout(600);
      }
      await expect(friend(page)).toHaveCount(2, { timeout: 100 });
    });

    for (const [name, settings] of [
      ['Block Reels', BLOCK_REELS],
      ['Only people I follow', FOLLOWING_ONLY],
      ['all filters', { ...NO_REELS_AT_ALL, followingOnly: true }],
    ] as const) {
      test(`says so when there are no more with ${name}`, async ({ site, page }) => {
        const strangers = feed('rrr');
        for (const { node } of strangers.xdt_api__v1__feed__timeline__connection.edges) {
          Object.assign(node.media!.user, { friendship_status: { following: false } });
        }
        await page.clock.install();
        site.replies = [settings.followingOnly ? strangers : always('r')];
        await site.open('/', settings, homepage('f'));
        await toEnd(page);
        await nudge(page, 14);
        expect(site.dataRequests).toHaveLength(settings.followingOnly ? 2 : 10);
        expect(await page.evaluate('spinner.hidden')).toBe(true);
        expect(await below(page)).toContain(STOPPED);
        await expect(friend(page)).toHaveCount(1);
        await nudge(page, 3);
        expect(site.dataRequests).toHaveLength(settings.followingOnly ? 2 : 10);
      });
    }

    test('says nothing when the feed itself ends', async ({ site, page }) => {
      const last = feed('f');
      last.xdt_api__v1__feed__timeline__connection.page_info.has_next_page = false;
      site.replies = [last];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await toEnd(page);
      await expect(friend(page)).toHaveCount(3);
      expect(await below(page)).toBe('');
    });

    test('does not ask for more while a finger is down', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [feed('r'), feed('r'), feed('f')];
      await site.open('/', BLOCK_REELS, homepage('f', NOT_AHEAD));
      await toEnd(page);
      await expect.poll(() => site.dataRequests.length).toBe(1);
      await touch(page, 'touchstart', 1);
      await touch(page, 'touchstart', 2);
      await touch(page, 'touchend', 1);
      await nudge(page, 3);
      expect(site.dataRequests).toHaveLength(1);
      await touch(page, 'touchcancel', 0);
      await nudge(page, 3);
      await expect(friend(page)).toHaveCount(2);

      // A touch goes on where it started, also after the page removes that post.
      site.replies = [feed('f')];
      await site.open('/', BLOCK_REELS, homepage('rr', { delay: 100, ...NOT_AHEAD }));
      const requests = site.dataRequests.length;
      await page.evaluate(() => {
        const post = document.body.appendChild(document.createElement('p'));
        const send = (type: string, touches: object[]) =>
          post.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches }));
        send('touchstart', [{ clientX: 9, clientY: 9 }]);
        post.remove();
        send('touchend', []);
      });
      await nudge(page, 2);
      expect(site.dataRequests.length).toBeGreaterThan(requests);
    });

    test('slows down after twenty blocked pages in a minute', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [feed('r')];
      await site.open('/', BLOCK_REELS, homepage('f', NOT_AHEAD));
      const receive = () => page.evaluate((text) => void JSON.parse(text), JSON.stringify(feed('r')));
      /** How long after a blocked page the next nudge comes. */
      const wait = async () => {
        // A post to see first, so that ten blocked pages in a row do not end the feed.
        await page.evaluate((text) => void JSON.parse(text), JSON.stringify(feed('f')));
        await receive();
        const before = await page.evaluate<number>('nudges');
        let waited = 0;
        while ((await page.evaluate('nudges')) === before && waited < 5000) {
          await page.clock.runFor(50);
          waited += 50;
        }
        return waited;
      };
      await toEnd(page);
      await expect.poll(() => site.dataRequests.length).toBe(1);
      // The first one is quicker.
      await wait();
      await page.evaluate('loading = true');
      expect(await wait()).toBeLessThan(1000);
      for (let time = 0; time < 17; time++) {
        await receive();
        if (time % 5 === 0) await page.evaluate((text) => void JSON.parse(text), JSON.stringify(feed('f')));
      }
      expect(await wait()).toBeGreaterThanOrEqual(1900);
      await page.clock.fastForward(61_000);
      expect(await wait()).toBeLessThan(1000);
    });

    test('says that it is looking until the next one is there, without moving any post', async ({ site, page }) => {
      await page.clock.install();
      // Posts that grow with the text in them.
      const extra = '<style>article { height: auto !important; padding-top: 900px }</style>';
      const next = slowReply();
      site.replies = [feed('r'), feed('r'), next.reply, slowReply().reply];
      await site.open('/', BLOCK_REELS, homepage('ff', { extra, height: '0', ...NOT_AHEAD }));
      // Like React, draw the posts some time after reading them.
      await page.evaluate(() => {
        const page = window as any;
        const { show } = page;
        page.show = (text: string) => {
          const data = JSON.parse(text);
          requestAnimationFrame(() => requestAnimationFrame(() => {
            const { parse } = JSON;
            JSON.parse = () => data;
            show(text);
            JSON.parse = parse;
          }));
        };
      });
      await toEnd(page);
      await expect.poll(() => site.dataRequests.length).toBe(1);
      await expect.poll(async () => {
        await page.clock.runFor(100);
        return below(page);
      }).toContain(SEARCHING);
      await toEnd(page);
      await page.clock.runFor(300);
      await page.evaluate(() => {
        const page = window as any;
        const post = document.querySelectorAll('article')[1];
        const top = post.getBoundingClientRect().top;
        page.moves = [];
        page.texts = [];
        page.opacities = [];
        const check = () => {
          page.opacities.push(getComputedStyle(page.spinner).opacity);
          page.moves.push(Math.abs(post.getBoundingClientRect().top - top));
          if (document.querySelectorAll('article').length < 3) {
            page.texts.push(getComputedStyle(document.querySelector('main')!, '::after').content);
          }
        };
        addEventListener('scroll', check);
        new MutationObserver(check).observe(document.body, { childList: true, subtree: true });
        page.check = check;
      });
      for (let time = 0; time < 40 && site.dataRequests.length < 3; time++) {
        await page.clock.runFor(100);
        await page.evaluate('check()');
      }
      next.answer(feed('f'));
      for (let time = 0; time < 10; time++) {
        await page.clock.runFor(16);
        await page.evaluate('check()');
        await page.waitForTimeout(30);
      }
      await expect(friend(page)).toHaveCount(3);
      expect(await below(page)).toBe('');
      expect(Math.max(...(await page.evaluate<number[]>('moves')))).toBeLessThanOrEqual(1);
      expect((await page.evaluate<string[]>('texts')).every((text) => text.includes('Looking'))).toBe(true);
      // The text replaces the spinner.
      expect((await page.evaluate<string[]>('opacities'))[0]).toBe('0');
    });

    test('stops saying that it is looking if the page never draws the next one', async ({ site, page }) => {
      await page.clock.install();
      const next = slowReply();
      site.replies = [feed('r'), next.reply];
      await site.open('/', BLOCK_REELS, homepage('f', NOT_AHEAD));
      await toEnd(page);
      await nudge(page, 2);
      expect(await below(page)).toContain(SEARCHING);
      await page.evaluate('show = function (text) { JSON.parse(text); }');
      next.answer(feed('f'));
      await expect.poll(() => page.evaluate('loading')).toBe(false);
      expect(await below(page)).toContain(SEARCHING);
      await page.clock.fastForward(2100);
      expect(await below(page)).toBe('');
    });

    for (const [name, posts, last] of [
      ['an ad', 'fd', /^d/],
      ['a post before a hidden ad', 'fa', /^f/],
    ] as const) {
      test(`says so below ${name}`, async ({ site, page }) => {
        await page.clock.install();
        site.replies = [always('r')];
        await site.open('/', BLOCK_REELS, homepage(posts));
        await toEnd(page);
        await nudge(page, 14);
        const texts = await page
          .locator('article:visible')
          .evaluateAll((articles) => articles.map((post) => [post.textContent, getComputedStyle(post, '::after').content]));
        expect(texts.at(-1)![0]).toMatch(last);
        expect(texts.at(-1)![1]).toContain(STOPPED);
        expect(await below(page)).not.toContain(',');
      });
    }

    test('finds the next one after the page removed the last one', async ({ site, page }) => {
      await page.clock.install();
      const next = slowReply();
      site.replies = [next.reply, feed('r'), feed('f'), never];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await toEnd(page);
      await expect.poll(() => site.dataRequests.length).toBe(1);
      await page.evaluate(() => document.querySelectorAll('article')[1].remove());
      next.answer(feed('r'));
      await nudge(page, 4);
      await expect(friend(page)).toHaveCount(2);
    });

    test('does not let the code of a post change the styles of the page', async ({ site, page }) => {
      await page.clock.install();
      const odd = feed('ff');
      odd.xdt_api__v1__feed__timeline__connection.edges[1].node.media!.code = 'x"]){}main{display:none}';
      site.replies = [always('r')];
      await site.open('/', BLOCK_REELS, homepage(odd));
      await toEnd(page);
      await nudge(page, 14);
      await expect(page.locator('main')).toBeVisible();
      expect(await below(page)).toContain(STOPPED);
    });

    test('says so where the last post was, if the page removed it', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [always('r')];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await toEnd(page);
      await nudge(page, 14);
      expect(await below(page)).toContain(STOPPED);
      await page.evaluate(() => document.querySelectorAll('article')[1].remove());
      expect(await below(page)).toContain(STOPPED);
    });
  });

  test('is not nudged during a refresh, unless that takes too long', async ({ site, page }) => {
    await page.clock.install();
    site.replies = [slowReply().reply];
    await site.open('/', BLOCK_REELS, homepage('rr'));
    await expect(page.locator('article')).toHaveCount(1);
    await page.evaluate('loading = false; load(null)');
    const before = await page.evaluate<number>('nudges');
    await nudge(page, 2);
    expect(await page.evaluate('nudges')).toBe(before);
    await nudge(page, 2);
    expect(await page.evaluate('nudges')).toBeGreaterThan(before);
  });

  test('goes on with the same followed posts after a refresh that fails', async ({ site, page }) => {
    const posts = feed('f');
    const position = posts.xdt_api__v1__feed__timeline__connection.page_info.end_cursor;
    site.replies = [
      ({ after, variant }) => {
        if (variant === 'home') return 'fail';
        return after === null ? posts : after === position ? feed('f') : never();
      },
    ];
    await site.open('/', FOLLOWING_ONLY, homepage('ff'));
    await expect(friend(page)).toHaveCount(2);
    await page.evaluate('load(position)');
    await expect(friend(page)).toHaveCount(3);
    await expect.poll(() => site.dataRequests.length).toBe(3);
    await load(site, 'null');
    await page.waitForTimeout(300);
    await page.evaluate('loading = false; load(position)');
    await expect(friend(page)).toHaveCount(4);
    const sent = site.dataRequests.map((_, index) => site.asked(index));
    const next = sent.filter(({ variant }) => variant !== 'home');
    expect(next.slice(0, 2)).toMatchObject([
      { after: null, variant: 'following' },
      { after: position, variant: 'following' },
    ]);
    expect(next.filter(({ after }) => after === null)).toHaveLength(1);
  });

  test('leaves followed posts on the page when a next page repeats them during a refresh', async ({
    site,
    page,
  }) => {
    const posts = feed('ff');
    const next = slowReply();
    site.replies = [
      next.reply,
      never,
      // What comes after the repeated ones.
      feed('f'),
      never,
    ];
    await site.open('/', FOLLOWING_ONLY, homepage(posts));
    await expect(friend(page)).toHaveCount(2);
    const codes = await friend(page).allTextContents();
    await load(site, 'position');
    await load(site, 'null');
    next.answer(posts);
    await expect(page.locator('article:visible')).toHaveCount(3);
    expect((await friend(page).allTextContents()).slice(0, 2)).toEqual(codes);
  });

  test('shows followed posts that a next page already had during a refresh', async ({ site, page }) => {
    const [next, refresh] = [slowReply(), slowReply()];
    const posts = feed('f');
    let starts = 0;
    site.replies = [
      ({ after, variant }) => {
        if (variant === 'home') return refresh.reply;
        if (after === null) return starts++ ? posts : feed('f');
        return starts > 1 ? never() : next.reply;
      },
    ];
    await site.open('/', FOLLOWING_ONLY, homepage('ff'));
    await expect(friend(page)).toHaveCount(2);
    await page.evaluate('load(position)');
    await expect(friend(page)).toHaveCount(3);
    await page.evaluate('load(position)');
    await load(site, 'null');
    next.answer(posts);
    await expect(friend(page)).toHaveCount(4);
    refresh.answer(feed('ff'));
    await expect(friend(page)).toHaveCount(2);
    await page.evaluate('loading = false; load(position)');
    await expect(friend(page)).toHaveCount(3);
  });

  for (const [name, options] of [['', {}], [', also the slow way', NOT_AHEAD]] as const) {
    test(`keeps the posts to see in place while it loads more${name}`, async ({ site, page }) => {
      await page.clock.install();
      const next = slowReply();
      site.replies = [feed('rr'), next.reply, feed('f'), never];
      await site.open('/', BLOCK_REELS, homepage('ff', options));
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(() => site.dataRequests.length).toBeGreaterThan(0);
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const post = document.querySelectorAll('article')[1];
        const top = post.getBoundingClientRect().top;
        const moves: number[] = ((window as any).moves = []);
        const check = () => moves.push(Math.abs(post.getBoundingClientRect().top - top));
        addEventListener('scroll', check);
        setInterval(check, 50);
      });
      next.answer(feed('rr'));
      await nudge(page, 3);
      await expect(friend(page)).toHaveCount(3);
      const moves = await page.evaluate<number[]>('moves');
      expect(moves.length).toBeGreaterThan(1);
      expect(Math.max(...moves)).toBeLessThanOrEqual(1);
    });
  }

  test.describe('posts that are loaded ahead', () => {
    type Feed = ReturnType<typeof feed>;
    const feedOf = (data: Feed) => data.xdt_api__v1__feed__timeline__connection;
    const codesOf = (data: Feed, allowed = /^f/) =>
      feedOf(data).edges.flatMap(({ node }) => {
        const code = (node.media ?? node.ad?.items[0])?.code;
        return code && allowed.test(code) ? [code] : [];
      });
    /** The pages of a feed. The position of each one is its number, and the last one ends the feed. */
    const book = (...posts: string[]) => {
      const pages = posts.map(feed);
      pages.forEach((page, index) => {
        feedOf(page).page_info = { has_next_page: index < pages.length - 1, end_cursor: `${index}` };
      });
      return pages;
    };
    /** Replies with the page after the position that is asked for. The first page is in the homepage. */
    const from = (pages: Feed[], delay = 0) => async ({ after }: Variables) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return structuredClone(pages[after === null ? 0 : Number(after) + 1]);
    };
    const articles = (page: Page) =>
      page.locator('article:visible').evaluateAll((all) => all.map((post) => post.textContent));
    const afters = (site: Site) => site.dataRequests.map((_, index) => site.asked(index).after);
    /** Waits until no request was sent for a while. */
    async function settle(site: Site, time = 500) {
      let before = -1;
      while (before !== site.dataRequests.length) {
        before = site.dataRequests.length;
        await site.page.waitForTimeout(time);
      }
      return before;
    }
    /** Scrolls down like a user, until nothing new came for a while. */
    async function scrollToEnd(page: Page) {
      for (let idle = 0; idle < 15; idle++) {
        const before = await page.evaluate(() => scrollY);
        await page.evaluate(() => scrollBy(0, 400));
        await page.waitForTimeout(80);
        if ((await page.evaluate(() => scrollY)) > before) idle = 0;
      }
    }
    /** Asks for the next posts as the page does, whatever it waits for. */
    const more = (page: Page) => page.evaluate('loading = false; load(position)');
    /** Sends a request for more posts by hand, and writes down all that happens to it. */
    const ask = (page: Page, after: string | null, reuse = false) =>
      page.evaluate(
        ([after, reuse]) => {
          const all = window as any;
          const request: XMLHttpRequest = reuse ? all.asked : new XMLHttpRequest();
          all.asked = request;
          all.events = [];
          request.open('POST', '/graphql/query');
          if (!reuse) {
            for (const name of ['readystatechange', 'load', 'error', 'abort', 'loadend']) {
              request.addEventListener(name, () => all.events.push(name));
            }
          }
          const variables = { after, variant: 'home', data: { pagination_source: 'feed_recs' } };
          request.send(new URLSearchParams({ variables: JSON.stringify(variables) }).toString());
        },
        [after, reuse] as const,
      );
    const events = (page: Page) => page.evaluate<string[]>('events');

    const EVERYTHING = { ...NO_REELS_AT_ALL, followingOnly: true };
    for (const [name, settings, blocked] of [
      ['Block Reels', BLOCK_REELS, 'rrar'],
      ['Only people I follow', FOLLOWING_ONLY, 'ssss'],
      ['all filters', EVERYTHING, 'rsra'],
    ] as const) {
      test(`are there when the user gets to them, with ${name}`, async ({ site, page }) => {
        test.slow();
        // Two pages without anything to see, and then one with a post.
        const pages = book('ff', ...Array.from({ length: 60 }, (_, index) => blocked + (index % 2 ? 'f' : '')));
        site.replies = [
          async ({ after, variant }) => {
            await new Promise((resolve) => setTimeout(resolve, 250));
            // Followed posts have positions of their own.
            return pages[variant === 'following' && after === null ? 1 : Number(after) + 1];
          },
        ];
        await site.open('/', settings, homepage(pages[0]));
        await page.evaluate(() => {
          const all = window as any;
          all.texts = [];
          const check = () => {
            all.texts.push(getComputedStyle(document.querySelector('main')!, '::after').content);
            requestAnimationFrame(check);
          };
          check();
        });
        // The first request is the page's own, so only the posts after that are ahead.
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await expect(friend(page)).not.toHaveCount(2, { timeout: 15_000 });
        await page.waitForTimeout(3000);
        const missing: number[] = [];
        for (let index = 2; index < 12; index++) {
          const isThere = await page.evaluate((at) => {
            const posts = [...document.querySelectorAll('article')].filter((post) => post.textContent!.startsWith('f'));
            posts[at]?.scrollIntoView();
            return !!posts[at];
          }, index);
          if (!isThere) missing.push(index);
          await page.waitForTimeout(900);
        }
        expect(missing).toEqual([]);
        expect((await page.evaluate<string[]>('texts')).filter((text) => text.includes('Looking'))).toEqual([]);
        await expect(page.locator('article:visible').filter({ hasNotText: /^f/ })).toHaveCount(0);
      });
    }

    test('are asked for like the page does, except for the position', async ({ site, page }) => {
      const pages = book('ff', 'rf', 'rr', 'f', 'r', 'f', 'f');
      site.replies = [from(pages)];
      // The page itself must not ask first.
      await site.open('/', BLOCK_REELS, homepage(pages[0], { extra: '<script>var loading = true;</script>' }));
      await page.evaluate(() => {
        const request = new XMLHttpRequest();
        request.open('POST', '/graphql/query');
        request.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
        request.setRequestHeader('X-CSRFToken', 'a token');
        request.setRequestHeader('X-FB-Friendly-Name', 'Feed');
        const variables = { after: '0', first: 12, variant: 'home', data: { pagination_source: 'feed_recs', seen: ['é&='] } };
        request.send(new URLSearchParams({ doc_id: '12', variables: JSON.stringify(variables), last: 'a b+c' }).toString());
      });
      await expect.poll(() => afters(site)).toEqual(['0', '1', '2', '3', '4', '5']);
      const [own, ...ahead] = site.dataRequests.map((body, index) => {
        const params = Object.fromEntries(new URLSearchParams(body));
        const { after, ...variables } = JSON.parse(params.variables);
        const { 'content-length': _, ...headers } = site.dataHeaders[index];
        return { keys: Object.keys(params), params: { ...params, variables }, headers };
      });
      expect(own.params).toEqual({
        doc_id: '12',
        variables: { first: 12, variant: 'home', data: { pagination_source: 'feed_recs', seen: ['é&='] } },
        last: 'a b+c',
      });
      expect(own.headers).toMatchObject({ method: 'POST', 'x-csrftoken': 'a token', 'x-fb-friendly-name': 'Feed' });
      for (const other of ahead) expect(other).toEqual(own);
    });

    test('are all from followed accounts, from the top and without repeats', async ({ site, page }) => {
      const home = feed('ffs');
      const following = book('f', 'sf', 'f', 'f');
      // The Following posts start with those that the homepage already had.
      feedOf(following[0]).edges.unshift(...feedOf(home).edges.slice(0, 2));
      site.replies = [from(following)];
      await site.open('/', FOLLOWING_ONLY, homepage(home, { height: '0' }));
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect.poll(() => afters(site)).toEqual([null, '0', '1', '2']);
      for (const index of [0, 1, 2, 3]) {
        expect(site.asked(index)).toMatchObject({ variant: 'following', data: { pagination_source: 'following' } });
      }
      await scrollToEnd(page);
      const expected = [...codesOf(home), ...following.flatMap((data) => codesOf(data))];
      expect(await articles(page)).toEqual([...new Set(expected)]);
      expect(afters(site)).toEqual([null, '0', '1', '2']);
      await expect(page.locator('#spinner')).toBeHidden();
    });

    for (const delay of [0, 120]) {
      test(`keep their order, and none is missing or there twice, after ${delay} ms`, async ({ site, page }) => {
        const pages = book('ff', 'rfr', 'rr', 'frf', 'r', 'r', 'rff', 'f', 'rrr', 'fafr', 'r', 'f', 'r');
        site.replies = [from(pages, delay)];
        await site.open('/', BLOCK_REELS, homepage(pages[0]));
        await scrollToEnd(page);
        await expect(page.locator('#spinner')).toBeHidden();
        expect(await articles(page)).toEqual(pages.flatMap((data) => codesOf(data)));
        expect(afters(site)).toEqual(pages.slice(1).map((_, index) => `${index}`));
      });
    }

    for (const [drawing, delay] of [[400, 50], [400, 350], [100, 5]]) {
      test(`go on when the page draws them after ${drawing} ms, and replies take ${delay} ms`, async ({ site, page }) => {
        test.slow();
        const pages = book('ff', ...Array(12).fill('f'), 'rf', 'r', 'f');
        site.replies = [from(pages, delay)];
        // It has one observer that only notices when the spinner comes into view.
        await site.open('/', BLOCK_REELS, homepage(pages[0]));
        // Like React, draw the posts some time after reading them, and only then ask again.
        await page.evaluate((drawing) => {
          const all = window as any;
          const { show } = all;
          all.show = (text: string) => {
            const data = JSON.parse(text);
            all.loading = true;
            setTimeout(() => {
              show(JSON.stringify(data).replace('{', '{ '));
              all.loading = false;
            }, drawing);
          };
        }, drawing);
        const toEnd = () => page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        // Someone who waits at the end sees each next one without moving away from the spinner.
        for (let time = 0; time < 40 && !(await page.locator('#spinner').isHidden()); time++) {
          await toEnd();
          await page.waitForTimeout(400);
        }
        expect(await articles(page)).toEqual(pages.flatMap((data) => codesOf(data)));
      });
    }

    test('start when three posts fill the screen, without a touch', async ({ site, page }) => {
      site.replies = [always('rrf')];
      await site.open('/', BLOCK_REELS, homepage('fff', { postHeight: 600, height: '0' }));
      await expect.poll(() => friend(page).count(), { timeout: 10_000 }).toBeGreaterThan(3);
      await expect.poll(() => page.evaluate('scrollY')).toBe(0);
      // Those that are ready and those that the page has already, and then no more.
      const requests = await settle(site, 3000);
      expect(requests).toBeLessThanOrEqual(20);
      await page.waitForTimeout(3000);
      expect(site.dataRequests).toHaveLength(requests);
    });

    test('do not end the new feed when the old one had only blocked posts', async ({ site, page }) => {
      const [refresh, old] = [slowReply(), slowReply()];
      const top = feed('ff');
      const start = feedOf(top).page_info.end_cursor;
      let isNew = false;
      site.replies = [
        ({ after }) => {
          if (after === null) return refresh.reply;
          if (after === start) return feed('rf');
          if (isNew) return never();
          return site.dataRequests.length > 6 ? old.reply : feed('r');
        },
      ];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await ask(page, 'the first position');
      await expect.poll(() => site.dataRequests.length).toBe(7);
      await load(site, 'null');
      isNew = true;
      refresh.answer(top);
      await expect(friend(page)).toHaveText(codesOf(top));
      await expect.poll(() => afters(site)).toContain(start);
      old.answer(feed('r'));
      // The old request gets an answer without anything to see, and nothing more is asked for it.
      await expect.poll(() => events(page)).toContain('load');
      const reply = await page.evaluate<Feed>('JSON.parse(asked.responseText)');
      expect(feedOf(reply).edges).toEqual([]);
      await page.waitForTimeout(1500);
      expect(site.dataRequests.length).toBeLessThanOrEqual(10);
      const texts = await page
        .locator('article,main')
        .evaluateAll((all) => all.map((element) => getComputedStyle(element, '::after').content));
      expect(texts.join()).not.toContain('No more posts');
      await more(page);
      await expect(friend(page)).toHaveCount(3);
    });

    for (const [name, reply, status, text] of [
      ['a failure', 'fail', 0, ''],
      ['too many requests', new Raw('{"message":"wait"}', 429, { 'Retry-After': '7' }), 429, '{"message":"wait"}'],
      ['a reply without posts', new Raw('for (;;);{"error":1}'), 200, 'for (;;);{"error":1}'],
    ] as const) {
      test(`leave ${name} to the page, and go on when it asks again`, async ({ site, page }) => {
        const pages = book('ff', 'r', 'f', 'r', 'f');
        let bad = 0;
        site.replies = [
          (asked) => {
            // Once while the page waits, and once when it does not.
            if ((asked.after === '1' && !bad) || (asked.after === '3' && bad === 1)) {
              bad++;
              return reply;
            }
            return from(pages)(asked);
          },
        ];
        await site.open('/', BLOCK_REELS, homepage(pages[0]));
        await ask(page, '0');
        await expect.poll(() => events(page)).toContain('loadend');
        expect(await events(page)).toEqual(['readystatechange', status ? 'load' : 'error', 'loadend']);
        expect(await page.evaluate('[asked.readyState, asked.status, asked.responseText, asked.response]')).toEqual([
          4, status, text, text,
        ]);
        expect(await page.evaluate('asked.getResponseHeader("retry-after")')).toBe(status === 429 ? '7' : null);
        await page.waitForTimeout(400);
        expect(afters(site)).toEqual(['0', '1']);

        await more(page);
        await expect(friend(page)).toHaveCount(3);
        await expect.poll(() => afters(site)).toEqual(['0', '1', '1', '2', '3']);
        await page.waitForTimeout(400);
        // It does not try again by itself.
        expect(afters(site)).toEqual(['0', '1', '1', '2', '3']);
        await more(page);
        await expect(friend(page)).toHaveCount(4);
        expect(await articles(page)).toEqual(pages.flatMap((data) => codesOf(data)));
      });
    }

    test('wait for the next request when the page gives up one', async ({ site, page }) => {
      const pages = book('ff', 'r', 'f', 'r');
      const next = slowReply();
      site.replies = [(asked) => (asked.after === '0' ? next.reply : from(pages)(asked))];
      await site.open('/', BLOCK_REELS, homepage(pages[0]));
      await ask(page, '0');
      await expect.poll(() => afters(site)).toEqual(['0']);
      await page.evaluate('asked.abort()');
      expect(await events(page)).toEqual(['readystatechange', 'abort', 'loadend']);
      expect(await page.evaluate('asked.status')).toBe(0);
      next.answer(pages[1]);
      await expect.poll(() => afters(site)).toEqual(['0', '1', '2']);
      expect(await events(page)).toHaveLength(3);
      await more(page);
      await expect(friend(page)).toHaveCount(3);
      expect(afters(site)).toEqual(['0', '1', '2']);
    });

    test('do not get in the way when the page uses a request again', async ({ site, page }) => {
      const pages = book('ff', 'f', 'rf', 'f');
      const next = slowReply();
      site.replies = [
        (asked) => (!asked.data ? { other: true } : asked.after === '1' ? next.reply : from(pages)(asked)),
      ];
      await site.open('/', BLOCK_REELS, homepage(pages[0]));
      const reuse = () =>
        page.evaluate(
          () =>
            new Promise((resolve) => {
              const request: XMLHttpRequest = (window as any).asked;
              request.open('POST', '/other');
              const state = [request.readyState, request.status, request.responseText];
              request.onload = () => {
                request.onload = null;
                resolve([...state, request.status, request.responseText, request.responseURL]);
              };
              request.send('other');
            }),
        );
      const expected = [1, 0, '', 200, '{"other":true}', `${ORIGIN}/other`];
      // After an answer from the script, and while it still waits for one.
      await ask(page, '0');
      await expect.poll(() => events(page)).toContain('load');
      expect(await reuse()).toEqual(expected);
      await ask(page, '1', true);
      expect(await reuse()).toEqual(expected);
      const before = (await events(page)).length;
      next.answer(pages[2]);
      await page.waitForTimeout(300);
      expect(await events(page)).toHaveLength(before);
    });

    for (const [name, settings] of [
      ['Block Reels', BLOCK_REELS],
      ['Only people I follow', FOLLOWING_ONLY],
    ] as const) {
      test(`are dropped by a refresh with ${name}`, async ({ site, page }) => {
        const [old, late, refresh] = [feed('fff'), slowReply(), slowReply()];
        const [top, next] = [feed('ff'), feed('ff')];
        let isNew = false;
        site.replies = [
          ({ after, variant }) => {
            const { page_info } = feedOf(top);
            if (after === null && variant === 'home') return refresh.reply;
            if (isNew) return after === (settings.followingOnly ? null : page_info.end_cursor) ? next : never();
            return after === feedOf(old).page_info.end_cursor ? late.reply : old;
          },
        ];
        await site.open('/', settings, homepage('ff'));
        await ask(page, 'the first position');
        await expect.poll(() => events(page)).toContain('load');
        await expect.poll(() => site.dataRequests.length).toBe(2);
        await load(site, 'null');
        isNew = true;
        refresh.answer(top);
        await expect(friend(page)).toHaveText(codesOf(top));
        // The new ones load without a request of the page, and a late old reply changes nothing.
        await expect.poll(() => site.dataRequests.length).toBeGreaterThanOrEqual(4);
        const position = settings.followingOnly ? null : feedOf(top).page_info.end_cursor;
        expect(site.asked(3).after).toBe(position);
        late.answer(feed('ffff'));
        await page.waitForTimeout(300);
        await more(page);
        await expect(friend(page)).toHaveText([...codesOf(top), ...codesOf(next)]);
      });
    }

    test('are no more than needed while the user does not scroll', async ({ site, page }) => {
      site.replies = [always('rf')];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      // The page does not ask again.
      await page.evaluate('loading = true');
      await ask(page, 'the first position');
      const requests = await settle(site);
      // One for the page, and eight posts that are ready.
      expect(requests).toBe(9);
      await page.waitForTimeout(3000);
      expect(site.dataRequests).toHaveLength(requests);
    });

    test('stop after ten blocked pages in a row', async ({ site, page }) => {
      site.replies = [always('rr')];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      await expect(page.locator('#spinner')).toBeHidden();
      await page.waitForTimeout(3000);
      expect(site.dataRequests).toHaveLength(10);
      const text = await friend(page).last().evaluate((post) => getComputedStyle(post, '::after').content);
      expect(text).toContain('No more posts to show');
    });

    test('come more slowly after thirty requests in a minute', async ({ site, page }) => {
      await page.clock.install();
      site.replies = [always('f')];
      await site.open('/', BLOCK_REELS, homepage('ff'));
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
      const use = async () => {
        await more(page);
        await page.clock.runFor(10);
        await page.waitForTimeout(40);
      };
      for (let time = 0; time < 60; time++) await use();
      expect(site.dataRequests).toHaveLength(30);
      for (const count of [31, 32]) {
        await page.clock.runFor(1500);
        await use();
        expect(site.dataRequests.length).toBeLessThanOrEqual(count);
        await page.clock.runFor(600);
        await page.waitForTimeout(100);
        await use();
        expect(site.dataRequests).toHaveLength(count);
      }
      await page.clock.fastForward(61_000);
      for (let time = 0; time < 10; time++) await use();
      expect(site.dataRequests.length).toBeGreaterThan(38);
    });

    for (const [name, leave, back] of [
      ['on another page', `history.pushState(null, '', '/someone/')`, `history.pushState(null, '', '/')`],
      [
        'while the app is hidden',
        `Object.defineProperty(document, 'hidden', { configurable: true, value: true });
         document.dispatchEvent(new Event('visibilitychange'))`,
        `delete document.hidden; document.dispatchEvent(new Event('visibilitychange'))`,
      ],
    ]) {
      test(`stop ${name}, and go on after that`, async ({ site, page }) => {
        const next = slowReply();
        site.replies = [feed('f'), next.reply, always('f')];
        await site.open('/', BLOCK_REELS, homepage('ff'));
        await ask(page, 'the first position');
        await expect.poll(() => site.dataRequests.length).toBe(2);
        await page.evaluate(leave);
        next.answer(feed('f'));
        await page.waitForTimeout(1000);
        expect(site.dataRequests).toHaveLength(2);
        await page.evaluate(back);
        await expect.poll(() => site.dataRequests.length).toBe(9);
      });
    }

    for (const [name, end] of [['', '\n'], [', which ends like on Windows', '\r\n']]) {
      test(`can have the next position on a line of its own${name}`, async ({ site, page }) => {
        const pages = book('ff', 'rf', 'r', 'fr', 'f');
        const waiting = slowReply();
        const lines = (data: Feed) => {
          const { edges, page_info } = feedOf(data);
          const posts = { data: { xdt_api__v1__feed__timeline__connection: { edges } }, extensions: {} };
          const path = ['xdt_api__v1__feed__timeline__connection'];
          return new Raw(`${JSON.stringify(posts)}${end}${JSON.stringify({ label: 'info', path, data: { page_info } })}${end}`);
        };
        site.replies = [
          async ({ after }) => {
            if (after === '1') await waiting.reply;
            return lines(pages[Number(after) + 1]);
          },
        ];
        await site.open('/', BLOCK_REELS, homepage(pages[0]));
        await page.evaluate((end) => {
          const all = window as any;
          const { show } = all;
          all.show = (text: string) => {
            const [first, ...others] = text.split(end).filter(Boolean).map((line) => JSON.parse(line));
            const feed = first.data.xdt_api__v1__feed__timeline__connection;
            feed.page_info ??= others.find((line) => line.data.page_info).data.page_info;
            show(JSON.stringify({ xdt_api__v1__feed__timeline__connection: feed }).replace('{', '{ '));
          };
        }, end);
        await more(page);
        await expect(friend(page)).toHaveCount(3);
        expect(await page.evaluate('position')).toBe('1');
        await more(page);
        waiting.answer({});
        // Two replies in one.
        await expect(friend(page)).toHaveCount(4);
        expect(await page.evaluate('position')).toBe('3');
        await more(page);
        await expect(page.locator('#spinner')).toBeHidden();
        expect(await articles(page)).toEqual(pages.flatMap((data) => codesOf(data)));
      });
    }

    for (const [name, wrap] of [
      ['the spinner', false],
      ['the box around the spinner', true],
    ] as const) {
      test(`move ${name} for a moment, without a trace or taking taps`, async ({ site, page }) => {
        const waiting = slowReply();
        site.replies = [feed('f'), waiting.reply, always('f')];
        await site.open('/', BLOCK_REELS, homepage('fff', { height: '0' }));
        await page.evaluate((wrap) => {
          const all = window as any;
          // The page never asks, so this goes on as long as it can.
          all.loading = true;
          let end = all.spinner;
          end.style.setProperty('opacity', '0.9', 'important');
          if (wrap) {
            end = document.createElement('div');
            end.style.cssText = 'top: 0px; color: red';
            all.spinner.replaceWith(end);
            end.append(all.spinner);
          }
          all.end = end;
          all.taps = [];
          for (const post of document.querySelectorAll('article')) {
            // Like a button of a post, but not a link or text.
            const button = document.createElement('div');
            button.style.cssText = 'height: 44px; width: 100%; cursor: pointer';
            button.addEventListener('click', () => all.taps.push(post.textContent));
            post.append(button);
          }
        }, wrap);
        await ask(page, 'the first position');
        await expect.poll(() => site.dataRequests.length).toBe(2);
        await page.evaluate(() => {
          const all = window as any;
          const places = () => [
            document.documentElement.scrollHeight,
            ...[...document.querySelectorAll('article,article div')].map(
              (element) => element.getBoundingClientRect().top + scrollY,
            ),
          ];
          const style = all.end.style.cssText;
          const mark = document.querySelector('main')!.outerHTML;
          const before = places().join();
          all.moves = 0;
          all.wrong = [];
          all.isRestored = () => all.end.style.cssText === style && document.querySelector('main')!.outerHTML === mark;
          new MutationObserver(() => {
            if (all.end.style.cssText === style) return;
            all.moves++;
            if (getComputedStyle(all.end).opacity !== '0') all.wrong.push('can be seen');
            if (getComputedStyle(all.end).pointerEvents !== 'none') all.wrong.push('takes taps');
            if (places().join() !== before) all.wrong.push('moves something');
          }).observe(all.end, { attributes: true });
        });
        const button = page.locator('article div').last();
        await button.scrollIntoViewIfNeeded();
        waiting.answer(feed('f'));
        await expect.poll(() => page.evaluate('moves')).toBeGreaterThan(0);
        for (let time = 1; time <= 12; time++) {
          await button.tap({ force: true });
          expect(await page.evaluate('taps.length')).toBe(time);
          await page.waitForTimeout(60);
        }
        await page.waitForTimeout(3000);
        const moves = await page.evaluate('moves');
        expect(moves).toBeLessThanOrEqual(5);
        await page.waitForTimeout(1500);
        expect(await page.evaluate('moves')).toBe(moves);
        expect(await page.evaluate('wrong')).toEqual([]);
        expect(await page.evaluate('isRestored()')).toBe(true);
      });
    }
  });
});

test.describe('a page that is slow to draw', () => {
  const ready = (site: Site) => site.messages.filter((message) => message === 'page:ready').length;
  // Frames that come only when the test asks for them.
  const body = `<p>Page</p><script>
    var frames = [];
    window.requestAnimationFrame = function (callback) { return frames.push(callback); };
    function draw() { frames.splice(0).forEach(function (callback) { callback(0); }); }
  </script>`;

  test('is ready once it is drawn', async ({ site, page }) => {
    await page.clock.install();
    await site.open('/', OFF, body);
    await page.evaluate('draw()');
    await page.waitForTimeout(100);
    expect(ready(site)).toBe(0);
    await page.evaluate('draw()');
    await expect.poll(() => ready(site)).toBe(1);
    await page.clock.runFor(2000);
    expect(ready(site)).toBe(1);
  });

  test('is ready after a second if it is hidden, and so never drawn', async ({ site, page }) => {
    await page.clock.install();
    await site.open('/', OFF, body);
    await page.clock.runFor(500);
    expect(ready(site)).toBe(0);
    await page.clock.runFor(600);
    await expect.poll(() => ready(site)).toBe(1);
  });
});

test('tells the app once when a page is ready, also when a picture never finishes', async ({ site, page }) => {
  const ready = () => site.messages.filter((message) => message === 'page:ready').length;
  for (const [loads, settings] of [OFF, BLOCK_REELS].entries()) {
    await site.open('/', settings, '<p>Page</p><img src="/never.png">');
    await expect.poll(ready).toBe(loads + 1);
    expect(await page.evaluate(() => document.readyState)).toBe('interactive');
    await site.push('/someone/');
    await page.waitForTimeout(100);
    expect(ready()).toBe(loads + 1);
  }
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

test.describe('a list that draws only the posts near the screen', () => {
  // Like Instagram's: it starts from the first post that is not far above the screen, draws a few from
  // there on, and leaves empty space for the others.
  const LIST = `<main><div id="list" style="display: flex; flex-direction: column"></div></main><script>
    var posts = [], heights = {}, first = 0, list = document.querySelector('#list');
    function draw() {
      var space = function (from, to) {
        var sum = 0;
        for (var i = from; i < to; i++) sum += heights[i] || 800;
        return sum + 'px';
      };
      var last = Math.min(first + 7, posts.length);
      list.innerHTML = posts.slice(first, last).join('');
      list.style.paddingTop = space(0, first);
      list.style.paddingBottom = space(last, posts.length);
      Array.from(list.children).forEach(function (post, i) { heights[first + i] = post.offsetHeight; });
    }
    function move() {
      var near = Array.from(list.children).findIndex(function (post) {
        return post.getBoundingClientRect().bottom > -500;
      });
      if (near > 0) first += near;
      else if (near === 0 && first > 0 && list.children[0].getBoundingClientRect().top > -500) first--;
      else return;
      draw();
    }
    function add(text) {
      JSON.parse(text).xdt_api__v1__feed__timeline__connection.edges.forEach(function (edge) {
        var media = edge.node.ad ? edge.node.ad.items[0] : edge.node.media;
        posts.push('<article><a href="/x/' + (media.product_type === 'clips' ? 'reel/' : 'p/') + media.code +
          '/">' + media.code + '</a><div style="height: 600px"></div></article>');
      });
      draw();
    }
    addEventListener('scroll', move);
  </script>`;
  const item = (code: string, { reel = false, ad = false } = {}) => {
    const user = { pk: `u-${code}`, friendship_status: { following: true } };
    const media = { id: code, code, product_type: reel ? 'clips' : 'feed', user };
    return { node: ad ? { ad: { items: [media] } } : { media } };
  };

  for (const [name, settings, hidden] of [
    ['a blocked post is kept', BLOCK_REELS, item('hidden', { reel: true })],
    ['an ad with a Reel is hidden', BLOCK_REELS, item('hidden', { reel: true, ad: true })],
  ] as const) {
    test(`goes on drawing posts when ${name}`, async ({ site, page }) => {
      await site.open('/', settings, LIST);
      const add = (edges: object[]) =>
        page.evaluate(
          (text) => (window as any).add(text),
          JSON.stringify({ xdt_api__v1__feed__timeline__connection: { edges } }),
        );
      await add([hidden]);
      await add(Array.from({ length: 20 }, (_, index) => item(`f${index}`)));
      await expect(page.locator('article').first()).toBeHidden();
      expect(await page.locator('article').first().evaluate((post) => (post as HTMLElement).offsetHeight)).toBeLessThan(2);
      for (let step = 0; step < 30; step++) {
        await page.evaluate(() => scrollBy(0, 450));
        await page.waitForTimeout(30);
      }
      await expect(page.getByText('f19', { exact: true })).toBeInViewport();
    });
  }
});

/** What the script told the app about reels, in order. */
const reelMessages = (site: Site) => site.messages.filter((message) => message.startsWith('reels:'));
const CLIP = JSON.stringify({ items: [{ code: 'AAA', product_type: 'clips' }, { code: 'PPP', product_type: 'feed' }] });

test.describe('watching reels, with every filter off', () => {
  for (const path of ['/reels/', '/reels/AAA/', '/reel/AAA/', '/someone/reel/AAA/', '/someone/reels/']) {
    test(`is told to the app at ${path}, on load and after another page`, async ({ site }) => {
      await site.open(path, OFF, 'Page');
      await expect.poll(() => reelMessages(site)).toEqual(['reels:on']);
      await site.push('/someone/');
      await expect.poll(() => reelMessages(site)).toEqual(['reels:on', 'reels:off']);
      await site.push(path);
      await expect.poll(() => reelMessages(site)).toEqual(['reels:on', 'reels:off', 'reels:on']);
      expect(site.loads).toEqual([path]);
    });
  }

  for (const when of ['before', 'after']) {
    test(`is told at the address of a post, with its data ${when} it opens`, async ({ site, page }) => {
      const read = () => page.evaluate((text) => void JSON.parse(text), CLIP);
      await site.open('/', OFF, 'Page');
      if (when === 'before') await read();
      await site.push('/p/AAA/');
      if (when === 'after') {
        await expect.poll(() => reelMessages(site)).toEqual(['reels:off']);
        await read();
      }
      await expect.poll(() => reelMessages(site)).toEqual(['reels:off', 'reels:on']);
    });
  }

  test('is told while a viewer is open on top of a chat', async ({ site, page }) => {
    await site.open('/direct/t/1/', OFF, chat(REELS));
    await expect.poll(() => reelMessages(site)).toEqual(['reels:off']);
    await page.getByText('Open').click();
    await expect.poll(() => reelMessages(site)).toEqual(['reels:off', 'reels:on']);
    // It closes without a tap or another address.
    await page.evaluate(() => document.querySelector('#viewer')!.remove());
    await expect.poll(() => reelMessages(site)).toEqual(['reels:off', 'reels:on', 'reels:off']);
  });

  for (const [name, path, body] of [
    ['a photo', '/p/PPP/', '<p>Photo</p>'],
    ['a reel on the homepage', '/', '<article><a href="/someone/reel/AAA/">Reel</a><video style="width: 100%"></video></article>'],
    ['a story', '/stories/someone/1/', REELS],
    ["a friend's own full-screen video", '/direct/t/1/', viewer(slide('first'), '')],
  ] as const) {
    test(`is not ${name}`, async ({ site, page }) => {
      await site.open(path, OFF, body);
      await page.evaluate((text) => void JSON.parse(text), CLIP);
      if (body.includes('<video')) await play(page, 'video');
      await page.waitForTimeout(1300);
      expect(reelMessages(site)).toEqual(['reels:off']);
    });
  }

  test('leaves the feed and its requests alone', async ({ site, page }) => {
    await site.open('/', OFF, '<main></main>');
    const edge = (code: string, following: boolean) => ({
      node: { media: { id: code, code, product_type: 'clips', user: { pk: code, friendship_status: { following } } } },
    });
    const feed = JSON.stringify({
      xdt_api__v1__feed__timeline__connection: {
        edges: [edge('AAA', true), edge('BBB', false), { node: { ad: { items: [] } } }],
        page_info: { has_next_page: true, end_cursor: 'next' },
      },
    });
    expect(await page.evaluate((text) => JSON.stringify(JSON.parse(text)), feed)).toBe(feed);
    const body = 'doc_id=1&variables=' + encodeURIComponent('{"after":null,"variant":"home","data":{}}');
    await page.evaluate((text) => {
      const request = new XMLHttpRequest();
      request.open('POST', '/graphql/query');
      request.send(text);
    }, body);
    await expect.poll(() => site.dataRequests).toEqual([body]);
    await page.waitForTimeout(500);
    expect(site.dataRequests).toEqual([body]);
    expect(site.messages.filter((message) => message.startsWith('filter-problem:'))).toEqual([]);
  });
});

test.describe('while the app covers the page', () => {
  const hold = (page: Page, on: boolean) => page.evaluate((value) => window.__touchGrassApp!.hold(value), on);
  const VIDEOS = '<video id="playing"></video><video id="paused"></video><input>';
  /** Plays a sound that is not in the document. */
  const playSound = (page: Page) =>
    page.evaluate(() => {
      const sound = new Audio();
      Object.assign(window, { sound });
      sound.play().catch(() => {});
    });
  const isSoundPaused = (page: Page) => page.evaluate(() => (window as any).sound.paused);

  test('nothing plays, and what was playing or tried to play goes on after it', async ({ site, page }) => {
    await site.open('/reels/', OFF, VIDEOS);
    await play(page, '#playing');
    await playSound(page);
    await page.locator('input').focus();
    await hold(page, true);
    await hold(page, true);
    expect(await isPaused(page, '#playing')).toBe(true);
    expect(await isSoundPaused(page)).toBe(true);
    // Closes the keyboard.
    await expect(page.locator('input')).not.toBeFocused();

    const refused = await page.evaluate(() =>
      document.querySelector<HTMLVideoElement>('#paused')!.play().catch((error) => error.name),
    );
    expect(refused).toBe('NotAllowedError');
    expect(await isPaused(page, '#paused')).toBe(true);

    await hold(page, false);
    expect(await isPaused(page, '#playing')).toBe(false);
    expect(await isSoundPaused(page)).toBe(false);
    expect(await isPaused(page, '#paused')).toBe(false);
  });

  test('a video that never tried to play stays paused after it', async ({ site, page }) => {
    await site.open('/reels/', OFF, VIDEOS);
    await play(page, '#playing');
    await hold(page, true);
    await hold(page, false);
    expect(await isPaused(page, '#playing')).toBe(false);
    expect(await isPaused(page, '#paused')).toBe(true);
    await play(page, '#paused');
    expect(await isPaused(page, '#paused')).toBe(false);
  });

  const SLIDES = viewer(slide('first') + slide('second') + slide('third'));

  test('a reel that opened during it starts after it, also at its own address', async ({ site, page }) => {
    await site.open('/reels/', OFF, SLIDES);
    await hold(page, true);
    await play(page, '#first');
    // Instagram may prepare the next one, which is not on the screen.
    await play(page, '#second');
    await site.push('/reels/AAA/');
    await hold(page, false);
    expect(await isPaused(page, '#first')).toBe(false);
    expect(await isPaused(page, '#second')).toBe(true);
    expect(await isPaused(page, '#third')).toBe(true);
  });

  test('only the last video that tried to play starts after it', async ({ site, page }) => {
    await site.open('/reels/', OFF, '<video id="one"></video><video id="two"></video>');
    await hold(page, true);
    await play(page, '#one');
    await play(page, '#two');
    await hold(page, false);
    expect(await isPaused(page, '#one')).toBe(true);
    expect(await isPaused(page, '#two')).toBe(false);
  });

  test('a video that tried to play does not start on another page, or once it is removed', async ({ site, page }) => {
    await site.open('/reels/', OFF, SLIDES);
    await hold(page, true);
    await play(page, '#first');
    await site.push('/someone/');
    await hold(page, false);
    expect(await isPaused(page, '#first')).toBe(true);

    await site.push('/reels/');
    await hold(page, true);
    await play(page, '#first');
    const stayedPaused = await page.evaluate(() => {
      const video = document.querySelector<HTMLVideoElement>('#first')!;
      video.remove();
      window.__touchGrassApp!.hold(false);
      return video.paused;
    });
    expect(stayedPaused).toBe(true);
  });

  test('a video that is added and plays by itself is stopped', async ({ site, page }) => {
    await site.open('/reels/', OFF, VIDEOS);
    await hold(page, true);
    // The browser starts it without the page's own `play`. Another frame still has the original one.
    await page.evaluate(() => {
      const frame = document.body.appendChild(document.createElement('iframe'));
      const { play } = (frame.contentWindow as unknown as typeof globalThis).HTMLMediaElement.prototype;
      const video = document.body.appendChild(document.createElement('video'));
      video.id = 'added';
      // Stopped at once, before the page itself hears that it plays.
      Object.assign(window, { heard: [] });
      video.addEventListener('play', () => (window as any).heard.push(video.paused));
      play.call(video).catch(() => {});
    });
    await expect.poll(() => page.evaluate(() => (window as any).heard)).toEqual([true]);
    await page.waitForTimeout(300);
    expect(await isPaused(page, '#added')).toBe(true);
    await hold(page, false);
    expect(await isPaused(page, '#added')).toBe(false);
  });

  test('nothing goes on after it when the page has moved on or removed the video', async ({ site, page }) => {
    await site.open('/reels/', OFF, VIDEOS);
    await play(page, '#playing');
    await hold(page, true);
    await site.push('/someone/');
    await hold(page, false);
    expect(await isPaused(page, '#playing')).toBe(true);

    await play(page, '#playing');
    await hold(page, true);
    const stayedPaused = await page.evaluate(() => {
      const video = document.querySelector<HTMLVideoElement>('#playing')!;
      video.remove();
      window.__touchGrassApp!.hold(false);
      return video.paused;
    });
    expect(stayedPaused).toBe(true);
  });
});

test('a login that does not change the address is told to the app', async ({ site, page }) => {
  const logins = () => site.messages.filter((message) => message.startsWith('login:'));
  await site.open('/', OFF, 'Page');
  await expect.poll(logins).toEqual(['login:yes']);
  await page.evaluate(() => {
    document.cookie = 'ds_user_id=42';
  });
  await expect.poll(logins).toEqual(['login:yes', 'login:no']);
  expect(site.loads).toEqual(['/']);
});

/** Later, as this page is gone by the time that it would answer. */
const leaveReels = (page: Page) =>
  page.evaluate(() => void setTimeout(() => window.__touchGrassApp!.leaveReels()));

for (const [name, settings] of [
  ['off', OFF],
  ['on', BLOCK_REELS],
] as const) {
  test.describe(`leaving reels when their time is up, with Block Reels ${name}`, () => {
    test('leads back to the chat each time', async ({ site, page }) => {
      await site.open('/direct/t/1/', settings, chat(REELS));
      for (let times = 1; times <= 5; times++) {
        await page.goto(`${ORIGIN}/reel/AAA/`);
        await expect.poll(() => reelMessages(site).at(-1)).toBe('reels:on');
        await leaveReels(page);
        await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
        await expect.poll(() => reelMessages(site).at(-1)).toBe('reels:off');
      }
    });

    test('closes a viewer on top of a chat', async ({ site, page }) => {
      await site.open('/direct/t/1/', settings, chat(REELS));
      await page.getByText('Open').click();
      await play(page, '#first');
      await expect.poll(() => reelMessages(site).at(-1)).toBe('reels:on');
      await leaveReels(page);
      await expect(page.locator('#viewer')).toHaveCount(0);
      await expect.poll(() => reelMessages(site).at(-1)).toBe('reels:off');
      await expect(page).toHaveURL(`${ORIGIN}/direct/t/1/`);
    });
  });
}

test('leaving the Reels tab leads back to the page before it, more than three times in a row', async ({ site, page }) => {
  await site.open('/someone/?x=1', OFF, 'Page');
  for (let times = 1; times <= 5; times++) {
    await site.push('/reels/');
    await site.push('/reels/AAA/');
    await leaveReels(page);
    await expect.poll(() => site.loads.length).toBe(times + 1);
    await expect(page).toHaveURL(`${ORIGIN}/someone/?x=1`);
    await page.waitForLoadState();
  }
});

test('leaving the Reels tab leads to the homepage when it was the first page', async ({ site, page }) => {
  await site.open('/reels/', OFF, 'Page');
  await leaveReels(page);
  await expect(page).toHaveURL(`${ORIGIN}/`);
  await expect.poll(() => reelMessages(site)).toEqual(['reels:on', 'reels:off']);
});
