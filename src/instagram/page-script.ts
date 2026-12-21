import type { FilterSettings } from '../filters/settings';
import { LOGIN_ENDED, LOGIN_STARTED, PROBLEM_PREFIX } from './messages';

/*
 * This file runs inside instagram.com, before the page's own scripts, and not in React Native.
 * `scripts/build-page-script.js` turns it into a string, so restart Metro after changing it.
 *
 * Instagram changes its site often: the paths, selectors and data fields that this depends on are
 * all in `classify`, `cssFor`, `checkShape`, `filterFeed`, `requestFollowingPosts` and `allowZoom`.
 */

declare global {
  interface Window {
    __touchGrass?: boolean;
    ReactNativeWebView?: { postMessage(message: string): void };
  }
}

type Id = string | number;
type Media = {
  pk?: Id;
  id?: Id;
  code?: string;
  product_type?: string;
  user?: {
    pk?: Id;
    id?: Id;
    is_verified?: boolean;
    friendship_status?: { following?: boolean } | null;
  } | null;
  coauthor_producers?: unknown[] | null;
};
type CaughtUp = { title?: string; subtitle?: string };
type FeedNode = {
  media?: Media | null;
  explore_story?: { media?: Media | null } | null;
  ad?: unknown;
  end_of_feed_demarcator?: CaughtUp | null;
};
type Edge = { node?: FeedNode | null } | null;
type Feed = { edges: Edge[]; page_info?: { has_next_page: boolean } | null };

type Page = 'reels' | 'reel' | 'feed' | 'explore' | 'messages' | 'other';

const FEED_KEY = 'xdt_api__v1__feed__timeline__connection';

export function run(settings: FilterSettings) {
  if (window.__touchGrass || !/(^|\.)instagram\.com$/.test(location.hostname)) return;

  const anyFilter = settings.blockReels || settings.followingOnly || settings.blockVerified;

  // Tells the app that the filters may not be working. Send only a fixed code, never page content.
  const reported: Record<string, boolean> = {};
  function report(code: string) {
    if (reported[code] || !anyFilter) return;
    reported[code] = true;
    window.ReactNativeWebView?.postMessage(PROBLEM_PREFIX + code);
  }

  // The app opens Facebook pages only during a login. An expired session can leave its cookie
  // behind, so also go by the address.
  let loggingIn: boolean | null = null;
  function reportLogin() {
    const now =
      !/(?:^|; )ds_user_id=[0-9]/.test(document.cookie) ||
      /^\/accounts\/(login|signup|emailsignup)(\/|$)/.test(location.pathname);
    if (now === loggingIn) return;
    loggingIn = now;
    window.ReactNativeWebView?.postMessage(now ? LOGIN_STARTED : LOGIN_ENDED);
  }

  function read(key: string) {
    try {
      return sessionStorage.getItem('touch-grass-' + key);
    } catch {
      report('storage');
      return null;
    }
  }
  function write(key: string, value: string | null) {
    try {
      if (value === null) sessionStorage.removeItem('touch-grass-' + key);
      else sessionStorage.setItem('touch-grass-' + key, value);
    } catch {
      report('storage');
    }
  }

  function classify(path: string): { page: Page; id?: string } {
    const reel = path.match(/^(?:\/[^/]+)?\/reels?\/([^/]+)\/?$/);
    if (/^\/reels\/?$/.test(path) || /^\/[^/]+\/reels\/?$/.test(path)) return { page: 'reels' };
    if (reel) return { page: 'reel', id: reel[1] };
    if (path === '/') return { page: 'feed' };
    if (/^\/explore(\/|$)/.test(path)) return { page: 'explore' };
    if (/^\/direct(\/|$)/.test(path)) return { page: 'messages' };
    return { page: 'other' };
  }

  // A single reel is allowed only when opened from messages. Moving on to another reel is not.
  function isBlocked(path: string) {
    if (!settings.blockReels) return false;
    const target = classify(path);
    if (target.page === 'reels') return true;
    if (target.page !== 'reel') return false;
    if (!settings.allowReelsFromFriends) return true;
    return target.id !== read('reel') && classify(read('path') || '/').page !== 'messages';
  }

  function cssFor(page: Page) {
    const hidden: string[] = [];
    let message = '';
    if (settings.blockReels) {
      hidden.push('a[href="/reels/"]', 'a[href^="/reels/?"]', 'a[href$="/reels/"]');
      if (page === 'feed') hidden.push('article:has(a[href*="/reel/"])');
      if (page !== 'messages' && page !== 'reel') hidden.push('main a[href*="/reel/"]');
    }
    // Explore is also the search page, and has pages for tags and places. Hide the posts on all of
    // them, and keep the search box and the accounts it finds.
    if (settings.followingOnly && page === 'explore') {
      hidden.push('main a[href*="/p/"]', 'main a[href*="/reel/"]');
      // Hidden posts leave their empty space and a spinner for more posts, as if still loading.
      const hasPosts = ':has(a[href*="/p/"],a[href*="/reel/"])';
      hidden.push(`main${hasPosts} [role="progressbar"]`);
      hidden.push(`main div${hasPosts}:has(+ div > [role="progressbar"])`);
      message =
        `main${hasPosts}>nav+div::before{` +
        'content:"Only people I follow is on, so posts here are hidden.";' +
        'display:block;padding:48px 24px;text-align:center;opacity:.6}';
    }
    if (page === 'feed' && keptPost) hidden.push(`article:has(a[href*="/${keptPost}/"])`);
    // Safari zooms in on a text box with smaller text when it is tapped, now that zooming is allowed.
    const inputs = 'input,textarea,[contenteditable="true"]{font-size:16px !important}';
    return (hidden.length ? hidden.join(',') + '{display:none !important}' : '') + message + inputs;
  }

  // Instagram turns zooming off for the whole page.
  function allowZoom() {
    for (const viewport of document.querySelectorAll('meta[name="viewport"]')) {
      const content = viewport.getAttribute('content') || '';
      const allowed = content.replace(/,?\s*(maximum-scale|user-scalable)\s*=[^,]*/g, '');
      if (allowed !== content) viewport.setAttribute('content', allowed);
    }
  }
  document.addEventListener('DOMContentLoaded', allowZoom);

  const sheet = new CSSStyleSheet();
  function applyCss(page: Page) {
    sheet.replaceSync(cssFor(page));
    const sheets = Array.from(document.adoptedStyleSheets);
    if (!sheets.includes(sheet)) document.adoptedStyleSheets = [...sheets, sheet];
  }

  // The "You're all caught up" message, once the feed's data had one.
  let caughtUp: CaughtUp | null = null;

  // State of the home feed since it was last loaded from the top.
  let homePosts: Record<string, boolean> = {};
  let homePosition: string | null = null;
  let emptyPages = 0;
  let switched = false;
  let isFirstPage = true;
  let hasPosts = false;
  // The code of a blocked post that is still in the page but hidden. See `filterFeed`.
  let keptPost: string | null = null;
  function resetFeed() {
    homePosts = {};
    homePosition = null;
    emptyPages = 0;
    switched = false;
    isFirstPage = true;
    hasPosts = false;
    keptPost = null;
  }

  // Every post has the fields the filters read. If a whole page lacks one, Instagram changed it.
  function checkShape(edges: Edge[]) {
    const nodes = edges.map((edge) => edge?.node || {});
    const known = nodes.some(
      (node) => node.media || node.explore_story || node.ad || node.end_of_feed_demarcator,
    );
    const posts = nodes.flatMap((node) => node.media || []);
    const noFollowing = posts.every(
      (media) => media.user?.friendship_status?.following === undefined,
    );
    const noType = posts.every((media) => media.product_type === undefined);
    const noVerified = posts.every((media) => media.user?.is_verified === undefined);
    if (
      (nodes.length && !known) ||
      (posts.length &&
        ((settings.followingOnly && noFollowing) ||
          (settings.blockReels && noType) ||
          (settings.blockVerified && noVerified)))
    ) {
      report('feed-shape');
    }
  }

  // Removes posts from the home feed's data, so the page never draws or downloads them.
  function filterFeed(feed: Feed) {
    checkShape(feed.edges);
    const viewer = (document.cookie.match(/(?:^|; )ds_user_id=([0-9]+)/) || [])[1];
    let hasFollowed = false;
    const edges = feed.edges.filter((edge) => {
      const node = edge?.node || {};
      // If a new feed has no posts and not even the "You're all caught up" message, Instagram
      // replaces the whole homepage, stories included, with accounts to follow.
      if (node.end_of_feed_demarcator) {
        caughtUp = node.end_of_feed_demarcator;
        return !switched;
      }
      const media = node.media || node.explore_story?.media;
      if (settings.followingOnly) {
        // Ads and suggestions are not in node.media.
        if (!node.media) return false;
        const user = node.media.user || {};
        const followed = !user.friendship_status || user.friendship_status.following !== false;
        const shared = node.media.coauthor_producers && node.media.coauthor_producers.length > 0;
        if (!followed && !shared && String(user.pk || user.id) !== viewer) return false;
        hasFollowed = true;
        // The Following posts start from the top, so skip those the homepage already had.
        const id = String(node.media.pk || node.media.id);
        if (switched && homePosts[id]) return false;
        if (!switched) homePosts[id] = true;
      }
      const user = media?.user;
      if (settings.blockVerified && user?.is_verified && String(user.pk || user.id) !== viewer) {
        return false;
      }
      return !(settings.blockReels && media && media.product_type === 'clips');
    });
    hasPosts ||= edges.some((edge) => !edge?.node?.end_of_feed_demarcator);
    // Instagram also replaces the homepage if the filters leave nothing of its first posts. Keep one
    // of them in the data and hide it on the page.
    if (!edges.length && isFirstPage) {
      const codeOf = (edge: Edge) => (edge?.node?.media || edge?.node?.explore_story?.media)?.code;
      const kept = feed.edges.find(codeOf);
      if (kept) {
        edges.push(kept);
        keptPost = codeOf(kept)!;
        applyCss(classify(location.pathname).page);
      }
    }
    feed.edges = edges;
    isFirstPage = false;
    // The first page can be empty. After that, stop, or the page would keep asking for more.
    emptyPages = hasFollowed ? 0 : emptyPages + 1;
    if (settings.followingOnly && feed.page_info && emptyPages > 1) {
      feed.page_info.has_next_page = false;
      // More suggestions arrived without a request that requestFollowingPosts recognised.
      if (!switched) report('request-shape');
    }
  }

  // After its first few posts the homepage asks for suggestions. Instagram's Following page uses
  // the same request with a different label, so ask for that instead.
  function requestFollowingPosts<Body>(body: Body): Body | string {
    if (typeof body !== 'string' || !body.includes('pagination_source')) return body;
    const params = new URLSearchParams(body);
    const variables = JSON.parse(params.get('variables') || 'null');
    if (!variables || variables.variant !== 'home' || !variables.data) return body;
    if (!variables.after) {
      resetFeed();
      return body;
    }
    // The homepage's position means nothing in the Following posts, also when a failed request is
    // sent again. Later positions come from the Following posts.
    if (!switched) homePosition = variables.after;
    if (variables.after === homePosition) variables.after = null;
    switched = true;
    variables.variant = 'following';
    variables.data.pagination_source = 'following';
    params.set('variables', JSON.stringify(variables));
    return params.toString();
  }

  // Instagram puts a "Suggested posts" heading right after the "You're all caught up" message,
  // which is wrong once followed posts come next. Find it by position, as its text is translated.
  function hideSuggestedHeading() {
    if (!caughtUp?.title || !document.body) return;
    const squash = (text?: string | null) => (text || '').split(' ').join('');
    const message = squash(caughtUp.title) + squash(caughtUp.subtitle);
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      if (texts.currentNode.nodeValue !== caughtUp.title) continue;
      let block = texts.currentNode.parentElement!;
      while (block.parentElement && message.includes(squash(block.parentElement.textContent))) {
        block = block.parentElement;
      }
      const heading = block.nextElementSibling as HTMLElement | null;
      if (
        heading &&
        heading.textContent.length < 60 &&
        !heading.querySelector('article,img,a')
      ) {
        heading.style.display = 'none';
      }
    }
  }

  // Instagram only loads more after the first scroll, so a homepage with no new posts, or only
  // blocked ones, would show a spinner until touched. Nudge it by a pixel until it asks for more.
  if (anyFilter) {
    window.addEventListener('load', () => {
      let tries = 0;
      const nudge = setInterval(() => {
        const waiting = (settings.followingOnly && caughtUp && !switched) || (keptPost && !hasPosts);
        if (!waiting || location.pathname !== '/' || ++tries > 10) clearInterval(nudge);
        else window.scrollBy(0, 1);
      }, 1000);
    });
  }

  if (settings.followingOnly) {
    document.addEventListener('DOMContentLoaded', hideSuggestedHeading);
    new MutationObserver((changes) => {
      const title = caughtUp?.title;
      if (!title) return;
      const redrawn = changes.some((change) =>
        Array.from(change.addedNodes).some((node) => node.textContent?.includes(title)),
      );
      if (redrawn) setTimeout(hideSuggestedHeading, 0);
    }).observe(document, { childList: true, subtree: true });

    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        body = requestFollowingPosts(body);
      } catch {
        report('request-error');
      }
      return send.call(this, body);
    };
  }

  let feedSeen = false;
  function findFeeds(value: unknown) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key !== FEED_KEY || !child) {
        findFeeds(child);
        continue;
      }
      feedSeen = true;
      if (Array.isArray(child.edges)) filterFeed(child);
      else report('feed-shape');
    }
  }

  // Both the data inside the page and the data loaded while scrolling go through JSON.parse.
  if (anyFilter) {
    const parse = JSON.parse;
    JSON.parse = function (this: unknown, ...args: Parameters<typeof parse>) {
      const result = parse.apply(this as JSON, args);
      if (typeof args[0] === 'string' && args[0].includes(FEED_KEY)) {
        try {
          findFeeds(result);
        } catch {
          report('feed-error');
        }
      }
      return result;
    };

    // Posts on the homepage without any feed data mean that it no longer comes through here.
    // Wait for three checks in a row, as the last page's posts can stay while the homepage loads.
    let checks = 0;
    const watch = setInterval(() => {
      const posts =
        location.pathname === '/' &&
        document.querySelector('article a[href*="/p/"],article a[href*="/reel/"]');
      checks = posts ? checks + 1 : 0;
      if (!feedSeen && checks === 3) report('feed-missing');
      if (feedSeen || checks === 3) clearInterval(watch);
    }, 3000);
  }

  function onRoute() {
    reportLogin();
    const path = location.pathname;
    if (isBlocked(path)) {
      // The saved page may be blocked too, if it was saved before the filter was turned on.
      const safe = read('safe') || '/';
      location.replace(isBlocked(safe.split('?')[0]) ? '/' : safe);
      return;
    }
    const target = classify(path);
    write('reel', target.id ?? null);
    write('path', path);
    if (target.page !== 'reel') write('safe', path + location.search);
    applyCss(target.page);
    allowZoom();
  }

  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name];
    history[name] = function (...args) {
      const result = original.apply(this, args);
      onRoute();
      return result;
    };
  }
  window.addEventListener('popstate', onRoute);
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) onRoute();
  });

  document.addEventListener(
    'click',
    (event) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
      if (!link || link.hostname !== location.hostname) return;
      if (!isBlocked(link.pathname)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  window.__touchGrass = true;
  onRoute();
}
