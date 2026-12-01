// Appearance preferences (color mode, language, text size, reduced motion) persisted in one
// preferences file, following the DraftStore pattern: initialized from EntryAbility, read once
// at startup, written on every change.

import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';

const PREFS_NAME: string = 'kettu-appearance';

export const APPEARANCE_KEY_THEME: string = 'theme';
export const APPEARANCE_KEY_LANGUAGE: string = 'language';
export const APPEARANCE_KEY_TEXT_SIZE_INDEX: string = 'textSizeIndex';
export const APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM: string = 'textSizeFollowsSystem';
export const APPEARANCE_KEY_REDUCE_MOTION: string = 'reduceMotion';

export interface AppearancePreferences {
  theme: string;
  language: string;
  textSizeIndex: number;
  textSizeFollowsSystem: boolean;
  reduceMotion: boolean;
}

const DEFAULT_PREFS: AppearancePreferences = {
  theme: 'system',
  language: 'system',
  textSizeIndex: 2,
  textSizeFollowsSystem: true,
  reduceMotion: false,
};

let storage: preferences.Preferences | undefined;

export function initializeAppearancePrefs(context: common.Context): void {
  try {
    storage = preferences.getPreferencesSync(context, { name: PREFS_NAME });
  } catch {
    storage = undefined;
  }
}

export function loadAppearancePrefs(): AppearancePreferences {
  if (storage === undefined) {
    return DEFAULT_PREFS;
  }
  return {
    theme: readString(APPEARANCE_KEY_THEME, DEFAULT_PREFS.theme),
    language: readString(APPEARANCE_KEY_LANGUAGE, DEFAULT_PREFS.language),
    textSizeIndex: readNumber(APPEARANCE_KEY_TEXT_SIZE_INDEX, DEFAULT_PREFS.textSizeIndex),
    textSizeFollowsSystem: readBoolean(APPEARANCE_KEY_TEXT_SIZE_FOLLOWS_SYSTEM, DEFAULT_PREFS.textSizeFollowsSystem),
    reduceMotion: readBoolean(APPEARANCE_KEY_REDUCE_MOTION, DEFAULT_PREFS.reduceMotion),
  };
}

export function writeAppearancePref(key: string, value: string | number | boolean): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.putSync(key, value);
    void storage.flush().catch((): void => {});
  } catch {
    // A lost appearance write only costs the change across a restart.
  }
}

function readString(key: string, fallback: string): string {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'string' ? value : fallback;
}

function readNumber(key: string, fallback: number): number {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'number' ? value : fallback;
}

function readBoolean(key: string, fallback: boolean): boolean {
  const value = storage?.getSync(key, fallback);
  return typeof value === 'boolean' ? value : fallback;
}
