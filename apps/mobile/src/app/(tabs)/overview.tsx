import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import { ArrowUpRight, Calendar, Check, ChevronRight, Download, Eye, MapPin, Package, Plus, QrCode, ShieldCheck, UserCheck, UserX } from 'lucide-react-native';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';

import { Button, LoadingState, Text } from '@/components/ui';
import { HOST_PHOTO_LIMIT, upgradesFrom, type Plan } from '@eventshare/shared';
import { radius, screenPadding, space } from '@/constants/theme';
import { EventBadge } from '@/features/events/event-card';
import { HostHeader } from '@/features/events/event-header';
import { openVenue } from '@/features/events/directions';
import { longDates } from '@/features/events/identity';
import { contactForCustomPackage, openPlans, packageName, planOf, PlanTag, shortDate } from '@/features/events/plan';
import { useShootingPhase } from '@/features/events/shooting-window';
import { NoEventYet } from '@/features/events/no-event';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { openGuestView } from '@/features/events/open-event';
import { openPhoto } from '@/features/gallery/album-view';
import { FilteredImage } from '@/features/gallery/photo-filters';
import { PhotoCell } from '@/features/gallery/photo-grid';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { useMembers, usePhotographerInvites, usePhotos } from '@/services/api/hooks';
import { makeStyles, ThemeProvider, useEventLook, useTheme } from '@/theme';
import { plural } from '@/utils/format';

/** The host's dashboard: the event, how it's going, invite, shoot, review, and the live feed. */
export default function Overview() {
  const { colors } = useTheme();
  const styles = useStyles();
  const { id, event, query } = useCurrentEvent();
  const photos = usePhotos(id);
  const look = useEventLook();
  const closed = useShootingPhase(event) === 'closed';
  const pull = usePullToRefresh(() => [query.refetch(), photos.refetch()]);
  if (!id) return <NoEventYet title="Overview" />;
  if (!event) return <LoadingState />;

  const latest = (photos.data?.pages[0]?.items ?? []).filter((p) => !p.pendingReview).slice(0, 6);
  const live = event.memberCount > 1 && !closed;
  /** The next package up, if there is one. */
  const next = upgradesFrom(event.plan)[0];

  return (
    <View style={styles.screen}>
      <HostHeader event={event} title="Overview" />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl {...pull} />
        }>
        <View style={styles.card}>
          {/* The cover is what guests see: the event's own badge and name font. */}
          <ThemeProvider theme={look}>
            <View style={styles.cover}>
              <FilteredImage uri={event.coverUrl} filter={event.posterUrl ? 'natural' : event.filter} style={StyleSheet.absoluteFill} />
              <LinearGradient colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.5)']} locations={[0.35, 1]} style={StyleSheet.absoluteFill} />
              <View style={styles.status}>
                <View style={[styles.statusDot, !live && { backgroundColor: colors.subtle }]} />
                <Text variant="eyebrow" style={styles.statusText}>
                  {closed ? 'Uploads closed' : live ? 'Live · uploads open' : 'Ready for guests'}
                </Text>
              </View>
              <View style={styles.planTag}>
                <PlanTag event={event} onCover />
              </View>
              <View style={styles.badge}>
                <EventBadge event={event} size={40} />
              </View>
              <Text variant="h1" numberOfLines={2} style={styles.coverName}>
                {event.name}
              </Text>
            </View>
          </ThemeProvider>
          <View style={styles.cardInfo}>
            <View style={styles.row}>
              <Calendar size={14} color={colors.muted} />
              <Text variant="caption" color="muted">
                {event.startsAt ? longDates(event) : 'No date set'}
              </Text>
            </View>
            <Pressable
              disabled={!event.location}
              accessibilityRole={event.location ? 'link' : undefined}
              accessibilityHint={event.location ? 'Opens the venue in Maps' : undefined}
              hitSlop={8}
              onPress={() => event.location && openVenue(event.location, event.place)}
              style={styles.row}>
              <MapPin size={14} color={colors.muted} />
              <Text variant="caption" color="muted" style={event.location ? styles.venueLink : undefined}>
                {event.location ?? 'Venue to be announced'}
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.stats}>
          <Stat value={`${event.guestCount}/${planOf(event).maxGuests}`} label="Guests in" />
          <Stat value={String(event.photoCount)} label="Photos" />
          <Stat value={`${event.photographerCount}/${planOf(event).photographers}`} label="Photographers" />
        </View>

        {/* People who tried to join while the guest list was full: the host hears about it, with the way to make room. */}
        {event.turnedAway > 0 && (
          <Pressable
            accessibilityRole="button"
            accessibilityHint={next ? 'Opens the packages' : 'Writes to Klickers about a custom package'}
            onPress={() => (next ? openPlans() : contactForCustomPackage(event))}
            style={({ pressed }) => [styles.guestView, styles.away, pressed && { opacity: 0.85 }]}>
            <View style={[styles.guestViewIcon, { backgroundColor: colors.surface }]}>
              <UserX size={18} color={colors.ink} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.guestViewTitle}>
                {plural(event.turnedAway, 'person', 'people')} couldn{'’'}t join
              </Text>
              <Text style={styles.guestViewCaption}>
                Your guest list is full ({event.guestCount}/{planOf(event).maxGuests}).{' '}
                {next ? 'Upgrade to make room, then ask them to try again.' : 'Ask us about a custom package to make room.'}
              </Text>
            </View>
            <ChevronRight size={16} color={colors.ink} />
          </Pressable>
        )}

        {/* While a bigger package exists: a solid Upgrade block with what it adds. On the top package: a plain row. */}
        {next ? (
          <UpgradeCard top={upgradesFrom(event.plan).at(-1) ?? next} full={event.guestCount >= planOf(event).maxGuests} />
        ) : (
          <Pressable accessibilityRole="button" onPress={openPlans} style={({ pressed }) => [styles.guestView, pressed && { backgroundColor: colors.field }]}>
            <View style={styles.guestViewIcon}>
              <Package size={18} color={colors.ink} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.guestViewTitle}>{packageName(event)}</Text>
              <Text style={styles.guestViewCaption}>Gallery open until {shortDate(event.accessEndsAt)}. Need more? Ask about a custom package.</Text>
            </View>
            <ChevronRight size={16} color={colors.ink} />
          </Pressable>
        )}

        <View style={styles.actions}>
          <View style={styles.flex}>
            <Button label="Invite guests" leadingIcon={QrCode} fullWidth onPress={() => router.push('/invite')} />
          </View>
          <View style={styles.flex}>
            <Button label="Download all" leadingIcon={Download} variant="secondary" fullWidth onPress={() => router.push('/download')} />
          </View>
        </View>
        {/* As in the prototype: the host sees and shoots as guests do, on a host's bigger roll. */}
        <Pressable accessibilityRole="button" onPress={openGuestView} style={({ pressed }) => [styles.guestView, pressed && { backgroundColor: colors.field }]}>
          <View style={styles.guestViewIcon}>
            <Eye size={18} color={colors.ink} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.guestViewTitle}>Open guest view</Text>
            <Text style={styles.guestViewCaption}>See it and shoot as your guests do. Hosts get {HOST_PHOTO_LIMIT.toLocaleString('en-IN')} shots.</Text>
          </View>
          <ChevronRight size={16} color={colors.ink} />
        </Pressable>

        {(event.joinRequestCount ?? 0) > 0 && (
          <Pressable accessibilityRole="button" onPress={() => router.navigate('/(tabs)/people')} style={styles.review}>
            <UserCheck size={18} color={colors.notice} />
            <Text variant="label" color="notice" style={styles.flex}>
              {plural(event.joinRequestCount ?? 0, 'person', 'people')} waiting to join
            </Text>
            <ChevronRight size={16} color={colors.notice} />
          </Pressable>
        )}

        {event.pendingRefillCount > 0 && (
          <Pressable accessibilityRole="button" onPress={() => router.navigate('/(tabs)/people')} style={styles.review}>
            <Plus size={18} color={colors.notice} />
            <Text variant="label" color="notice" style={styles.flex}>
              {event.pendingRefillCount} guest{event.pendingRefillCount === 1 ? '' : 's'} asking for more shots
            </Text>
            <ChevronRight size={16} color={colors.notice} />
          </Pressable>
        )}

        {event.pendingReviewCount > 0 && (
          <Pressable accessibilityRole="button" onPress={() => router.navigate('/(tabs)/gallery')} style={styles.review}>
            <ShieldCheck size={18} color={colors.notice} />
            <Text variant="label" color="notice" style={styles.flex}>
              {event.pendingReviewCount} guest photo{event.pendingReviewCount === 1 ? '' : 's'} waiting for your review
            </Text>
            <ChevronRight size={16} color={colors.notice} />
          </Pressable>
        )}

        <View style={styles.feedHead}>
          <View style={styles.row}>
            <View style={styles.liveDot} />
            <Text variant="eyebrow">Live feed</Text>
          </View>
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => router.navigate('/(tabs)/gallery')} style={styles.row}>
            <Text variant="label">Gallery</Text>
            <ChevronRight size={15} color={colors.ink} />
          </Pressable>
        </View>
        {latest.length > 0 ? (
          <View style={styles.feed}>
            {[latest.slice(0, 3), latest.slice(3, 6)].filter((r) => r.length).map((r, i) => (
              <View key={i} style={styles.feedRow}>
                {r.map((p) => (
                  <PhotoCell key={p.id} tile={{ kind: 'remote', photo: p }} onOpen={openPhoto} filter={event.filter} />
                ))}
                {Array.from({ length: 3 - r.length }, (_, j) => (
                  <View key={j} style={styles.flex} />
                ))}
              </View>
            ))}
          </View>
        ) : (
          <Text variant="caption" color="muted">
            Photos show up here as soon as guests start shooting.
          </Text>
        )}

        <PhotographersCard eventId={event.id} slots={planOf(event).photographers} pool={planOf(event).photographerPhotos} />
      </ScrollView>
    </View>
  );
}

/**
 * As in the prototype: each designated photographer (joined or still invited) with their
 * uploads out of the photos they share, and Manage to go to People.
 */
function PhotographersCard({ eventId, slots, pool }: { eventId: string; slots: number; pool: number }) {
  const styles = useStyles();
  const members = useMembers(eventId);
  const invites = usePhotographerInvites(eventId);
  const rows = [
    ...(members.data ?? []).filter((m) => m.role === 'photographer').map((m) => ({ key: m.userId, name: m.name, uploads: m.photosUsed })),
    ...(invites.data ?? []).map((i) => ({ key: i.id, name: i.name || i.email, uploads: 0 })),
  ];
  return (
    <View style={styles.phCard}>
      <View style={styles.phHead}>
        <Text style={styles.phTitle}>Designated photographers</Text>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => router.navigate('/(tabs)/people')}>
          <Text style={styles.phManage}>Manage</Text>
        </Pressable>
      </View>
      {rows.length === 0 ? (
        <Text style={styles.phEmpty}>
          None yet. Add {slots === 1 ? 'one photographer' : `up to ${slots} photographers`}, sharing {pool.toLocaleString('en-IN')} photos.
        </Text>
      ) : (
        rows.map((r) => (
          <View key={r.key} style={styles.phRow}>
            <View style={styles.phLine}>
              <Text style={styles.phName} numberOfLines={1}>
                {r.name}
              </Text>
              <Text style={styles.phCount}>
                {r.uploads.toLocaleString('en-IN')} / {pool.toLocaleString('en-IN')}
              </Text>
            </View>
            <View style={styles.phTrack}>
              <View style={[styles.phFill, { width: `${Math.min(100, (r.uploads / pool) * 100)}%` }]} />
            </View>
          </View>
        ))
      )}
    </View>
  );
}

/**
 * The way up, compact and in the event's primary colour with a soft glow so it catches the eye:
 * how far upgrading can take the event (the biggest package, "up to") on the left, an Upgrade button on the right.
 * Prices and the packages in between live on the packages screen.
 */
function UpgradeCard({ top, full }: { top: Plan; full: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const specs = [
    `${top.maxGuests} guests, ${top.maxGuestShots} photos each`,
    `${top.photographers} photographers, ${top.photographerPhotos.toLocaleString('en-IN')} photos`,
    `Gallery open ${top.accessDays === 365 ? '12 months' : `${top.accessDays} days`}`,
  ];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Upgrade. Up to ${specs.join(', ')}`}
      onPress={openPlans}
      style={({ pressed }) => [styles.up, { shadowColor: colors.primary }, pressed && styles.upPressed]}>
      {/* A light sheen across the top-left edge. */}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(255,255,255,0.16)', 'rgba(255,255,255,0)']}
        start={{ x: 0, y: 0 }}
        end={{ x: 0.7, y: 1 }}
        style={[StyleSheet.absoluteFill, styles.upSheen]}
      />
      <View style={styles.upSpecs}>
        <Text style={styles.upFull}>{full ? 'Guest list full · upgrade for up to' : 'Upgrade for up to'}</Text>
        {specs.map((s) => (
          <View key={s} style={styles.row}>
            <Check size={13} color={colors.onPrimary} strokeWidth={2.75} />
            <Text style={styles.upSpec}>{s}</Text>
          </View>
        ))}
      </View>
      <View style={styles.upButton}>
        <Text style={[styles.upButtonText, { color: colors.primary }]}>Upgrade</Text>
        <ArrowUpRight size={16} color={colors.primary} strokeWidth={2.75} />
      </View>
    </Pressable>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  const styles = useStyles();
  return (
    <View style={styles.stat}>
      <Text variant="h2">{value}</Text>
      <Text variant="caption" color="muted" numberOfLines={1} adjustsFontSizeToFit>
        {label}
      </Text>
    </View>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  venueLink: { textDecorationLine: 'underline' },
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { padding: screenPadding - 4, paddingBottom: space['3xl'], gap: space.md + 2 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  card: { borderRadius: radius.xl + 2, overflow: 'hidden', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  cover: { height: 168, backgroundColor: colors.sage, justifyContent: 'flex-end', padding: space.lg },
  status: {
    position: 'absolute',
    top: space.md,
    left: space.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: radius.full,
    backgroundColor: 'rgba(255,255,255,0.92)',
  },
  statusDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#3F9A4F' },
  statusText: { color: '#273C32', fontSize: 10, lineHeight: 14, letterSpacing: 1 },
  badge: { position: 'absolute', top: space.md, right: space.md },
  // Under the status pill: the package this event was bought on.
  planTag: { position: 'absolute', top: space.md + 30, left: space.md },
  coverName: { color: '#FFFFFF' },
  cardInfo: { padding: space.lg, gap: 6 },
  stats: { flexDirection: 'row', gap: space.sm },
  stat: { flex: 1, padding: space.md, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, gap: 2 },
  actions: { flexDirection: 'row', gap: space.sm },
  review: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.sm + 2,
    padding: space.md + 2,
    borderRadius: radius.lg,
    backgroundColor: colors.noticeBg,
  },
  feedHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.xs },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent },
  feed: { gap: space.xs },
  feedRow: { flexDirection: 'row', gap: space.xs },
  guestView: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  away: { backgroundColor: colors.warm, borderColor: colors.warm },
  guestViewIcon: { width: 36, height: 36, borderRadius: 11, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  guestViewTitle: { fontFamily: fonts.sansSemiBold, fontSize: 14, lineHeight: 18, color: colors.ink },
  guestViewCaption: { fontFamily: fonts.sans, fontSize: 12, lineHeight: 16, color: colors.muted },
  // The glow: a soft shadow in the card's own colour (iOS); Android gets elevation.
  up: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 12,
    paddingLeft: 16,
    paddingRight: 12,
    borderRadius: 16,
    backgroundColor: colors.primary,
    shadowOpacity: 0.45,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 4 },
    elevation: 8,
  },
  upPressed: { opacity: 0.92, transform: [{ scale: 0.99 }] },
  upSheen: { borderRadius: 16 },
  upFull: { fontFamily: fonts.sansSemiBold, fontSize: 11, lineHeight: 14, color: colors.onPrimary, opacity: 0.8, letterSpacing: 0.4 },
  upSpecs: { flex: 1, gap: 4 },
  upSpec: { flex: 1, fontFamily: fonts.sansMedium, fontSize: 13, lineHeight: 17, color: colors.onPrimary },
  upButton: { flexDirection: 'row', alignItems: 'center', gap: 4, height: 38, paddingHorizontal: 14, borderRadius: radius.full, backgroundColor: colors.onPrimary },
  upButtonText: { fontFamily: fonts.sansSemiBold, fontSize: 14, lineHeight: 18 },
  // The prototype's card: 18 round, hairline edge, 14/16 padding, rows 12 apart.
  phCard: { borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, paddingVertical: 14, paddingHorizontal: 16, gap: 12 },
  phHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  phTitle: { fontFamily: fonts.sansSemiBold, fontSize: 14, lineHeight: 18, color: colors.ink },
  phManage: { fontFamily: fonts.sansSemiBold, fontSize: 13, lineHeight: 18, color: colors.primary },
  phEmpty: { fontFamily: fonts.sans, fontSize: 13, lineHeight: 18, color: colors.muted },
  phRow: { gap: 6 },
  phLine: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  phName: { flex: 1, fontFamily: fonts.sansMedium, fontSize: 13, lineHeight: 18, color: colors.ink },
  phCount: { fontFamily: fonts.mono, fontSize: 12, lineHeight: 18, color: colors.muted },
  phTrack: { height: 5, borderRadius: 3, backgroundColor: colors.field, overflow: 'hidden' },
  phFill: { height: '100%', borderRadius: 3, backgroundColor: colors.primary },
}));
