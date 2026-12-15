import { Pressable, ScrollView, View } from 'react-native';

import { radius, space } from '@/constants/theme';
import { makeStyles, useTheme } from '@/theme';

import { Text } from './text';

type Props<T extends string> = {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  accessibilityLabel: string;
  /** Onto a second line instead of off the side, so every choice is in view. */
  wrap?: boolean;
};

/** A row of filter pills: Everyone / Photographers / Mine. Scrolls sideways (or wraps) if they don't fit. */
export function Chips<T extends string>({ options, value, onChange, accessibilityLabel, wrap }: Props<T>) {
  const { colors } = useTheme();
  const styles = useStyles();
  const chips = options.map((o) => {
    const selected = o.value === value;
    return (
      <Pressable
        key={o.value}
        accessibilityRole="radio"
        accessibilityState={{ selected }}
        onPress={() => onChange(o.value)}
        style={[styles.chip, selected && styles.selected]}>
        <Text variant="label" style={{ color: selected ? colors.onPrimary : colors.ink }}>
          {o.label}
        </Text>
      </Pressable>
    );
  });
  if (wrap) {
    return (
      <View accessibilityRole="radiogroup" accessibilityLabel={accessibilityLabel} style={[styles.row, styles.wrap]}>
        {chips}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      accessibilityRole="radiogroup"
      accessibilityLabel={accessibilityLabel}>
      {chips}
    </ScrollView>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  row: { gap: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
  chip: { paddingHorizontal: 13, paddingVertical: space.sm, borderRadius: radius.full, backgroundColor: colors.sage },
  selected: { backgroundColor: colors.primary },
}));
