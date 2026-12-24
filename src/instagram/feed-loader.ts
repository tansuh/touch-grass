/*
 * Loads the home feed ahead of the page, inside instagram.com. It is part of `page-script.ts`.
 *
 * Instagram asks for the next posts only near the end of the list. If the filters hide most of them,
 * the user would wait for one request after another. So this keeps asking in the background until
 * there are enough posts that the filters allow, and answers the page's own requests with those. A
 * request that has nothing to see yet waits here until there is something, or until the feed ends.
 */

export type PageInfo = { has_next_page: boolean; end_cursor?: string | null };
type Position = string | null;
type Variables = Record<string, unknown>;

/** One reply from Instagram. `Feed` is the list of posts in it. */
type Reply<Feed> = {
  root: unknown;
  feed: Feed;
  info: PageInfo;
  /** Data on other lines of the reply, and what separates the lines. */
  extras: unknown[];
  separator: string;
  shown: number;
};
/** What a request of the page gets. A failed one has no `text`. */
type Answer = { type: 'load' | 'error' | 'abort'; status: number; text: string; headers: string; url: string };
type Request = { method: string; url: string; isAsync: boolean; headers: [string, string][] };

/** The feed from one position on. */
type Stream<Feed> = {
  /** The position that the page asks for next. */
  expects: Position;
  /** The position to ask Instagram for next. */
  next: Position;
  replies: Reply<Feed>[];
  /** Posts to see in `replies`. */
  shown: number;
  /** Replies in a row without anything to see. */
  blocked: number;
  /** Replies in a row without anything from followed accounts. */
  empty: number;
  /** Whether the feed ended, or has only blocked posts for too long. */
  isDone: boolean;
  /** After a failure, wait until the page asks again. */
  isPaused: boolean;
  isLoading: boolean;
  /** Requests of the page that have no answer yet. */
  held: Set<XMLHttpRequest>;
};

type Options<Feed> = {
  mostBlocked: number;
  /** Finds the list of posts in a reply. */
  findFeed(root: unknown): Feed | null;
  /** How many posts of a reply can be seen, and whether the feed of followed accounts goes on. */
  judge(feed: Feed): { shown: number; isEmpty: boolean };
  /** Replies in a row that already had nothing to see when a stream starts. */
  countBefore(): { blocked: number; empty: number };
  /** Whether the user is looking at the homepage. */
  isActive(): boolean;
  /** Called when there may be posts ready. See `isReady`. */
  onChange(): void;
};

/** How many posts to have ready. */
const ENOUGH = 8;
/** How many requests in a minute to send quickly. After that, leave time between them. */
const MOST_QUICK_REQUESTS = 30;
const SLOW_GAP = 2000;
const TIMEOUT = 20_000;
/** Stands in for a reply in the text that the page reads. `open` turns it into the data. */
const tokenFor = (id: number) => `{"touchGrassFeed":${id}}`;
const TOKEN = /^\s*\{"touchGrassFeed":(\d+)\}\s*$/;

export function createFeedLoader<Feed extends { edges: unknown[]; page_info?: PageInfo | null }>({
  mostBlocked,
  findFeed,
  judge,
  countBefore,
  isActive,
  onChange,
}: Options<Feed>) {
  // The page's own code, or that of these filters, may replace these later.
  const { open, send, abort, setRequestHeader } = XMLHttpRequest.prototype;
  const parse = JSON.parse;

  const requests = new WeakMap<XMLHttpRequest, Request>();
  let template: { request: Request; withCredentials: boolean; body: string; variables: Variables } | null = null;
  let stream: Stream<Feed> | null = null;
  let requestTimes: number[] = [];
  let delivered: {
    id: number;
    root: unknown;
    feed: Feed;
    /** How many replies were put together. */
    count: number;
    isRead: boolean;
    /** Whether the feed started over since the page asked for this. */
    isOld: boolean;
  }[] = [];
  let lastId = 0;

  const FAKED = [
    'readyState', 'status', 'statusText', 'responseText', 'response', 'responseURL',
    'getResponseHeader', 'getAllResponseHeaders', 'abort',
  ];
  // Remember how the page sends its requests, to send the same ones.
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    for (const stream of streams) stream.held.delete(this);
    for (const name of FAKED) delete (this as unknown as Record<string, unknown>)[name];
    const [method, url, isAsync = true] = args;
    requests.set(this, { method: String(method), url: String(url), isAsync: !!isAsync, headers: [] });
    return (open as (...all: unknown[]) => void).apply(this, args);
  } as typeof open;
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    requests.get(this)?.headers.push([name, value]);
    return setRequestHeader.call(this, name, value);
  };

  /** Streams that still have requests to answer, and the current one. */
  const streams = new Set<Stream<Feed>>();

  function startStream(expects: Position, next: Position) {
    const { blocked, empty } = countBefore();
    stream = {
      expects, next, blocked, empty,
      replies: [], shown: 0, isDone: false, isPaused: false, isLoading: false, held: new Set(),
    };
    for (const old of streams) if (!old.held.size) streams.delete(old);
    streams.add(stream);
    return stream;
  }

  /** Reads a reply, which can have more data on lines of its own, such as where the next page starts. */
  function readReply(text: string): Reply<Feed> | null {
    try {
      const lines = text.split('\n').filter((line) => line.trim()).map((line) => parse(line));
      const index = lines.findIndex((line) => findFeed(line));
      if (index < 0) return null;
      const feed = findFeed(lines[index])!;
      const extras = lines.filter((_, other) => other !== index);
      // Posts that come one by one belong to a place in this reply, so they cannot be put together.
      if (!Array.isArray(feed.edges) || extras.some((extra) => extra?.path?.includes('edges'))) return null;
      const info = feed.page_info ?? extras.find((extra) => extra?.data?.page_info)?.data.page_info;
      if (!info) return null;
      const separator = text.includes('\r\n') ? '\r\n' : '\n';
      return { root: lines[index], feed, info, extras, separator, shown: judge(feed).shown };
    } catch {
      return null;
    }
  }

  function answer(request: XMLHttpRequest, { type, status, text, headers, url }: Answer) {
    const values: Record<string, unknown> = {
      readyState: 4,
      status,
      statusText: '',
      responseText: text,
      response: text,
      responseURL: url,
      getAllResponseHeaders: () => headers,
      getResponseHeader: (name: string) => {
        const line = headers.split('\r\n').find((one) => one.toLowerCase().startsWith(`${name.toLowerCase()}:`));
        return line ? line.slice(name.length + 1).trim() : null;
      },
    };
    for (const [name, value] of Object.entries(values)) {
      Object.defineProperty(request, name, { configurable: true, value });
    }
    delete (request as { abort?: unknown }).abort;
    request.dispatchEvent(new Event('readystatechange'));
    for (const name of [type, 'loadend']) request.dispatchEvent(new ProgressEvent(name));
  }

  function answerAll(from: Stream<Feed>, reply: Answer) {
    const held = Array.from(from.held);
    from.held.clear();
    for (const request of held) answer(request, reply);
  }

  let lastReply = { headers: '', url: '' };

  /** Whether there is an answer. A feed that started over must not keep loading for an old request. */
  const hasAnswer = (from: Stream<Feed>) =>
    from.shown > 0 || from.isDone || (from !== stream && from.replies.length > 0);

  /** Answers the page with everything up to the last post to see. Blocked ones after it can still wait. */
  function deliver(from: Stream<Feed>) {
    if (!from.held.size || !hasAnswer(from)) return;
    let count = from.replies.length;
    if (from.shown) while (!from.replies[count - 1].shown) count--;
    const taken = from.replies.splice(0, count);
    const last = taken[taken.length - 1];
    if (!last) {
      // The page asks again after the end.
      from.isDone = false;
      return;
    }
    last.feed.edges = taken.flatMap(({ feed }) => feed.edges);
    last.info.has_next_page = !from.isDone || from.replies.length > 0;
    from.expects = last.info.end_cursor ?? null;
    from.shown = 0;
    const id = ++lastId;
    // The page may read the same text again, but not much later.
    const { root, feed } = last;
    delivered = [...delivered.slice(-2), { id, root, feed, count, isRead: false, isOld: from !== stream }];
    const text = [tokenFor(id), ...last.extras.map((extra) => JSON.stringify(extra))].join(last.separator);
    answerAll(from, { type: 'load', status: 200, text, ...lastReply });
  }

  function fail(from: Stream<Feed>, reply: Answer) {
    from.isPaused = true;
    answerAll(from, reply);
  }

  function load(from: Stream<Feed>) {
    const { request, withCredentials, body, variables } = template!;
    from.isLoading = true;
    requestTimes.push(Date.now());
    const own = new XMLHttpRequest();
    open.call(own, request.method, request.url, true);
    for (const [name, value] of request.headers) setRequestHeader.call(own, name, value);
    own.withCredentials = withCredentials;
    own.timeout = TIMEOUT;
    const isOver = (type: 'load' | 'error') => {
      from.isLoading = false;
      const headers = own.getAllResponseHeaders() || '';
      const reply = { type, status: own.status, text: own.responseText, headers, url: own.responseURL };
      const read = type === 'load' && own.status === 200 ? readReply(own.responseText) : null;
      // The page knows best what to do with anything else.
      if (!read) {
        fail(from, reply);
        return;
      }
      lastReply = { headers, url: own.responseURL };
      const { isEmpty } = judge(read.feed);
      const position = read.info.end_cursor;
      from.replies.push(read);
      from.shown += read.shown;
      from.blocked = read.shown ? 0 : from.blocked + 1;
      from.empty = isEmpty ? from.empty + 1 : 0;
      from.isDone =
        !read.info.has_next_page ||
        !position ||
        position === from.next ||
        from.blocked >= mostBlocked ||
        from.empty > 1;
      from.next = position ?? null;
      onChange();
      pump(from);
    };
    own.onload = () => isOver('load');
    own.onerror = own.ontimeout = () => isOver('error');
    const params = new URLSearchParams(body);
    params.set('variables', JSON.stringify({ ...variables, after: from.next }));
    send.call(own, params.toString());
  }

  /** Does what there is to do next. It can be called at any time. */
  function pump(from: Stream<Feed>) {
    if (from.held.size && hasAnswer(from)) {
      // A real reply never arrives while the request is being sent.
      setTimeout(() => {
        deliver(from);
        pump(from);
      }, 0);
      return;
    }
    if (from.isLoading || from.isDone || from.isPaused || !template) return;
    if (!from.held.size && (from !== stream || from.shown >= ENOUGH || !isActive())) return;
    const now = Date.now();
    requestTimes = requestTimes.filter((time) => now - time < 60_000);
    const last = requestTimes[requestTimes.length - 1] ?? 0;
    const wait = requestTimes.length < MOST_QUICK_REQUESTS ? 0 : last + SLOW_GAP - now;
    if (wait <= 0) {
      load(from);
      return;
    }
    from.isLoading = true;
    setTimeout(() => {
      from.isLoading = false;
      pump(from);
    }, wait);
  }

  return {
    /**
     * Takes over a request of the page for more posts, which must then not be sent. `after` is the
     * position that the page asked for, and `variables` has the one to ask Instagram for.
     */
    take(request: XMLHttpRequest, body: string, variables: Variables, after: Position) {
      const sent = requests.get(request);
      if (!sent?.isAsync || !/^post$/i.test(sent.method) || !/^(text)?$/.test(request.responseType)) return false;
      template = { request: sent, withCredentials: request.withCredentials, body, variables };
      const from =
        stream && stream.expects === after ? stream : startStream(after, variables.after as Position);
      from.held.add(request);
      from.isPaused = false;
      request.abort = () => {
        if (from.held.delete(request)) {
          answer(request, { type: 'abort', status: 0, text: '', headers: '', url: '' });
        } else abort.call(request);
      };
      pump(from);
      return true;
    },
    /** Starts to load what comes after a feed from the top. This needs an earlier request to copy. */
    start(after: Position, next: Position) {
      pump(startStream(after, next));
      return true;
    },
    canStart: () => !!template,
    /** Forgets what was loaded, as the feed starts over. Requests that wait still get their answer. */
    stop() {
      const old = stream;
      stream = null;
      if (old) pump(old);
    },
    /** Goes on after the user was on another page. */
    resume() {
      if (stream) pump(stream);
    },
    /** Returns the data for a text that the page got from here. */
    open(text: unknown) {
      // Most texts are long, so look at the start first.
      if (typeof text !== 'string' || text.length > 100) return null;
      const id = Number(TOKEN.exec(text)?.[1]);
      return delivered.find((one) => one.id === id) ?? null;
    },
    /** Whether the next request of the page gets posts to see at once. */
    isReady: () => !!stream && stream.shown > 0,
    /** Whether the page is waiting for an answer. */
    isHolding: () => !!stream && stream.held.size > 0,
  };
}
