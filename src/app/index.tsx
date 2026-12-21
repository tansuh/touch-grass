import { useTheme } from 'expo-router';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { setFilter, useFilterSettings } from '@/filters/settings';

export default function FiltersScreen() {
  const settings = useFilterSettings();
  const { colors } = useTheme();

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content}>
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
          description="Open a single reel someone sends you."
          value={settings.allowReelsFromFriends}
          onChange={(value) => setFilter('allowReelsFromFriends', value)}
        />
      )}
      <FilterRow
        title="Only people I follow"
        description="Hide suggested posts and Explore."
        value={settings.followingOnly}
        onChange={(value) => setFilter('followingOnly', value)}
      />
      <Text style={[styles.note, { color: colors.text }]}>
        Your choices are saved, but filtering is not connected to Instagram yet.
      </Text>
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
    <View style={[styles.row, { backgroundColor: colors.card }]}>
      <View style={styles.label}>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.description, { color: colors.text }]}>{description}</Text>
      </View>
      <Switch
        accessibilityLabel={title}
        accessibilityHint={description}
        value={value}
        onValueChange={onChange}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  heading: { fontSize: 22, fontWeight: '700' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 12 },
  label: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
  description: { fontSize: 14, opacity: 0.7 },
  note: { fontSize: 13, opacity: 0.6 },
});
