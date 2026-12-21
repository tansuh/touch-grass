import type { FilterSettings } from '../filters/settings';

/** Starts the messages the script sends when a filter may not be working. A short code follows. */
export const PROBLEM_PREFIX = 'filter-problem:';
/** The messages the script sends when a page load or navigation changes whether this is a login. */
export const LOGIN_STARTED = 'login:yes';
export const LOGIN_ENDED = 'login:no';

/**
 * Builds the script that applies the filters inside instagram.com.
 *
 * It is a string because it runs in the web page, not in React Native. It must run before the
 * page's own scripts. Instagram changes its site often: the paths, selectors and data fields it
 * depends on are all in `classify`, `cssFor`, `checkShape`, `filterFeed` and `useFollowingPosts`.
 */
export function buildFilterScript(settings: FilterSettings): string {
  return `(function (settings) {
  if (window.__touchGrass || !/(^|\\.)instagram\\.com$/.test(location.hostname)) return;

  // Tells the app that the filters may not be working. Send only a fixed code, never page content.
  var reported = {};
  function report(code) {
    if (reported[code] || !(settings.blockReels || settings.followingOnly)) return;
    reported[code] = true;
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage('${PROBLEM_PREFIX}' + code);
  }

  // The app opens Facebook pages only during a login. An expired session can leave its cookie
  // behind, so also go by the address.
  var loggingIn = null;
  function reportLogin() {
    var now = !/(?:^|; )ds_user_id=[0-9]/.test(document.cookie) ||
      /^\\/accounts\\/(login|signup|emailsignup)(\\/|$)/.test(location.pathname);
    if (now === loggingIn) return;
    loggingIn = now;
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(now ? '${LOGIN_STARTED}' : '${LOGIN_ENDED}');
  }

  function read(key) {
    try { return sessionStorage.getItem('touch-grass-' + key); } catch (e) { report('storage'); return null; }
  }
  function write(key, value) {
    try {
      if (value === null) sessionStorage.removeItem('touch-grass-' + key);
      else sessionStorage.setItem('touch-grass-' + key, value);
    } catch (e) { report('storage'); }
  }

  function classify(path) {
    var reel = path.match(/^(?:\\/[^/]+)?\\/reels?\\/([^/]+)\\/?$/);
    if (/^\\/reels\\/?$/.test(path) || /^\\/[^/]+\\/reels\\/?$/.test(path)) return { page: 'reels' };
    if (reel) return { page: 'reel', id: reel[1] };
    if (path === '/') return { page: 'feed' };
    if (/^\\/explore(\\/|$)/.test(path)) return { page: 'explore' };
    if (/^\\/direct(\\/|$)/.test(path)) return { page: 'messages' };
    return { page: 'other' };
  }

  // A single reel is allowed only when opened from messages. Moving on to another reel is not.
  function isBlocked(path) {
    if (!settings.blockReels) return false;
    var target = classify(path);
    if (target.page === 'reels') return true;
    if (target.page !== 'reel') return false;
    if (!settings.allowReelsFromFriends) return true;
    return target.id !== read('reel') && classify(read('path') || '/').page !== 'messages';
  }

  function cssFor(page) {
    var hidden = [], message = '';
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
      var hasPosts = ':has(a[href*="/p/"],a[href*="/reel/"])';
      hidden.push('main' + hasPosts + ' [role="progressbar"]');
      hidden.push('main div' + hasPosts + ':has(+ div > [role="progressbar"])');
      message = 'main' + hasPosts + '>nav+div::before{content:"Only people I follow is on, so posts here are hidden.";' +
        'display:block;padding:48px 24px;text-align:center;opacity:.6}';
    }
    return (hidden.length ? hidden.join(',') + '{display:none !important}' : '') + message;
  }

  var sheet = new CSSStyleSheet();
  function applyCss(page) {
    sheet.replaceSync(cssFor(page));
    if (Array.prototype.indexOf.call(document.adoptedStyleSheets, sheet) === -1) {
      document.adoptedStyleSheets = Array.prototype.concat.call([], Array.from(document.adoptedStyleSheets), sheet);
    }
  }

  // State of the home feed since it was last loaded from the top.
  var homePosts, homePosition, emptyPages, switched;
  function resetFeed() {
    homePosts = {};
    homePosition = null;
    emptyPages = 0;
    switched = false;
  }
  resetFeed();

  // Every post has the fields the filters read. If a whole page lacks one, Instagram changed it.
  function checkShape(edges) {
    var nodes = edges.map(function (edge) { return (edge && edge.node) || {}; });
    var known = nodes.some(function (node) {
      return node.media || node.explore_story || node.ad || node.end_of_feed_demarcator;
    });
    var posts = nodes.map(function (node) { return node.media; }).filter(Boolean);
    var noFollowing = posts.every(function (media) {
      return !media.user || !media.user.friendship_status || media.user.friendship_status.following === undefined;
    });
    var noType = posts.every(function (media) { return media.product_type === undefined; });
    if ((nodes.length && !known) ||
        (posts.length && ((settings.followingOnly && noFollowing) || (settings.blockReels && noType)))) {
      report('feed-shape');
    }
  }

  // Removes posts from the home feed's data, so the page never draws or downloads them.
  function filterFeed(feed) {
    checkShape(feed.edges);
    var viewer = (document.cookie.match(/(?:^|; )ds_user_id=([0-9]+)/) || [])[1];
    var hasFollowed = false;
    feed.edges = feed.edges.filter(function (edge) {
      var node = (edge && edge.node) || {};
      // The "You're all caught up" message. If a new feed has no posts and not even this,
      // Instagram replaces the whole homepage, stories included, with accounts to follow.
      if (node.end_of_feed_demarcator) {
        caughtUp = node.end_of_feed_demarcator;
        return !switched;
      }
      var media = node.media || (node.explore_story && node.explore_story.media);
      if (settings.followingOnly) {
        // Ads and suggestions are not in node.media.
        if (!node.media) return false;
        var user = media.user || {};
        var followed = !user.friendship_status || user.friendship_status.following !== false;
        var shared = media.coauthor_producers && media.coauthor_producers.length > 0;
        if (!followed && !shared && String(user.pk || user.id) !== viewer) return false;
        hasFollowed = true;
        // The Following posts start from the top, so skip those the homepage already had.
        var id = String(media.pk || media.id);
        if (switched && homePosts[id]) return false;
        if (!switched) homePosts[id] = true;
      }
      return !(settings.blockReels && media && media.product_type === 'clips');
    });
    // The first page can be empty. After that, stop, or the page would keep asking for more.
    emptyPages = hasFollowed ? 0 : emptyPages + 1;
    if (settings.followingOnly && feed.page_info && emptyPages > 1) {
      feed.page_info.has_next_page = false;
      // More suggestions arrived without a request that useFollowingPosts recognised.
      if (!switched) report('request-shape');
    }
  }

  // After its first few posts the homepage asks for suggestions. Instagram's Following page uses
  // the same request with a different label, so ask for that instead.
  function useFollowingPosts(body) {
    if (typeof body !== 'string' || body.indexOf('pagination_source') === -1) return body;
    var params = new URLSearchParams(body);
    var variables = JSON.parse(params.get('variables') || 'null');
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
  var caughtUp = null;
  function hideSuggestedHeading() {
    if (!caughtUp || !caughtUp.title || !document.body) return;
    var squash = function (text) { return (text || '').split(' ').join(''); };
    var message = squash(caughtUp.title) + squash(caughtUp.subtitle);
    var texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      if (texts.currentNode.nodeValue !== caughtUp.title) continue;
      var block = texts.currentNode.parentElement;
      while (block.parentElement && message.indexOf(squash(block.parentElement.textContent)) !== -1) {
        block = block.parentElement;
      }
      var heading = block.nextElementSibling;
      if (heading && heading.textContent.length < 60 && !heading.querySelector('article,img,a')) {
        heading.style.display = 'none';
      }
    }
  }

  if (settings.followingOnly) {
    document.addEventListener('DOMContentLoaded', hideSuggestedHeading);
    // Instagram only loads more after the first scroll, so a homepage with no new posts would
    // show a spinner until touched. Nudge it by a pixel until it asks for more.
    window.addEventListener('load', function () {
      var tries = 0;
      var nudge = setInterval(function () {
        if (switched || !caughtUp || location.pathname !== '/' || ++tries > 10) clearInterval(nudge);
        else window.scrollBy(0, 1);
      }, 1000);
    });
    new MutationObserver(function (changes) {
      if (!caughtUp) return;
      var redrawn = changes.some(function (change) {
        return Array.from(change.addedNodes).some(function (node) {
          return node.textContent && node.textContent.indexOf(caughtUp.title) !== -1;
        });
      });
      if (redrawn) setTimeout(hideSuggestedHeading, 0);
    }).observe(document, { childList: true, subtree: true });

    var send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      try { body = useFollowingPosts(body); } catch (e) { report('request-error'); }
      return send.call(this, body);
    };
  }

  var FEED_KEY = 'xdt_api__v1__feed__timeline__connection';
  var feedSeen = false;
  function findFeeds(value) {
    if (!value || typeof value !== 'object') return;
    Object.keys(value).forEach(function (key) {
      if (key !== FEED_KEY || !value[key]) return findFeeds(value[key]);
      feedSeen = true;
      if (Array.isArray(value[key].edges)) filterFeed(value[key]);
      else report('feed-shape');
    });
  }

  // Both the data inside the page and the data loaded while scrolling go through JSON.parse.
  if (settings.followingOnly || settings.blockReels) {
    var parse = JSON.parse;
    JSON.parse = function (text) {
      var result = parse.apply(this, arguments);
      if (typeof text === 'string' && text.indexOf(FEED_KEY) !== -1) {
        try { findFeeds(result); } catch (e) { report('feed-error'); }
      }
      return result;
    };

    // Posts on the homepage without any feed data mean that it no longer comes through here.
    // Wait for three checks in a row, as the last page's posts can stay while the homepage loads.
    var checks = 0;
    var watch = setInterval(function () {
      var posts = location.pathname === '/' &&
        document.querySelector('article a[href*="/p/"],article a[href*="/reel/"]');
      checks = posts ? checks + 1 : 0;
      if (!feedSeen && checks === 3) report('feed-missing');
      if (feedSeen || checks === 3) clearInterval(watch);
    }, 3000);
  }

  function onRoute() {
    reportLogin();
    var path = location.pathname;
    if (isBlocked(path)) {
      // The saved page may be blocked too, if it was saved before the filter was turned on.
      var safe = read('safe') || '/';
      location.replace(isBlocked(safe.split('?')[0]) ? '/' : safe);
      return;
    }
    var target = classify(path);
    write('reel', target.page === 'reel' ? target.id : null);
    write('path', path);
    if (target.page !== 'reel') write('safe', path + location.search);
    applyCss(target.page);
  }

  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      onRoute();
      return result;
    };
  });
  window.addEventListener('popstate', onRoute);
  window.addEventListener('pageshow', function (event) { if (event.persisted) onRoute(); });

  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest && event.target.closest('a[href]');
    if (!link || link.hostname !== location.hostname) return;
    if (!isBlocked(link.pathname)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);

  window.__touchGrass = true;
  onRoute();
})(${JSON.stringify(settings)}); true;`;
}
