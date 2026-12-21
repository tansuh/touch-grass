import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Touch Grass' }} />
        {/* Swiping back moves through Instagram's pages, so it must not also close the screen. */}
        <Stack.Screen name="instagram" options={{ title: 'Instagram', gestureEnabled: false }} />
      </Stack>
    </ThemeProvider>
  );
}
