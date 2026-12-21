import { DarkTheme, DefaultTheme, router, Stack, ThemeProvider } from 'expo-router';
import { Button, useColorScheme } from 'react-native';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Touch Grass' }} />
        {/* A modal, so Instagram stays loaded underneath. */}
        <Stack.Screen
          name="filters"
          options={{
            title: 'Filters',
            presentation: 'modal',
            headerRight: () => <Button title="Done" onPress={() => router.back()} />,
          }}
        />
      </Stack>
    </ThemeProvider>
  );
}
