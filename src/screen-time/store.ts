import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import {
  addTime,
  clearDayIgnores,
  clearIgnores,
  forToday,
  ignore,
  isOver,
  readSettings,
  readUsage,
  type Limit,
  type ScreenTimeSettings,
  type Usage,
} from '@/screen-time/limits';

const SETTINGS_KEY = 'screen-time-settings';
const USAGE_KEY = 'screen-time-usage';
const TICK = 1000;
/** How much counted time can be lost if the phone stops the app. */
const SAVE_EVERY = 5000;

type Over = Record<Limit, boolean>;
type State = { settings: ScreenTimeSettings; usage: Usage; over: Over };

let current: State | undefined;
const listeners = new Set<() => void>();

function read(key: string) {
  try {
    return Storage.getItemSync(key);
  } catch (error) {
    console.warn('Could not read saved screen time, using defaults', error);
    return null;
  }
}

// A full disk must not stop the app, as the clock saves too.
function save(key: string, value: object) {
  try {
    Storage.setItemSync(key, JSON.stringify(value));
  } catch (error) {
    console.warn('Could not save screen time', error);
  }
}

const findOver = (settings: ScreenTimeSettings, usage: Usage, now: number): Over => ({
  instagram: isOver('instagram', settings, usage, now),
  reels: isOver('reels', settings, usage, now),
});

function getState(): State {
  if (!current) {
    const now = Date.now();
    const settings = readSettings(read(SETTINGS_KEY));
    const usage = readUsage(read(USAGE_KEY), now);
    current = { settings, usage, over: findOver(settings, usage, now) };
  }
  return current;
}

function update(settings: ScreenTimeSettings, usage: Usage, now: number) {
  const old = getState().over;
  const next = findOver(settings, usage, now);
  // Keep the same object while nothing changes, so that the web view's screen is not drawn every second.
  const isSame = old.instagram === next.instagram && old.reels === next.reels;
  current = { settings, usage, over: isSame ? old : next };
  listeners.forEach((listener) => listener());
}

function change(settings: ScreenTimeSettings, usage: Usage, now: number) {
  update(settings, usage, now);
  save(SETTINGS_KEY, settings);
  save(USAGE_KEY, usage);
}

/** A new limit also applies if the old one was being ignored. */
export function setLimit(limit: Limit, minutes: number | null) {
  const { settings, usage } = getState();
  if (settings.limits[limit] === minutes) return;
  const now = Date.now();
  const limits = { ...settings.limits, [limit]: minutes };
  change({ ...settings, limits }, clearIgnores(forToday(usage, now), limit), now);
}

/** Switching this off also ends ignoring for today, and switching it on again does not bring that back. */
export function setAllowIgnoreForDay(allowIgnoreForDay: boolean) {
  const { settings, usage } = getState();
  const now = Date.now();
  const today = forToday(usage, now);
  change({ ...settings, allowIgnoreForDay }, allowIgnoreForDay ? today : clearDayIgnores(today), now);
}

export function ignoreLimit(limit: Limit, howLong: 'five-minutes' | 'today') {
  const { settings, usage } = getState();
  const now = Date.now();
  const next = ignore(usage, limit, howLong, now);
  update(settings, next, now);
  save(USAGE_KEY, next);
}

/**
 * Counts time towards the limits in `counted` until the returned function is called. Without any, it
 * still notices midnight and the end of ignoring for 5 minutes.
 */
export function startClock(counted: Limit[]) {
  // Not the time of day, which the user can change.
  let last = performance.now();
  let unsaved = 0;

  const saveUsage = () => {
    unsaved = 0;
    save(USAGE_KEY, getState().usage);
  };
  const count = () => {
    const elapsed = performance.now() - last;
    last += elapsed;
    const active = AppState.currentState === 'active' ? counted : [];
    const { settings, usage } = getState();
    const now = Date.now();
    update(settings, addTime(usage, active, elapsed, now), now);
    if (active.length) unsaved += elapsed;
    if (unsaved >= SAVE_EVERY) saveUsage();
  };

  count();
  const timer = setInterval(count, TICK);
  // The phone can suspend the app in between, so leave that time out.
  const subscription = AppState.addEventListener('change', () => {
    last = performance.now();
    saveUsage();
  });
  return () => {
    clearInterval(timer);
    subscription.remove();
    count();
    saveUsage();
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useScreenTimeSettings = () =>
  useSyncExternalStore(subscribe, () => getState().settings);
export const useUsage = () => useSyncExternalStore(subscribe, () => getState().usage);
/** Which limits have run out and are not ignored. */
export const useOver = () => useSyncExternalStore(subscribe, () => getState().over);
