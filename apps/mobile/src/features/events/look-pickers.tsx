import {
  FONT_PAIRINGS,
  PHOTO_FILTERS,
  POSTER_FRAMES,
  sameColors,
  THEME_ACCENTS,
  THEME_BACKGROUNDS,
  THEME_PRESETS,
  THEME_TEXTS,
  type FontPairing,
  type OwnColors,
  type PhotoFilter,
  type PosterFrame,
  type RevealMode,
  type SavedColors,
  type ThemePreset,
} from '@eventshare/shared';
import { Check, Lock } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';

import { Segmented, Text } from '@/components/ui';
import { icon, radius, space } from '@/constants/theme';
import { FILTER_LABEL, FilteredImage, useLookSample } from '@/features/gallery/photo-filters';
import { FONT_PAIRING_LABEL, headingFont, headingScale, lookWith, makeStyles, onColor, POSTER_FRAME_LABEL, PRESETS, useTheme } from '@/theme';

const HEX = /^#[0-9A-Fa-f]{6}$/;

/**
 * The six looks as small cards: three dots of the look's colours and its name. After them, the
 * host's own colours from their other events; `savedLocked` when this event's package doesn't
 * include own colours (they still show, with a lock, and `onPickSaved` explains or unlocks).
 */
export function ThemeGrid({
  value,
  own,
  saved,
  savedLocked,
  onChange,
  onPickSaved,
}: {
  value: ThemePreset;
  /** The event's own colours, if it has some: a saved set matching them shows as picked. */
  own?: OwnColors | null;
  saved?: SavedColors[];
  savedLocked?: boolean;
  onChange: (preset: ThemePreset) => void;
  onPickSaved?: (colors: OwnColors) => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  const sets = (saved ?? []).filter((c, i, all) => all.findIndex((o) => sameColors(o, c)) === i);
  return (
    <View style={styles.grid}>
      {THEME_PRESETS.map((p) => {
        const look = PRESETS[p];
        const selected = value === p && !own;
        return (
          <Pressable
            key={p}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`${look.name} theme`}
            onPress={() => onChange(p)}
            style={[styles.option, styles.third, { backgroundColor: look.bg }, selected && styles.optionOn]}>
            <View style={styles.dots}>
              {[look.accent, look.soft, look.ink].map((c) => (
                <View key={c} style={[styles.dot, { backgroundColor: c }]} />
              ))}
            </View>
            <Text variant="caption" style={{ color: look.ink }}>
              {look.name}
            </Text>
          </Pressable>
        );
      })}
      {sets.map((c, i) => {
        const look = lookWith(value, c);
        const accent = c.accent ?? look.accent;
        const selected = !savedLocked && !!own && sameColors(own, c);
        const name = sets.length > 1 ? `Your colours ${i + 1}` : 'Your colours';
        return (
          <Pressable
            key={`${c.accent}${c.background}${c.text}`}
            accessibilityRole={savedLocked ? 'button' : 'radio'}
            accessibilityState={{ selected }}
            accessibilityLabel={savedLocked ? `${name}: needs a paid package` : name}
            onPress={() => onPickSaved?.(c)}
            style={[styles.option, styles.third, { backgroundColor: look.bg }, selected && styles.optionOn, savedLocked && styles.optionLocked]}>
            <View style={styles.dots}>
              {[accent, look.soft, look.ink].map((d, j) => (
                <View key={j} style={[styles.dot, { backgroundColor: d }]} />
              ))}
              {savedLocked && (
                <View style={styles.dotLock}>
                  <Lock size={11} color={colors.muted} />
                </View>
              )}
            </View>
            <Text variant="caption" numberOfLines={1} style={{ color: look.ink }}>
              {name}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** The six heading fonts, each showing the event's own name. */
export function FontGrid({ value, name, onChange }: { value: FontPairing; name: string; onChange: (font: FontPairing) => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.grid}>
      {FONT_PAIRINGS.map((f) => {
        const selected = value === f;
        return (
          <Pressable
            key={f}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`${FONT_PAIRING_LABEL[f]} font`}
            onPress={() => onChange(f)}
            style={[styles.option, styles.half, selected && styles.optionOn]}>
            <Text numberOfLines={1} style={{ fontFamily: headingFont(f), fontSize: 21 * headingScale(f), lineHeight: 26, color: colors.ink }}>
              {name}
            </Text>
            <Text variant="caption" color="muted">
              {FONT_PAIRING_LABEL[f]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export const REVEALS: { value: RevealMode; label: string; caption: string }[] = [
  { value: 'live', label: 'Live, as they’re taken', caption: 'Everyone sees new photos instantly.' },
  { value: 'after', label: 'When the event ends', caption: 'Builds anticipation. Opens at the end.' },
  { value: 'morning', label: 'Next morning, 9 AM', caption: 'Like collecting prints from the lab.' },
];

/** When the album opens, in this phone's local time: the end of the event's (last) day, or 9 AM the next day. */
export function opensAt(mode: RevealMode, days: { startsAt: string | null; endsAt?: string | null }): string | null {
  if (mode === 'live') return null;
  const last = days.endsAt ?? days.startsAt;
  const day = last ? new Date(last) : new Date();
  const at = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  if (mode === 'after') {
    at.setHours(23, 59, 0, 0);
  } else {
    at.setDate(at.getDate() + 1);
    at.setHours(9, 0, 0, 0);
  }
  return at.toISOString();
}

/** The three album-opening choices as radio rows. */
export function RevealOptions({ value, onChange }: { value: RevealMode; onChange: (mode: RevealMode) => void }) {
  const styles = useStyles();
  return (
    <View style={styles.group}>
      {REVEALS.map((r, i) => {
        const selected = value === r.value;
        return (
          <Pressable
            key={r.value}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            onPress={() => onChange(r.value)}
            style={[styles.row, i > 0 && styles.divider]}>
            <View style={[styles.radio, selected && styles.radioOn]}>{selected && <View style={styles.radioDot} />}</View>
            <View style={styles.flex}>
              <Text variant="bodyStrong">{r.label}</Text>
              <Text variant="caption" color="muted">
                {r.caption}
              </Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

type Slot = keyof OwnColors;

const SLOTS: { key: Slot; label: string; options: readonly string[] }[] = [
  { key: 'accent', label: 'Accent', options: THEME_ACCENTS },
  { key: 'background', label: 'Background', options: THEME_BACKGROUNDS },
  { key: 'text', label: 'Text', options: THEME_TEXTS },
];

/** The colour a slot has when the host hasn't set one: the theme's own. */
function themeColor(preset: ThemePreset, slot: Slot) {
  const look = PRESETS[preset];
  return slot === 'accent' ? look.accent : slot === 'background' ? look.bg : look.ink;
}

/**
 * The host's own colours: Accent, Background and Text side by side. Tapping one opens its colours
 * and a field for any colour code; a picked colour shows its code in the field, and a typed code
 * is applied once it's a full #RRGGBB. The first swatch is the theme's own colour.
 */
export function ColorPicker({ preset, value, onChange }: { preset: ThemePreset; value: OwnColors; onChange: (colors: OwnColors) => void }) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  const [slot, setSlot] = useState<Slot>('accent');
  const current = value[slot];
  const [hex, setHex] = useState(current ?? '');
  // A swatch, another slot or a change from elsewhere shows in the field too.
  const [last, setLast] = useState(`${slot}${current}`);
  if (`${slot}${current}` !== last) {
    setLast(`${slot}${current}`);
    setHex(current ?? '');
  }
  const set = (c: string | null) => onChange({ ...value, [slot]: c });
  function type(text: string) {
    const v = text.startsWith('#') ? text : `#${text}`;
    setHex(v);
    if (HEX.test(v)) set(v.toUpperCase());
  }
  const { label, options } = SLOTS.find((s) => s.key === slot)!;
  const own = themeColor(preset, slot);
  // Text that wouldn't read on the page is shown as it will be drawn.
  const drawnText = lookWith(preset, value).ink;
  const adjusted = slot === 'text' && value.text && drawnText !== value.text ? drawnText : null;
  return (
    <View style={styles.accent}>
      <View style={styles.slots}>
        {SLOTS.map((s) => {
          const on = s.key === slot;
          const c = value[s.key] ?? themeColor(preset, s.key);
          return (
            <Pressable
              key={s.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={`${s.label}: ${value[s.key] ?? 'the theme’s own'}`}
              onPress={() => setSlot(s.key)}
              style={[styles.slot, on && styles.slotOn]}>
              <View style={[styles.slotDot, { backgroundColor: c }]} />
              <View style={styles.flex}>
                <Text variant="caption" style={{ fontFamily: fonts.sansSemiBold, color: colors.ink }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
                  {s.label}
                </Text>
                <Text variant="caption" color="muted" numberOfLines={1} style={{ fontFamily: fonts.mono, fontSize: 11 }}>
                  {value[s.key] ?? 'Theme’s'}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.swatches}>
        {[null, ...options].map((c) => {
          // First, and picked until another is: the colour the theme comes with.
          const selected = current === c;
          const fill = c ?? own;
          return (
            <Pressable
              key={c ?? 'theme'}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={c ? `${label} ${c}` : `The theme’s own ${label.toLowerCase()}`}
              onPress={() => set(c)}
              style={[styles.ring, selected && styles.ringOn]}>
              <View style={[styles.swatch, { backgroundColor: fill }]}>{selected && <Check size={icon.sm} color={onColor(fill)} />}</View>
            </Pressable>
          );
        })}
      </View>
      <TextInput
        accessibilityLabel={`${label} colour code`}
        value={hex}
        onChangeText={type}
        placeholder={`${label} code, e.g. ${own}`}
        placeholderTextColor={colors.subtle}
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={7}
        returnKeyType="done"
        style={[styles.field, { fontFamily: fonts.sans, color: colors.ink }]}
      />
      {adjusted && (
        <Text variant="caption" color="muted">
          Shown as {adjusted} so it reads on the page.
        </Text>
      )}
    </View>
  );
}

/** None / polaroid / ... around the event's cover. */
export function FramePicker({ value, onChange }: { value: PosterFrame; onChange: (frame: PosterFrame) => void }) {
  return (
    <Segmented
      accessibilityLabel="Poster frame"
      options={POSTER_FRAMES.map((f) => ({ value: f, label: POSTER_FRAME_LABEL[f] }))}
      value={value}
      onChange={onChange}
    />
  );
}

/** The four photo looks, each drawn on a sample picture (the event's own, else a built-in one). */
export function LookPicker({ value, sample, onChange }: { value: PhotoFilter; sample: string | null | undefined; onChange: (f: PhotoFilter) => void }) {
  const { fonts } = useTheme();
  const styles = useStyles();
  const fallback = useLookSample();
  const picture = sample || fallback;
  return (
    <View style={styles.grid4}>
      {PHOTO_FILTERS.map((f) => {
        const selected = value === f;
        return (
          <Pressable
            key={f}
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={`${FILTER_LABEL[f]} look`}
            onPress={() => onChange(f)}
            style={styles.quarter}>
            <View style={[styles.filterTile, selected && styles.filterOn]}>
              <FilteredImage uri={picture} filter={f} style={StyleSheet.absoluteFill} />
            </View>
            <Text variant="caption" align="center" style={selected && { fontFamily: fonts.sansSemiBold }}>
              {FILTER_LABEL[f]}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  accent: { gap: space.sm + 2 },
  // All nine on one line, as big as the screen allows.
  swatches: { flexDirection: 'row', gap: 2 },
  ring: { flex: 1, maxWidth: 40, aspectRatio: 1, padding: 2, borderRadius: radius.full, borderWidth: 2, borderColor: 'transparent' },
  ringOn: { borderColor: colors.ink },
  swatch: { flex: 1, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.lineStrong },
  slots: { flexDirection: 'row', gap: space.xs + 2 },
  slot: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: space.sm, paddingHorizontal: 7, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface },
  slotOn: { borderWidth: 2, borderColor: colors.primary },
  slotDot: { width: 18, height: 18, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.lineStrong },
  field: { height: 46, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, fontSize: 15 },
  grid4: { flexDirection: 'row', gap: space.sm },
  quarter: { flex: 1, gap: 6 },
  filterTile: { aspectRatio: 1, borderRadius: radius.md, overflow: 'hidden', backgroundColor: colors.sage, borderWidth: 2, borderColor: 'transparent' },
  filterOn: { borderColor: colors.primary },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  // Grow to fill the row, so a narrow screen that fits two (not three) leaves no gap on the right.
  half: { flexGrow: 1, flexBasis: '45%' },
  third: { flexGrow: 1, flexBasis: '30%' },
  option: { borderRadius: 14, padding: space.sm + 2, gap: 6, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  optionOn: { borderWidth: 2, borderColor: colors.primary },
  optionLocked: { borderStyle: 'dashed', borderColor: colors.lineStrong },
  dotLock: { marginLeft: 'auto', alignSelf: 'center' },
  dots: { flexDirection: 'row', gap: 3 },
  dot: { width: 18, height: 18, borderRadius: 9 },
  group: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg - 2 },
  divider: { borderTopWidth: 1, borderTopColor: colors.line },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primary },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  flex: { flex: 1, gap: 2 },
}));
