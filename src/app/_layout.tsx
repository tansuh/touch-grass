import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useColorScheme } from 'react-native';

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
      <Stack>
        <Stack.Screen name="index" options={{ title: 'Touch Grass' }} />
        <Stack.Screen
          name="instagram"
          options={{
            title: 'Instagram',
            // iOS 26+ makes the header see-through by default, which would cover the top of the page.
            headerTransparent: false,
            // Swiping back moves through Instagram's pages, so it must not also close the screen.
            gestureEnabled: false,
          }}
        />
      </Stack>
    </ThemeProvider>
  );
}
