import { MAX_EVENT_DAYS } from '@eventshare/shared';
import { useRef, useState, type ComponentRef } from 'react';
import {
  Keyboard,
  Modal,
  Pressable,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { defaultTheme, makeStyles } from '@/theme';

import { longDates } from './identity';

/** An event's day is kept as midday where the host is, so it reads as the same day everywhere near. */
export function middayOf(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).toISOString();
}

/** The event's days as the server keeps them: the first, and the last when there are several. */
export type EventDates = { startsAt: string | null; endsAt: string | null };

// Days are whole numbers (days since 1970 for the calendar date, whatever the time zone), so a
// range is plain arithmetic and nothing can shift a day under the finger.
const DAY_MS = 864e5;
const keyOf = (d: Date) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);
const dateOf = (k: number) => {
  const u = new Date(k * DAY_MS);
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate());
};
const todayKey = () => keyOf(new Date());

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
/** Each row of the calendar. */
const ROW = 44;
/** How far (in rows) a finger must go from the held row's middle before the handle changes row. */
const ROW_SWITCH = 0.85;

/** "19/12/2026". */
const typed = (k: number) => {
  const d = dateOf(k);
  return [d.getDate(), d.getMonth() + 1].map((n) => String(n).padStart(2, '0')).join('/') + `/${d.getFullYear()}`;
};

/** "19/12/2026" (or 19-12-2026, 19.12.26) as a day, if it's a real date. */
function parseTyped(text: string): number | null {
  const m = text.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]) - 1, Number(m[3].length === 2 ? `20${m[3]}` : m[3])];
  const date = new Date(y, mo, d);
  return date.getFullYear() === y && date.getMonth() === mo && date.getDate() === d ? keyOf(date) : null;
}

/** As digits are typed, the slashes go in by themselves: "1912" reads "19/12/". */
function withSlashes(text: string, before: string) {
  if (text.length < before.length) return text; // deleting: leave it as it is
  const digits = text.replace(/\D/g, '').slice(0, 8);
  return [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].filter(Boolean).join('/') + (digits.length === 2 || digits.length === 4 ? '/' : '');
}

const dayCount = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;
const shortLabel = (k: number) => dateOf(k).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });

type Props = { value: EventDates; onChange: (v: { startsAt: string; endsAt: string | null }) => void; inputStyle: StyleProp<ViewStyle>; placeholder?: string };

/**
 * The event's days, today or later: one day or several (up to two weeks). Tapping the field opens
 * a sheet with the first and last day as text (type them) over a calendar (drag them), with Cancel
 * and Save.
 */
export function DateField({ value, onChange, inputStyle, placeholder }: Props) {
  const styles = useStyles();
  const [open, setOpen] = useState(false);
  const label = placeholder ?? (value.startsAt ? longDates(value) : 'Add the date');
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={`Dates, ${label}`} onPress={() => setOpen(true)} style={[inputStyle, styles.field]}>
        <Text>{label}</Text>
      </Pressable>
      {open && <DatesSheet value={value} onClose={() => setOpen(false)} onSave={onChange} />}
    </>
  );
}

function DatesSheet({ value, onClose, onSave }: { value: EventDates; onClose: () => void; onSave: Props['onChange'] }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const today = todayKey();
  const initialStart = value.startsAt ? keyOf(new Date(value.startsAt)) : today;
  // A running event's first day has passed: it stays, and only the last day can change.
  const startFixed = initialStart < today;
  const first = startFixed ? initialStart : Math.max(initialStart, today);
  const last = value.endsAt ? Math.max(keyOf(new Date(value.endsAt)), first, today) : first;
  const [range, setRange] = useState({ start: first, end: last });
  const [texts, setTexts] = useState({ start: typed(first), end: last > first ? typed(last) : '' });
  const [problem, setProblem] = useState<string | null>(null);
  const [month, setMonth] = useState(() => {
    const d = dateOf(first);
    return { y: d.getFullYear(), m: d.getMonth() };
  });

  /** A new range from the calendar or the buttons: the text follows. */
  function pick(start: number, end: number) {
    setRange({ start, end });
    setTexts({ start: typed(start), end: end > start ? typed(end) : '' });
    setProblem(null);
  }

  function show(k: number) {
    const d = dateOf(k);
    setMonth({ y: d.getFullYear(), m: d.getMonth() });
  }

  /** Typed days apply once they're whole dates; the calendar jumps to them. */
  function type(which: 'start' | 'end', raw: string) {
    const text = withSlashes(raw, texts[which]);
    const next = { ...texts, [which]: text };
    setTexts(next);
    if (which === 'end' && !text) {
      setRange((r) => ({ start: r.start, end: r.start }));
      setProblem(null);
      return;
    }
    if (text.length < 8) return;
    const k = parseTyped(text);
    if (k === null) return setProblem('Type the date as DD/MM/YYYY');
    const start = which === 'start' ? k : range.start;
    const end = which === 'end' ? k : Math.max(range.end, k);
    if (which === 'start' && startFixed && k !== initialStart) return setProblem('The first day has passed, so it stays. You can change the last day.');
    if ((which === 'start' || k !== initialStart) && k < today) return setProblem('That day has passed. Pick today or a later date.');
    if (end < start) return setProblem('The last day can’t be before the first');
    if (end - start + 1 > MAX_EVENT_DAYS) return setProblem(`An event can run up to ${MAX_EVENT_DAYS} days`);
    setProblem(null);
    setRange({ start, end });
    show(k);
  }

  const length = range.end - range.start + 1;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={styles.wrap}>
        <Pressable accessibilityLabel="Close" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}>
          <View style={styles.grabber} />
          <Text variant="bodyStrong">Event dates</Text>
          <View style={styles.inputs}>
            {(['start', 'end'] as const).map((which) => (
              <View key={which} style={styles.flex1}>
                <Text variant="caption" color="muted">
                  {which === 'start' ? 'First day' : 'Last day'}
                </Text>
                <TextInput
                  accessibilityLabel={which === 'start' ? 'First day, DD/MM/YYYY' : 'Last day, DD/MM/YYYY. Empty for a one-day event'}
                  value={texts[which]}
                  onChangeText={(t) => type(which, t)}
                  editable={which === 'end' || !startFixed}
                  placeholder={which === 'start' ? 'DD/MM/YYYY' : 'Same day'}
                  placeholderTextColor={defaultTheme.colors.subtle}
                  keyboardType="numbers-and-punctuation"
                  returnKeyType="done"
                  maxLength={10}
                  style={[styles.input, which === 'start' && startFixed && styles.inputFixed]}
                />
              </View>
            ))}
          </View>
          <RangeCalendar
            month={month}
            onMonth={setMonth}
            range={range}
            today={today}
            startFixed={startFixed}
            onChange={pick}
          />
          <View style={styles.bar}>
            <View style={styles.flex1}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {length === 1 ? shortLabel(range.start) : `${shortLabel(range.start)} – ${shortLabel(range.end)}`}
              </Text>
              <Text variant="caption" color="muted">
                {dayCount(length)}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="One day shorter"
              disabled={length <= 1}
              onPress={() => pick(range.start, range.end - 1)}
              style={[styles.step, length <= 1 && styles.stepOff]}>
              <Text style={styles.stepText}>−</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="One day longer"
              disabled={length >= MAX_EVENT_DAYS}
              onPress={() => {
                pick(range.start, range.end + 1);
                show(range.end + 1);
              }}
              style={[styles.step, length >= MAX_EVENT_DAYS && styles.stepOff]}>
              <Text style={styles.stepText}>+</Text>
            </Pressable>
          </View>
          {problem ? (
            <Text variant="caption" style={{ color: defaultTheme.colors.danger }}>
              {problem}
            </Text>
          ) : (
            <Text variant="caption" color="muted">
              {startFixed ? 'The first day has passed. Drag the last day, or use − and +.' : 'Drag either end to change the first or last day. Tap a day to move the event there.'}
            </Text>
          )}
          <View style={styles.buttons}>
            <Button label="Cancel" variant="secondary" onPress={onClose} style={styles.flex1} />
            <Button
              label={length > 1 ? 'Save dates' : 'Save date'}
              onPress={() => {
                onSave({ startsAt: middayOf(dateOf(range.start)), endsAt: length > 1 ? middayOf(dateOf(range.end)) : null });
                onClose();
              }}
              style={styles.flex1}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

type Drag = { mode: 'start' | 'end' | 'move' | 'either'; off: number; moved: boolean };

/**
 * A month of days with the event's days joined by a band. Drag the first or last day to change
 * it, the middle to move the whole event; tap a day to move the event there. Past days are off.
 */
function RangeCalendar({
  month,
  onMonth,
  range,
  today,
  startFixed,
  onChange,
}: {
  month: { y: number; m: number };
  onMonth: (m: { y: number; m: number }) => void;
  range: { start: number; end: number };
  today: number;
  startFixed: boolean;
  onChange: (start: number, end: number) => void;
}) {
  const styles = useStyles();
  const { width: screen } = useWindowDimensions();
  const colors = defaultTheme.colors;
  const firstKey = keyOf(new Date(month.y, month.m, 1));
  const lead = (new Date(month.y, month.m, 1).getDay() + 6) % 7; // weeks start on Monday
  const count = new Date(month.y, month.m + 1, 0).getDate();
  const rows = Math.ceil((lead + count) / 7);
  const [gridWidth, setGridWidth] = useState(Math.min(screen - space.xl * 2, 420));
  const cell = gridWidth / 7;
  const origin = useRef({ x: 0, y: 0 });
  const gridRef = useRef<ComponentRef<typeof View>>(null);
  const drag = useRef<Drag | null>(null);
  const canGoBack = firstKey > keyOf(new Date(dateOf(today).getFullYear(), dateOf(today).getMonth(), 1)) && !(startFixed && firstKey <= range.start);

  /** The day under the finger while it holds day `held`: it changes row only well into another. */
  function dayAt(e: GestureResponderEvent, held: number | null) {
    const v = { firstKey, lead, count, rows, cell };
    const x = e.nativeEvent.pageX - origin.current.x;
    const y = e.nativeEvent.pageY - origin.current.y;
    const col = Math.min(6, Math.max(0, Math.floor(x / v.cell)));
    const fingerRow = y / ROW;
    let row = Math.floor(fingerRow);
    if (held !== null) {
      const heldRow = Math.floor((held - v.firstKey + v.lead) / 7);
      row = fingerRow >= 0 && fingerRow < v.rows && Math.abs(fingerRow - 0.5 - heldRow) > ROW_SWITCH ? Math.floor(fingerRow) : heldRow;
    }
    row = Math.min(v.rows - 1, Math.max(0, row));
    const k = v.firstKey - v.lead + row * 7 + col;
    return Math.min(v.firstKey + v.count - 1, Math.max(v.firstKey, k));
  }

  // The grid answers touches itself (no scroll view in the sheet to share them with).
  const touches = {
    onStartShouldSetResponder: () => true,
    onMoveShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (e: GestureResponderEvent) => {
      Keyboard.dismiss();
      const k = dayAt(e, null);
      if (k < range.start || k > range.end) {
        drag.current = { mode: 'move', off: -1, moved: false }; // a tap outside the days
        return;
      }
      // A range running in from the last month (or on into the next) is held at this month's edge.
      const startHandle = k === range.start || (k === firstKey && range.start < k);
      const endHandle = k === range.end || (k === firstKey + count - 1 && range.end > k);
      let mode: Drag['mode'] = startHandle && endHandle ? 'either' : startHandle ? 'start' : endHandle ? 'end' : 'move';
      if (startFixed) mode = 'end';
      drag.current = { mode, off: k - range.start, moved: false };
    },
    onResponderMove: (e: GestureResponderEvent) => {
      const d = drag.current;
      if (!d || d.off < 0) return;
      const held = d.mode === 'start' ? range.start : d.mode === 'end' || d.mode === 'either' ? range.end : range.start + d.off;
      const k = dayAt(e, held);
      if (d.mode === 'either') {
        if (k === range.start) return;
        d.mode = k < range.start ? 'start' : 'end';
      }
      let { start, end } = range;
      if (d.mode === 'start') start = Math.min(Math.max(k, end - (MAX_EVENT_DAYS - 1), today), end);
      else if (d.mode === 'end') end = Math.max(Math.min(k, start + (MAX_EVENT_DAYS - 1)), start, today);
      else {
        start = Math.max(k - d.off, today);
        end = start + (range.end - range.start);
      }
      if (start === range.start && end === range.end) return;
      d.moved = true;
      onChange(start, end);
    },
    onResponderRelease: (e: GestureResponderEvent) => {
      const d = drag.current;
      drag.current = null;
      if (!d || d.moved || d.off >= 0) return;
      // A tap outside the event's days: the event moves there, the same length.
      const k = dayAt(e, null);
      if (k < today) return;
      if (startFixed) {
        if (k > range.start) onChange(range.start, Math.min(k, range.start + MAX_EVENT_DAYS - 1));
        return;
      }
      onChange(k, k + (range.end - range.start));
    },
    onResponderTerminate: () => {
      drag.current = null;
    },
  };

  const shift = (dir: number) => {
    const d = new Date(month.y, month.m + dir, 1);
    onMonth({ y: d.getFullYear(), m: d.getMonth() });
  };

  return (
    <View style={styles.calendar}>
      <View style={styles.head}>
        <Pressable accessibilityRole="button" accessibilityLabel="Previous month" disabled={!canGoBack} onPress={() => shift(-1)} hitSlop={8} style={styles.nav}>
          <Text style={[styles.navText, !canGoBack && styles.navOff]}>‹</Text>
        </Pressable>
        <Text variant="bodyStrong">
          {MONTHS[month.m]} {month.y}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Next month" onPress={() => shift(1)} hitSlop={8} style={styles.nav}>
          <Text style={styles.navText}>›</Text>
        </Pressable>
      </View>
      <View style={styles.weekdays}>
        {WEEKDAYS.map((d, i) => (
          <Text key={i} variant="caption" color="muted" style={{ width: cell, textAlign: 'center' }}>
            {d}
          </Text>
        ))}
      </View>
      <View
        ref={gridRef}
        onLayout={(e) => {
          setGridWidth(e.nativeEvent.layout.width);
          gridRef.current?.measureInWindow((x, y) => (origin.current = { x, y }));
        }}
        onTouchStart={() => gridRef.current?.measureInWindow((x, y) => (origin.current = { x, y }))}
        style={[styles.grid, { height: rows * ROW }]}
        {...touches}>
        {Array.from({ length: count }, (_, i) => {
          const k = firstKey + i;
          const col = (lead + i) % 7;
          const row = Math.floor((lead + i) / 7);
          const inRange = k >= range.start && k <= range.end;
          const isStart = k === range.start;
          const isEnd = k === range.end;
          const cap = isStart || isEnd;
          const past = k < today;
          const rowLeft = col === 0 || i === 0;
          const rowRight = col === 6 || i === count - 1;
          return (
            <View
              key={k}
              accessible
              accessibilityLabel={`${dateOf(k).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}${inRange ? ', picked' : ''}${past ? ', passed' : ''}`}
              style={[styles.cell, { left: col * cell, top: row * ROW, width: cell }]}>
              {inRange && range.start !== range.end && (
                <View
                  style={[
                    styles.band,
                    isStart && styles.bandStart,
                    isEnd && styles.bandEnd,
                    rowLeft && !isStart && styles.bandRowLeft,
                    rowRight && !isEnd && styles.bandRowRight,
                  ]}
                />
              )}
              <View style={[styles.day, cap && styles.cap, k === today && !cap && styles.today]}>
                <Text style={[styles.dayText, cap && { color: colors.onPrimary }, past && styles.dayPast]}>{i + 1}</Text>
              </View>
            </View>
          );
        })}
      </View>
    </View>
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
    inputs: { flexDirection: 'row', gap: space.sm + 2 },
    input: {
      height: 44,
      marginTop: 4,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.lineStrong,
      backgroundColor: colors.surface,
      color: colors.ink,
      fontFamily: defaultTheme.fonts.mono,
      fontSize: 15,
    },
    inputFixed: { color: colors.muted, backgroundColor: colors.field },
    calendar: { gap: 4 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2 },
    nav: { width: 36, height: 32, alignItems: 'center', justifyContent: 'center' },
    navText: { fontSize: 24, lineHeight: 28, color: colors.ink },
    navOff: { color: colors.lineStrong },
    weekdays: { flexDirection: 'row' },
    grid: { position: 'relative' },
    cell: { position: 'absolute', height: ROW, alignItems: 'center', justifyContent: 'center' },
    band: { position: 'absolute', top: 5, bottom: 5, left: 0, right: 0, backgroundColor: colors.sage },
    bandStart: { left: '50%' },
    bandEnd: { right: '50%' },
    bandRowLeft: { borderTopLeftRadius: 17, borderBottomLeftRadius: 17, left: 3 },
    bandRowRight: { borderTopRightRadius: 17, borderBottomRightRadius: 17, right: 3 },
    day: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
    cap: { backgroundColor: colors.primary },
    today: { borderWidth: 1.5, borderColor: colors.lineStrong },
    dayText: { fontFamily: defaultTheme.fonts.sans, fontSize: 15, color: colors.ink },
    dayPast: { color: colors.lineStrong },
    bar: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.sm + 2, borderRadius: radius.md, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
    step: { width: 40, height: 36, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
    stepOff: { opacity: 0.35 },
    stepText: { fontSize: 20, lineHeight: 22, color: colors.ink },
    buttons: { flexDirection: 'row', gap: space.sm + 2, marginTop: space.xs },
    flex1: { flex: 1 },
  };
});
