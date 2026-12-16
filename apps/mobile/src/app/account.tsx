import { PLANS, type PurchaseRecord, type UnusedPurchase } from '@eventshare/shared';
import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ChevronLeft, CircleAlert, LogOut, Mail, Pencil, Receipt, RotateCcw, ShieldAlert, Trash2, UserX } from 'lucide-react-native';
import { useState } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { LegalLinks } from '@/components/legal-links';
import { toast } from '@/components/toast';
import { Button, initialsOf, Text } from '@/components/ui';
import { SUPPORT_EMAIL } from '@/constants/links';
import { radius, screenPadding, space } from '@/constants/theme';
import { signOut, useDeleteAccount } from '@/features/account/session-actions';
import { openEvent } from '@/features/events/open-event';
import { paymentsEnabled, syncStorePurchases } from '@/features/purchases/store';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useApplyPurchase, useBlockedUsers, useMe, useMyPurchases, useSetBlocked } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN')}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const move = (p: { from: keyof typeof PLANS; plan: keyof typeof PLANS }) =>
  p.from === 'free' ? PLANS[p.plan].name : `${PLANS[p.from].name} → ${PLANS[p.plan].name}`;

/**
 * Your account, on a page of its own: who you are, everything you've bought (and the way to put
 * right a payment that never reached its event), people you blocked, then Sign out and Delete.
 */
export default function Account() {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const purchases = useMyPurchases();
  const blocked = useBlockedUsers().data ?? [];
  const setBlocked = useSetBlocked();
  const removal = useDeleteAccount(me.data?.id);
  const pull = usePullToRefresh(() => [me.refetch(), purchases.refetch()]);
  const [restoring, setRestoring] = useState(false);
  const name = me.data?.name ?? '';
  const version = Constants.expoConfig?.version;
  const build = Constants.expoConfig?.ios?.buildNumber;

  /**
   * Restore purchases: the store re-sends this Apple ID's payments to our payment service under
   * this account, then the list is asked for again. A payment that never reached its event shows
   * up as "Not used yet", to put on one.
   */
  async function restore() {
    if (!me.data) return;
    setRestoring(true);
    try {
      const before = purchases.data?.unused.length ?? 0;
      await syncStorePurchases(me.data.id);
      const { data } = await purchases.refetch();
      if (!data) throw new Error('Couldn’t load your purchases. Check your connection and try again.');
      if (!data.storeChecked) throw new Error('Couldn’t reach the payment service just now. Please try again in a minute.');
      const found = data.unused.length;
      toast(found > before ? `Found ${found} payment${found === 1 ? '' : 's'} to use` : found ? 'Nothing new. Your unused payment is below.' : 'Everything’s up to date');
    } catch (e) {
      Alert.alert('Couldn’t restore purchases', e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setRestoring(false);
    }
  }

  /** A mail to support with the payment ids filled in, so nothing has to be looked up. */
  function writeToUs(p?: PurchaseRecord | UnusedPurchase) {
    const lines = p
      ? [`Payment: ${move(p)} (${rupees(p.priceInr)}) on ${day(p.purchasedAt)}`, `Payment id: ${p.transactionId}`]
      : (purchases.data?.applied ?? []).slice(0, 5).map((x) => `${move(x)} on ${day(x.purchasedAt)}: ${x.transactionId}`);
    const body = ['Hi Klickers,', '', 'Something went wrong with a payment:', '', '', '---', `Account: ${me.data?.email ?? name}`, ...lines, `App: ${version ?? ''} (${build ?? ''})`].join('\n');
    void Linking.openURL(`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('Help with a payment')}&body=${encodeURIComponent(body)}`).catch(() =>
      Alert.alert('Write to us', `Email ${SUPPORT_EMAIL} and we’ll sort it out.`),
    );
  }

  const overview = purchases.data;
  const applied = overview?.applied ?? [];
  const unused = overview?.unused ?? [];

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
          <Text variant="h1">Account.</Text>
        </View>

        {/* Who you are, and Edit. */}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Edit profile"
          onPress={() => router.push('/edit-profile')}
          style={({ pressed }) => [styles.card, styles.me, pressed && styles.pressed]}>
          <View style={styles.avatar}>
            {me.data?.avatarUrl ? (
              <Image source={{ uri: me.data.avatarUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
            ) : (
              <Text style={styles.avatarText}>{initialsOf(name)}</Text>
            )}
          </View>
          <View style={styles.flex}>
            <Text variant="bodyStrong" numberOfLines={1}>
              {name}
            </Text>
            <Text variant="caption" color={me.data?.email ? 'muted' : 'accent'} numberOfLines={1}>
              {me.data?.email ?? 'Add your email'}
            </Text>
          </View>
          <View style={styles.pill}>
            <Pencil size={13} color={colors.ink} />
            <Text variant="label">Edit</Text>
          </View>
        </Pressable>

        {/* Purchases: what was bought for which event; anything paid but not used yet comes first. */}
        <View style={styles.section}>
          <Text variant="eyebrow">Purchases</Text>
          {purchases.isPending ? (
            <View style={[styles.card, styles.center]}>
              <ActivityIndicator color={colors.muted} />
            </View>
          ) : purchases.isError ? (
            <View style={[styles.card, styles.row]}>
              <CircleAlert size={18} color={colors.notice} />
              <Text variant="caption" color="muted" style={styles.flex}>
                Couldn’t load your purchases. Pull down to try again.
              </Text>
            </View>
          ) : (
            <>
              {overview && !overview.storeChecked && (
                <View style={[styles.card, styles.row, styles.noticeCard]}>
                  <CircleAlert size={18} color={colors.notice} />
                  <Text variant="caption" color="notice" style={styles.flex}>
                    The payment service didn’t answer just now, so a payment that hasn’t reached its event may be missing here. Pull down to check again.
                  </Text>
                </View>
              )}
              {unused.map((p) => (
                <UnusedCard key={p.transactionId} purchase={p} onHelp={() => writeToUs(p)} />
              ))}
              {applied.length > 0 ? (
                <View style={styles.card}>
                  {applied.map((p, i) => (
                    <Pressable
                      key={p.transactionId}
                      accessibilityRole="button"
                      accessibilityHint={p.eventId ? 'Opens the event' : undefined}
                      disabled={!p.eventId}
                      onPress={() => p.eventId && openEvent(p.eventId, 'host')}
                      style={({ pressed }) => [styles.purchase, i > 0 && styles.divider, pressed && styles.pressed]}>
                      <View style={styles.receipt}>
                        <Receipt size={17} color={colors.accent} />
                      </View>
                      <View style={styles.flex}>
                        <Text variant="bodyStrong" numberOfLines={1}>
                          {move(p)}
                        </Text>
                        <Text variant="caption" color="muted" numberOfLines={1}>
                          {p.eventName ?? 'A deleted event'} · {day(p.purchasedAt)}
                        </Text>
                      </View>
                      <View style={styles.amount}>
                        <Text variant="label">{rupees(p.priceInr)}</Text>
                        {p.sandbox && (
                          <Text variant="caption" color="subtle">
                            Test
                          </Text>
                        )}
                      </View>
                    </Pressable>
                  ))}
                </View>
              ) : (
                !unused.length && (
                  <View style={[styles.card, styles.empty]}>
                    <Text variant="bodyStrong">No purchases yet</Text>
                    <Text variant="caption" color="muted" align="center">
                      Packages you buy for your events show up here, with the event each one went to.
                    </Text>
                  </View>
                )
              )}
            </>
          )}
          {paymentsEnabled && (
            <Button label={restoring ? 'Checking with the App Store…' : 'Restore purchases'} variant="secondary" leadingIcon={RotateCcw} fullWidth loading={restoring} onPress={() => void restore()} />
          )}
          <Text variant="caption" color="muted">
            Paid but your event didn’t upgrade? Tap Restore purchases: the payment shows up above, ready to put on your event. You’re never charged twice. Receipts are in your Apple ID’s purchase history.
          </Text>
          <Button label="Problem with a payment? Write to us" variant="ghost" leadingIcon={Mail} fullWidth onPress={() => writeToUs()} />
        </View>

        {/* People you blocked from a photo. Their photos come back everywhere once unblocked. */}
        {blocked.length > 0 && (
          <View style={styles.section}>
            <Text variant="eyebrow">Blocked people</Text>
            <View style={styles.card}>
              {blocked.map((p, i) => (
                <View key={p.id} style={[styles.purchase, i > 0 && styles.divider]}>
                  <View style={styles.receipt}>
                    <UserX size={17} color={colors.accent} />
                  </View>
                  <Text variant="body" numberOfLines={1} style={styles.flex}>
                    {p.name}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Unblock ${p.name}`}
                    disabled={setBlocked.isPending}
                    onPress={() => setBlocked.mutate({ userId: p.id, blocked: false }, { onError: (e) => Alert.alert('Couldn’t unblock', e.message) })}
                    style={({ pressed }) => [styles.pill, pressed && styles.pressed]}>
                    <Text variant="label">Unblock</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          </View>
        )}

        <View style={styles.section}>
          <Button label="Sign out" variant="secondary" leadingIcon={LogOut} fullWidth onPress={() => void signOut()} />
        </View>

        {/* Deleting is kept apart, explained, and asked twice. */}
        <View style={[styles.card, styles.danger]}>
          <View style={styles.row}>
            <ShieldAlert size={18} color={colors.danger} />
            <Text variant="bodyStrong" color="danger">
              Delete account
            </Text>
          </View>
          <Text variant="caption" color="muted">
            Removes your account and the photos, videos and voice notes you added. Events you host are deleted for everyone. Payments aren’t refunded by deleting; write to us first if you need one.
          </Text>
          <Button label="Delete my account" variant="danger" leadingIcon={Trash2} fullWidth loading={removal.deleting} onPress={removal.confirm} />
        </View>

        <View style={styles.footer}>
          <LegalLinks />
          {version && (
            <Text variant="caption" color="subtle" align="center">
              Klickers {version}
              {build ? ` (${build})` : ''}
            </Text>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** Paid in the store, never reached an event: put it on one of yours that it fits. */
function UnusedCard({ purchase: p, onHelp }: { purchase: UnusedPurchase; onHelp: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const apply = useApplyPurchase();

  function applyTo(event: { id: string; name: string }) {
    Alert.alert(`Upgrade ${event.name}?`, `This payment moves it to ${PLANS[p.plan].name}.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Upgrade',
        // Awaited: this card goes away once the payment is used, and its callbacks with it.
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
    <View style={[styles.card, styles.unused]}>
      <View style={styles.row}>
        <CircleAlert size={18} color={colors.notice} />
        <Text variant="bodyStrong" style={styles.flex}>
          Paid, not used yet
        </Text>
        <Text variant="label">{rupees(p.priceInr)}</Text>
      </View>
      <Text variant="caption" color="muted">
        {move(p)} · {day(p.purchasedAt)}
        {p.sandbox ? ' · Test payment' : ''}. It didn’t reach an event, so put it on one of yours:
      </Text>
      {p.events.length ? (
        <>
          {/* The newest three as buttons; any others behind one more tap. */}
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
      <Button label="Write to us about this payment" variant="ghost" leadingIcon={Mail} fullWidth onPress={onHelp} />
    </View>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, gap: space.xl },
  back: { width: 40, height: 40, justifyContent: 'center' },
  heading: { gap: space.sm, marginTop: space.sm },
  section: { gap: space.md },
  card: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  pressed: { opacity: 0.75 },
  me: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  avatarText: { fontFamily: fonts.sansSemiBold, fontSize: 18, lineHeight: 22, color: colors.ink },
  flex: { flex: 1, gap: 2 },
  pill: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 12, borderRadius: radius.full, backgroundColor: colors.sage },
  center: { padding: space.xl, alignItems: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  noticeCard: { padding: space.md, backgroundColor: colors.noticeBg, borderColor: colors.noticeBg },
  purchase: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 13, paddingHorizontal: space.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  receipt: { width: 36, height: 36, borderRadius: radius.md, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  amount: { alignItems: 'flex-end', gap: 1 },
  empty: { padding: space.xl, gap: space.xs, alignItems: 'center' },
  unused: { padding: space.lg, gap: space.md, borderColor: colors.notice, borderWidth: 1.5 },
  danger: { padding: space.lg, gap: space.md, borderColor: colors.dangerBg, marginTop: space.md },
  footer: { gap: space.sm, marginTop: space.sm },
}));
