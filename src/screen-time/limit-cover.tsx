import { useTheme } from 'expo-router';
import { useEffect } from 'react';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text } from 'react-native';

import { formatTime, type Limit } from '@/screen-time/limits';
import { ignoreLimit, useScreenTimeSettings } from '@/screen-time/store';
import { TextButton } from '@/text-button';
import { BRAND_GREEN } from '@/theme';

type LimitCoverProps = { limit: Limit; onLeaveReels: () => void };

/** Covers the page when a limit has run out. */
export function LimitCover({ limit, onLeaveReels }: LimitCoverProps) {
  const { limits, allowIgnoreForDay } = useScreenTimeSettings();
  const { colors } = useTheme();
  const name = limit === 'reels' ? 'Reels' : 'Instagram';
  const title = `Time's up for ${name}`;

  useEffect(() => AccessibilityInfo.announceForAccessibility(title), [title]);

  return (
    <ScrollView
      style={[styles.cover, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      <Text style={[styles.text, { color: colors.text }]}>
        You have reached your limit of {formatTime((limits[limit] ?? 0) * 60_000)} for today.
      </Text>
      {limit === 'reels' && (
        <Pressable accessibilityRole="button" onPress={onLeaveReels} style={styles.button}>
          <Text style={styles.buttonText}>Back to Instagram</Text>
        </Pressable>
      )}
      <TextButton
        title="Ignore for 5 minutes"
        onPress={() => ignoreLimit(limit, 'five-minutes')}
      />
      {allowIgnoreForDay && (
        <TextButton title="Ignore for today" onPress={() => ignoreLimit(limit, 'today')} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  cover: { ...StyleSheet.absoluteFill },
  content: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 24 },
  title: { fontSize: 22, fontWeight: '700', textAlign: 'center' },
  text: { fontSize: 15, opacity: 0.7, textAlign: 'center' },
  button: {
    marginVertical: 12,
    backgroundColor: BRAND_GREEN,
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderRadius: 12,
  },
  buttonText: { color: '#fff', fontSize: 17, fontWeight: '600' },
});
