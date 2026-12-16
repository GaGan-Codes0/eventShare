import type { AppNotification } from '@eventshare/shared';
import { router } from 'expo-router';
import { Bell, CalendarClock, CheckCheck, ChevronLeft, Mail, UserCheck, UserPlus, UserX, type LucideIcon } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { EmptyState, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { followAction } from '@/features/notifications/push';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useMarkNotificationsRead, useNotifications } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

const ICONS: Record<string, LucideIcon> = {
  joined: UserPlus,
  join_request: UserPlus,
  turned_away: UserX,
  invite: Mail,
  invite_answered: UserCheck,
  join_answered: UserCheck,
  role: UserCheck,
  starts_tomorrow: CalendarClock,
  starts_today: CalendarClock,
  closing: CalendarClock,
  ended: CalendarClock,
};

/** "Just now", "12 min", "3 h", "Yesterday", "14 Dec". */
function ago(iso: string) {
  const ms = Date.now() - new Date(iso).getTime();
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h`;
  if (h < 48) return 'Yesterday';
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/**
 * Notifications: who's joining your events, invites to someone else's, and reminders of the dates.
 * What each says comes from the server. Opening the list marks them read.
 */
export default function NotificationsScreen() {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const list = useNotifications();
  const markRead = useMarkNotificationsRead();
  const pull = usePullToRefresh(() => [list.refetch()]);
  const items = useMemo(() => list.data?.items ?? [], [list.data]);
  const unread = list.data?.unread ?? 0;
  // What was new when the list opened stays under New this visit, though it's marked read at once.
  const [opened, setOpened] = useState<Set<string> | null>(null);
  if (list.data && !opened) setOpened(new Set(list.data.items.filter((n) => !n.read).map((n) => n.id)));
  const { fresh, earlier } = useMemo(() => {
    const isNew = (n: AppNotification) => !n.read || Boolean(opened?.has(n.id));
    return { fresh: items.filter(isNew), earlier: items.filter((n) => !isNew(n)) };
  }, [items, opened]);

  // Seen: marked read on the server, so the badge and the app icon's number clear.
  useEffect(() => {
    if (unread > 0 && !markRead.isPending) markRead.mutate(undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unread]);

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
          <Text variant="h1">Notifications.</Text>
        </View>

        {list.isPending ? (
          <View style={styles.center}>
            <ActivityIndicator color={colors.muted} />
          </View>
        ) : list.isError && !items.length ? (
          <EmptyState icon={Bell} title="Couldn’t load your notifications" message="Pull down to try again." />
        ) : !items.length ? (
          <EmptyState
            icon={Bell}
            title="Nothing yet"
            message="Who joins your events, invites to someone else’s, and reminders before an event starts and ends all show up here."
          />
        ) : (
          <>
            {fresh.length > 0 && <Group title="New" items={fresh} isNew />}
            {earlier.length > 0 && <Group title={fresh.length ? 'Earlier' : 'All caught up'} items={earlier} icon={fresh.length ? undefined : CheckCheck} />}
          </>
        )}
      </ScrollView>
    </View>
  );
}

function Group({ title, items, icon: Icon, isNew = false }: { title: string; items: AppNotification[]; icon?: LucideIcon; isNew?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={styles.section}>
      <View style={styles.groupTitle}>
        {Icon && <Icon size={14} color={colors.muted} />}
        <Text variant="eyebrow">{title}</Text>
      </View>
      <View style={styles.card}>
        {items.map((n, i) => (
          <Item key={n.id} n={n} first={i === 0} isNew={isNew} />
        ))}
      </View>
    </View>
  );
}

function Item({ n, first, isNew }: { n: AppNotification; first: boolean; isNew: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const Icon = ICONS[n.kind] ?? Bell;
  const tappable = n.action.type !== 'none';
  return (
    <Pressable
      accessibilityRole={tappable ? 'button' : undefined}
      accessibilityLabel={`${isNew ? 'New. ' : ''}${n.title}. ${n.body}`}
      disabled={!tappable}
      onPress={() => followAction(n.action)}
      style={({ pressed }) => [styles.item, !first && styles.divider, pressed && styles.pressed]}>
      <View style={[styles.icon, isNew && { backgroundColor: colors.primary }]}>
        <Icon size={17} color={isNew ? colors.onPrimary : colors.accent} />
      </View>
      <View style={styles.flex}>
        <View style={styles.titleRow}>
          <Text variant="bodyStrong" style={styles.flex}>
            {n.title}
          </Text>
          <Text variant="caption" color="subtle">
            {ago(n.createdAt)}
          </Text>
        </View>
        <Text variant="caption" color="muted">
          {n.body}
        </Text>
      </View>
    </Pressable>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: screenPadding, gap: space.xl },
  back: { width: 40, height: 40, justifyContent: 'center' },
  heading: { gap: space.sm, marginTop: space.sm },
  center: { padding: space['2xl'], alignItems: 'center' },
  section: { gap: space.md },
  groupTitle: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  card: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'flex-start', gap: space.md, paddingVertical: 14, paddingHorizontal: space.lg },
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  pressed: { opacity: 0.75 },
  icon: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 2 },
  titleRow: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
}));
