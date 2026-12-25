import { useTheme } from 'expo-router';
import { StyleSheet, Switch, Text, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';

import { BRAND_GREEN } from '@/theme';

// Without motion if the phone's settings ask for that. Do not fade rows in or out as well: on Android
// without animations, a row that is quickly switched off and on could then stay away.
export const SLIDE = LinearTransition.duration(200);

type SwitchRowProps = {
  title: string;
  description: string;
  value: boolean;
  onChange: (value: boolean) => void;
};

export function SwitchRow({ title, description, value, onChange }: SwitchRowProps) {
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
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 12 },
  label: { flex: 1, gap: 2 },
  title: { fontSize: 17, fontWeight: '600' },
  description: { fontSize: 14, opacity: 0.7 },
});
