import type { EventPlace } from '@eventshare/shared';
import { MapPin } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, TextInput, View, type StyleProp, type TextStyle } from 'react-native';

import { Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { makeStyles, useTheme } from '@/theme';

import { placeSearch, type PlaceSuggestion } from '../../../modules/place-search';

export type Venue = { text: string; place: EventPlace | null };

type Props = {
  value: Venue;
  onChange: (venue: Venue) => void;
  /** Called when typing ends or a place is picked, with the venue to save. */
  onDone?: (venue: Venue) => void;
  placeholder?: string;
  inputStyle?: StyleProp<TextStyle>;
  /**
   * How much room the suggestions need under the field (0 when there are none). Add it to the
   * KeyboardAwareScrollView's bottomOffset: the keyboard covers the list otherwise.
   */
  onListHeight?: (height: number) => void;
  onBlur?: () => void;
};

/** As many as fit between the field and the keyboard on a small phone. */
const MAX_ROWS = 4;

/**
 * The event's venue. Typing is always allowed ("Nani's house" isn't on any map); where the phone has
 * a maps provider (Apple Maps on iPhone) it also suggests places, and picking one keeps its address
 * and map point so guests get exact directions. Editing the text afterwards drops the point.
 */
export function VenueField({ value, onChange, onDone, placeholder = 'Where’s it happening?', inputStyle, onListHeight, onBlur }: Props) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  const [focused, setFocused] = useState(false);
  const [rows, setRows] = useState<PlaceSuggestion[]>([]);
  const [picking, setPicking] = useState<string | null>(null);
  // The text a pick just wrote: that change shouldn't search again.
  const picked = useRef<string | null>(null);

  useEffect(() => {
    if (!placeSearch || !focused || value.place || picked.current === value.text) {
      setRows([]);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      placeSearch!
        .suggest(value.text)
        .then((found) => live && setRows(found.slice(0, MAX_ROWS)))
        .catch(() => live && setRows([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [value.text, value.place, focused]);

  const listed = rows.length > 0;
  useEffect(() => {
    if (!listed) onListHeight?.(0);
  }, [listed, onListHeight]);

  async function pick(row: PlaceSuggestion) {
    setPicking(row.id);
    const place = await placeSearch?.resolve(row.id).catch(() => null);
    setPicking(null);
    setRows([]);
    const text = (place?.name ?? row.title).slice(0, 120);
    picked.current = text;
    const next: Venue = {
      text,
      place: place ? { address: place.address.slice(0, 300), latitude: place.latitude, longitude: place.longitude } : null,
    };
    onChange(next);
    onDone?.(next);
  }

  return (
    <View style={styles.wrap}>
      <TextInput
        value={value.text}
        onChangeText={(text) => {
          picked.current = null;
          onChange({ text, place: null });
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          onBlur?.();
        }}
        onEndEditing={() => onDone?.(value)}
        placeholder={placeholder}
        placeholderTextColor={colors.subtle}
        autoCapitalize="words"
        autoCorrect={false}
        maxLength={120}
        returnKeyType="done"
        accessibilityLabel="Venue"
        style={[inputStyle, { fontFamily: fonts.sans, color: colors.ink }]}
      />
      {listed && (
        <View style={styles.list} onLayout={(e) => onListHeight?.(e.nativeEvent.layout.height + space.sm)}>
          {rows.map((row, i) => (
            <Pressable
              key={row.id}
              accessibilityRole="button"
              accessibilityLabel={[row.title, row.subtitle].filter(Boolean).join(', ')}
              onPress={() => void pick(row)}
              style={({ pressed }) => [styles.row, i > 0 && styles.rowLine, pressed && { backgroundColor: colors.paper }]}>
              <MapPin size={16} color={colors.muted} />
              <View style={styles.rowText}>
                <Text numberOfLines={1}>{row.title}</Text>
                {!!row.subtitle && (
                  <Text variant="caption" color="muted" numberOfLines={1}>
                    {row.subtitle}
                  </Text>
                )}
              </View>
              {picking === row.id && <ActivityIndicator size="small" color={colors.muted} />}
            </Pressable>
          ))}
        </View>
      )}
      {value.place && (
        <View style={styles.pinned}>
          <MapPin size={13} color={colors.primaryText} />
          <Text variant="caption" color="muted" numberOfLines={1} style={styles.rowText}>
            On the map · {value.place.address}
          </Text>
        </View>
      )}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  wrap: { gap: space.sm },
  list: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.md, paddingVertical: space.sm + 2, minHeight: 48 },
  rowLine: { borderTopWidth: 0.5, borderTopColor: colors.line },
  rowText: { flex: 1 },
  pinned: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingHorizontal: space.xs },
}));
