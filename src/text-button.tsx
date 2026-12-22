import { useTheme } from 'expo-router';
import { Platform, Pressable, StyleSheet, Text, TouchableOpacity } from 'react-native';

type TextButtonProps = { title: string; onPress: () => void; inHeader?: boolean };

/**
 * A button without a background. React Native's `Button` is always a filled box on Android, and cannot
 * limit its text size on iPhone, so draw it here.
 */
export function TextButton({ title, onPress, inHeader }: TextButtonProps) {
  const { colors } = useTheme();
  if (Platform.OS !== 'android') {
    return (
      <TouchableOpacity accessibilityRole="button" onPress={onPress}>
        <Text
          // The iPhone header does not grow with the text, and would cut it off.
          maxFontSizeMultiplier={inHeader ? 1.3 : undefined}
          style={[styles.iosText, { color: colors.primary }]}>
          {title}
        </Text>
      </TouchableOpacity>
    );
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
  iosText: { fontSize: 18, margin: 8, textAlign: 'center' },
  text: { fontSize: 16, fontWeight: '600' },
});
