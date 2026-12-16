import type { PurchaseRecord, UnusedPurchase } from '@eventshare/shared';
import { router } from 'expo-router';
import { ChevronLeft, ChevronRight, CircleAlert, Mail, Receipt, RotateCcw } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { toast } from '@/components/toast';
import { Button, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { paymentsEnabled, syncStorePurchases } from '@/features/purchases/store';
import { moveName, rupees, shortDay, writeToUs } from '@/features/purchases/support';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useMe, useMyPurchases } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/**
 * Account → Purchases: every package bought, newest first. A payment that never reached its event
 * comes first. Tapping one opens its own page (details, and Restore for that payment).
 */
export default function Purchases() {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const purchases = useMyPurchases();
  const pull = usePullToRefresh(() => [purchases.refetch()]);
  const [restoring, setRestoring] = useState(false);
  const overview = purchases.data;
  const applied = overview?.applied ?? [];
  const unused = overview?.unused ?? [];

  /**
   * Restore purchases: the store re-sends this Apple ID's payments to our payment service under
   * this account, then the list is asked for again. A payment that never reached its event shows up
   * at the top, to put on one.
   */
  async function restore() {
    if (!me.data) return;
    setRestoring(true);
    try {
      const before = unused.length;
      await syncStorePurchases(me.data.id);
      const { data } = await purchases.refetch();
      if (!data) throw new Error('Couldn’t load your purchases. Check your connection and try again.');
      if (!data.storeChecked) throw new Error('Couldn’t reach the payment service just now. Please try again in a minute.');
      const found = data.unused.length;
      toast(found > before ? `Found ${found} payment${found === 1 ? '' : 's'} to use` : found ? 'Nothing new. Your unused payment is at the top.' : 'Everything’s up to date');
    } catch (e) {
      Alert.alert('Couldn’t restore purchases', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setRestoring(false);
    }
  }

  const open = (p: PurchaseRecord | UnusedPurchase) => router.push({ pathname: '/purchases/[id]', params: { id: p.transactionId } });

  return (
    <View style={styles.screen}>
      <FocusStatusBar style="dark" />
      <ScrollView
        contentContainerStyle={[styles.body, { paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + space['2xl'] }]}
        refreshControl={<RefreshControl {...pull} />}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" hitSlop={10} onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={colors.ink} />
        </Pressable>
        <View style={styles.heading}>
          <Text variant="eyebrow">Your account</Text>
          <Text variant="h1">Purchases.</Text>
          <Text variant="caption" color="muted">
            Packages you bought for your events. Tap one for its details, or to restore it.
          </Text>
        </View>

        {purchases.isPending ? (
          <View style={[styles.card, styles.center]}>
            <ActivityIndicator color={colors.muted} />
          </View>
        ) : purchases.isError ? (
          <View style={[styles.card, styles.notice]}>
            <CircleAlert size={18} color={colors.notice} />
            <Text variant="caption" color="muted" style={styles.flex}>
              Couldn’t load your purchases. Pull down to try again.
            </Text>
          </View>
        ) : (
          <>
            {overview && !overview.storeChecked && (
              <View style={[styles.card, styles.notice, styles.noticeCard]}>
                <CircleAlert size={18} color={colors.notice} />
                <Text variant="caption" color="notice" style={styles.flex}>
                  The payment service didn’t answer just now, so a payment that hasn’t reached its event may be missing. Pull down to check again.
                </Text>
              </View>
            )}

            {unused.length > 0 && (
              <View style={styles.section}>
                <Text variant="eyebrow">Needs your attention</Text>
                <View style={[styles.card, styles.unusedCard]}>
                  {unused.map((p, i) => (
                    <Row key={p.transactionId} first={i === 0} onPress={() => open(p)} icon={<CircleAlert size={17} color={colors.notice} />} tone="notice"
                      title={moveName(p)} caption={`Paid, not used yet · ${shortDay(p.purchasedAt)}`} amount={rupees(p.priceInr)} test={p.sandbox} />
                  ))}
                </View>
              </View>
            )}

            <View style={styles.section}>
              <Text variant="eyebrow">{applied.length ? `${applied.length} purchase${applied.length === 1 ? '' : 's'}` : 'Purchases'}</Text>
              {applied.length > 0 ? (
                <View style={styles.card}>
                  {applied.map((p, i) => (
                    <Row key={p.transactionId} first={i === 0} onPress={() => open(p)} icon={<Receipt size={17} color={colors.accent} />}
                      title={moveName(p)} caption={`${p.eventName ?? 'A deleted event'} · ${shortDay(p.purchasedAt)}`} amount={rupees(p.priceInr)} test={p.sandbox} />
                  ))}
                </View>
              ) : (
                <View style={[styles.card, styles.empty]}>
                  <Text variant="bodyStrong">No purchases yet</Text>
                  <Text variant="caption" color="muted" align="center">
                    Packages you buy for your events show up here, with the event each one went to.
                  </Text>
                </View>
              )}
            </View>
          </>
        )}

        <View style={styles.section}>
          {paymentsEnabled && (
            <Button label={restoring ? 'Checking with the App Store…' : 'Restore all purchases'} variant="secondary" leadingIcon={RotateCcw} fullWidth loading={restoring} onPress={() => void restore()} />
          )}
          <Text variant="caption" color="muted">
            Paid but your event didn’t upgrade? Restore checks every payment on your Apple ID again. You’re never charged twice. Receipts are in your Apple ID’s purchase history.
          </Text>
          <Button
            label="Problem with a payment? Write to us"
            variant="ghost"
            leadingIcon={Mail}
            fullWidth
            onPress={() => writeToUs(me.data?.email ?? me.data?.name ?? '', applied.slice(0, 5).map((x) => `${moveName(x)} on ${shortDay(x.purchasedAt)}: ${x.transactionId}`))}
          />
        </View>
      </ScrollView>
    </View>
  );
}

function Row(props: { first: boolean; onPress: () => void; icon: React.ReactNode; title: string; caption: string; amount: string; test: boolean; tone?: 'notice' }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${props.title}, ${props.caption}, ${props.amount}`}
      accessibilityHint="Opens the payment"
      onPress={props.onPress}
      style={({ pressed }) => [styles.row, !props.first && styles.divider, pressed && styles.pressed]}>
      <View style={[styles.icon, props.tone === 'notice' && { backgroundColor: colors.noticeBg }]}>{props.icon}</View>
      <View style={styles.flex}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {props.title}
        </Text>
        <Text variant="caption" color="muted" numberOfLines={1}>
          {props.caption}
        </Text>
      </View>
      <View style={styles.amount}>
        <Text variant="label">{props.amount}</Text>
        {props.test && (
          <Text variant="caption" color="subtle">
            Test
          </Text>
        )}
      </View>
      <ChevronRight size={16} color={colors.subtle} />
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, gap: space.xl },
  back: { width: 40, height: 40, justifyContent: 'center' },
  heading: { gap: space.sm, marginTop: space.sm },
  section: { gap: space.md },
  card: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  unusedCard: { borderColor: colors.notice, borderWidth: 1.5 },
  pressed: { opacity: 0.75 },
  center: { padding: space.xl, alignItems: 'center' },
  notice: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md },
  noticeCard: { backgroundColor: colors.noticeBg, borderColor: colors.noticeBg },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 14, paddingLeft: space.lg, paddingRight: space.md },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  icon: { width: 36, height: 36, borderRadius: radius.md, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 2 },
  amount: { alignItems: 'flex-end', gap: 1 },
  empty: { padding: space.xl, gap: space.xs, alignItems: 'center' },
}));
