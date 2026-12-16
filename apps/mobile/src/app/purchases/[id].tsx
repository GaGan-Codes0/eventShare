import { PLANS, type UnusedPurchase } from '@eventshare/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { CircleAlert, CircleCheck, ChevronLeft, ExternalLink, Mail, OctagonAlert, RotateCcw } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { toast } from '@/components/toast';
import { Button, EmptyState, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { openEvent } from '@/features/events/open-event';
import { paymentsEnabled, syncStorePurchases } from '@/features/purchases/store';
import { rupees, writeToUs } from '@/features/purchases/support';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useApplyPurchase, useMe, useMyPurchases, usePurchase, useRestorePurchase } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/**
 * One payment: what it bought, the price, when and how it was paid, and whether its package is in
 * place on the event. Restore this purchase re-checks it with the App Store and puts the package
 * back if it went missing. The words come from the server.
 */
export default function PurchaseScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const purchase = usePurchase(id);
  const list = useMyPurchases(false);
  const restoreOne = useRestorePurchase(id);
  const [syncing, setSyncing] = useState(false);
  const pull = usePullToRefresh(() => [purchase.refetch()]);
  const p = purchase.data;

  async function restore() {
    if (!p) return;
    try {
      if (p.unused && me.data) {
        // Not on an event yet: check the store again, then it's ready to put on one below.
        setSyncing(true);
        await syncStorePurchases(me.data.id);
        await Promise.all([purchase.refetch(), list.refetch()]);
        toast('Checked with the App Store');
        return;
      }
      const result = await restoreOne.mutateAsync();
      Alert.alert('Restore this purchase', result.message);
    } catch (e) {
      Alert.alert('Couldn’t restore this purchase', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setSyncing(false);
    }
  }

  const tone = p?.status.tone ?? 'ok';
  const StatusIcon = tone === 'ok' ? CircleCheck : tone === 'notice' ? CircleAlert : OctagonAlert;
  const toneColor = tone === 'ok' ? colors.primaryText : tone === 'notice' ? colors.notice : colors.danger;
  const toneBg = tone === 'ok' ? colors.sage : tone === 'notice' ? colors.noticeBg : colors.dangerBg;

  return (
    <View style={styles.screen}>
      <FocusStatusBar style="dark" />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space['2xl'] }]}
        refreshControl={<RefreshControl {...pull} />}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>

        {purchase.isPending ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.muted} />
          </View>
        ) : !p ? (
          <EmptyState icon={CircleAlert} title="Couldn’t load this payment" message={purchase.error?.message ?? 'Pull down to try again.'} />
        ) : (
          <>
            <View style={styles.heading}>
              <Text variant="eyebrow">Payment</Text>
              <Text variant="h1">{p.title}.</Text>
              <View style={styles.priceRow}>
                <Text style={styles.price}>{rupees(p.priceInr)}</Text>
                {p.sandbox && (
                  <View style={styles.testPill}>
                    <Text variant="label">Test payment</Text>
                  </View>
                )}
              </View>
            </View>

            <View style={[styles.status, { backgroundColor: toneBg }]}>
              <StatusIcon size={18} color={toneColor} />
              <Text variant="label" style={[styles.flex, { color: toneColor }]}>
                {p.status.text}
              </Text>
            </View>

            <View style={styles.card}>
              {p.rows.map((r, i) => (
                <View key={r.label} style={[styles.row, i > 0 && styles.divider]}>
                  <Text variant="caption" color="muted" style={styles.label}>
                    {r.label}
                  </Text>
                  <Text variant={r.label === 'Payment id' ? 'mono' : 'label'} selectable style={styles.value}>
                    {r.value}
                  </Text>
                </View>
              ))}
            </View>

            {p.unused && <ApplyTo purchase={p.unused} />}

            <View style={styles.section}>
              {p.eventId && <Button label="Open the event" variant="secondary" leadingIcon={ExternalLink} fullWidth onPress={() => openEvent(p.eventId!, 'host')} />}
              {(paymentsEnabled || !p.unused) && (
                <Button
                  label={restoreOne.isPending || syncing ? 'Checking with the App Store…' : 'Restore this purchase'}
                  variant="secondary"
                  leadingIcon={RotateCcw}
                  fullWidth
                  loading={restoreOne.isPending || syncing}
                  onPress={() => void restore()}
                />
              )}
              <Text variant="caption" color="muted">
                {p.restoreHint}
              </Text>
              <Button
                label="Write to us about this payment"
                variant="ghost"
                leadingIcon={Mail}
                fullWidth
                onPress={() => writeToUs(me.data?.email ?? me.data?.name ?? '', p.rows.map((r) => `${r.label}: ${r.value}`))}
              />
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

/** Paid in the store, never reached an event: put it on one of yours that it fits. */
function ApplyTo({ purchase: p }: { purchase: UnusedPurchase }) {
  const styles = useStyles();
  const apply = useApplyPurchase();

  function applyTo(event: { id: string; name: string }) {
    Alert.alert(`Upgrade ${event.name}?`, `This payment moves it to ${PLANS[p.plan].name}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Upgrade',
        // Awaited: this page changes once the payment is used, and callbacks tied to it with it.
        onPress: () =>
          void apply
            .mutateAsync({ transactionId: p.transactionId, eventId: event.id })
            .then((detail) => {
              toast(`${event.name} is on ${PLANS[detail.plan].name}`);
              openEvent(detail.id, 'host');
            })
            .catch((e: Error) => Alert.alert('Couldn’t upgrade the event', e.message)),
      },
    ]);
  }

  return (
    <View style={styles.section}>
      <Text variant="eyebrow">Put it on an event</Text>
      {p.events.length ? (
        <>
          {p.events.slice(0, 3).map((e) => (
            <Button key={e.id} label={`Upgrade ${e.name}`} fullWidth loading={apply.isPending && apply.variables?.eventId === e.id} disabled={apply.isPending} onPress={() => applyTo(e)} />
          ))}
          {p.events.length > 3 && (
            <Button
              label="Choose another event"
              variant="secondary"
              fullWidth
              disabled={apply.isPending}
              onPress={() =>
                Alert.alert('Which event?', `Events on ${PLANS[p.from].name} this payment can upgrade.`, [
                  ...p.events.slice(3, 12).map((e) => ({ text: e.name, onPress: () => applyTo(e) })),
                  { text: 'Cancel', style: 'cancel' as const },
                ])
              }
            />
          )}
        </>
      ) : (
        <Text variant="caption" color="notice">
          None of your events is on {PLANS[p.from].name} right now. Make a new event and use it there, or write to us.
        </Text>
      )}
    </View>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, gap: space.xl },
  back: { width: 40, height: 40, justifyContent: 'center' },
  center: { padding: space['2xl'], alignItems: 'center' },
  heading: { gap: space.sm, marginTop: space.sm },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  price: { fontFamily: fonts.sansSemiBold, fontSize: 28, lineHeight: 34, color: colors.ink },
  testPill: { paddingHorizontal: 10, height: 26, borderRadius: radius.full, backgroundColor: colors.field, justifyContent: 'center' },
  status: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.lg },
  flex: { flex: 1 },
  card: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: 13, paddingHorizontal: space.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  label: { width: 92, paddingTop: 1 },
  value: { flex: 1, textAlign: 'right' },
  section: { gap: space.md },
}));
