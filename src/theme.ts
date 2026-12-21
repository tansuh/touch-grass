import { DarkTheme, DefaultTheme } from 'expo-router';

/** The icon's green. White text on it is readable in both light and dark mode. */
export const BRAND_GREEN = '#1F7A4D';

export const lightTheme = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, primary: BRAND_GREEN },
};

/** Text and icons need a lighter green to be readable on black. */
export const darkTheme = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, primary: '#6FD39B' },
};
