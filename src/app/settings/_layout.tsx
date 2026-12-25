import { router, Stack } from 'expo-router';

import { TextButton } from '@/text-button';

// If a link opens the filters, this puts the menu underneath, so that there is a way back to it.
export const unstable_settings = { anchor: 'index' };

export default function SettingsLayout() {
  return (
    <Stack
      screenOptions={{
        // Going back would only lead to the menu.
        headerRight: () => (
          <TextButton inHeader title="Done" onPress={() => router.dismissTo('/')} />
        ),
      }}>
      <Stack.Screen name="index" options={{ title: 'Settings' }} />
      <Stack.Screen name="filters" options={{ title: 'Filters' }} />
      <Stack.Screen name="screen-time" options={{ title: 'Screen time' }} />
    </Stack>
  );
}
