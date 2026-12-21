import type { FilterSettings } from '../filters/settings';

/**
 * Builds the script that applies the filters inside instagram.com.
 *
 * It is a string because it runs in the web page, not in React Native. It must run before the
 * page's own scripts. Instagram changes its site often: the selectors and paths it depends on
 * are all in `classify` and `cssFor`.
 */
export function buildFilterScript(settings: FilterSettings): string {
  return `(function (settings) {
  if (window.__touchGrass || !/(^|\\.)instagram\\.com$/.test(location.hostname)) return;

  var FOLLOWING = '/?variant=following';

  function read(key) {
    try { return sessionStorage.getItem('touch-grass-' + key); } catch (e) { return null; }
  }
  function write(key, value) {
    try {
      if (value === null) sessionStorage.removeItem('touch-grass-' + key);
      else sessionStorage.setItem('touch-grass-' + key, value);
    } catch (e) {}
  }

  function classify(path) {
    var reel = path.match(/^(?:\\/[^/]+)?\\/reels?\\/([^/]+)\\/?$/);
    if (/^\\/reels\\/?$/.test(path) || /^\\/[^/]+\\/reels\\/?$/.test(path)) return { page: 'reels' };
    if (reel) return { page: 'reel', id: reel[1] };
    if (path === '/') return { page: 'feed' };
    if (/^\\/explore\\/?$/.test(path)) return { page: 'explore' };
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
    var hidden = [];
    if (settings.blockReels) {
      hidden.push('a[href="/reels/"]', 'a[href^="/reels/?"]', 'a[href$="/reels/"]');
      if (page === 'feed') hidden.push('article:has(a[href*="/reel/"])');
      if (page !== 'messages' && page !== 'reel') hidden.push('main a[href*="/reel/"]');
    }
    // Explore is also the search page, so hide its posts and keep the search box.
    if (settings.followingOnly && page === 'explore') {
      hidden.push('main a[href*="/p/"]', 'main a[href*="/reel/"]');
    }
    return hidden.length ? hidden.join(',') + '{display:none !important}' : '';
  }

  var sheet = new CSSStyleSheet();
  function applyCss(page) {
    sheet.replaceSync(cssFor(page));
    if (Array.prototype.indexOf.call(document.adoptedStyleSheets, sheet) === -1) {
      document.adoptedStyleSheets = Array.prototype.concat.call([], Array.from(document.adoptedStyleSheets), sheet);
    }
  }

  function onRoute(freshLoad) {
    var path = location.pathname;
    var previous = read('path');
    if (isBlocked(path)) {
      location.replace(read('safe') || '/');
      return;
    }
    var target = classify(path);
    if (settings.followingOnly && target.page === 'feed') {
      var isFollowing = /[?&]variant=following(&|$)/.test(location.search);
      // If Instagram drops the parameter after our redirect, accept that instead of looping.
      var justRedirected = freshLoad && read('redirected') === '1';
      write('redirected', null);
      if (!isFollowing && !justRedirected && (freshLoad || previous !== '/')) {
        write('redirected', '1');
        location.replace(FOLLOWING);
        return;
      }
    }
    write('reel', target.page === 'reel' ? target.id : null);
    write('path', path);
    if (target.page !== 'reel') write('safe', path + location.search);
    applyCss(target.page);
  }

  ['pushState', 'replaceState'].forEach(function (name) {
    var original = history[name];
    history[name] = function () {
      var result = original.apply(this, arguments);
      onRoute(false);
      return result;
    };
  });
  window.addEventListener('popstate', function () { onRoute(false); });
  window.addEventListener('pageshow', function (event) { if (event.persisted) onRoute(false); });

  document.addEventListener('click', function (event) {
    var link = event.target && event.target.closest && event.target.closest('a[href]');
    if (!link || link.hostname !== location.hostname) return;
    var goHome = settings.followingOnly && link.pathname === '/';
    if (!goHome && !isBlocked(link.pathname)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (goHome) location.assign(FOLLOWING);
  }, true);

  window.__touchGrass = true;
  onRoute(true);
})(${JSON.stringify(settings)}); true;`;
}
