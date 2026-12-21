import { router, Stack, ThemeProvider } from 'expo-router';
import { Button, useColorScheme } from 'react-native';

import { darkTheme, lightTheme } from '@/theme';

export default function RootLayout() {
  const theme = useColorScheme() === 'dark' ? darkTheme : lightTheme;
  return (
    <ThemeProvider value={theme}>
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Touch Grass' }} />
        {/* A modal, so Instagram stays loaded underneath. */}
        <Stack.Screen
          name="filters"
          options={{
            title: 'Filters',
            presentation: 'modal',
            headerRight: () => (
              <Button title="Done" color={theme.colors.primary} onPress={() => router.back()} />
            ),
          }}
        />
      </Stack>
    </ThemeProvider>
  );
}
