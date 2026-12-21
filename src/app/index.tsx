import { router, Stack, useTheme } from 'expo-router';
import { useState } from 'react';
import { Button, Platform, Pressable, StyleSheet, Text } from 'react-native';

import { FilterList } from '@/filters/filter-list';
import { finishIntro, isIntroDone } from '@/filters/settings';
import { InstagramView } from '@/instagram/instagram-view';

export default function HomeScreen() {
  const { colors } = useTheme();
  const [introDone, setIntroDone] = useState(isIntroDone);

  if (Platform.OS !== 'ios') {
    return (
      <FilterList>
        <Text style={[styles.note, { color: colors.text }]}>
          Your choices are saved, but filtering is not available on Android yet.
        </Text>
      </FilterList>
    );
  }

  if (!introDone) {
    return (
      <FilterList>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            finishIntro();
            setIntroDone(true);
          }}
          style={[styles.button, { backgroundColor: colors.primary }]}>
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
          headerRight: () => <Button title="Filters" onPress={() => router.push('/filters')} />,
        }}
      />
      <InstagramView />
    </>
  );
}

const styles = StyleSheet.create({
  button: { alignItems: 'center', padding: 16, borderRadius: 12 },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
  note: { fontSize: 13, opacity: 0.6 },
});
