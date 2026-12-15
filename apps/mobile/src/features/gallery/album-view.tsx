import type { EventDetail, Photo, PhotoListFilter, ShootingPhase } from '@eventshare/shared';
import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Camera, Download, Images, Lock, ScanFace } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button, Chips, LoadingState, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { HostHeader } from '@/features/events/event-header';
import { useShootingPhase } from '@/features/events/shooting-window';
import { retryNow } from '@/features/uploads/queue';
import { useUploadQueue } from '@/features/uploads/use-upload-queue';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { keys, useMe, usePhotos } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';
import { plural } from '@/utils/format';

import { forGuests } from './for-guests';
import { PhotoCell, tileKey, type Tile } from './photo-grid';

const GUEST_FILTERS: { value: PhotoListFilter; label: string }[] = [
  { value: 'all', label: 'Everyone' },
  { value: 'photographers', label: 'Photographers' },
  { value: 'mine', label: 'Mine' },
];
/** Find my photos: the photos your face is in. */
const ME_FILTER = { value: 'me', label: 'Me' } as const;

/** "The album opens when the event ends." */
export function lockText(event: Pick<EventDetail, 'revealMode' | 'albumOpensAt'>) {
  if (!event.albumOpensAt) return 'The album opens soon.';
  const at = new Date(event.albumOpensAt);
  const when = at.toLocaleString('en-GB', { weekday: 'long', hour: 'numeric', minute: '2-digit' });
  return event.revealMode === 'morning' ? `The album opens ${when}, like collecting prints.` : `The album opens when the event ends (${when}).`;
}

/** `filter` is the list it was tapped in: swiping goes through the same one. */
export function openPhoto(photo: Photo, filter: PhotoListFilter = 'all') {
  router.push({ pathname: '/photo/[id]', params: { id: photo.id, eventId: photo.eventId, filter } });
}

/** Why a list is empty, and whether taking a photo now would change that. */
function emptyText(filter: PhotoListFilter, host: boolean, phase: ShootingPhase): { title: string; message: string; camera?: boolean } {
  if (filter === 'review') return { title: 'All reviewed', message: 'Nothing is waiting for your OK.' };
  if (filter === 'hidden') return { title: 'Nothing hidden', message: 'Photos you hide from guests are kept here.' };
  if (filter === 'me') return { title: 'None yet', message: 'Photos your face is in will show up here as they’re added.' };
  if (filter === 'photographers') return { title: 'Nothing here yet', message: 'Photos from the designated photographers will appear here.' };
  if (filter === 'guests') return { title: 'Nothing here yet', message: 'Photos guests take will appear here.' };
  if (phase === 'closed') return { title: 'No photos', message: 'The camera has closed for this event.' };
  if (phase === 'early') return { title: 'Nothing here yet', message: 'The camera opens on the day of the event.' };
  return { title: 'Nothing here yet', message: host ? 'Photos guests take will appear here.' : 'Your shots will appear here.', camera: true };
}

/**
 * Guests: "The album" with Everyone / Photographers / Mine, locked until it opens.
 * Host (Gallery): every photo, plus the review queue and hidden ones.
 */
export function AlbumView({ event, host }: { event: EventDetail; host: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const [picked, setFilter] = useState<PhotoListFilter>('all');
  // "Me" falls back to everything if the hosts turn Find my photos off while it's showing.
  const filter = picked === 'me' && !event.findMyPhotos ? 'all' : picked;
  // "Me" before you've taken your selfie: show how to start instead of the photos.
  const needsSelfie = filter === 'me' && !event.hasFaceProfile;
  const photos = usePhotos(event.id, filter);
  const pull = usePullToRefresh(() => {
    retryNow();
    return [photos.refetch()];
  });
  const queue = useUploadQueue(event.id);
  const phase = useShootingPhase(event);
  /** The host in guest view: the server sends them everything, guests don't get hidden photos. */
  const hostAsGuest = !host && event.role === 'host';
  const locked = !host && !event.albumOpen && filter !== 'mine';

  const hostFilters = useMemo(() => {
    const chips: { value: PhotoListFilter; label: string }[] = [
      { value: 'all', label: 'All' },
      { value: 'photographers', label: 'Photographers' },
      { value: 'guests', label: 'Guests' },
    ];
    // Stays while you're on it, also after the last one is approved.
    if (event.requireReview || event.pendingReviewCount > 0 || filter === 'review') chips.push({ value: 'review', label: `Review · ${event.pendingReviewCount}` });
    chips.push({ value: 'hidden', label: 'Hidden' });
    if (event.findMyPhotos) chips.push(ME_FILTER);
    return chips;
  }, [event.requireReview, event.pendingReviewCount, event.findMyPhotos, filter]);
  const guestFilters = useMemo(() => (event.findMyPhotos ? [...GUEST_FILTERS, ME_FILTER] : GUEST_FILTERS), [event.findMyPhotos]);

  // Faces in older photos nobody has read yet are found on this phone, in the background: the
  // host's, and a guest's once they've taken their selfie (so "Me" covers the whole album, not just
  // photos taken since). Runs again when the album opens, as a guest can then see more.
  const qc = useQueryClient();
  const [backfilled, setBackfilled] = useState(0);
  const lookForFaces = event.findMyPhotos && (host || event.hasFaceProfile);
  useEffect(() => {
    if (!lookForFaces) return;
    import('@/features/faces/scan')
      .then(({ backfill }) => backfill(event.id, setBackfilled))
      .then(() => qc.invalidateQueries({ queryKey: keys.photoList(event.id, 'me') }))
      .catch(() => undefined);
  }, [lookForFaces, event.id, event.albumOpen, qc]);

  const tiles = useMemo<Tile[]>(() => {
    const all = photos.data?.pages.flatMap((p) => p.items) ?? [];
    const remote = hostAsGuest && filter !== 'mine' ? forGuests(all) : all;
    const local = filter === 'all' || filter === 'mine' ? queue.items.map((item) => ({ kind: 'local' as const, item })) : [];
    return [...local, ...remote.map((photo) => ({ kind: 'remote' as const, photo }))];
  }, [photos.data, queue.items, filter, hostAsGuest]);

  const rows = useMemo(() => {
    const out: Tile[][] = [];
    for (let i = 0; i < tiles.length; i += 3) out.push(tiles.slice(i, i + 3));
    return out;
  }, [tiles]);

  const empty = emptyText(filter, host, phase);
  const failed = photos.isError && !photos.data;

  const header = host ? null : (
    <View style={[styles.guestTop, { paddingTop: insets.top + space.md }]}>
      <Text variant="h1">The album</Text>
      <Text variant="caption" color="muted">
        {event.photoCount
          ? `${plural(event.photoCount, 'photo')} from ${plural(event.memberCount, 'person', 'people')}`
          : `No photos yet · ${plural(event.memberCount, 'person', 'people')} in`}
      </Text>
    </View>
  );

  return (
    <View style={styles.screen}>
      {host && <HostHeader event={event} title="Gallery" />}
      {header}
      <View style={styles.chips}>
        {host ? (
          <Chips wrap accessibilityLabel="Show" options={hostFilters} value={filter} onChange={setFilter} />
        ) : (
          <Chips accessibilityLabel="Show" options={guestFilters} value={filter} onChange={setFilter} />
        )}
        {host && (
          <View style={styles.captionRow}>
            <Text variant="caption" color="muted" style={styles.flex}>
              {filter === 'all'
                ? `${plural(event.photoCount, 'photo')} live`
                : needsSelfie
                  ? 'Photos you’re in'
                  : plural(tiles.length, 'photo')}
              {backfilled > 0 && ` · ${backfilled.toLocaleString('en-IN')} checked for faces`}
            </Text>
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => router.push('/download')} style={styles.downloadLink}>
              <Download size={15} color={colors.ink} />
              <Text variant="label">Download</Text>
            </Pressable>
          </View>
        )}
        {filter === 'me' && event.hasFaceProfile && (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => router.push('/find-me')} style={styles.downloadLink}>
            <ScanFace size={15} color={colors.ink} />
            <Text variant="caption" color="muted">
              Photos your face is in{!host && backfilled > 0 && ` · ${backfilled.toLocaleString('en-IN')} checked`} ·{' '}
              <Text variant="label">Change</Text>
            </Text>
          </Pressable>
        )}
      </View>
      {needsSelfie ? (
        <View style={styles.body}>
          <View style={[styles.locked, { backgroundColor: colors.sage }]}>
            <View style={styles.lockIcon}>
              <ScanFace size={20} color={colors.primaryText} />
            </View>
            <Text variant="h2">Find the photos you’re in</Text>
            <Text variant="caption" color="muted" align="center" style={styles.lockText}>
              Take a selfie and see every photo your face is in. Your selfie stays on your phone.
            </Text>
            <Button label="Take a selfie" leadingIcon={ScanFace} onPress={() => router.push('/find-me')} style={styles.emptyCta} />
          </View>
        </View>
      ) : photos.isPending ? (
        <LoadingState />
      ) : (
        <FlatList
          data={locked ? [] : rows}
          keyExtractor={(row) => tileKey(row[0])}
          contentContainerStyle={styles.body}
          onEndReached={() => photos.hasNextPage && !photos.isFetchingNextPage && photos.fetchNextPage()}
          onEndReachedThreshold={0.6}
          refreshControl={
            <RefreshControl {...pull} />
          }
          ListEmptyComponent={
            locked ? (
              <View style={styles.locked}>
                <View style={styles.lockIcon}>
                  <Lock size={20} color={colors.primaryText} />
                </View>
                <Text variant="h2">Developing…</Text>
                <Text variant="caption" color="muted" align="center" style={styles.lockText}>
                  {lockText(event)} Your own shots are under Mine.
                </Text>
              </View>
            ) : (
              <View style={styles.empty}>
                <View style={[styles.lockIcon, { backgroundColor: colors.sage }]}>
                  <Images size={20} color={colors.primaryText} />
                </View>
                <Text variant="h2" align="center">
                  {failed ? 'Can’t load photos' : empty.title}
                </Text>
                <Text variant="caption" color="muted" align="center">
                  {failed ? photos.error?.message : empty.message}
                </Text>
                {failed ? (
                  <Button label="Try again" variant="secondary" loading={photos.isFetching} onPress={() => photos.refetch()} style={styles.emptyCta} />
                ) : (
                  empty.camera && <Button label="Open camera" leadingIcon={Camera} onPress={() => router.navigate('/(tabs)/camera')} style={styles.emptyCta} />
                )}
              </View>
            )
          }
          ListFooterComponent={photos.isFetchingNextPage ? <ActivityIndicator color={colors.primary} /> : undefined}
          renderItem={({ item: row }) => (
            <View style={styles.row}>
              {row.map((t) => (
                <PhotoCell key={tileKey(t)} tile={t} meId={host ? undefined : me.data?.id} onOpen={(p) => openPhoto(p, filter)} filter={event.filter} />
              ))}
              {Array.from({ length: 3 - row.length }, (_, i) => (
                <View key={i} style={styles.flex} />
              ))}
            </View>
          )}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  guestTop: { paddingHorizontal: screenPadding, paddingBottom: space.md, gap: space.xs },
  captionRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  downloadLink: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  chips: { paddingHorizontal: screenPadding - 4, paddingTop: space.md, paddingBottom: space.sm, gap: space.sm },
  body: { paddingHorizontal: screenPadding - 4, paddingTop: space.xs, paddingBottom: space['4xl'], gap: space.xs },
  row: { flexDirection: 'row', gap: space.xs },
  flex: { flex: 1 },
  locked: {
    marginTop: 6,
    paddingVertical: 28,
    paddingHorizontal: 22,
    borderRadius: radius.xl + 2,
    backgroundColor: colors.sage,
    alignItems: 'center',
    gap: space.sm + 2,
  },
  lockIcon: { width: 46, height: 46, borderRadius: 14, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  lockText: { maxWidth: 260 },
  empty: { paddingVertical: 44, paddingHorizontal: space.xl, alignItems: 'center', gap: space.sm + 2 },
  emptyCta: { marginTop: space.xs },
}));
