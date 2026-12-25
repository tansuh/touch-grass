import { router, useTheme, type Href } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

export default function SettingsScreen() {
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.content}>
      <MenuRow
        title="Filters"
        description="Choose what Instagram shows you."
        href="/settings/filters"
      />
      <MenuRow
        title="Screen time"
        description="Set daily limits for Instagram and Reels."
        href="/settings/screen-time"
      />
    </ScrollView>
  );
}

type MenuRowProps = { title: string; description: string; href: Href };

function MenuRow({ title, description, href }: MenuRowProps) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint={description}
      android_ripple={{ color: colors.border }}
      onPress={() => router.push(href)}
      style={[styles.row, { backgroundColor: colors.card }]}>
      <View style={styles.label}>
        <Text style={[styles.title, { color: colors.text }]}>{title}</Text>
        <Text style={[styles.description, { color: colors.text }]}>{description}</Text>
      </View>
      <Text style={[styles.arrow, { color: colors.text }]}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 16,
    borderRadius: 12,
    // Keeps Android's ripple inside the corners.
    overflow: 'hidden',
  },
  label: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
  description: { fontSize: 14, opacity: 0.7 },
  arrow: { fontSize: 24, opacity: 0.4 },
});
