import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';

import { buildFilterScript } from '../src/instagram/filter-script.ts';
import { whereToOpen } from '../src/instagram/urls.ts';

const ALL_ON = { blockReels: true, allowReelsFromFriends: true, followingOnly: false };

/** A minimal stand-in for the page. `load` is a full page load, `push` is in-page navigation. */
function browser(settings, session = new Map()) {
  let page;
  function load(url) {
    const parsed = new URL(url, 'https://www.instagram.com');
    const location = {
      hostname: parsed.hostname,
      pathname: parsed.pathname,
      search: parsed.search,
      replace: (to) => (page.redirect = to),
      assign: (to) => (page.redirect = to),
    };
    const setUrl = (_state, _title, to) => {
      const next = new URL(to, `https://www.instagram.com${location.pathname}`);
      location.pathname = next.pathname;
      location.search = next.search;
    };
    const context = {
      location,
      history: { pushState: setUrl, replaceState: setUrl },
      sessionStorage: {
        getItem: (key) => session.get(key) ?? null,
        setItem: (key, value) => session.set(key, value),
        removeItem: (key) => session.delete(key),
      },
      CSSStyleSheet: class {
        replaceSync(css) {
          page.css = css;
        }
      },
      document: { adoptedStyleSheets: [], addEventListener() {} },
      addEventListener() {},
    };
    context.window = context;
    page = { context, redirect: null, css: '' };
    vm.runInNewContext(buildFilterScript(settings), context);
    return page.redirect;
  }
  function push(url) {
    page.redirect = null;
    page.context.history.pushState(null, '', url);
    return page.redirect;
  }
  function replace(url) {
    page.redirect = null;
    page.context.history.replaceState(null, '', url);
    return page.redirect;
  }
  /** The same tab after the user changes filters. */
  const withSettings = (next) => browser(next, session);
  return { load, push, replace, withSettings, css: () => page.css };
}

test('blocks the Reels feed on load and on in-page navigation', () => {
  const b = browser(ALL_ON);
  assert.equal(b.load('/reels/'), '/');
  assert.equal(b.load('/'), null);
  assert.equal(b.push('/reels/'), '/');
  assert.equal(b.load('/'), null);
  assert.equal(b.push('/someone/reels/'), '/');
});

test('allows one reel from messages, but not the next one', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  assert.equal(b.push('/reel/AAA/'), null);
  assert.equal(b.push('/reels/AAA/'), null);
  assert.equal(b.push('/reels/BBB/'), '/direct/t/123/');
});

test('allows a reel from messages after a full page load', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  assert.equal(b.load('/reel/AAA/'), null);
  assert.equal(b.load('/reel/BBB/'), '/direct/t/123/');
});

test('blocks a reel that did not come from messages', () => {
  const b = browser(ALL_ON);
  b.load('/');
  assert.equal(b.push('/reel/AAA/'), '/');
});

test('blocks reels from messages when that option is off', () => {
  const b = browser({ ...ALL_ON, allowReelsFromFriends: false });
  b.load('/direct/t/123/');
  assert.equal(b.push('/reel/AAA/'), '/direct/t/123/');
});

test('changes nothing when every filter is off', () => {
  const b = browser({ blockReels: false, allowReelsFromFriends: false, followingOnly: false });
  assert.equal(b.load('/reels/'), null);
  assert.equal(b.load('/'), null);
  assert.equal(b.css(), '');
});

test('following only uses the Following feed without looping', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  assert.equal(b.load('/'), '/?variant=following');
  assert.equal(b.load('/'), null, 'accepts Instagram dropping the parameter');
  assert.equal(b.load('/?variant=following'), null);
  assert.equal(b.push('/someone/'), null);
  assert.equal(b.push('/'), '/?variant=following');
});

test('following only cannot be left through the back arrow on the Following feed', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/?variant=following');
  assert.equal(b.replace('/'), null, 'accepts Instagram dropping the parameter');
  b.load('/?variant=following');
  assert.equal(b.push('/'), '/?variant=following');
});

test('turning off following only goes back to the normal feed once', () => {
  const on = browser({ ...ALL_ON, followingOnly: true });
  on.load('/');
  on.load('/?variant=following');
  const off = on.withSettings(ALL_ON);
  assert.equal(off.load('/?variant=following'), '/');
  assert.equal(off.load('/'), null);
  assert.equal(off.load('/?variant=following'), null, 'the user can still pick it themselves');
});

test('turning on Reels blocking leaves the Reels feed', () => {
  const off = browser({ ...ALL_ON, blockReels: false });
  off.load('/');
  off.push('/reels/AAA/');
  assert.equal(off.withSettings(ALL_ON).load('/reels/BBB/'), '/');
});

test('decides where links open', () => {
  assert.equal(whereToOpen('https://www.instagram.com/direct/inbox/'), 'in-app');
  assert.equal(whereToOpen('https://m.facebook.com/login.php'), 'in-app');
  assert.equal(whereToOpen('https://l.instagram.com/?u=https%3A%2F%2Fexample.com'), 'browser');
  assert.equal(whereToOpen('https://notinstagram.com/'), 'browser');
  assert.equal(whereToOpen('https://instagram.com.example.com/'), 'browser');
  assert.equal(whereToOpen('instagram://user?username=x'), 'block');
  assert.equal(whereToOpen('javascript:alert(1)'), 'block');
});
