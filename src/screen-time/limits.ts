/*
 * The rules of the screen time limits. Nothing here reads the clock or storage: every function gets the
 * time, so that the tests can run it in Node. `store.ts` does the rest.
 */

/** `instagram` is everything on Instagram's website in this app, reels included. */
export type Limit = 'instagram' | 'reels';

export type ScreenTimeSettings = {
  /** Minutes a day. Without a limit it is null. */
  limits: Record<Limit, number | null>;
  /** Whether a limit that ran out can be ignored for the rest of the day. */
  allowIgnoreForDay: boolean;
};

/** One day of use. Ignoring a limit is part of it, so that it ends at midnight too. */
export type Usage = {
  /** The local date, as YYYY-MM-DD. */
  day: string;
  /** Milliseconds. */
  used: Record<Limit, number>;
  /** When ignoring for 5 minutes ends, as a time of the phone's clock. */
  ignoredUntil: Record<Limit, number | null>;
  ignoredToday: Record<Limit, boolean>;
};

const MINUTE = 60_000;
const SHORT_IGNORE = 5 * MINUTE;
/** The most time to add at once. More means that the app was suspended in between. */
const MOST_ELAPSED = 5000;

/** The limits to choose from, in minutes. */
export const LIMIT_CHOICES = [null, 5, 10, 15, 30, 45, 60, 90, 120, 180];

/** The fields of saved data. Broken data has none. */
function parse(text: string | null): Record<string, any> {
  try {
    return JSON.parse(text ?? '{}') ?? {};
  } catch {
    return {};
  }
}

const isPositive = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export function readSettings(text: string | null): ScreenTimeSettings {
  const { limits, allowIgnoreForDay } = parse(text);
  const read = (limit: Limit) => (isPositive(limits?.[limit]) ? limits[limit] : null);
  return {
    limits: { instagram: read('instagram'), reels: read('reels') },
    allowIgnoreForDay: typeof allowIgnoreForDay === 'boolean' ? allowIgnoreForDay : true,
  };
}

export function readUsage(text: string | null, now: number): Usage {
  const { day, used, ignoredUntil, ignoredToday } = parse(text);
  const time = (value: unknown) => (isPositive(value) ? value : null);
  return forToday(
    {
      day: typeof day === 'string' ? day : '',
      used: { instagram: time(used?.instagram) ?? 0, reels: time(used?.reels) ?? 0 },
      ignoredUntil: { instagram: time(ignoredUntil?.instagram), reels: time(ignoredUntil?.reels) },
      ignoredToday: {
        instagram: ignoredToday?.instagram === true,
        reels: ignoredToday?.reels === true,
      },
    },
    now,
  );
}

/** The date on the phone. `toISOString` would give the one in London. */
export function dayOf(now: number): string {
  const date = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The same object, or an empty one if that was for another day. */
export function forToday(usage: Usage, now: number): Usage {
  const day = dayOf(now);
  if (usage.day === day) return usage;
  return {
    day,
    used: { instagram: 0, reels: 0 },
    ignoredUntil: { instagram: null, reels: null },
    ignoredToday: { instagram: false, reels: false },
  };
}

/** Adds time to each of the limits in `counted`. */
export function addTime(usage: Usage, counted: Limit[], elapsed: number, now: number): Usage {
  const today = forToday(usage, now);
  const time = Math.min(Math.max(elapsed, 0), MOST_ELAPSED);
  if (!counted.length || !time) return today;
  const used = { ...today.used };
  for (const limit of counted) used[limit] += time;
  return { ...today, used };
}

/** Whether a limit has run out and is not ignored. */
export function isOver(limit: Limit, settings: ScreenTimeSettings, usage: Usage, now: number) {
  const today = forToday(usage, now);
  const minutes = settings.limits[limit];
  if (minutes === null || today.used[limit] < minutes * MINUTE) return false;
  if (settings.allowIgnoreForDay && today.ignoredToday[limit]) return false;
  // If the clock was moved back, more than 5 minutes can be left. Do not wait for those.
  const left = (today.ignoredUntil[limit] ?? 0) - now;
  return left <= 0 || left > SHORT_IGNORE;
}

/** Which limit covers the page. The one for all of Instagram comes first. */
export function coverFor(over: Record<Limit, boolean>, inReels: boolean): Limit | null {
  if (over.instagram) return 'instagram';
  return over.reels && inReels ? 'reels' : null;
}

export function ignore(
  usage: Usage,
  limit: Limit,
  howLong: 'five-minutes' | 'today',
  now: number,
): Usage {
  const today = forToday(usage, now);
  if (howLong === 'today') {
    return { ...today, ignoredToday: { ...today.ignoredToday, [limit]: true } };
  }
  return { ...today, ignoredUntil: { ...today.ignoredUntil, [limit]: now + SHORT_IGNORE } };
}

export function clearIgnores(usage: Usage, limit: Limit): Usage {
  return {
    ...usage,
    ignoredUntil: { ...usage.ignoredUntil, [limit]: null },
    ignoredToday: { ...usage.ignoredToday, [limit]: false },
  };
}

export function clearDayIgnores(usage: Usage): Usage {
  return { ...usage, ignoredToday: { instagram: false, reels: false } };
}

/** Such as "34 min" or "1 h 30 min". */
export function formatTime(ms: number): string {
  const minutes = Math.floor(ms / MINUTE);
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}
