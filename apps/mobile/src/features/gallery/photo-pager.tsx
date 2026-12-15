import type { EventDetail, PhotoListFilter } from '@eventshare/shared';
import { useCallback, useMemo, useState } from 'react';
import { FlatList, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { usePhotos } from '@/services/api/hooks';

import { forGuests } from './for-guests';
import { PhotoPage } from './photo-page';

type Props = {
  eventId: string;
  event: EventDetail | undefined;
  /** The list the photo was opened from, so swiping goes through the same photos in the same order. */
  filter: PhotoListFilter;
  /** A host in guest view doesn't come across hidden photos here either. */
  guestsOnly: boolean;
  id: string;
  onChange: (id: string) => void;
};

/** Swipe left and right through the list the photo was opened from, newest first. */
export function PhotoPager({ eventId, event, filter, guestsOnly, id, onChange }: Props) {
  // The album underneath keeps this list fresh: opening a photo doesn't ask for it all again.
  const photos = usePhotos(eventId, filter, { refetchOnMount: false });
  const [area, setArea] = useState<{ width: number; height: number } | null>(null);

  const listed = useMemo(() => {
    const all = photos.data?.pages.flatMap((p) => p.items) ?? [];
    return (guestsOnly ? forGuests(all) : all).map((p) => p.id);
  }, [photos.data, guestsOnly]);
  // The order is fixed when the viewer opens, so a new, hidden or deleted photo never moves the one
  // being looked at. Older ones are added to the end as they load.
  const [ids, setIds] = useState(() => (listed.includes(id) ? listed : [id]));
  const last = ids.findLast((x) => listed.includes(x));
  const older = last ? listed.slice(listed.indexOf(last) + 1).filter((x) => !ids.includes(x)) : [];
  if (older.length) setIds([...ids, ...older]);

  const index = Math.max(0, ids.indexOf(id));
  const width = area?.width ?? 0;
  const onScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const to = ids[Math.round(e.nativeEvent.contentOffset.x / width)];
      if (to && to !== id) onChange(to);
    },
    [ids, id, width, onChange],
  );

  return (
    <View
      style={{ flex: 1 }}
      onLayout={(e) => {
        const { width: w, height: h } = e.nativeEvent.layout;
        setArea((a) => (a?.width === w && a.height === h ? a : { width: w, height: h }));
      }}>
      {area && area.width > 0 && (
        <FlatList
          // A turned or resized screen starts again on the same photo, at the new width.
          key={area.width}
          horizontal
          pagingEnabled
          data={ids}
          keyExtractor={(x) => x}
          initialScrollIndex={index}
          getItemLayout={(_, i) => ({ length: area.width, offset: area.width * i, index: i })}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          showsHorizontalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={onScroll}
          onEndReached={() => photos.hasNextPage && !photos.isFetchingNextPage && void photos.fetchNextPage()}
          onEndReachedThreshold={3}
          extraData={id}
          renderItem={({ item }) => <PhotoPage eventId={eventId} id={item} event={event} active={item === id} area={area} />}
        />
      )}
    </View>
  );
}
