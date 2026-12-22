import { useTheme } from 'expo-router';
import { Button, Platform, Pressable, StyleSheet, Text } from 'react-native';

type TextButtonProps = { title: string; onPress: () => void };

/** A button without a background. On Android, `Button` is always a filled box, so draw it here. */
export function TextButton({ title, onPress }: TextButtonProps) {
  const { colors } = useTheme();
  if (Platform.OS !== 'android') {
    return <Button title={title} color={colors.primary} onPress={onPress} />;
  }
  return (
    <Pressable
      accessibilityRole="button"
      android_ripple={{ color: colors.border }}
      onPress={onPress}
      style={styles.button}>
      <Text style={[styles.text, { color: colors.primary }]}>{title}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 },
  text: { fontSize: 16, fontWeight: '600' },
});
