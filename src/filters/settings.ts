import Storage from 'expo-sqlite/kv-store';
import { useSyncExternalStore } from 'react';

export type FilterSettings = {
  /** Block the endless Reels feed. */
  blockReels: boolean;
  /** While Reels are blocked, still allow single reels sent by friends. */
  allowReelsFromFriends: boolean;
  /** Only show content from accounts the user follows. */
  followingOnly: boolean;
  /** Hide posts from accounts with a verified mark, also when the user follows them. */
  blockVerified: boolean;
};

const STORAGE_KEY = 'filter-settings';
const INTRO_KEY = 'filter-intro-done';

const DEFAULTS: FilterSettings = {
  blockReels: true,
  allowReelsFromFriends: true,
  followingOnly: false,
  blockVerified: false,
};

function load(): FilterSettings {
  const settings = { ...DEFAULTS };
  try {
    const saved = JSON.parse(Storage.getItemSync(STORAGE_KEY) ?? '{}');
    for (const key of Object.keys(DEFAULTS) as (keyof FilterSettings)[]) {
      if (typeof saved?.[key] === 'boolean') settings[key] = saved[key];
    }
  } catch (error) {
    console.warn('Could not read saved filters, using defaults', error);
  }
  return settings;
}

let current: FilterSettings | undefined;
const listeners = new Set<() => void>();

export function getFilterSettings(): FilterSettings {
  return (current ??= load());
}

export function setFilter(key: keyof FilterSettings, value: boolean) {
  const next = { ...getFilterSettings(), [key]: value };
  Storage.setItemSync(STORAGE_KEY, JSON.stringify(next));
  current = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFilterSettings(): FilterSettings {
  return useSyncExternalStore(subscribe, getFilterSettings);
}

/** Whether the user has been through the filters once, which the app asks before showing Instagram. */
export function isIntroDone(): boolean {
  return Storage.getItemSync(INTRO_KEY) === 'true';
}

export function finishIntro() {
  Storage.setItemSync(INTRO_KEY, 'true');
}
