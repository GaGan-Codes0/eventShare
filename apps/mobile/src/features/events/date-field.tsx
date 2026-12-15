import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Modal, Platform, Pressable, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Text } from '@/components/ui';
import { space } from '@/constants/theme';
import { defaultTheme, makeStyles } from '@/theme';

import { longDate } from './identity';

type Props = { value: Date; onChange: (d: Date) => void; inputStyle: StyleProp<ViewStyle>; placeholder?: string };

/** An event's date is kept as midday where the host is, so it reads as the same day everywhere near. */
export function middayOf(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).toISOString();
}

/** The iOS calendar's own width; wider screens keep it centred. */
const CALENDAR_WIDTH = 340;

/**
 * The event date, today or later. Android uses the phone's own dialog (it has OK and Cancel). iOS
 * shows the calendar in a sheet with Cancel and Save, so it's clear how to finish: the compact
 * picker had no button.
 */
export function DateField({ value, onChange, inputStyle, placeholder }: Props) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const [today, setToday] = useState(() => new Date(new Date().setHours(0, 0, 0, 0)));
  const show = () => {
    const start = new Date(new Date().setHours(0, 0, 0, 0));
    setToday(start);
    // A date that has passed can't be picked again, so the calendar opens on today.
    setDraft(value < start ? new Date() : value);
    setOpen(true);
  };
  const label = placeholder ?? longDate(value.toISOString());
  const field = (
    <Pressable accessibilityRole="button" accessibilityLabel={`Date, ${label}`} onPress={show} style={[inputStyle, styles.field]}>
      <Text>{label}</Text>
    </Pressable>
  );
  if (Platform.OS !== 'ios') {
    return (
      <>
        {field}
        {open && (
          <DateTimePicker
            value={draft}
            mode="date"
            minimumDate={today}
            onValueChange={(_, d) => {
              setOpen(false);
              onChange(d);
            }}
            onDismiss={() => setOpen(false)}
          />
        )}
      </>
    );
  }
  return (
    <>
      {field}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <View style={styles.wrap}>
          <Pressable accessibilityLabel="Close" style={styles.backdrop} onPress={() => setOpen(false)} />
          <View style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}>
            <View style={styles.grabber} />
            <Text variant="bodyStrong">Event date</Text>
            <DateTimePicker
              value={draft}
              mode="date"
              display="inline"
              themeVariant="light"
              minimumDate={today}
              accentColor={defaultTheme.colors.primaryText}
              onValueChange={(_, d) => setDraft(d)}
              style={[styles.calendar, { width: Math.min(CALENDAR_WIDTH, width - space.xl * 2) }]}
            />
            <View style={styles.buttons}>
              <Button label="Cancel" variant="secondary" onPress={() => setOpen(false)} style={styles.flex1} />
              <Button
                label="Save date"
                onPress={() => {
                  onChange(draft);
                  setOpen(false);
                }}
                style={styles.flex1}
              />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

// The calendar is the app's own, whatever the event's look.
const useStyles = makeStyles(() => {
  const colors = defaultTheme.colors;
  return {
    field: { justifyContent: 'center' },
    wrap: { flex: 1 },
    backdrop: { flex: 1, backgroundColor: colors.overlay },
    sheet: { backgroundColor: colors.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: space.xl, paddingTop: space.sm + 2, gap: space.sm },
    grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.lineStrong, marginBottom: space.xs },
    calendar: { alignSelf: 'center' },
    buttons: { flexDirection: 'row', gap: space.sm + 2 },
    flex1: { flex: 1 },
  };
});
