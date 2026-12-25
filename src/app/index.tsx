import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';

import { FilterList } from '@/filters/filter-list';
import { finishIntro, isIntroDone } from '@/filters/settings';
import { InstagramView } from '@/instagram/instagram-view';
import { TextButton } from '@/text-button';
import { BRAND_GREEN } from '@/theme';

export default function HomeScreen() {
  const [introDone, setIntroDone] = useState(isIntroDone);

  if (!introDone) {
    return (
      <FilterList>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            finishIntro();
            setIntroDone(true);
          }}
          style={styles.button}>
          <Text style={styles.buttonText}>Open Instagram</Text>
        </Pressable>
      </FilterList>
    );
  }

  return (
    <>
      <Stack.Screen
        options={{
          // iOS 26+ makes the header see-through by default, which would cover the top of the page.
          headerTransparent: false,
          headerRight: () => (
            <TextButton inHeader title="Settings" onPress={() => router.push('/settings')} />
          ),
        }}
      />
      <InstagramView />
    </>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', backgroundColor: BRAND_GREEN, padding: 16, borderRadius: 12 },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
});
