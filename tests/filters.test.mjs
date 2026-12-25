import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

import releaseSigning from '../plugins/with-release-signing.js';
import { redirectSystemPath } from '../src/app/+native-intent.ts';
import { buildFilterScript } from '../src/instagram/filter-script.ts';
import { whereToOpen } from '../src/instagram/urls.ts';
import {
  addTime,
  clearDayIgnores,
  clearIgnores,
  coverFor,
  dayOf,
  forToday,
  formatTime,
  ignore,
  isOver,
  readSettings,
  readUsage,
} from '../src/screen-time/limits.ts';

const ALL_ON = {
  blockReels: true,
  allowReelsFromFriends: true,
  followingOnly: false,
};

/** A minimal stand-in for the page. `load` is a full page load, `push` is in-page navigation. */
function browser(settings, session = new Map(), cookie = 'x=1; ds_user_id=42') {
  let page;
  function load(url) {
    const parsed = new URL(url, 'https://www.instagram.com');
    // Like a browser, `replace` and `assign` can also lead to another website.
    const go = (to) => {
      const next = new URL(to, `https://www.instagram.com${location.pathname}`);
      page.redirect = next.origin === location.origin ? next.pathname + next.search : next.href;
    };
    const location = {
      origin: parsed.origin,
      hostname: parsed.hostname,
      pathname: parsed.pathname,
      search: parsed.search,
      replace: go,
      assign: go,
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
      HTMLMediaElement: class {
        play() {}
      },
      CSSStyleSheet: class {
        replaceSync(css) {
          page.css = css;
        }
      },
      document: { cookie, adoptedStyleSheets: [], addEventListener() {}, querySelectorAll: () => [] },
      addEventListener() {},
      setInterval() {},
      ReactNativeWebView: { postMessage: (message) => page.messages.push(message) },
      URLSearchParams,
      MutationObserver: class {
        observe() {}
      },
      XMLHttpRequest: class {
        send(body) {
          page.sent = body;
        }
      },
    };
    context.window = context;
    page = { context, redirect: null, css: '', messages: [] };
    vm.runInNewContext(buildFilterScript(settings), context);
    return page.redirect;
  }
  function push(url) {
    page.redirect = null;
    page.context.history.pushState(null, '', url);
    return page.redirect;
  }
  const parse = (text) => vm.runInContext('JSON.parse', page.context)(text);
  /** Sends a request and returns the body that goes out. */
  function send(body) {
    new page.context.XMLHttpRequest().send(body);
    return page.sent;
  }
  /** Sends a feed request the way Instagram does and returns the variables that go out. */
  function request(variables) {
    const body = new URLSearchParams({ doc_id: '1', variables: JSON.stringify(variables) });
    return JSON.parse(new URLSearchParams(send(body.toString())).get('variables'));
  }
  /** The same tab after the user changes filters. */
  const withSettings = (next) => browser(next, session);
  return {
    load,
    push,
    parse,
    send,
    request,
    withSettings,
    css: () => page.css,
    redirect: () => page.redirect,
    context: () => page.context,
    /** What the script told the app: problems with the filters, and whether this is a login. */
    messages: () => page.messages.filter((message) => message.startsWith('filter-problem:')),
    login: () => page.messages.filter((message) => message.startsWith('login:')),
  };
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
  assert.equal(b.push('/reel/AAA/'), '/reel/AAA/');
  assert.equal(b.push('/reels/BBB/'), '/direct/t/123/');
  assert.equal(b.load('/reel/AAA/'), null);
  assert.equal(b.push('/reels/AAA/'), null);
  assert.equal(b.push('/reels/BBB/'), '/direct/t/123/');
});

test('opens an allowed reel on its own page, where Instagram adds no other reels', () => {
  for (const path of ['/reel/AAA/', '/reels/AAA/', '/someone/reel/AAA/']) {
    const b = browser(ALL_ON);
    b.load('/direct/t/123/');
    assert.equal(b.push(path), '/reel/AAA/', path);
    assert.match(b.css(), /visibility:hidden/);
    assert.equal(b.load('/reel/AAA/'), null);
    assert.doesNotMatch(b.css(), /visibility/);
  }
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  assert.equal(b.load('/reels/AAA/'), '/reel/AAA/');
  b.load('/direct/t/123/');
  assert.equal(b.load('/someone/reel/AAA/'), null);
});

test('loads the page of a reel only once, whatever address Instagram gives it', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  b.push('/reels/AAA/');
  b.load('/reel/AAA/');
  for (const path of ['/reels/AAA/', '/reel/AAA/', '/someone/reel/AAA/']) assert.equal(b.push(path), null);

  // Instagram may answer with a redirect of its own.
  for (const path of ['/reels/AAA/', '/p/AAA/']) {
    b.load('/direct/t/123/');
    assert.equal(b.push('/reels/AAA/'), '/reel/AAA/');
    assert.equal(b.load(path), null, path);
    assert.equal(b.push('/reels/AAA/'), null);
  }
});

test('does not keep reloading when the page of a reel itself loads another address', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  assert.equal(b.push('/reels/AAA/'), '/reel/AAA/');
  assert.equal(b.load('/reel/AAA/'), null);
  assert.equal(b.load('/reels/AAA/'), null);
  assert.equal(b.load('/reels/AAA/'), null);

  // Back in the chat, the same reel and another one get their own page again.
  for (const id of ['AAA', 'BBB']) {
    b.load('/direct/t/123/');
    assert.equal(b.load(`/reels/${id}/`), `/reel/${id}/`);
    assert.equal(b.load(`/reel/${id}/`), null);
    assert.equal(b.load(`/reels/${id}/`), null);
  }
});

test('a reel opened again after going back to the chat gets its own page again', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  assert.equal(b.load('/reel/AAA/'), null);
  assert.equal(b.push('/direct/t/123/'), null);
  assert.equal(b.push('/reels/AAA/'), '/reel/AAA/');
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

test('never goes back to a login page, as it may lead to a blocked page', () => {
  for (const path of [
    '/accounts/login/?next=/reels/',
    '/accounts/onetap/?next=%2Freels%2F',
    '/challenge/?next=/reels/',
    '/accounts/login/',
  ]) {
    const b = browser(ALL_ON);
    b.load(path);
    assert.equal(b.load('/reels/'), '/', path);
    b.load('/direct/t/123/');
    assert.equal(b.load('/reels/'), '/direct/t/123/');
  }
});

test('goes back to an address that looks like another website without leaving Instagram', () => {
  const b = browser(ALL_ON);
  b.load('https://www.instagram.com//evil.example/x');
  assert.equal(b.push('/reels/'), '//evil.example/x');
});

const clip = (code) => JSON.stringify({ items: [{ code, product_type: 'clips' }] });

test('blocks a reel at the address of a post, whether its data comes first or last', () => {
  for (const allowReelsFromFriends of [true, false]) {
    for (const dataFirst of [true, false]) {
      const b = browser({ ...ALL_ON, allowReelsFromFriends });
      /** Moves to a reel at /p/ and returns where the page was sent, if anywhere. */
      const open = (code) => {
        if (dataFirst) b.parse(clip(code));
        const redirect = b.push(`/p/${code}/`);
        if (dataFirst) return redirect;
        assert.equal(redirect, null);
        b.parse(clip(code));
        return b.redirect();
      };
      b.load('/direct/t/123/');
      assert.equal(open('AAA'), allowReelsFromFriends ? null : '/direct/t/123/');
      if (allowReelsFromFriends) assert.equal(open('BBB'), '/direct/t/123/');
    }
  }
});

test('never blocks a photo at the address of a post', () => {
  for (const allowReelsFromFriends of [true, false]) {
    const b = browser({ ...ALL_ON, allowReelsFromFriends });
    b.load('/direct/t/123/');
    b.parse(JSON.stringify({ items: [{ code: 'PPP', product_type: 'feed' }, { code: 'RRR', product_type: 'clips' }] }));
    assert.equal(b.push('/p/PPP/'), null);
    assert.equal(b.push('/p/QQQ/'), null);
    b.load('/');
    assert.equal(b.push('/someone/p/PPP/'), null);
  }
});

test('an allowed reel can be opened again from its comments and from a profile', () => {
  const b = browser(ALL_ON);
  b.load('/direct/t/123/');
  b.load('/reel/AAA/');
  for (const path of ['/reel/AAA/comments/', '/reel/AAA/', '/p/AAA/comments/', '/reel/AAA/', '/someone/', '/reel/AAA/']) {
    assert.equal(b.push(path), null, path);
  }
  b.push('/someone/');
  assert.equal(b.push('/reel/BBB/'), '/someone/');
});

test('changes nothing when every filter is off', () => {
  const b = browser({ blockReels: false, allowReelsFromFriends: false, followingOnly: false });
  assert.equal(b.load('/reels/'), null);
  assert.equal(b.load('/'), null);
  assert.doesNotMatch(b.css(), /display/);
});

const FEED = 'xdt_api__v1__feed__timeline__connection';
const post = (id, following, extra = {}) => ({
  node: { media: { id, user: { pk: `u-${id}`, friendship_status: { following } }, ...extra } },
});
const suggested = (id, extra = {}) => ({
  node: { explore_story: { media: { id, user: { friendship_status: { following: false } }, ...extra } } },
});
const AD = { node: { ad: { id: 'ad' } } };
const adWith = (id, contents) => ({ node: { ad: { id, ...contents } } });
const CAUGHT_UP = { node: { end_of_feed_demarcator: { id: 'end' } } };

/** What the page gets after one response of feed data passes through the filters. */
function receive(b, edges) {
  const data = { deeply: [{ nested: { [FEED]: { edges, page_info: { has_next_page: true } } } }] };
  const result = b.parse(JSON.stringify(data)).deeply[0].nested[FEED];
  const ids = result.edges.map(
    ({ node }) => (node.media ?? node.explore_story?.media ?? node.ad ?? node.end_of_feed_demarcator).id,
  );
  return { ids: ids.join(' '), more: result.page_info.has_next_page };
}

function feed(settings, edges) {
  const b = browser(settings);
  b.load('/');
  return receive(b, edges);
}

const homeRequest = (after) => ({ after, variant: 'home', data: { pagination_source: 'feed_recs' } });

test('following only stays on the homepage', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  assert.equal(b.load('/'), null);
  assert.equal(b.push('/someone/'), null);
  assert.equal(b.push('/'), null);
});

test('following only keeps followed, own and shared posts and removes the rest', () => {
  const edges = [
    post('followed', true),
    suggested('suggested'),
    AD,
    post('stranger', false),
    { node: { media: { id: 'own', user: { pk: '42', friendship_status: { following: false } } } } },
    post('shared', false, { coauthor_producers: [{ pk: '7' }] }),
  ];
  const result = feed({ ...ALL_ON, followingOnly: true }, edges);
  assert.deepEqual(result, { ids: 'followed own shared', more: true });
});

test('following only fills the homepage with followed posts instead of suggestions', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/');
  assert.deepEqual(receive(b, [post('a', true), CAUGHT_UP]), { ids: 'a end', more: true });
  const first = b.request(homeRequest('home-position'));
  assert.deepEqual(first, { after: null, variant: 'following', data: { pagination_source: 'following' } });
  assert.deepEqual(receive(b, [post('a', true), post('b', true)]), { ids: 'b', more: true });
  assert.equal(b.request(homeRequest('next-position')).after, 'next-position');
});

test('a retry of the first request for followed posts also starts from the top', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/');
  receive(b, [post('a', true)]);
  const first = b.request(homeRequest('home-position'));
  // The request failed, so Instagram sends it again.
  assert.deepEqual(b.request(homeRequest('home-position')), first);
  assert.deepEqual(receive(b, [post('a', true), post('b', true)]), { ids: 'b', more: true });
  assert.equal(b.request(homeRequest('page-2')).after, 'page-2');
  assert.equal(b.request(homeRequest('page-2')).after, 'page-2');
  assert.equal(b.request(homeRequest('page-3')).after, 'page-3');
});

test('reloading the homepage from the top shows its posts again', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/');
  receive(b, [post('a', true)]);
  b.request(homeRequest('x'));
  assert.equal(b.request(homeRequest(null)).variant, 'home');
  assert.deepEqual(receive(b, [post('a', true)]), { ids: 'a', more: true });
});

test('following only stops if Instagram keeps sending only suggestions', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/');
  assert.deepEqual(receive(b, [CAUGHT_UP]), { ids: 'end', more: true });
  assert.deepEqual(receive(b, [suggested('a'), AD]), { ids: '', more: false });
});

test('requests are left alone when following only is off', () => {
  const b = browser(ALL_ON);
  b.load('/');
  assert.deepEqual(b.request(homeRequest('x')), homeRequest('x'));
});

test('a page of only followed Reels does not end the feed', () => {
  const reel = post('reel', true, { product_type: 'clips' });
  assert.deepEqual(feed({ ...ALL_ON, followingOnly: true }, [reel]), { ids: '', more: true });
});

test('blocking Reels alone removes only Reels from the feed', () => {
  const edges = [
    post('a', true),
    suggested('reel', { product_type: 'clips' }),
    suggested('b'),
    AD,
    adWith('reel-ad', { items: [{ product_type: 'clips' }] }),
  ];
  assert.deepEqual(feed(ALL_ON, edges), { ids: 'a b ad reel-ad', more: true });
});

const by = (id, isReel) => ({
  node: {
    media: {
      id,
      code: `code-${id}`,
      product_type: isReel ? 'clips' : 'feed',
      user: { pk: `u-${id}`, friendship_status: { following: true } },
    },
  },
});

test('ads without a post that the filters can read stay, without a notice', () => {
  const b = browser(ALL_ON);
  b.load('/');
  const ads = [
    adWith('comment', { items: [{ comments: [{ user: { pk: '7' } }] }] }),
    adWith('null', { items: null }),
    adWith('empty', { items: [] }),
    adWith('nothing', { items: [null] }),
  ];
  assert.equal(receive(b, ads).ids, 'comment null empty nothing');
  assert.deepEqual(b.messages(), []);
});

test('a first page with only blocked posts keeps one, or Instagram replaces the homepage', () => {
  const b = browser(ALL_ON);
  b.load('/');
  assert.deepEqual(receive(b, [by('a', true), by('b', true)]), { ids: 'a', more: true });
  assert.match(b.css(), /article:has\(a\[href\*="\/code-a\/"\]\)/);
  assert.deepEqual(receive(b, [by('c', true)]), { ids: '', more: true });
  b.push('/p/code-a/');
  assert.doesNotMatch(b.css(), /code-a/);
});

test('refreshing the homepage keeps a post again, without changing requests', () => {
  const b = browser(ALL_ON);
  b.load('/');
  const blocked = (id) => receive(b, [by(id, true)]).ids;
  assert.equal(blocked('a'), 'a');
  // Writing the request again would change its %20 to a plus sign.
  const body = (after) =>
    `name=a%20b&variables=${encodeURIComponent(JSON.stringify(homeRequest(after)))}`;
  assert.equal(b.send(body('x')), body('x'));
  assert.equal(blocked('b'), '');
  assert.equal(b.send(body(null)), body(null));
  assert.equal(blocked('c'), 'c');

  const unreadable = 'variables=broken&x=pagination_source';
  assert.equal(b.send(unreadable), unreadable);
  assert.deepEqual(b.messages(), []);
});

test('later pages with only blocked posts are removed completely', () => {
  const b = browser(ALL_ON);
  b.load('/');
  assert.deepEqual(receive(b, [by('friend', false), CAUGHT_UP]), { ids: 'friend end', more: true });
  assert.deepEqual(receive(b, [by('a', true)]), { ids: '', more: true });
});

test('the caught up message is enough to keep the homepage, without a hidden post', () => {
  for (const together of [true, false]) {
    const b = browser(ALL_ON);
    b.load('/');
    const blocked = [by('a', true), by('b', true)];
    if (together) {
      assert.deepEqual(receive(b, [CAUGHT_UP, ...blocked]), { ids: 'end', more: true });
    } else {
      assert.deepEqual(receive(b, [CAUGHT_UP]), { ids: 'end', more: true });
      assert.deepEqual(receive(b, blocked), { ids: '', more: true });
    }
    assert.doesNotMatch(b.css(), /code-/);
    for (let page = 1; page <= 10; page++) receive(b, blocked);
    assert.match(b.css(), /main::after\{content:"No posts to show/);
  }
});

test('the feed ends after ten pages in a row with only blocked posts', () => {
  for (const seen of [true, false]) {
    const b = browser(ALL_ON);
    b.load('/');
    const blocked = () => receive(b, [by('a', true)]).more;
    if (seen) {
      for (let page = 1; page <= 9; page++) assert.equal(blocked(), true);
      // Something to see starts the count again.
      assert.deepEqual(receive(b, [by('friend', false)]), { ids: 'friend', more: true });
    }
    for (let page = 1; page <= 9; page++) assert.equal(blocked(), true, `page ${page}`);
    assert.doesNotMatch(b.css(), /No posts to show/);
    assert.equal(blocked(), false);
    assert.equal(b.css().includes('No posts to show'), !seen);
  }
});

test('ads that are Reels stay in the data, but are not something to see', () => {
  const reel = { code: 'code-ad', product_type: 'clips' };
  const photo = { code: 'code-photo', product_type: 'feed' };
  const layouts = { items: (post) => ({ items: [post] }), media: (post) => ({ media: post }) };
  for (const [name, layout] of Object.entries(layouts)) {
    const start = () => {
      const b = browser(ALL_ON);
      b.load('/');
      return b;
    };
    const hidden = [adWith('reel-ad', layout(reel))];
    const nine = (b) => {
      for (let page = 1; page <= 9; page++) {
        assert.deepEqual(receive(b, hidden), { ids: 'reel-ad', more: true }, `${name}, page ${page}`);
      }
    };

    const b = start();
    nine(b);
    assert.doesNotMatch(b.css(), /No posts to show/);
    assert.deepEqual(receive(b, hidden), { ids: 'reel-ad', more: false }, name);
    assert.match(b.css(), /code-ad.*No posts to show/);
    assert.deepEqual(b.messages(), []);

    // An ad to see starts the count again, and so does one that the filters cannot read.
    for (const ad of [adWith('photo-ad', layout(photo)), AD]) {
      const other = start();
      nine(other);
      assert.deepEqual(receive(other, [...hidden, ad]), { ids: `reel-ad ${ad.node.ad.id}`, more: true });
      nine(other);
      assert.equal(receive(other, hidden).more, false);
      assert.doesNotMatch(other.css(), /No posts to show/);
      assert.deepEqual(other.messages(), []);
    }
  }
});

test('a post that the followed posts repeat is not hidden on the homepage', () => {
  const b = browser({ ...ALL_ON, followingOnly: true });
  b.load('/');
  assert.equal(receive(b, [by('a', false), CAUGHT_UP]).ids, 'a end');
  b.request(homeRequest('home-position'));
  assert.deepEqual(receive(b, [by('a', false)]), { ids: '', more: true });
  assert.doesNotMatch(b.css(), /code-a/);
});

test('turning on Reels blocking leaves the Reels feed', () => {
  const off = browser({ ...ALL_ON, blockReels: false });
  off.load('/');
  off.push('/reels/AAA/');
  assert.equal(off.withSettings(ALL_ON).load('/reels/BBB/'), '/');
});

test('turning on Reels blocking does not go back to a Reels page seen before', () => {
  const off = browser({ ...ALL_ON, blockReels: false });
  off.load('/reels/');
  off.push('/reels/AAA/');
  const on = off.withSettings(ALL_ON);
  assert.equal(on.load('/reels/AAA/'), '/reel/AAA/');
  assert.equal(on.push('/reels/BBB/'), '/');
});

test('turning on Reels blocking on a profile\'s Reels leaves that page', () => {
  const off = browser({ ...ALL_ON, blockReels: false });
  off.load('/someone/reels/');
  assert.equal(off.withSettings(ALL_ON).load('/someone/reels/'), '/');
});

const BOTH = { ...ALL_ON, followingOnly: true };
const photo = (id, following) => post(id, following, { product_type: 'feed' });

test('reports nothing while the feed looks as expected', () => {
  const b = browser(BOTH);
  b.load('/');
  receive(b, [photo('a', true), suggested('b'), AD, CAUGHT_UP]);
  b.request(homeRequest('x'));
  receive(b, [post('reel', true, { product_type: 'clips' })]);
  receive(b, []);
  receive(b, []);
  b.parse(JSON.stringify({ data: { [FEED]: null }, errors: [] }));
  b.push('/someone/');
  new (b.context().XMLHttpRequest)().send('log=pagination_source');
  assert.deepEqual(b.messages(), []);
});

test('reports feed data that lost a field the filters need', () => {
  const messages = (settings, edges) => {
    const b = browser(settings);
    b.load('/');
    receive(b, edges);
    return b.messages();
  };
  const noType = post('a', true);
  const noFollowing = { node: { media: { id: 'a', user: { pk: '1' }, product_type: 'feed' } } };
  const shape = ['filter-problem:feed-shape'];
  assert.deepEqual(messages(ALL_ON, [noType]), shape);
  assert.deepEqual(messages(ALL_ON, [noFollowing]), []);
  assert.deepEqual(messages(BOTH, [noFollowing]), shape);
  assert.deepEqual(messages(BOTH, [{ node: { renamed: { id: 'a' } } }]), shape);
  assert.deepEqual(messages({ ...ALL_ON, blockReels: false }, [noType, noFollowing]), []);
});

test('reports a feed without a list of posts, once', () => {
  const b = browser(ALL_ON);
  b.load('/');
  b.parse(JSON.stringify({ [FEED]: { items: [] } }));
  b.parse(JSON.stringify({ [FEED]: { items: [] } }));
  assert.deepEqual(b.messages(), ['filter-problem:feed-shape']);
});

test('reports suggestions that arrive because the request was not recognised', () => {
  const b = browser(BOTH);
  b.load('/');
  receive(b, [CAUGHT_UP]);
  receive(b, [suggested('a')]);
  assert.deepEqual(b.messages(), ['filter-problem:request-shape']);
});

test('reports errors instead of hiding them, and lets the page carry on', () => {
  const b = browser(BOTH);
  b.load('/');
  const context = b.context();
  context.document.cookie = undefined;
  assert.deepEqual(receive(b, [photo('a', true)]), { ids: 'a', more: true });
  new context.XMLHttpRequest().send('variables=broken&x=pagination_source');
  context.sessionStorage.getItem = context.sessionStorage.setItem = () => {
    throw new Error('blocked');
  };
  b.push('/someone/');
  assert.deepEqual(b.messages(), [
    'filter-problem:feed-error',
    'filter-problem:request-error',
    'filter-problem:storage',
  ]);
});

test('decides where links open', () => {
  assert.equal(whereToOpen('https://www.instagram.com/direct/inbox/'), 'in-app');
  assert.equal(whereToOpen('https://l.instagram.com/?u=https%3A%2F%2Fexample.com'), 'browser');
  assert.equal(whereToOpen('https://notinstagram.com/'), 'browser');
  assert.equal(whereToOpen('https://instagram.com.example.com/'), 'browser');
  assert.equal(whereToOpen('instagram://user?username=x'), 'block');
  assert.equal(whereToOpen('javascript:alert(1)'), 'block');
  // Android's own ways of opening another app.
  assert.equal(
    whereToOpen('intent://instagram.com/#Intent;package=com.instagram.android;end'),
    'block',
  );
  assert.equal(whereToOpen('market://details?id=com.instagram.android'), 'block');
  assert.equal(whereToOpen('fb://profile/1'), 'block');
  // Only 'browser' makes the app start again, so an empty page or an error page must not give that.
  for (const url of ['', 'chrome-error://chromewebdata/', 'data:text/html,x', 'blob:https://www.instagram.com/x']) {
    assert.equal(whereToOpen(url, true), 'block', url);
  }
  assert.equal(whereToOpen('about:blank', true), 'in-app');
  assert.equal(whereToOpen('http://www.instagram.com/'), 'browser');
  assert.equal(whereToOpen('http://www.instagram.com/', true), 'browser');
});

test('opens no other website in the app on Android when the app is slow to answer', () => {
  const patch = readFileSync('patches/react-native-webview+14.0.1.patch', 'utf8');
  const [, pattern] = patch.match(/^\+.*url\.matches\(("[^"]+")\)/m);
  // Java's `matches` looks at the whole text.
  const allowed = new RegExp(`^(?:${JSON.parse(pattern)})$`);
  for (const url of [
    'https://www.instagram.com/',
    'https://www.instagram.com/reel/AAA/?next=https://evil.example/',
    'https://instagram.com/accounts/login/',
    'https://www.facebook.com/login.php?next=x',
    'https://m.facebook.com/',
  ]) {
    assert.ok(allowed.test(url), url);
    assert.equal(whereToOpen(url, true), 'in-app', url);
  }
  for (const url of [
    'https://evil.example/',
    'https://evil.example/www.instagram.com/',
    'https://evil.example/?https://www.instagram.com/',
    'https://notinstagram.com/',
    'https://www.instagram.com.evil.example/',
    'https://www.instagram.com@evil.example/',
    'https://evil.example#.instagram.com/',
    'https://wwwxinstagram.com/',
    'https://l.instagram.com/?u=https://evil.example/',
    'http://www.instagram.com/',
    'instagram://user?username=x',
    'javascript:alert(1)',
    '',
  ]) {
    assert.ok(!allowed.test(url), url);
    assert.notEqual(whereToOpen(url, true), 'in-app', url);
  }
});

test('links to the app open the filters or nothing in particular', () => {
  for (const path of ['touchgrass://filters', 'touchgrass:///filters', 'touchgrass://filters?x=1']) {
    assert.equal(redirectSystemPath({ path, initial: true }), '/settings/filters', path);
    assert.equal(redirectSystemPath({ path, initial: false }), '/settings/filters', path);
  }
  for (const path of [
    'touchgrass:///',
    'touchgrass://anything',
    'touchgrass://filters-and-more',
    'touchgrass://_sitemap',
    'exp+touch-grass://expo-development-client/?url=http%3A%2F%2F10.0.0.5%3A8081%2Ffilters',
  ]) {
    assert.equal(redirectSystemPath({ path, initial: true }), '/', path);
    assert.equal(redirectSystemPath({ path, initial: false }), null, path);
  }
});

test('opens Facebook in the app only during a login', () => {
  for (const url of ['https://m.facebook.com/login.php', 'https://www.facebook.com/checkpoint/']) {
    assert.equal(whereToOpen(url, true), 'in-app');
    assert.equal(whereToOpen(url, false), 'browser');
  }
  assert.equal(whereToOpen('https://notfacebook.com/', true), 'browser');
  assert.equal(whereToOpen('http://www.facebook.com/', true), 'browser');
});

test('tells the app whether the user is logging in', () => {
  const off = { blockReels: false, allowReelsFromFriends: false, followingOnly: false };
  const loggedOut = browser(off, new Map(), 'x=1');
  loggedOut.load('/');
  assert.deepEqual(loggedOut.login(), ['login:yes']);

  // Logging in does not always load a new page.
  loggedOut.context().document.cookie = 'x=1; ds_user_id=42';
  loggedOut.push('/accounts/onetap/');
  loggedOut.push('/');
  assert.deepEqual(loggedOut.login(), ['login:yes', 'login:no']);

  // An expired session can leave its cookie behind.
  const expired = browser(off);
  expired.load('/accounts/login/');
  assert.deepEqual(expired.login(), ['login:yes']);
  expired.load('/accounts/edit/');
  assert.deepEqual(expired.login(), ['login:no']);
});

test('signs Android release builds with the key of the user, and debug builds with the debug key', () => {
  const { addReleaseSigning } = releaseSigning;
  assert.ok(JSON.parse(readFileSync('app.json', 'utf8')).expo.plugins.includes('./plugins/with-release-signing'));
  const template = execFileSync(
    'tar',
    ['-xzOf', 'node_modules/expo/template.tgz', 'package/android/app/build.gradle'],
    { encoding: 'utf8' },
  );
  const signed = addReleaseSigning(template);
  const buildTypes = signed.slice(signed.indexOf('buildTypes {'));
  assert.deepEqual(buildTypes.match(/\w+ \{|signingConfigs\.\w+/g).slice(0, 5), [
    'buildTypes {',
    'debug {',
    'signingConfigs.debug',
    'release {',
    'signingConfigs.release',
  ]);
  // Without a key, a release build must stop and not fall back to another one.
  assert.match(signed, /if \(!hasReleaseKey && .+\) \{\s+throw new GradleException\("There is no key/);
  assert.equal(addReleaseSigning(signed), signed);
  assert.throws(() => addReleaseSigning(''), /with-release-signing/);
  assert.throws(() => addReleaseSigning(template.replace('// Caution!', '//')), /with-release-signing/);
  // Two places to change are as unexpected as none.
  assert.throws(() => addReleaseSigning(template + template), /with-release-signing/);
});

const MINUTE = 60_000;
const NOON = new Date(2026, 2, 3, 12).getTime();
const limitsOf = (instagram, reels, allowIgnoreForDay = true) => ({ limits: { instagram, reels }, allowIgnoreForDay });
/** Usage of today, in minutes. */
const usedToday = (instagram, reels = 0, now = NOON) => {
  const used = { instagram: instagram * MINUTE, reels: reels * MINUTE };
  return { ...readUsage(null, now), used };
};

test('screen time without saved data, or with broken data, has no limits and no use', () => {
  const settings = limitsOf(null, null);
  const usage = {
    day: dayOf(NOON),
    used: { instagram: 0, reels: 0 },
    ignoredUntil: { instagram: null, reels: null },
    ignoredToday: { instagram: false, reels: false },
  };
  for (const text of [null, '', '{', 'null', '[]', '5', '"x"', '{"limits":5,"used":null}']) {
    assert.deepEqual(readSettings(text), settings, String(text));
    assert.deepEqual(readUsage(text, NOON), usage, String(text));
  }
  // One broken field does not lose the others.
  const limits = { instagram: 30, reels: -5 };
  assert.deepEqual(readSettings(JSON.stringify({ limits, allowIgnoreForDay: 'no' })), limitsOf(30, null));
  assert.deepEqual(readSettings(JSON.stringify(limitsOf(5, 10, false))), limitsOf(5, 10, false));
  const saved = {
    day: dayOf(NOON),
    used: { instagram: 7000, reels: 'x' },
    ignoredUntil: { instagram: 'x', reels: NOON },
    ignoredToday: { instagram: 1, reels: true },
  };
  assert.deepEqual(readUsage(JSON.stringify(saved), NOON), {
    ...usage,
    used: { instagram: 7000, reels: 0 },
    ignoredUntil: { instagram: null, reels: NOON },
    ignoredToday: { instagram: false, reels: true },
  });
});

test('screen time and ignored limits start again at midnight on the phone, also when the clock changes', () => {
  const { TZ } = process.env;
  try {
    // Days of 24, 23 and 25 hours, and places where the date in London is another one.
    for (const [zone, year, month, date, hours] of [
      ['Europe/London', 2026, 2, 3, 24],
      ['Europe/London', 2026, 2, 29, 23],
      ['Europe/London', 2026, 9, 25, 25],
      ['Pacific/Auckland', 2026, 2, 3, 24],
      ['America/Los_Angeles', 2026, 2, 3, 24],
    ]) {
      process.env.TZ = zone;
      const start = new Date(year, month, date).getTime();
      const midnight = new Date(year, month, date + 1).getTime();
      assert.equal((midnight - start) / (60 * MINUTE), hours, zone);
      const settings = limitsOf(5, 5);
      let usage = usedToday(10, 10, start);
      assert.equal(usage.day, `${year}-${String(month + 1).padStart(2, '0')}-${String(date).padStart(2, '0')}`);
      usage = ignore(usage, 'instagram', 'today', start);
      assert.equal(forToday(usage, midnight - 1), usage);
      assert.equal(isOver('instagram', settings, usage, midnight - 1), false);
      assert.equal(isOver('reels', settings, usage, midnight - 1), true);
      assert.equal(isOver('reels', settings, usage, midnight), false);
      assert.deepEqual(forToday(usage, midnight), readUsage(null, midnight));
      assert.deepEqual(addTime(usage, ['instagram'], 1000, midnight).used, { instagram: 1000, reels: 0 });
    }
  } finally {
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  }
});

test('adds time only to the limits that count, and never a jump', () => {
  const usage = usedToday(1, 1);
  const add = (counted, elapsed) => addTime(usage, counted, elapsed, NOON).used;
  assert.deepEqual(add(['instagram', 'reels'], 1000), { instagram: 61_000, reels: 61_000 });
  assert.deepEqual(add(['instagram'], 1000), { instagram: 61_000, reels: 60_000 });
  assert.deepEqual(add([], 1000), usage.used);
  assert.deepEqual(add(['instagram'], -1000), usage.used);
  // The phone was asleep.
  assert.deepEqual(add(['instagram'], 60 * MINUTE), { instagram: 65_000, reels: 60_000 });
});

test('a limit runs out at its time, and never without a limit', () => {
  assert.equal(isOver('instagram', limitsOf(5, null), usedToday(4.99), NOON), false);
  assert.equal(isOver('instagram', limitsOf(5, null), usedToday(5), NOON), true);
  assert.equal(isOver('reels', limitsOf(5, null), usedToday(600, 600), NOON), false);

  assert.equal(coverFor({ instagram: true, reels: true }, true), 'instagram');
  assert.equal(coverFor({ instagram: true, reels: false }, false), 'instagram');
  assert.equal(coverFor({ instagram: false, reels: true }, true), 'reels');
  assert.equal(coverFor({ instagram: false, reels: true }, false), null);
  assert.equal(coverFor({ instagram: false, reels: false }, true), null);
});

test('ignoring a limit for 5 minutes ends after 5 minutes, and is only for that limit', () => {
  const settings = limitsOf(5, 5);
  const usage = ignore(usedToday(10, 10), 'reels', 'five-minutes', NOON);
  assert.equal(isOver('reels', settings, usage, NOON), false);
  assert.equal(isOver('instagram', settings, usage, NOON), true);
  assert.equal(isOver('reels', settings, usage, NOON + 5 * MINUTE - 1), false);
  assert.equal(isOver('reels', settings, usage, NOON + 5 * MINUTE), true);
  // Moving the clock back does not make it longer.
  assert.equal(isOver('reels', settings, usage, NOON - MINUTE), true);
  assert.equal(isOver('reels', settings, clearIgnores(usage, 'instagram'), NOON), false);
  assert.equal(isOver('reels', settings, clearIgnores(usage, 'reels'), NOON), true);
});

test('ignoring a limit for today works only while the settings allow it', () => {
  const usage = ignore(usedToday(10, 10), 'instagram', 'today', NOON);
  assert.equal(isOver('instagram', limitsOf(5, 5), usage, NOON + 60 * MINUTE), false);
  assert.equal(isOver('reels', limitsOf(5, 5), usage, NOON), true);
  assert.equal(isOver('instagram', limitsOf(5, 5, false), usage, NOON), true);
  assert.equal(isOver('instagram', limitsOf(5, 5), clearIgnores(usage, 'instagram'), NOON), true);

  // Not allowing it keeps an ignore of 5 minutes.
  const both = clearDayIgnores(ignore(usage, 'reels', 'five-minutes', NOON));
  assert.equal(isOver('instagram', limitsOf(5, 5), both, NOON), true);
  assert.equal(isOver('reels', limitsOf(5, 5), both, NOON), false);
});

test('writes time in hours and minutes', () => {
  const texts = [0, 0.99, 34, 60, 90, 180].map((minutes) => formatTime(minutes * MINUTE));
  assert.deepEqual(texts, ['0 min', '0 min', '34 min', '1 h', '1 h 30 min', '3 h']);
});
