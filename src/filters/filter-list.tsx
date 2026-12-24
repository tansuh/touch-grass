import { useTheme } from 'expo-router';
import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { setFilter, useFilterSettings } from '@/filters/settings';
import { BRAND_GREEN } from '@/theme';

// Without motion if the phone's settings ask for that. Do not fade rows in or out as well: on Android
// without animations, a row that is quickly switched off and on could then stay away.
const SLIDE = LinearTransition.duration(200);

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
      <FilterRow
        title="Block Reels"
        description="No Reels tab and no endless scrolling."
        value={settings.blockReels}
        onChange={(value) => setFilter('blockReels', value)}
      />
      {settings.blockReels && (
        <FilterRow
          title="Allow reels from friends"
          description="Open a single reel someone sends you in messages."
          value={settings.allowReelsFromFriends}
          onChange={(value) => setFilter('allowReelsFromFriends', value)}
        />
      )}
      <FilterRow
        title="Only people I follow"
        description="Hide suggested posts, ads and Explore."
        value={settings.followingOnly}
        onChange={(value) => setFilter('followingOnly', value)}
      />
      <FilterRow
        title="Block verified accounts"
        description="Hide homepage posts and ads from accounts with a blue tick, even if you follow them."
        value={settings.blockVerified}
        onChange={(value) => setFilter('blockVerified', value)}
      />
      {children && <Animated.View layout={SLIDE}>{children}</Animated.View>}
    </ScrollView>
  );
}

type FilterRowProps = {
  title: string;
  description: string;
  value: boolean;
  onChange: (value: boolean) => void;
};

function FilterRow({ title, description, value, onChange }: FilterRowProps) {
  const { colors } = useTheme();
  return (
    <Animated.View layout={SLIDE} style={[styles.row, { backgroundColor: colors.card }]}>
      <View style={styles.label}>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.description, { color: colors.text }]}>{description}</Text>
      </View>
      <Switch
        accessibilityLabel={title}
        accessibilityHint={description}
        trackColor={{ true: BRAND_GREEN }}
        value={value}
        onValueChange={onChange}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  heading: { fontSize: 22, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 12 },
  label: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
  description: { fontSize: 14, opacity: 0.7 },
});
