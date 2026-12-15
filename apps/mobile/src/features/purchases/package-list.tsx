import { PLAN_IDS, PLANS, type PlanId } from '@eventshare/shared';
import { Building2, Check, ChevronRight } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { contactForCustomPackage, CUSTOM_PACKAGE_FOR, packageFeatures, rupees } from '@/features/events/plan';
import { makeStyles, useTheme } from '@/theme';

type Props = {
  value: PlanId;
  onChange: (plan: PlanId) => void;
  /** The store's prices by package, once loaded; our rupee prices until then. */
  prices: Partial<Record<PlanId, string>>;
};

/**
 * Every package as a choice, for a new event: the picked one opens to show what it includes.
 * Nothing is paid here; New event takes the payment once the event exists.
 */
export function PackageList({ value, onChange, prices }: Props) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View accessibilityRole="radiogroup" style={styles.list}>
      {PLAN_IDS.map((id) => {
        const p = PLANS[id];
        const on = id === value;
        return (
          <Pressable
            key={id}
            accessibilityRole="radio"
            accessibilityState={{ selected: on }}
            accessibilityLabel={`${p.name}, ${p.priceInr ? (prices[id] ?? rupees(p.priceInr)) : 'free'}`}
            onPress={() => onChange(id)}
            style={[styles.card, on && styles.cardOn]}>
            <View style={styles.head}>
              <View style={[styles.radio, on && styles.radioOn]}>{on && <View style={styles.dot} />}</View>
              <View style={styles.flex}>
                <Text variant="bodyStrong">{p.name}</Text>
                <Text variant="caption" color="muted">
                  {p.maxGuests} guests · {p.maxGuestShots} shots each
                </Text>
              </View>
              <Text variant="bodyStrong">{p.priceInr ? (prices[id] ?? rupees(p.priceInr)) : 'Free'}</Text>
            </View>
            {on &&
              packageFeatures(p).map((f) => (
                <View key={f} style={styles.feature}>
                  <Check size={14} color={colors.accent} />
                  <Text variant="caption" style={styles.flex}>
                    {f}
                  </Text>
                </View>
              ))}
          </Pressable>
        );
      })}
      <Pressable accessibilityRole="button" onPress={() => contactForCustomPackage()} style={styles.card}>
        <View style={styles.head}>
          <Building2 size={18} color={colors.ink} />
          <View style={styles.flex}>
            <Text variant="bodyStrong">Custom package</Text>
            <Text variant="caption" color="muted">
              {CUSTOM_PACKAGE_FOR}. More guests, shots or photographers.
            </Text>
          </View>
          <Text variant="label" style={{ color: colors.accent }}>
            Contact us
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

/** Why the sheet opened, when it was a locked choice ("24 shots per guest come with Party"). */
export type PackageReason = { title: string; body: string };

type SheetProps = {
  /** The package to start on: the current one, or the one that has what was tapped. */
  initial: PlanId;
  reason?: PackageReason | null;
  prices: Partial<Record<PlanId, string>>;
  onClose: () => void;
  onPick: (plan: PlanId) => void;
};

/**
 * A popup over New event with every package; nothing changes until "Use …" is tapped.
 * Render it only while open, so it starts on `initial` each time.
 */
export function PackageSheet({ initial, reason, prices, onClose, onPick }: SheetProps) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const [choice, setChoice] = useState<PlanId>(initial);
  const p = PLANS[choice];
  const price = p.priceInr ? (prices[choice] ?? rupees(p.priceInr)) : null;
  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.sheetWrap}>
        <Pressable accessibilityLabel="Close" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space.lg }]}>
          <View style={styles.grabber} />
          <Text variant="h2">{reason?.title ?? 'Choose a package'}</Text>
          <Text variant="caption" color="muted">
            {reason?.body ?? 'One payment for this event, right after it’s made. Guests and photographers always join free.'}
          </Text>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollBody} showsVerticalScrollIndicator>
            <PackageList value={choice} onChange={setChoice} prices={prices} />
          </ScrollView>
          <Button label={price ? `Use ${p.name} · ${price}` : `Use ${p.name}`} fullWidth onPress={() => onPick(choice)} />
          <Button label="Cancel" variant="ghost" fullWidth onPress={onClose} />
        </View>
      </View>
    </Modal>
  );
}

/** The picked package in one row on New event; tapping it opens the PackageSheet. */
export function PackageRow({ value, prices, onPress }: { value: PlanId; prices: Partial<Record<PlanId, string>>; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const p = PLANS[value];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Package: ${p.name}. Change`}
      onPress={onPress}
      style={({ pressed }) => [styles.card, styles.head, pressed && { opacity: 0.85 }]}>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{p.name}</Text>
        <Text variant="caption" color="muted">
          {p.maxGuests} guests · {p.maxGuestShots} shots each · {p.priceInr ? (prices[value] ?? rupees(p.priceInr)) : 'Free'}
        </Text>
      </View>
      <Text variant="label" style={{ color: colors.accent }}>
        Change
      </Text>
      <ChevronRight size={16} color={colors.accent} />
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  sheetWrap: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { maxHeight: '88%', backgroundColor: colors.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: space.xl, paddingTop: space.sm + 2, gap: space.sm },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.lineStrong, marginBottom: space.xs },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollBody: { paddingVertical: space.xs },
  list: { gap: space.sm },
  card: { gap: space.sm, padding: 14, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  cardOn: { borderColor: colors.primary, borderWidth: 2, padding: 13 },
  head: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  radioOn: { borderColor: colors.primary },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.primary },
  feature: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingLeft: 32 },
  flex: { flex: 1 },
}));
