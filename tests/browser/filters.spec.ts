import { expect, test as base, type Page } from '@playwright/test';

import type { FilterSettings } from '../../src/filters/settings';
import { buildFilterScript } from '../../src/instagram/filter-script';

const ORIGIN = 'https://www.instagram.com';
const OFF: FilterSettings = {
  blockReels: false,
  allowReelsFromFriends: true,
  followingOnly: false,
  blockVerified: false,
};
const BLOCK_REELS = { ...OFF, blockReels: true };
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
