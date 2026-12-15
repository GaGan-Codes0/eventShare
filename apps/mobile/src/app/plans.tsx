import { PLAN_IDS, PLANS, type Plan } from '@eventshare/shared';
import { Building2, Check } from 'lucide-react-native';
import { ScrollView, View } from 'react-native';

import { Button, LoadingState, Text } from '@/components/ui';
import { screenPadding, space } from '@/constants/theme';
import { contactForCustomPackage, CUSTOM_PACKAGE_FOR, packageFeatures, packageName, planOf, rupees, shortDate } from '@/features/events/plan';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { paymentsEnabled } from '@/features/purchases/store';
import { useUpgrade } from '@/features/purchases/use-upgrade';
import { makeStyles, useTheme } from '@/theme';

/** What a custom package can add: agreed with Klickers, so no prices here. */
const CUSTOM_FEATURES = [
  `More than ${PLANS.branded.maxGuests} guests`,
  'Up to 300 photos per guest',
  'More photographers and photos',
  'Several days or venues',
];

/** Host: the event's package and the bigger ones it can move to. One payment per event. */
export default function Plans() {
  const { colors } = useTheme();
  const styles = useStyles();
  const { event } = useCurrentEvent();
  const { prices, priceOf, upgrade, restorePurchases, picked, restoring, working } = useUpgrade();

  if (!event) return <LoadingState />;
  const current = planOf(event);
  const currentIndex = PLAN_IDS.indexOf(current.id);
  /**
   * The card's headline price. Once the store's prices load, a card never shows our rupee list
   * price next to a button in the store's currency (₹4,999 above "Upgrade for $49.99"): bigger
   * packages show what the store will charge; ones already reached show none.
   */
  const storePriced = Object.keys(prices).length > 0;
  const headPrice = (p: Plan, i: number) =>
    p.priceInr === 0 ? 'Free' : i > currentIndex ? priceOf(p) : storePriced ? null : rupees(p.priceInr);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
      <View style={styles.head}>
        <Text variant="eyebrow">Packages</Text>
        <Text variant="h2">One payment per event</Text>
        <Text color="muted">
          Guests and photographers always join free. {event.name} is on {packageName(event)}: {event.guestCount} of {current.maxGuests} guests,
          gallery open until {shortDate(event.accessEndsAt)}.
        </Text>
      </View>

      {PLAN_IDS.map((planId, i) => {
        const p = PLANS[planId];
        const isCurrent = p.id === current.id;
        const below = i < currentIndex;
        return (
          <View key={p.id} style={[styles.card, isCurrent && styles.cardCurrent, below && styles.cardBelow]}>
            <View style={styles.cardHead}>
              <Text style={styles.name}>{p.name}</Text>
              {headPrice(p, i) && <Text style={styles.price}>{headPrice(p, i)}</Text>}
            </View>
            {packageFeatures(p).map((f) => (
              <View key={f} style={styles.feature}>
                <Check size={15} color={colors.accent} />
                <Text variant="caption" style={styles.flex}>
                  {f}
                </Text>
              </View>
            ))}
            {isCurrent ? (
              <Text variant="label" color="muted" style={styles.status}>
                {event.customPackage ? 'Your package, raised by your custom package below' : 'Your package'}
              </Text>
            ) : below ? null : (
              <Button
                label={current.priceInr > 0 ? `Upgrade for ${priceOf(p)} more` : `Upgrade for ${priceOf(p)}`}
                fullWidth
                loading={picked === p.id}
                disabled={working}
                onPress={() => void upgrade(p)}
              />
            )}
          </View>
        );
      })}

      {paymentsEnabled && (
        <Button
          label="Restore purchases"
          variant="ghost"
          fullWidth
          loading={restoring}
          disabled={working}
          onPress={() => void restorePurchases()}
        />
      )}

      {/* Past the biggest package: agreed with Klickers for large or company events. No prices or payment in the app. */}
      <View style={[styles.card, event.customPackage && styles.cardCurrent]}>
        <View style={styles.cardHead}>
          <Text style={styles.name}>Custom package</Text>
          <Building2 size={18} color={colors.ink} />
        </View>
        <Text variant="caption" color="muted">
          {event.customPackage ? 'Set up for this event by Klickers.' : `${CUSTOM_PACKAGE_FOR}. Tell us what you need and we'll set it up for this event.`}
        </Text>
        {(event.customPackage
          ? [
              `${current.maxGuests.toLocaleString('en-IN')} guests, up to ${current.maxGuestShots} photos each`,
              `${current.photographers} photographer${current.photographers === 1 ? '' : 's'}: ${current.photographerPhotos.toLocaleString('en-IN')} photos and ${current.photographerVideos} video${current.photographerVideos === 1 ? '' : 's'}`,
              `Gallery open until ${shortDate(event.accessEndsAt)}`,
            ]
          : CUSTOM_FEATURES
        ).map((f) => (
          <View key={f} style={styles.feature}>
            <Check size={15} color={colors.accent} />
            <Text variant="caption" style={styles.flex}>
              {f}
            </Text>
          </View>
        ))}
        <Button
          label={event.customPackage ? 'Ask for a change' : 'Contact us'}
          variant="secondary"
          fullWidth
          onPress={() => contactForCustomPackage(event)}
        />
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, paddingTop: space['2xl'], paddingBottom: space['3xl'], gap: space.md },
  head: { gap: space.sm, marginBottom: space.sm },
  flex: { flex: 1 },
  card: { gap: space.sm, padding: 16, borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  cardCurrent: { borderColor: colors.accent, borderWidth: 2 },
  cardBelow: { opacity: 0.55 },
  cardHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 2 },
  name: { fontFamily: fonts.sansSemiBold, fontSize: 17, lineHeight: 22, color: colors.ink },
  price: { fontFamily: fonts.serif, fontSize: 22, lineHeight: 26, color: colors.ink },
  feature: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  status: { marginTop: space.xs },
}));
