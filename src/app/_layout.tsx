import { Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';

import { darkTheme, lightTheme } from '@/theme';

// If a link starts the app in the settings, this opens Instagram underneath, so that Done has somewhere
// to go.
export const unstable_settings = { anchor: 'index' };

export default function RootLayout() {
  const theme = useColorScheme() === 'dark' ? darkTheme : lightTheme;
  return (
    <ThemeProvider value={theme}>
      <StatusBar style="auto" />
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Touch Grass' }} />
        {/* A modal, so Instagram stays loaded underneath. */}
        <Stack.Screen
          name="settings"
          // The settings have their own header, with a way back to their menu.
          options={{ presentation: 'modal', headerShown: false }}
        />
      </Stack>
    </ThemeProvider>
  );
}
