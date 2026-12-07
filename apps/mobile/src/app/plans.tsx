import { PLAN_IDS, PLANS, upgradePriceInr, type Plan, type PlanId } from '@eventshare/shared';
import { Building2, Check } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';

import { Button, LoadingState, Text } from '@/components/ui';
import { toast } from '@/components/toast';
import { screenPadding, space } from '@/constants/theme';
import { contactForCustomPackage, CUSTOM_PACKAGE_FOR, packageName, planOf, rupees, shortDate } from '@/features/events/plan';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { buyPlan, paymentsEnabled, pendingUpgrade, setPendingUpgrade, storePrices, syncStorePurchases } from '@/features/purchases/store';
import { ApiRequestError } from '@/services/api/client';
import { useChangePlan, useMe, useRestorePlan } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

const secs = (ms: number) => `${Math.round(ms / 1000)}-second`;

/** What a custom package can add: agreed with Klickers, so no prices here. */
const CUSTOM_FEATURES = [
  `More than ${PLANS.branded.maxGuests} guests`,
  'Up to 300 photos per guest',
  'More photographers and photos',
  'Several days or venues',
];

/** What each package gives, in the order hosts compare them. */
function features(p: Plan): string[] {
  return [
    `${p.maxGuests} guests, up to ${p.maxGuestShots} photos each`,
    `One ${secs(p.guestVideoMs)} video and a voice message per guest`,
    `${p.photographers === 1 ? 'One photographer' : `${p.photographers} photographers`}: ${p.photographerPhotos.toLocaleString('en-IN')} photos and ${p.photographerVideos} video${p.photographerVideos === 1 ? '' : 's'}`,
    'Ready-made themes, Me search and saving photos',
    ...(p.customLook ? ['Your own colours and fonts'] : []),
    ...(p.downloadAll ? ['Download every original as a ZIP'] : []),
    ...(p.branding ? ['Your logo, photo frames and approving photos'] : []),
    `Gallery open for ${p.accessDays === 365 ? '12 months' : `${p.accessDays} days`}`,
  ];
}

/** Host: the event's package and the bigger ones it can move to. One payment per event. */
export default function Plans() {
  const { colors } = useTheme();
  const styles = useStyles();
  const { id, event } = useCurrentEvent();
  const change = useChangePlan(id ?? '');
  const restore = useRestorePlan(id ?? '');
  const [restoring, setRestoring] = useState(false);
  const me = useMe().data;
  const [picked, setPicked] = useState<string | null>(null);
  const [prices, setPrices] = useState<Partial<Record<PlanId, string>>>({});
  const retried = useRef(false);
  /** Set the moment Pay or Restore is tapped, before the screen redraws: a second tap does nothing. */
  const busy = useRef(false);

  // The store's own price (in the person's currency) once it loads; our rupee price until then.
  const currentPlan = event?.plan;
  useEffect(() => {
    if (!me || !currentPlan) return;
    storePrices(me.id, currentPlan).then(setPrices, () => undefined);
  }, [me, currentPlan]);

  // A payment that went through while the upgrade itself didn't reach us: apply it now.
  useEffect(() => {
    if (!id || retried.current) return;
    retried.current = true;
    void pendingUpgrade(id).then(async (pending) => {
      if (!pending) return;
      try {
        await change.mutateAsync({ plan: pending.plan, transactionId: pending.transactionId });
        await setPendingUpgrade(id, null);
        toast(`Your payment went through: now on ${PLANS[pending.plan].name}`);
      } catch (e) {
        // Already applied, or not a payment we can use: stop retrying. Anything else retries next time.
        if (e instanceof ApiRequestError && (e.status === 400 || e.status === 409)) await setPendingUpgrade(id, null);
      }
    });
  }, [id, change]);

  if (!event) return <LoadingState />;
  const current = planOf(event);
  const currentIndex = PLAN_IDS.indexOf(current.id);
  /** What moving to `p` costs this event: the store's price once loaded, else ours (only the difference from a paid package). */
  const priceOf = (p: Plan) => prices[p.id] ?? rupees(upgradePriceInr(current.id, p.id));
  /**
   * The card's headline price. Once the store's prices load, a card never shows our rupee list
   * price next to a button in the store's currency (₹4,999 above "Upgrade for $49.99"): bigger
   * packages show what the store will charge; ones already reached show none.
   */
  const storePriced = Object.keys(prices).length > 0;
  const headPrice = (p: Plan, i: number) =>
    p.priceInr === 0 ? 'Free' : i > currentIndex ? priceOf(p) : storePriced ? null : rupees(p.priceInr);

  async function pay(p: Plan) {
    if (!id || !me || p.id === 'free' || busy.current) return;
    busy.current = true;
    setPicked(p.id);
    try {
      let transactionId: string | undefined;
      if (paymentsEnabled) {
        const paid = await buyPlan(me.id, current.id, p.id);
        if (!paid) return; // Backed out of the store sheet.
        transactionId = paid;
        await setPendingUpgrade(id, { eventId: id, plan: p.id, transactionId });
      }
      await change.mutateAsync({ plan: p.id, transactionId });
      if (transactionId) await setPendingUpgrade(id, null);
      toast(`${event?.name ?? 'Your event'} is now on ${p.name}`);
    } catch (e) {
      const paidButNotApplied = paymentsEnabled && !(e instanceof ApiRequestError && e.status < 500);
      toast(
        paidButNotApplied && (await pendingUpgrade(id))
          ? "Payment received. We'll finish the upgrade next time you open Packages."
          : e instanceof Error
            ? e.message
            : 'Could not upgrade. Please try again.',
      );
    } finally {
      busy.current = false;
      setPicked(null);
    }
  }

  /**
   * Restore purchases (App Store rule 3.1.1): finishes an upgrade the phone was still holding, then
   * asks the store for this account's payments and applies any that never reached this event.
   */
  async function restorePurchases() {
    if (!id || !me || busy.current) return;
    busy.current = true;
    setRestoring(true);
    try {
      const pending = await pendingUpgrade(id);
      if (pending) {
        try {
          await change.mutateAsync({ plan: pending.plan, transactionId: pending.transactionId });
          await setPendingUpgrade(id, null);
          return toast(`Restored: ${event?.name ?? 'Your event'} is on ${PLANS[pending.plan].name}`);
        } catch (e) {
          if (e instanceof ApiRequestError && (e.status === 400 || e.status === 409)) await setPendingUpgrade(id, null);
        }
      }
      await syncStorePurchases(me.id);
      const { restored } = await restore.mutateAsync();
      toast(
        restored
          ? `Restored: ${event?.name ?? 'Your event'} is on ${PLANS[restored].name}`
          : current.id === 'free'
            ? 'No unused purchases found for this account.'
            : `Your purchase is already on this event: ${current.name}.`,
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not restore purchases. Please try again.');
    } finally {
      busy.current = false;
      setRestoring(false);
    }
  }

  function upgrade(p: Plan) {
    // With real payments the store's own sheet is the confirmation.
    if (paymentsEnabled) return void pay(p);
    Alert.alert(`Upgrade to ${p.name}?`, `${priceOf(p)} for this event, paid once.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Upgrade', onPress: () => void pay(p) },
    ]);
  }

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
            {features(p).map((f) => (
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
                disabled={picked !== null || restoring || change.isPending}
                onPress={() => upgrade(p)}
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
          disabled={picked !== null || restoring || change.isPending}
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
