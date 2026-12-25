import { useFocusEffect, useTheme } from 'expo-router';
import { useCallback } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { formatTime, LIMIT_CHOICES, type Limit } from '@/screen-time/limits';
import {
  setAllowIgnoreForDay,
  setLimit,
  startClock,
  useScreenTimeSettings,
  useUsage,
} from '@/screen-time/store';
import { SwitchRow } from '@/switch-row';
import { BRAND_GREEN } from '@/theme';

/** The daily limits, and what is allowed when they run out. */
export function ScreenTimeList() {
  const { allowIgnoreForDay } = useScreenTimeSettings();
  const { bottom } = useSafeAreaInsets();

  // Counts nothing, but starts a new day at midnight.
  useFocusEffect(useCallback(() => startClock([]), []));

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[
        styles.content,
        // iPhone adds this space itself, through contentInsetAdjustmentBehavior.
        Platform.OS === 'android' && { paddingBottom: styles.content.padding + bottom },
      ]}>
      <LimitCard
        limit="instagram"
        title="Instagram"
        description="All your time on Instagram in this app, including Reels."
      />
      <LimitCard limit="reels" title="Reels" description="Only the time you watch Reels." />
      <SwitchRow
        title="Allow ignoring for a day"
        description="When time runs out, offer to ignore the limit for the rest of the day."
        value={allowIgnoreForDay}
        onChange={setAllowIgnoreForDay}
      />
    </ScrollView>
  );
}

type LimitCardProps = { limit: Limit; title: string; description: string };

function LimitCard({ limit, title, description }: LimitCardProps) {
  const chosen = useScreenTimeSettings().limits[limit];
  const used = useUsage().used[limit];
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.card }]}>
      <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>
        {title}
      </Text>
      <Text style={[styles.description, { color: colors.text }]}>{description}</Text>
      <Text style={[styles.description, { color: colors.text }]}>
        Used today: {formatTime(used)}
      </Text>
      <View accessibilityRole="radiogroup" style={styles.choices}>
        {LIMIT_CHOICES.map((minutes) => {
          const checked = minutes === chosen;
          const label = minutes === null ? 'Off' : formatTime(minutes * 60_000);
          return (
            <Pressable
              key={label}
              accessibilityRole="radio"
              accessibilityLabel={`${title}: ${label}`}
              accessibilityState={{ checked }}
              onPress={() => setLimit(limit, minutes)}
              style={[
                styles.choice,
                { borderColor: colors.border },
                checked && { backgroundColor: BRAND_GREEN, borderColor: BRAND_GREEN },
              ]}>
              <Text style={[styles.choiceText, { color: checked ? '#fff' : colors.text }]}>
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  card: { gap: 2, padding: 16, borderRadius: 12 },
  title: { fontSize: 17, fontWeight: '600' },
  description: { fontSize: 14, opacity: 0.7 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  choice: {
    minHeight: 44,
    minWidth: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: 1,
    borderRadius: 22,
  },
  choiceText: { fontSize: 15, fontWeight: '600' },
});
