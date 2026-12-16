import Constants from 'expo-constants';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { Bell, ChevronLeft, ChevronRight, LogOut, MailWarning, Pencil, Receipt, ShieldAlert, Trash2, UserX } from 'lucide-react-native';
import type { ReactNode } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { LegalLinks } from '@/components/legal-links';
import { Button, initialsOf, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { signOut, useDeleteAccount } from '@/features/account/session-actions';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useBlockedUsers, useMe, useMyPurchases, useNotifications, useSetBlocked } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/**
 * Your account, on a page of its own: who you are, then a menu (Notifications, Purchases), people
 * you blocked, Sign out, and Delete kept apart.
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
  const notifications = useNotifications();
  const pull = usePullToRefresh(() => [me.refetch(), purchases.refetch(), notifications.refetch()]);
  const name = me.data?.name ?? '';
  const version = Constants.expoConfig?.version;
  const build = Constants.expoConfig?.ios?.buildNumber;

  const unread = notifications.data?.unread ?? 0;
  const applied = purchases.data?.applied.length ?? 0;
  const unused = purchases.data?.unused.length ?? 0;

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
            <Text variant="caption" color={me.data?.needsEmail ? 'notice' : 'muted'} numberOfLines={1}>
              {me.data?.needsEmail ? (me.data.email ? `${me.data.email} · not confirmed` : 'Add your email') : me.data?.email}
            </Text>
          </View>
          <View style={styles.pill}>
            <Pencil size={13} color={colors.ink} />
            <Text variant="label">Edit</Text>
          </View>
        </Pressable>

        {/* No confirmed email: invites sent to their real address can't find them. Asked, never forced. */}
        {me.data?.needsEmail && (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push('/edit-profile')}
            style={({ pressed }) => [styles.card, styles.emailCard, pressed && styles.pressed]}>
            <MailWarning size={20} color={colors.notice} />
            <View style={styles.flex}>
              <Text variant="bodyStrong">Add your email</Text>
              <Text variant="caption" color="muted">
                Hosts invite people by email. Add yours so their invites reach you here.
              </Text>
            </View>
            <ChevronRight size={16} color={colors.subtle} />
          </Pressable>
        )}

        {/* Each area on a page of its own. */}
        <View style={styles.card}>
          <MenuRow
            icon={<Bell size={17} color={colors.accent} />}
            title="Notifications"
            caption={unread ? `${unread} new` : 'Who’s joining, invites and reminders'}
            badge={unread}
            onPress={() => router.push('/notifications')}
          />
          <MenuRow
            divider
            icon={<Receipt size={17} color={unused ? colors.notice : colors.accent} />}
            title="Purchases"
            caption={
              unused
                ? `${unused} payment${unused === 1 ? '' : 's'} not used yet`
                : applied
                  ? `${applied} purchase${applied === 1 ? '' : 's'} · Restore purchases`
                  : 'Your packages and Restore purchases'
            }
            tone={unused ? 'notice' : undefined}
            onPress={() => router.push('/purchases')}
          />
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

/** A row of the account menu: icon, title, a line under it, and a chevron. */
function MenuRow({ icon, title, caption, badge, tone, divider, onPress }: { icon: ReactNode; title: string; caption: string; badge?: number; tone?: 'notice'; divider?: boolean; onPress: () => void }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}, ${caption}`} onPress={onPress} style={({ pressed }) => [styles.purchase, divider && styles.divider, pressed && styles.pressed]}>
      <View style={[styles.receipt, tone === 'notice' && { backgroundColor: colors.noticeBg }]}>{icon}</View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{title}</Text>
        <Text variant="caption" color={tone === 'notice' ? 'notice' : 'muted'} numberOfLines={1}>
          {caption}
        </Text>
      </View>
      {badge ? (
        <View style={styles.badge}>
          <Text style={styles.badgeText}>{badge > 99 ? '99+' : badge}</Text>
        </View>
      ) : null}
      <ChevronRight size={16} color={colors.subtle} />
    </Pressable>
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
  emailCard: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderColor: colors.notice, borderWidth: 1.5, backgroundColor: colors.noticeBg },
  badge: { minWidth: 22, height: 22, paddingHorizontal: 6, borderRadius: 11, backgroundColor: colors.danger, alignItems: 'center', justifyContent: 'center' },
  badgeText: { fontFamily: fonts.sansSemiBold, fontSize: 12, lineHeight: 16, color: colors.white },
  danger: { padding: space.lg, gap: space.md, borderColor: colors.dangerBg, marginTop: space.md },
  footer: { gap: space.sm, marginTop: space.sm },
}));
