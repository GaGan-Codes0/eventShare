import type { EventDetail, Page, Photo } from '@eventshare/shared';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useState, useSyncExternalStore } from 'react';
import { StyleSheet, View } from 'react-native';

import { Text } from '@/components/ui';
import { space } from '@/constants/theme';
import { VoicePlayer } from '@/features/capture/voice-player';
import { stampText } from '@/features/events/identity';
import { keys } from '@/services/api/hooks';
import { usePreferences } from '@/store/preferences';
import { makeStyles } from '@/theme';

import { FilteredImage } from './photo-filters';
import { stableSource } from './stable-image';

/**
 * The photo, wherever it was opened from (album, gallery, a filter, the home strip). Follows the
 * cache, so a like (or approval) shows here at once.
 */
export function useCachedPhoto(eventId: string, id: string) {
  const qc = useQueryClient();
  const find = useCallback(() => {
    for (const [, data] of qc.getQueriesData<InfiniteData<Page<Photo>>>({ queryKey: keys.photos(eventId) })) {
      const found = data?.pages.flatMap((p) => p.items).find((p) => p.id === id);
      if (found) return found;
    }
    return null;
  }, [qc, eventId, id]);
  const subscribe = useCallback((onChange: () => void) => qc.getQueryCache().subscribe(onChange), [qc]);
  return useSyncExternalStore(subscribe, find);
}

type Props = { eventId: string; id: string; event: EventDetail | undefined; active: boolean; area: { width: number; height: number } };

/** One photo, video or voice note in the viewer, shown whole. Only the one on screen plays. */
export function PhotoPage({ eventId, id, event, active, area }: Props) {
  const styles = useStyles();
  const prefs = usePreferences();
  const photo = useCachedPhoto(eventId, id);
  // The picture's real shape, once it loads (older photos have no stored size).
  const [loadedRatio, setLoadedRatio] = useState<number | null>(null);
  const onPhotoLoad = useCallback((w: number, h: number) => w && h && setLoadedRatio(w / h), []);

  if (!photo) {
    return (
      <View style={[area, styles.gone]}>
        <Text variant="caption" style={styles.goneText}>
          This one isn’t in the album any more.
        </Text>
      </View>
    );
  }
  const still = photo.thumbUrl ? stableSource(photo.thumbUrl) : undefined;
  return (
    <View style={area}>
      {photo.kind === 'video' ? (
        active && photo.url ? (
          <VideoPlayer uri={photo.url} />
        ) : (
          <Image source={still} style={StyleSheet.absoluteFill} contentFit="contain" />
        )
      ) : photo.kind === 'voice' ? (
        active && photo.url && <VoicePlayer uri={photo.url} durationMs={photo.durationMs ?? 0} style={StyleSheet.absoluteFill} />
      ) : event && event.filter !== 'natural' ? (
        <FilteredImage uri={photo.previewUrl ?? photo.url} filter={event.filter} fit="contain" style={StyleSheet.absoluteFill} onLoad={onPhotoLoad} />
      ) : (
        <Image
          source={photo.url ? stableSource(photo.previewUrl ?? photo.url) : undefined}
          placeholder={still}
          placeholderContentFit="contain"
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          transition={200}
          onLoad={(e) => onPhotoLoad(e.source.width, e.source.height)}
          accessibilityLabel={`Photo by ${photo.uploader.name}`}
        />
      )}
      {photo.kind === 'photo' && event?.dateStamp && prefs.dateStamp && (
        <Text style={[styles.stamp, stampSpot(area, loadedRatio ?? (photo.width && photo.height ? photo.width / photo.height : 4 / 5))]}>
          {stampText(event, photo.takenAt ?? photo.createdAt)}
        </Text>
      )}
    </View>
  );
}

/** A video, played as filmed with the phone's own controls (the event's look is for photos). */
function VideoPlayer({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (p) => p.play());
  return <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls accessibilityLabel="Video" />;
}

/** The photo is shown whole (contain), so put the stamp in the picture's own bottom-right corner. */
function stampSpot(area: { width: number; height: number }, ratio: number) {
  const shown = area.width / area.height > ratio ? { width: area.height * ratio, height: area.height } : { width: area.width, height: area.width / ratio };
  return { right: (area.width - shown.width) / 2 + space.md, bottom: (area.height - shown.height) / 2 + space.sm + 2 };
}

const useStyles = makeStyles(({ fonts }) => ({
  stamp: {
    position: 'absolute',
    fontFamily: fonts.mono,
    fontSize: 10,
    letterSpacing: 1.2,
    color: 'rgba(255,255,255,0.92)',
    textShadowColor: 'rgba(0,0,0,0.55)',
    textShadowRadius: 4,
  },
  gone: { alignItems: 'center', justifyContent: 'center' },
  goneText: { color: 'rgba(244,242,223,0.7)' },
}));
