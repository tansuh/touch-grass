import { router, Stack, ThemeProvider } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useColorScheme } from 'react-native';

import { TextButton } from '@/text-button';
import { darkTheme, lightTheme } from '@/theme';

// If a link starts the app on the filters, this opens Instagram underneath, so that Done has somewhere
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
          name="filters"
          options={{
            title: 'Filters',
            presentation: 'modal',
            headerRight: () => <TextButton inHeader title="Done" onPress={() => router.back()} />,
          }}
        />
      </Stack>
    </ThemeProvider>
  );
}
