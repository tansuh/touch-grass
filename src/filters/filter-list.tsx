import { useTheme } from 'expo-router';
import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Text } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { setFilter, useFilterSettings } from '@/filters/settings';
import { SLIDE, SwitchRow } from '@/switch-row';

/** The filter switches. `children` go below them. */
export function FilterList({ children }: { children?: ReactNode }) {
  const settings = useFilterSettings();
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.content,
        // iPhone adds this space itself, through contentInsetAdjustmentBehavior.
        Platform.OS === 'android' && { paddingBottom: styles.content.padding + bottom },
      ]}>
      <Text style={[styles.heading, { color: colors.text }]}>Instagram filters</Text>
      <SwitchRow
        title="Block Reels"
        description="No Reels tab and no endless scrolling."
        value={settings.blockReels}
        onChange={(value) => setFilter('blockReels', value)}
      />
      {settings.blockReels && (
        <SwitchRow
          title="Allow reels from friends"
          description="Open a single reel someone sends you in messages."
          value={settings.allowReelsFromFriends}
          onChange={(value) => setFilter('allowReelsFromFriends', value)}
        />
      )}
      <SwitchRow
        title="Only people I follow"
        description="Hide suggested posts, ads and Explore."
        value={settings.followingOnly}
        onChange={(value) => setFilter('followingOnly', value)}
      />
      {children && <Animated.View layout={SLIDE}>{children}</Animated.View>}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  heading: { fontSize: 22, fontWeight: '700' },
});
