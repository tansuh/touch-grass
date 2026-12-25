import type { FilterSettings } from '../filters/settings';
import { createFeedLoader, type PageInfo } from './feed-loader';
import { createMediaHold } from './media-hold';
import {
  LOGIN_ENDED,
  LOGIN_STARTED,
  PAGE_READY,
  PROBLEM_PREFIX,
  REELS_ENDED,
  REELS_STARTED,
} from './messages';

/*
 * This file runs inside instagram.com, before the page's own scripts, and not in React Native.
 * `scripts/build-page-script.js` turns it into a string, so restart Metro after changing it.
 *
 * Instagram changes its site often: the paths, selectors and data fields that this depends on are
 * all in `classify`, `cssFor`, `findReels`, `findViewer`, `checkShape`, `filterFeed`,
 * `requestFollowingPosts` and `allowZoom`.
 * `feed-loader.ts` loads the home feed ahead, so that the user does not wait for the next posts.
 *
 * For the screen time limits, this also tells the app when the user is watching reels, and lets the app
 * stop the page while it is covered. That works without any filter too. See `isInReels`,
 * `media-hold.ts` and `__touchGrassApp`.
 */

declare global {
  interface Window {
    __touchGrass?: boolean;
    /** What the app calls when a screen time limit runs out. */
    __touchGrassApp?: { hold(on: boolean): void; leaveReels(): void };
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
    friendship_status?: { following?: boolean } | null;
  } | null;
  coauthor_producers?: unknown[] | null;
};
type CaughtUp = { title?: string; subtitle?: string };
type FeedNode = {
  media?: Media | null;
  explore_story?: { media?: Media | null } | null;
  ad?: { items?: (Media | null)[] | null; media?: Media | null } | null;
  end_of_feed_demarcator?: CaughtUp | null;
};
type Edge = { node?: FeedNode | null } | null;
type Feed = { edges: Edge[]; page_info?: PageInfo | null };

type Page = 'reels' | 'reel' | 'post' | 'feed' | 'explore' | 'messages' | 'other';

/** A viewer that was stopped from scrolling on to other reels. */
type Lock = {
  box: HTMLElement;
  video: HTMLVideoElement;
  page: Page;
  /** The post or reel in the address. Missing for a viewer on top of a chat. */
  id?: string;
  /** The first video in the box, to notice when Instagram adds a reel above it. */
  first: Element | null;
  /** Whether `video` is surely the reel to stay on. Until then Instagram may still scroll to it. */
  settled: boolean;
  /** Where that reel starts in the box. */
  top: number;
  /** The viewer's own inline style. */
  overflow: [value: string, priority: string];
  listeners: AbortController;
};

const COMMENTS_OR_LIKES = /\/(comments|liked_by)\/?$/;
/** How many pages of only blocked posts in a row to load before the feed ends. */
const MOST_BLOCKED_PAGES = 10;
/** How often to try to make Instagram ask for more just to start loading ahead. */
const MOST_FIRST_NUDGES = 5;
/** How many screens before the end of the list to add the next posts, if they are ready. */
const SCREENS_AHEAD = 3;
/** How often to try that without the page asking for them. */
const MOST_PULLS = 5;
/** How many blocked pages in a minute to load quickly. After that, leave more time between them. */
const MOST_QUICK_PAGES = 20;
/** How often to try to make Instagram load more without getting anything. See `nudge`. */
const MOST_NUDGES = 20;
/** How often to do that in total until the user touches the page, whatever Instagram answers. */
const MOST_NUDGES_UNTOUCHED = 30;
const FEED_KEY = 'xdt_api__v1__feed__timeline__connection';

export function run(settings: FilterSettings) {
  if (window.__touchGrass || !/(^|\.)instagram\.com$/.test(location.hostname)) return;

  const anyFilter = settings.blockReels || settings.followingOnly;
  const hold = createMediaHold({ isInReels, isOnScreen, isLeaving: () => leaving });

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
    const item = path.match(
      /^(?:\/[^/]+)?\/(p|reels?)\/([^/]+)(?:\/(?:comments|liked_by))?\/?$/,
    );
    if (/^\/reels\/?$/.test(path) || /^\/[^/]+\/reels\/?$/.test(path)) return { page: 'reels' };
    if (item) return { page: item[1] === 'p' ? 'post' : 'reel', id: item[2] };
    if (path === '/') return { page: 'feed' };
    if (/^\/explore(\/|$)/.test(path)) return { page: 'explore' };
    if (/^\/direct(\/|$)/.test(path)) return { page: 'messages' };
    return { page: 'other' };
  }

  // Reels can also open at the address of a post. These are the codes of the reels seen in the data.
  const reelCodes = new Set<string>();

  // A single reel is allowed only when opened from messages. Moving on to another reel is not.
  function isBlocked(path: string) {
    if (!settings.blockReels) return false;
    const target = classify(path);
    if (target.page === 'reels') return true;
    const isReel = target.page === 'reel' || (target.page === 'post' && reelCodes.has(target.id!));
    if (!isReel) return false;
    if (!settings.allowReelsFromFriends) return true;
    return target.id !== read('reel') && !cameFromMessages();
  }
  function cameFromMessages() {
    return classify(read('path') || '/').page === 'messages';
  }

  // True while this page is still there because the one to go to instead is loading.
  let leaving = false;

  function cssFor(page: Page) {
    if (leaving) return 'html,html *{visibility:hidden !important}';
    const hidden: string[] = [];
    const hiddenPosts: string[] = [];
    let message = '';
    if (settings.blockReels) {
      hidden.push('a[href="/reels/"]', 'a[href^="/reels/?"]', 'a[href$="/reels/"]');
      if (page === 'feed') hiddenPosts.push('article:has(a[href*="/reel/"])');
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
    if (page === 'feed') {
      const kept = `article:has(${Array.from(keptPosts, (code) => `a[href*="/${code}/"]`).join()})`;
      if (keptPosts.size) hiddenPosts.push(kept);
      // With nothing else to see, the kept post says so, or pushes the spinner away. See `nudge`.
      // Style all of them, as the page may not use the reply with the last one.
      if (keptPosts.size && !hasPosts && (ended || nudging)) {
        message =
          `${kept}{height:${ended ? 'auto' : '500vh'} !important;visibility:visible !important}`;
        if (ended) {
          message +=
            `${kept}::before{content:"No posts to show. Your filters hide the latest ones.";` +
            'display:block;padding:48px 24px;text-align:center;opacity:.6}';
        }
      }
      if (!keptPosts.size && !hasPosts && ended && blockedPages > 0 && hidesNext) {
        message =
          'main::after{content:"No posts to show. Your filters hide the latest ones.";' +
          'display:block;padding:48px 24px;text-align:center;color:#767676}';
      }
      message += belowLastPost();
      if (nudging) {
        // A page that fits on the screen cannot scroll.
        message += 'html{min-height:200vh !important}';
        // With posts to see, push the spinner away below the last one, so that no post moves.
        // Otherwise move the spinner itself, also with a kept post, as an ad's link may lack its code.
        const post = hasPosts && lastPost && `a[href*="/${lastPost}/"]`;
        if (post) {
          message += `article:has(${post}){margin-bottom:500vh !important}`;
          // The text of `belowLastPost` stays where it is, or it would blink.
          message += `main:has(article ${post})::after{top:calc(-500vh - 54px) !important}`;
        }
        const page = post ? `main:not(:has(article ${post}))` : 'main';
        message += `${page} [role="progressbar"]{position:relative !important;top:500vh !important}`;
      }
    }
    // Safari zooms in on a text box with smaller text when it is tapped, now that zooming is allowed.
    const inputs = 'input,textarea,[contenteditable="true"]{font-size:16px !important}';
    // Instagram draws only the posts near the screen, and finds those by where the drawn ones are. With
    // `display: none` a post is at the top of the screen wherever the user is, and after a few posts
    // there would be only empty space. So hidden posts keep their place, almost without a height.
    const collapsed = hiddenPosts.length
      ? `${hiddenPosts.join()}{height:1px !important;min-height:0 !important;margin:0 !important;` +
        'padding:0 !important;border:0 !important;overflow:hidden !important;' +
        'visibility:hidden !important;pointer-events:none !important}' +
        `${hiddenPosts.map((post) => `${post}>*`).join()}{display:none !important}`
      : '';
    const removed = hidden.length ? hidden.join(',') + '{display:none !important}' : '';
    return removed + collapsed + message + inputs;
  }

  // Says below the last post to see that the next ones are blocked, instead of nothing or a spinner.
  function belowLastPost() {
    const isStopped = !arriving && ended;
    if (!hasPosts || !(arriving || (blockedPages > 0 && hidesNext)) || (!isStopped && isOver())) return '';
    // This grey is readable on both white and black.
    const style = 'display:block;text-align:center;font-size:14px;color:#767676';
    if (isStopped) {
      const post = lastPost && `article a[href*="/${lastPost}/"]`;
      // The page can remove posts that are far away, and an ad's link may lack its code.
      const places = post
        ? `main article:has(a[href*="/${lastPost}/"])::after,main:not(:has(${post}))::after`
        : 'main::after';
      const text = 'No more posts to show. Your filters hide the next ones.';
      return `${places}{content:"${text}";${style};padding:32px 24px}`;
    }
    // Keep the text until the new post is drawn, or the spinner would show for a moment.
    const main = arriving ? `main:not(:has(${arriving}))` : 'main';
    // This replaces the spinner, which would blink at each nudge. The spinner must stay where it is, as
    // Instagram loads more when it comes into view, so the text takes no space and goes on top of it.
    return (
      `${main}::after{content:"Looking for posts your filters allow…";${style};height:0;` +
      'line-height:48px;position:relative;top:-54px}' +
      `${main} [role="progressbar"]{opacity:0 !important}`
    );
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
  // The app then uncovers the page, so wait until it is drawn, or the last page would still show. A
  // hidden page is never drawn, so do not wait forever.
  document.addEventListener('DOMContentLoaded', () => {
    let isSent = false;
    const send = () => {
      if (!isSent) window.ReactNativeWebView?.postMessage(PAGE_READY);
      isSent = true;
    };
    requestAnimationFrame(() => requestAnimationFrame(send));
    setTimeout(send, 1000);
  });

  const sheet = new CSSStyleSheet();
  let applied = '';
  function applyCss(page: Page) {
    // Replacing the styles makes the browser style the whole page again, also if they are the same.
    const css = cssFor(page);
    if (css !== applied) sheet.replaceSync(css);
    applied = css;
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
  let hasPosts = false;
  // The code of the post or ad to see at the end of the list, if it has one.
  let lastPost: string | undefined;
  // The links of the first posts to see after blocked ones, until the page has had time to draw them.
  let arriving = '';
  // Whether a blocked post was kept because there was nothing else.
  let hasKept = false;
  // Whether the list has the "You're all caught up" message.
  let hasEnd = false;
  // Pages in a row that added nothing to see.
  let blockedPages = 0;
  // Whether the filters hid anything after the last post to see. A page can also just be empty.
  let hidesNext = false;
  // When the pages of the last minute came that added nothing.
  let blockedTimes: number[] = [];
  let ended = false;
  // Whether to make Instagram load more without waiting for the user. See `nudge`.
  let waiting: 'no' | 'if-short' | 'first' | 'yes' = 'no';
  // Whether the next feed data starts the feed from the top. What is on the page stays until then.
  let restarted = true;
  // Requests for the feed from the top whose replies the page has not read yet.
  let topRequests: XMLHttpRequest[] = [];
  // The codes of blocked posts that are in the page but hidden. See `filterFeed`. Loading the feed
  // again does not clear them, as the old posts stay on the page until the new ones arrive.
  const keptPosts = new Set<string>();

  // Nudges and feed requests since the last feed data arrived.
  let nudges = 0;
  // Nudges because the posts did not fill the screen. New posts do not start this count again.
  let shortNudges = 0;
  // Nudges since the user last touched the page. Only a touch, wheel or key starts this again.
  let untouchedNudges = 0;
  let nextNudge = 0;
  // Until when Instagram may start the feed again by itself after a reply.
  let settlesAt = 0;
  let nudging = false;
  let nudgeTimer = 0;
  let lastMoved = 0;
  let isTouched = false;

  function resetFeed() {
    homePosts = {};
    homePosition = null;
    emptyPages = 0;
    switched = false;
    hasPosts = false;
    hidesNext = false;
    hasKept = false;
    hasEnd = false;
  }

  const isLoading = ({ readyState }: XMLHttpRequest) => readyState > 0 && readyState < 4;

  // The page can ask for more posts while the feed is loading from the top, and either reply can be
  // first, so look for the data in the reply. If that cannot be read, go by the order.
  function hasText(request: XMLHttpRequest, text: string) {
    try {
      return request.responseText?.includes(text) ?? true;
    } catch {
      return true;
    }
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
    if (
      (nodes.length && !known) ||
      (posts.length &&
        ((settings.followingOnly && noFollowing) || (settings.blockReels && noType)))
    ) {
      report('feed-shape');
    }
  }

  const adPostOf = (edge: Edge) => edge?.node?.ad?.items?.[0] || edge?.node?.ad?.media;

  /**
   * What the filters do with an item of the feed. A `hidden` one stays in the data, but the page hides
   * it. A `repeated` one was on the homepage already.
   */
  function judge(edge: Edge): 'end' | 'unfollowed' | 'repeated' | 'blocked' | 'hidden' | 'shown' {
    const node = edge?.node || {};
    if (node.end_of_feed_demarcator) return 'end';
    const media = node.media || node.explore_story?.media;
    if (settings.followingOnly) {
      // Ads and suggestions are not in node.media.
      if (!node.media) return 'unfollowed';
      const user = node.media.user || {};
      const followed = !user.friendship_status || user.friendship_status.following !== false;
      const shared = node.media.coauthor_producers && node.media.coauthor_producers.length > 0;
      if (!followed && !shared && String(user.pk || user.id) !== viewer) return 'unfollowed';
      // The Following posts start from the top, so skip those the homepage already had.
      if (switched && homePosts[idOf(node.media)]) return 'repeated';
    }
    const post = media || adPostOf(edge);
    if (!settings.blockReels || post?.product_type !== 'clips') return 'shown';
    return media ? 'blocked' : 'hidden';
  }
  // The account that is logged in. Reading cookies is slow, so do that once for a whole list.
  let viewer: string | undefined;
  function readViewer() {
    viewer = (document.cookie.match(/(?:^|; )ds_user_id=([0-9]+)/) || [])[1];
  }
  const idOf = (media: Media) => String(media.pk || media.id);

  const loader = anyFilter
    ? createFeedLoader<Feed>({
        mostBlocked: MOST_BLOCKED_PAGES,
        findFeed,
        judge({ edges }) {
          readViewer();
          const verdicts = edges.map(judge);
          return {
            shown: verdicts.filter((verdict) => verdict === 'shown').length,
            isEmpty:
              settings.followingOnly &&
              verdicts.every((verdict) => verdict === 'end' || verdict === 'unfollowed'),
          };
        },
        countBefore: () => ({ blocked: blockedPages, empty: emptyPages }),
        isActive: () => location.pathname === '/' && !document.hidden,
        onChange: startPulling,
      })
    : null;
  function findFeed(value: unknown): Feed | null {
    if (!value || typeof value !== 'object') return null;
    for (const [key, child] of Object.entries(value)) {
      const feed = key === FEED_KEY ? (child as Feed | null) : findFeed(child);
      if (feed) return feed;
    }
    return null;
  }

  // Removes posts from the home feed's data, so the page never draws or downloads them. `count` is how
  // many pages the loader put together, or 0 if this did not come from the loader.
  function filterFeed(feed: Feed, text: string, count = 0) {
    checkShape(feed.edges);
    // What the loader has never starts the feed from the top.
    const answered = count ? undefined : topRequests.find((request) => hasText(request, text));
    if (answered) {
      topRequests = topRequests.filter((request) => request !== answered);
      restarted = true;
    }
    const isTop = restarted && !count;
    if (isTop) {
      resetFeed();
      loader?.stop();
    }
    readViewer();
    let hasFollowed = false;
    // Posts of ads that stay in the data, but that the page hides because they are Reels.
    const hiddenAds: Media[] = [];
    const repeated: Edge[] = [];
    const edges = feed.edges.filter((edge) => {
      const verdict = judge(edge);
      // If a new feed has no posts and not even the "You're all caught up" message, Instagram
      // replaces the whole homepage, stories included, with accounts to follow.
      if (verdict === 'end') {
        caughtUp = edge!.node!.end_of_feed_demarcator!;
        return !switched;
      }
      if (settings.followingOnly && verdict !== 'unfollowed') {
        hasFollowed = true;
        if (!switched) homePosts[idOf(edge!.node!.media!)] = true;
      }
      if (verdict === 'repeated') repeated.push(edge);
      if (verdict === 'hidden') hiddenAds.push(adPostOf(edge)!);
      // The loader gives the page only what there is to see.
      return verdict === 'shown' || (verdict === 'hidden' && !count);
    });
    const isItem = (edge: Edge) => !!edge?.node && !edge.node.end_of_feed_demarcator;
    const shown = edges.filter((edge) => isItem(edge) && !hiddenAds.includes(adPostOf(edge)!));
    const added = shown.length > 0;
    const wasSearching = hasPosts && hidesNext && blockedPages > 0 && !ended && !restarted;
    hasPosts ||= added;
    // Whatever comes after the last one to see was hidden, except for posts seen before.
    const next = feed.edges.slice(added ? feed.edges.lastIndexOf(shown[shown.length - 1]) + 1 : 0);
    const hides = next.some((edge) => isItem(edge) && !repeated.includes(edge));
    hidesNext = hides || (!added && hidesNext);
    blockedPages = added ? 0 : blockedPages + (count || 1);
    const codeOf = (edge: Edge) => (edge?.node?.media || edge?.node?.explore_story?.media)?.code;
    // A post that was hidden may be allowed by now, such as after following its account.
    for (const edge of edges) keptPosts.delete(codeOf(edge)!);
    const seen = edges.filter((edge) => !hiddenAds.includes(adPostOf(edge)!));
    // These go into the page's styles.
    const linkCode = (edge: Edge) => {
      const code = codeOf(edge) || adPostOf(edge)?.code;
      return code && /^[\w-]+$/.test(code) ? code : undefined;
    };
    const links = seen.flatMap((edge) => linkCode(edge) || []);
    const drawn = links.map((code) => `article a[href*="/${code}/"]`).join();
    arriving = added && wasSearching ? drawn : '';
    if (arriving) {
      const current = arriving;
      setTimeout(() => {
        if (arriving !== current) return;
        arriving = '';
        applyCss(classify(location.pathname).page);
      }, 2000);
    }
    if (seen.length) lastPost = linkCode(seen[seen.length - 1]);
    // Instagram also replaces the homepage if the filters leave nothing of its first posts. Until
    // there is something to see, keep one blocked post in the data and hide it on the page. A hidden
    // ad is already there, and will do if there is no such post. The "You're all caught up" message
    // is enough as well, and better, as it leaves no hidden post for the page to draw.
    hasEnd ||= edges.some((edge) => !!edge?.node?.end_of_feed_demarcator);
    if (!hasPosts && !hasKept && !hasEnd) {
      const kept = feed.edges.find(codeOf);
      if (kept) edges.push(kept);
      const code = kept ? codeOf(kept) : hiddenAds.find((post) => post.code)?.code;
      if (code) keptPosts.add(code);
      hasKept = !!code;
    }
    feed.edges = edges;
    // The first page can be empty. After that, stop, or the page would keep asking for more.
    emptyPages = hasFollowed ? 0 : emptyPages + (count || 1);
    if (settings.followingOnly && feed.page_info && emptyPages > 1) {
      feed.page_info.has_next_page = false;
      // More suggestions arrived without a request that requestFollowingPosts recognised.
      if (!switched) report('request-shape');
    }
    if (feed.page_info && blockedPages >= MOST_BLOCKED_PAGES) feed.page_info.has_next_page = false;
    ended = blockedPages >= MOST_BLOCKED_PAGES || feed.page_info?.has_next_page === false;
    // Ask for the Following posts by itself only once, in case that request is not recognised.
    const isNeeded = !added || (settings.followingOnly && caughtUp && !switched && restarted);
    // The loader copies the page's own request, so until there was one, make the page ask. After that,
    // it can start by itself.
    const isLoadingAhead = isTop && !ended && startLoading(feed.page_info?.end_cursor);
    const isFirstTime = isTop && !!feed.page_info?.end_cursor && !isLoadingAhead;
    waiting = ended ? 'no' : isNeeded ? 'yes' : isFirstTime ? 'first' : 'if-short';
    // Be quick while there is nothing new to see, and most of all the first time, also after a
    // refresh. After many blocked pages, leave more time between requests.
    const now = Date.now();
    blockedTimes = blockedTimes.filter((time) => now - time < 60_000);
    if (!added) blockedTimes.push(now);
    const isFirst = nudges <= (restarted ? 1 : 0);
    let wait = 1900;
    if (blockedTimes.length < MOST_QUICK_PAGES) {
      if ((isNeeded || isFirstTime) && isFirst) wait = 250;
      else if (!added) wait = 500;
    }
    nextNudge = now + wait;
    nextPull = now + 400;
    pulls = 0;
    settlesAt = now + 1900;
    nudges = 0;
    restarted = false;
    applyCss(classify(location.pathname).page);
    startNudging();
  }

  // For posts that arrive after the feed started over.
  function filterOldFeed(feed: Feed) {
    readViewer();
    feedSeen = true;
    feed.edges = feed.edges.filter((edge) => ['shown', 'hidden'].includes(judge(edge)));
    hasPosts ||= feed.edges.some((edge) => judge(edge) === 'shown');
  }

  // Loads what comes after the first posts of the homepage. See `nextPosition`.
  function startLoading(position?: string | null) {
    return !!position && !!loader?.canStart() && loader.start(position, nextPosition(position));
  }

  // The homepage's position means nothing in the Following posts, also when a failed request is sent
  // again. Later positions come from the Following posts.
  function nextPosition(after: string) {
    if (!settings.followingOnly) return after;
    if (!switched) homePosition = after;
    switched = true;
    return after === homePosition ? null : after;
  }

  // After its first few posts the homepage asks for suggestions. Instagram's Following page uses
  // the same request with a different label, so ask for that instead. Returns null if the loader answers.
  function requestFollowingPosts<Body>(request: XMLHttpRequest, body: Body): Body | string | null {
    if (typeof body !== 'string' || !body.includes('pagination_source')) return body;
    const params = new URLSearchParams(body);
    const variables = JSON.parse(params.get('variables') || 'null');
    if (!variables || variables.variant !== 'home' || !variables.data) return body;
    if (!variables.after) {
      // Forget the ones that failed.
      topRequests = topRequests.filter((old) => isLoading(old) || hasText(old, FEED_KEY));
      topRequests.push(request);
      // Instagram may also start again by itself, right after a reply or because of a nudge. Keep
      // counting then, or that could go on forever.
      if (!nudges && Date.now() > settlesAt) blockedPages = shortNudges = 0;
    }
    // Leave time for the reply. If there is none, the next nudge makes Instagram ask again. Count
    // the request as well, so that at most half as many of them go unanswered.
    nudges++;
    nextNudge = Date.now() + 10_000;
    const { after } = variables;
    if (!after) return body;
    variables.after = nextPosition(after);
    if (settings.followingOnly) {
      variables.variant = 'following';
      variables.data.pagination_source = 'following';
      params.set('variables', JSON.stringify(variables));
    }
    if (loader?.take(request, params.toString(), variables, after)) return null;
    return settings.followingOnly ? params.toString() : body;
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
        !heading.matches('[role="progressbar"]') &&
        !heading.querySelector('article,img,a,[role="progressbar"]')
      ) {
        heading.style.display = 'none';
      }
    }
  }

  // Instagram only loads more after the first scroll, and maybe only when the end of the list comes
  // into view, so a homepage with no new posts, or only blocked ones, would show a spinner until
  // touched. For a moment, move the end of the list away and scroll by a pixel.
  function nudge() {
    if (waiting === 'no' || isOver() || location.pathname !== '/') {
      stopNudging();
      // It may have given up, and then no longer says that it is looking.
      applyCss(classify(location.pathname).page);
      return;
    }
    // The loader answers when there is something to see.
    if (loader?.isHolding()) return;
    if (waiting === 'first' && nudges >= MOST_FIRST_NUDGES) waiting = 'if-short';
    // Give loading from the top more time, but not forever.
    const extra = topRequests.some(isLoading) ? 20_000 : 0;
    // Not while the user is scrolling either.
    if (isTouched || Date.now() < Math.max(nextNudge + extra, lastMoved + 250)) return;
    // With posts to see, the user can scroll, unless they all fit on the screen.
    if (waiting === 'if-short') {
      const canScroll = document.documentElement.scrollHeight > window.innerHeight;
      if (canScroll || shortNudges >= MOST_BLOCKED_PAGES) {
        stopNudging();
        return;
      }
      shortNudges++;
    }
    nudges++;
    untouchedNudges++;
    nextNudge = Date.now() + 1000;
    nudging = true;
    // With posts to see, the end can be too far away to notice that it moved.
    if (waiting !== 'first' || !moveEnd()) applyCss('feed');
    window.scrollBy(0, 1);
    setTimeout(() => {
      nudging = false;
      applyCss(classify(location.pathname).page);
      window.scrollBy(0, -1);
    }, 100);
  }
  const isOver = () => nudges >= MOST_NUDGES || untouchedNudges >= MOST_NUDGES_UNTOUCHED;

  // Instagram asks for more only when the end of the list comes into view. Once the next posts are
  // here, let it ask before the user gets there: for a moment, move the end of the list into view
  // without showing it. If it is in view already, move it away, as only a change is noticed. This takes
  // no space, so no post moves.
  function moveEnd() {
    const spinners = Array.from(document.querySelectorAll<HTMLElement>('main [role="progressbar"]'));
    let end = spinners.filter((spinner) => !spinner.closest('article') && spinner.offsetHeight).pop();
    if (!end) return false;
    // Instagram may look at a box around the spinner.
    for (let box = end.parentElement; box && !box.matches('main,body'); box = box.parentElement) {
      if (box.querySelector('article')) break;
      if (box.offsetHeight < window.innerHeight / 2) end = box;
    }
    const { top, bottom } = end.getBoundingClientRect();
    const height = window.innerHeight;
    if (top > height * (1 + SCREENS_AHEAD) || bottom < 0) return false;
    const { style } = end;
    const by = top < height ? height * 5 : height / 2 - top;
    const changes = { position: 'relative', top: `${by}px`, opacity: '0', 'pointer-events': 'none' };
    const before = Object.keys(changes).map(
      (name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)] as const,
    );
    for (const [name, value] of Object.entries(changes)) style.setProperty(name, value, 'important');
    setTimeout(() => {
      for (const [name, value, priority] of before) style.setProperty(name, value, priority);
    }, 100);
    return true;
  }
  let pullTimer = 0;
  let pulls = 0;
  let nextPull = 0;
  function startPulling() {
    if (!pullTimer && loader?.isReady()) pullTimer = window.setInterval(pull, 250);
  }
  function pull() {
    if (!loader?.isReady() || location.pathname !== '/') {
      clearInterval(pullTimer);
      pullTimer = 0;
      return;
    }
    // Give the page time to draw the last posts, and to react to the last time.
    if (nudging || loader.isHolding() || pulls >= MOST_PULLS || Date.now() < nextPull) return;
    if (!moveEnd()) return;
    pulls++;
    nextPull = Date.now() + 500;
  }

  // The timer stops by itself, so call this when there may be something to wait for again.
  function startNudging() {
    if (waiting !== 'no' && !nudgeTimer) nudgeTimer = window.setInterval(nudge, 250);
  }
  function stopNudging() {
    clearInterval(nudgeTimer);
    nudgeTimer = 0;
  }
  if (anyFilter) {
    const moved = (event: Event) => {
      lastMoved = Date.now();
      if (event.type.startsWith('touch')) {
        // The fingers that are still down.
        isTouched = !!(event as TouchEvent).touches?.length;
        // If the page removes what was touched, the end of the touch only gets there.
        if (event.type === 'touchstart') {
          for (const name of ['touchend', 'touchcancel']) {
            event.target?.addEventListener(name, moved, { passive: true });
          }
        }
      }
      // The page can scroll by itself, also because of a nudge.
      if (!event.isTrusted || event.type === 'scroll') return;
      const wasOver = isOver();
      untouchedNudges = 0;
      if (!wasOver) return;
      nudges = 0;
      startNudging();
      applyCss(classify(location.pathname).page);
    };
    const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'];
    for (const name of [...touches, 'wheel', 'keydown', 'scroll']) {
      window.addEventListener(name, moved, { capture: true, passive: true });
    }
  }

  document.addEventListener('visibilitychange', () => loader?.resume());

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
  }

  // Only people I follow changes requests. The other filters only need to know when the homepage
  // loads again from the top.
  if (anyFilter) {
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try {
        const changed = requestFollowingPosts(this, body);
        if (changed === null && body) return;
        body = changed;
      } catch {
        if (settings.followingOnly) report('request-error');
      }
      return send.call(this, body);
    };
  }

  let feedSeen = false;
  function findFeeds(value: unknown, text: string) {
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key !== FEED_KEY || !child) {
        findFeeds(child, text);
        continue;
      }
      feedSeen = true;
      if (Array.isArray(child.edges)) filterFeed(child, text);
      else report('feed-shape');
    }
  }

  function findReels(value: unknown) {
    if (!value || typeof value !== 'object') return;
    const { product_type, code } = value as Media;
    if (product_type === 'clips' && typeof code === 'string') reelCodes.add(code);
    for (const child of Object.values(value)) findReels(child);
  }

  function noticeReels(value: unknown) {
    try {
      findReels(value);
      // The post that is already open may turn out to be a reel.
      if (!leaving && isBlocked(location.pathname)) onRoute();
      reportReels();
    } catch {
      report('reel-error');
    }
  }

  // Both the data inside the page and the data loaded while scrolling go through JSON.parse. Without
  // filters, this only looks for reels and changes nothing.
  const parse = JSON.parse;
  JSON.parse = function (this: unknown, ...args: Parameters<typeof parse>) {
    const loaded = loader?.open(args[0]);
    if (loaded) {
      try {
        if (!loaded.isRead) {
          noticeReels(loaded.root);
          // The state is that of the new feed by now.
          if (loaded.isOld) filterOldFeed(loaded.feed);
          else filterFeed(loaded.feed, '', loaded.count);
        }
      } catch {
        report('feed-error');
      }
      loaded.isRead = true;
      return loaded.root;
    }
    const result = parse.apply(this as JSON, args);
    if (anyFilter && typeof args[0] === 'string' && args[0].includes(FEED_KEY)) {
      try {
        findFeeds(result, args[0]);
      } catch {
        report('feed-error');
      }
    }
    if (typeof args[0] === 'string' && args[0].includes('"clips"')) {
      noticeReels(result);
    }
    return result;
  };

  if (anyFilter) {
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

  // Loading another page takes a moment, so hide and silence this one until then.
  function goTo(address: string) {
    leaving = true;
    applyCss('other');
    for (const video of document.querySelectorAll('video')) video.pause();
    // An address such as //example.com/ is otherwise read as another website.
    location.replace(location.origin + address);
  }

  // Goes back to the last page that was not a post or reel.
  function leave() {
    // The saved page may be blocked too, if it was saved before the filter was turned on.
    const safe = read('safe') || '/';
    // It may also lead straight back here, so stop returning to it if nothing is tapped in between.
    // Instagram can change the address while this page is being left, which is not another return.
    const returns = Number(read('returns')) + (leaving ? 0 : 1);
    write('returns', String(returns));
    goTo(returns > 3 || isBlocked(safe.split('?')[0]) ? '/' : safe);
  }

  // Instagram shows a reel without any others only when /reel/ID/ is loaded as a new page. Anywhere
  // else the reel can be the first of an endless list, and scrolling that does not always change the
  // address. This is the reel that the current page was loaded for.
  let ownReel: string | null = null;
  if (settings.blockReels) {
    // Instagram may send the reel's page on to another address. Count that as its own page too, until
    // the user is back in a chat, or this would go on forever.
    const own = location.pathname.match(/^(?:\/[^/]+)?\/reel\/([^/]+)\/?$/);
    ownReel = own ? own[1] : read('sent-to');
  }
  function needsOwnPage(path: string) {
    const { page, id } = classify(path);
    return settings.blockReels && page === 'reel' && id !== ownReel && !COMMENTS_OR_LIKES.test(path);
  }

  // Keeps the page on one reel, in case Instagram draws a list of them after all.
  let lock: Lock | null = null;

  function isOnScreen(element: Element) {
    const { top, bottom, left, right } = element.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    return bottom > 0 && top < clientHeight && right > 0 && left < clientWidth;
  }

  // Whether two videos are next to or on top of each other, and not one below the other.
  function isLevel(a: Element, b: Element) {
    const [first, second] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
    const shared = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
    return shared > Math.min(first.height, second.height) / 2;
  }

  const scrolls = (element: Element) =>
    element === lock?.box || /auto|scroll/.test(getComputedStyle(element).overflowY);
  const snaps = (element: Element) =>
    /^(y|block|both)/.test(getComputedStyle(element).scrollSnapType);

  // Where the visible part of a box starts in the window.
  const topOf = (box: Element) =>
    box === document.documentElement ? 0 : box.getBoundingClientRect().top + box.clientTop;

  // Instagram shows reels as a list of screen-sized slides with a video each, at their own address, at
  // that of a post or on top of a chat. Find it by its shape, as its class names change.
  function findViewer() {
    const root = document.documentElement;
    const videos = Array.from(document.querySelectorAll('video'));
    const large = videos.filter((video) => {
      const { width, height } = video.getBoundingClientRect();
      return width >= root.clientWidth * 0.9 && height >= root.clientHeight * 0.5;
    });
    const shownIn = (box: Element, video: Element) => {
      const { top, bottom } = video.getBoundingClientRect();
      return Math.min(bottom, topOf(box) + box.clientHeight) - Math.max(top, topOf(box));
    };
    const boxOf = (video: HTMLVideoElement) => {
      for (let box = video.parentElement; box; box = box.parentElement) {
        if (box === root) return snaps(root) || snaps(document.body) ? box : null;
        // Without a style on the root, the body's scrolling is that of the whole page.
        if (box === document.body && getComputedStyle(root).overflowY === 'visible') continue;
        if (!scrolls(box) || box.clientHeight < root.clientHeight * 0.6) continue;
        // The video can be low, as some reels are wide, or in a slide further down, as the first one
        // can still be only a picture. A list of messages or stickers has smaller ones.
        const { width, height } = video.getBoundingClientRect();
        const isFilled = width >= box.clientWidth * 0.9 || height >= box.clientHeight * 0.75;
        if (snaps(box) && isFilled && isOnScreen(box)) return box;
        // Other lists can be a chat or posts, so be stricter.
        if (!large.includes(video) || !isOnScreen(video) || shownIn(box, video) <= 0) continue;
        const list = box;
        const hasMore = box.scrollHeight > box.clientHeight;
        if (hasMore && large.some((other) => list.contains(other) && !isLevel(video, other))) {
          return box;
        }
      }
      return null;
    };
    const viewers = videos.flatMap((video) => {
      const box = boxOf(video);
      return box ? { box, video, shown: shownIn(box, video) } : [];
    });
    return viewers.sort((a, b) => b.shown - a.shown)[0];
  }

  // The slide that a video is in. It can be shorter than the box or the video.
  function findReel(box: Element, video: HTMLElement) {
    let reel = video;
    for (
      let parent = video.parentElement;
      parent && parent !== box && parent.offsetHeight <= box.clientHeight;
      parent = parent.parentElement
    ) {
      reel = parent;
    }
    return reel;
  }

  // Instagram can leave an old video hidden in the slide when it replaces it, so compare the slides too.
  const isOtherReel = (box: Element, a: HTMLElement, b: HTMLElement) =>
    !isLevel(a, b) && findReel(box, a) !== findReel(box, b);

  const reelTop = (box: Element, video: HTMLElement) =>
    box.scrollTop + findReel(box, video).getBoundingClientRect().top - topOf(box);

  // Decides which reel to stay on: the one in the middle of the box. If that one has no video yet,
  // wait, rather than take the next one.
  function settle() {
    if (!lock || (lock.settled && lock.box.contains(lock.video))) return;
    const { box } = lock;
    const middle = topOf(box) + box.clientHeight / 2;
    const video = Array.from(box.querySelectorAll('video')).find((candidate) => {
      const { top, bottom } = findReel(box, candidate).getBoundingClientRect();
      return top <= middle && bottom > middle;
    });
    if (!video) return;
    lock.video = video;
    lock.settled = true;
    // Another reel may have started before this one was found.
    for (const other of box.querySelectorAll('video')) {
      if (isOtherReel(box, video, other)) other.pause();
    }
    holdPosition();
  }

  // Whether the user tapped anything since the page loaded.
  let tapped = false;
  let touch = { x: 0, y: 0 };

  function lockViewer(box: HTMLElement, video: HTMLVideoElement, page: Page, id?: string) {
    const { style } = box;
    const listeners = new AbortController();
    lock = {
      box,
      video,
      page,
      id,
      first: box.querySelector('video'),
      settled: false,
      top: box.scrollTop,
      overflow: [style.getPropertyValue('overflow-y'), style.getPropertyPriority('overflow-y')],
      listeners,
    };
    style.setProperty('overflow-y', 'hidden', 'important');

    // Hiding the overflow does not stop everything: a swipe may have started already, and
    // Instagram can scroll by itself. Listen only while locked, as this slows scrolling down.
    const options = { capture: true, passive: false, signal: listeners.signal };
    document.addEventListener('touchmove', holdTouch, options);
    document.addEventListener('wheel', holdWheel, options);
    document.addEventListener('keydown', holdKey, options);
    document.addEventListener('scroll', holdPosition, options);
    window.addEventListener('resize', holdPosition, options);
    // Adding reels or their videos does not always scroll the box or start a video.
    const changes = new MutationObserver(() => holdPosition());
    changes.observe(box, { childList: true, subtree: true });
    listeners.signal.addEventListener('abort', () => changes.disconnect());

    // The reel that was opened comes first and alone. If there are more, Instagram may not have
    // scrolled to the right one yet, so wait until the user or the end of the video would move on.
    const others = Array.from(box.querySelectorAll('video'));
    if (!others.some((other) => isOtherReel(box, video, other))) settle();
  }

  function unlockViewer() {
    if (!lock) return;
    lock.listeners.abort();
    lock.box.style.setProperty('overflow-y', ...lock.overflow);
    lock = null;
  }

  // Comments and long captions scroll inside the viewer.
  function isInScroller(target: Element) {
    for (
      let element: Element | null = target;
      element && element !== lock?.box && element !== document.body;
      element = element.parentElement
    ) {
      if (element.scrollHeight > element.clientHeight && scrolls(element)) return true;
    }
    return false;
  }

  function holdTouch(event: TouchEvent) {
    const target = event.target as Element;
    // Leave pinching alone, and moving around while zoomed in.
    if (event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) > 1) return;
    const x = Math.abs(event.touches[0].clientX - touch.x);
    const y = Math.abs(event.touches[0].clientY - touch.y);
    // A finger also moves a little during a tap.
    if (y <= Math.max(x, 3)) return;
    if (lock?.box.contains(target) && !isInScroller(target)) event.preventDefault();
  }

  function holdWheel(event: WheelEvent) {
    const target = event.target as Element;
    // Pinching on a trackpad arrives as a wheel with the control key.
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (lock?.box.contains(target) && !isInScroller(target)) event.preventDefault();
  }

  function holdKey(event: KeyboardEvent) {
    if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) {
      return;
    }
    const target = event.target as HTMLElement;
    if (target.isContentEditable || target.closest?.('input,textarea,select')) return;
    // The space bar also presses buttons.
    if (event.key === ' ' && target.closest?.('button,[role="button"]')) return;
    if (!isInScroller(target)) event.preventDefault();
  }

  function holdPosition(event?: Event) {
    if (!lock) return;
    // On top of a chat, the reel that was tapped comes first. If Instagram adds it after the suggested
    // ones, the list stays on those. The old first video is gone if reels were only removed.
    const first = lock.box.querySelector('video');
    if (!lock.settled && !lock.id && first && first !== lock.first) {
      const isAdded = lock.box.contains(lock.first);
      lock.first = first;
      if (isAdded) {
        lock.box.scrollTo({ top: 0, behavior: 'instant' });
        settle();
      }
    }
    if (!lock.settled) return;
    const { box, video } = lock;
    const scroller = event?.target === document ? document.documentElement : event?.target;
    if (event?.type === 'scroll' && scroller !== box) return;
    // Instagram can add reels above this one.
    if (box.contains(video) && findReel(box, video).offsetHeight) lock.top = reelTop(box, video);
    const { top } = lock;
    if (Math.abs(box.scrollTop - top) > 1) box.scrollTo({ top, behavior: 'instant' });
  }

  // Keeps a reel from a friend from moving on to the next one, and closes a reel that is not allowed
  // but that the address did not give away. Right after a move to another page, the previous page can
  // still be on the screen, so only keep a lock then, and do not start one or leave.
  function checkViewer(justMoved = false) {
    const { page, id } = classify(location.pathname);
    // Other pages must scroll, also if Instagram draws them in the box that was locked.
    if (page !== 'messages' && page !== 'reel' && page !== 'post') {
      unlockViewer();
      return;
    }
    if (leaving) return;
    // The box can stay for another page, so look for the video as well.
    const isOpen =
      lock &&
      isOnScreen(lock.box) &&
      (isOnScreen(lock.video) || findViewer()?.box === lock.box);
    if (lock && isOpen && lock.page === page && lock.id === id) {
      // Instagram may have changed the style since.
      lock.box.style.setProperty('overflow-y', 'hidden', 'important');
      holdPosition();
      return;
    }
    const previous = lock;
    unlockViewer();
    const viewer = findViewer();
    if (!viewer) return;
    if (justMoved && (page === 'messages' || viewer.box !== previous?.box)) return;
    if (settings.allowReelsFromFriends && (page !== 'post' || id === read('reel'))) {
      lockViewer(viewer.box, viewer.video, page, id);
      if (previous?.settled && previous.box === viewer.box) settle();
    } else if (!justMoved && (page !== 'messages' || tapped)) {
      // Leaving messages loads the same chat again. If this was not a reel after all, waiting for a
      // tap keeps that from repeating forever.
      leave();
    }
  }

  if (settings.blockReels) {
    // These are on the window, so that they run before the lock's own listeners on the document.
    window.addEventListener(
      'touchstart',
      ({ touches }) => {
        if (touches.length) touch = { x: touches[0].clientX, y: touches[0].clientY };
        checkViewer();
        settle();
      },
      { capture: true, passive: true },
    );
    // Not passive, or the page could scroll before the check. Phones only have a wheel with a mouse.
    const checkAndSettle = () => {
      checkViewer();
      settle();
    };
    window.addEventListener('wheel', checkAndSettle, { capture: true, passive: false });
    window.addEventListener('keydown', checkAndSettle, true);
    window.addEventListener(
      'ended',
      (event) => {
        checkViewer();
        if (lock?.box.contains(event.target as Node)) settle();
      },
      true,
    );
    window.addEventListener(
      'click',
      (event) => {
        if (event.isTrusted) {
          tapped = true;
          write('returns', null);
        }
        checkViewer();
      },
      true,
    );
    for (const name of ['play', 'playing']) {
      window.addEventListener(
        name,
        (event) => {
          const video = event.target as HTMLVideoElement;
          checkViewer();
          const isNext =
            lock?.settled &&
            lock.box.contains(video) &&
            lock.box.contains(lock.video) &&
            isOtherReel(lock.box, lock.video, video);
          if (leaving || isNext) video.pause();
        },
        true,
      );
    }
  }

  // Whether the user is watching reels, for their screen time limit. Reels on the homepage do not count.
  function isInReels() {
    const { page, id } = classify(location.pathname);
    if (page === 'reels' || page === 'reel') return true;
    if (page === 'post') return reelCodes.has(id!) || !!findViewer();
    return page === 'messages' && !!findViewer();
  }
  // Starts as null, so that each page says it once.
  let inReels: boolean | null = null;
  function reportReels() {
    // Until the next page says so, the user has not left.
    if (leaving) return;
    const now = isInReels();
    if (now === inReels) return;
    inReels = now;
    window.ReactNativeWebView?.postMessage(now ? REELS_STARTED : REELS_ENDED);
  }
  // A viewer on top of a chat opens and closes without another address. Let the page react to a tap
  // first.
  for (const name of ['play', 'click']) {
    window.addEventListener(name, () => setTimeout(reportReels, 0), true);
  }
  setInterval(() => {
    // Logging in does not always change the address either.
    reportLogin();
    reportReels();
  }, 1000);

  function onRoute() {
    reportLogin();
    const path = location.pathname;
    const target = classify(path);
    // A viewer on top of a chat that only now got an address must still show the same video.
    const movedOn =
      target.page === 'reel' &&
      lock?.settled &&
      !lock.id &&
      isOnScreen(lock.box) &&
      !lock.box.contains(lock.video);
    if (isBlocked(path) || movedOn) {
      leave();
      return;
    }
    if (target.page === 'reel' || (target.page === 'post' && cameFromMessages())) {
      write('reel', target.id!);
    }
    const justMoved = read('path') !== path;
    write('path', path);
    // A post may turn out to be a blocked reel, so never go back to one. The app also uses this to leave
    // the Reels tab.
    if (target.page !== 'reel' && target.page !== 'post' && target.page !== 'reels') {
      // Login pages send the user on, maybe to a blocked page, so never go back to one either.
      const sendsOn = /^\/accounts\//.test(path) || /[?&]next=/.test(location.search);
      write('safe', sendsOn ? '/' : path + location.search);
    }
    if (target.page === 'messages') {
      // From here a reel opens as a list again, also the same one.
      ownReel = null;
      write('sent-to', null);
    }
    if (needsOwnPage(path)) {
      write('sent-to', target.id!);
      goTo(`/reel/${target.id}/`);
      return;
    }
    leaving = false;
    applyCss(target.page);
    // Give Instagram time to draw the homepage again, or it can look too short.
    if (justMoved) nextNudge = Math.max(nextNudge, Date.now() + 1000);
    startNudging();
    loader?.resume();
    pulls = 0;
    startPulling();
    allowZoom();
    if (settings.blockReels) checkViewer(justMoved);
    reportReels();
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
    if (!event.persisted) return;
    // The app knows only the last page, so say everything again. It then also repeats a hold.
    hold(false);
    loggingIn = null;
    inReels = null;
    onRoute();
  });

  // Whether a link in a locked viewer opens another post or reel.
  function leadsAway(link: HTMLAnchorElement) {
    const { id } = classify(link.pathname);
    if (!lock?.box.contains(link) || !id) return false;
    // Without an address to compare with, only a link to comments or likes is surely the same reel.
    return lock.id ? id !== lock.id : !COMMENTS_OR_LIKES.test(link.pathname);
  }

  document.addEventListener(
    'click',
    (event) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>('a[href]');
      if (!link || link.hostname !== location.hostname) return;
      if (!isBlocked(link.pathname) && !leadsAway(link)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );

  window.__touchGrass = true;
  window.__touchGrassApp = {
    hold,
    leaveReels() {
      // The user asked for this, so it is not a page that keeps leading back here.
      write('returns', null);
      leave();
    },
  };
  onRoute();
}
