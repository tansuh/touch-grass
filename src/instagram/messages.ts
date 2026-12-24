/** What the page script tells the app. */

/** Starts the messages sent when a filter may not be working. A short code follows. */
export const PROBLEM_PREFIX = 'filter-problem:';

/** Sent when a page load or navigation changes whether the user is logging in. */
export const LOGIN_STARTED = 'login:yes';
export const LOGIN_ENDED = 'login:no';

/** Sent once per page load, when the page can be used but may still be loading pictures. */
export const PAGE_READY = 'page:ready';

/** Sent when a page has loaded: whether it leaves its background to the browser. */
export const PLAIN_PAGE = 'page:plain';
export const COLORED_PAGE = 'page:colored';
