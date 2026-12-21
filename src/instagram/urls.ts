export const INSTAGRAM_URL = 'https://www.instagram.com/';

/**
 * Decides where a top-level page opens:
 * - `in-app`: Instagram itself, and Facebook while logging in, because Instagram can log in through
 *   it. No filters run there. Facebook does not document which pages a login can go through, such as
 *   security checks, so this depends on the login and not on a list of addresses.
 * - `browser`: any other website, including Instagram's redirect page for outside links
 * - `block`: anything else, such as `instagram://` links that would open the official app
 */
export function whereToOpen(url: string, loggingIn = false): 'in-app' | 'browser' | 'block' {
  if (url === 'about:blank') return 'in-app';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'block';
  }
  if (parsed.protocol === 'http:') return 'browser';
  if (parsed.protocol !== 'https:') return 'block';
  if (parsed.hostname === 'l.instagram.com') return 'browser';
  if (/(^|\.)facebook\.com$/.test(parsed.hostname)) return loggingIn ? 'in-app' : 'browser';
  return /(^|\.)instagram\.com$/.test(parsed.hostname) ? 'in-app' : 'browser';
}
