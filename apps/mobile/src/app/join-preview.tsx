import type { EventPreview } from '@eventshare/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { Aperture, ArrowRight, Camera, CheckCircle2, Clock, Images, X, type LucideIcon } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FocusStatusBar } from '@/components/focus-status-bar';
import { Banner, Button, LoadingState, Text } from '@/components/ui';
import { space } from '@/constants/theme';
import { EventBadge } from '@/features/events/event-card';
import { openVenue } from '@/features/events/directions';
import { inviteLine, longDates } from '@/features/events/identity';
import { openEvent } from '@/features/events/open-event';
import { ApiRequestError } from '@/services/api/client';
import { useEvent, useJoinEvent, useJoinPreview, useMe } from '@/services/api/hooks';
import { makeStyles, themeFor, ThemeProvider, useTheme } from '@/theme';

/** "You're invited to …", in the host's look: what you get, then Enter the event. */
export default function JoinPreviewScreen() {
  const { code } = useLocalSearchParams<{ code: string }>();
  const preview = useJoinPreview(code ?? null);
  if (preview.isPending) return <LoadingState />;
  if (preview.isError || !preview.data) {
    // Too many tries: wrong codes pause typing for an hour; any 30 tries in 10 minutes, for a few minutes.
    const err = preview.error instanceof ApiRequestError ? preview.error : null;
    const paused = err?.status === 429 ? (err.code === 'TOO_MANY_WRONG_CODES' ? 'Code entry is paused' : 'Slow down a little') : undefined;
    return <NotFound paused={paused} message={preview.error?.message ?? 'That code doesn’t match an event'} />;
  }
  return (
    <ThemeProvider theme={themeFor(preview.data.theme)}>
      <Invited code={code} event={preview.data} refresh={() => void preview.refetch()} />
    </ThemeProvider>
  );
}

function Invited({ code, event, refresh }: { code: string; event: EventPreview; refresh: () => void }) {
  const { colors, dark } = useTheme();
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const me = useMe();
  const join = useJoinEvent();

  // Already in it (scanned the code again, or the host checking their own card): open it, don't join.
  const mine = event.membership ?? null;
  // Their own roll, not the one a new guest would get.
  const roll = useEvent(mine?.eventId ?? null).data;
  const shots = roll
    ? roll.photoLimit === null
      ? 'Unlimited shots'
      : `${Math.max(0, roll.photoLimit - roll.photosUsed).toLocaleString('en-IN')} of ${roll.photoLimit.toLocaleString('en-IN')} shots left`
    : event.guestPhotoLimit === null
      ? 'Unlimited shots'
      : `${event.guestPhotoLimit} shots on your roll`;
  // The photographers besides you (the invite lists first names only).
  const covering = mine?.role === 'photographer';
  const self = covering ? event.photographers.indexOf(me.data?.name.split(' ')[0] ?? '') : -1;
  const photographers = event.photographers.filter((_, i) => i !== self);
  const shooters = photographers.length;
  const names = photographers.join(' & ');
  const photographerRow = covering
    ? {
        title: shooters ? `You and ${shooters} other photographer${shooters > 1 ? 's' : ''}` : 'You’re the photographer',
        caption: shooters ? `Covering the event with ${names}` : 'Covering the whole event',
      }
    : {
        title: shooters ? `${shooters} designated photographer${shooters > 1 ? 's' : ''}` : 'Shared by every guest',
        caption: shooters ? `${names} ${shooters > 1 ? 'are' : 'is'} covering the whole event` : 'Everyone’s photos land in one album',
      };
  const reveal = { live: 'Photos appear live for everyone', after: 'The album opens when the event ends', morning: 'The album opens next morning, 9 AM' }[
    event.revealMode
  ];
  const rows: { icon: LucideIcon; title: string; caption: string }[] = [
    { icon: Camera, title: shots, caption: mine?.role === 'host' ? 'On your host pass' : 'Your own roll for the event' },
    {
      icon: Aperture,
      ...photographerRow,
    },
    { icon: Images, title: reveal, caption: event.requireReview ? 'Hosts review guest photos first' : 'Full quality, nothing compressed' },
  ];

  const already = mine
    ? mine.role === 'host'
      ? 'You’re hosting this event'
      : mine.role === 'photographer'
        ? 'You’re already in this event as a photographer. Your photos are all there.'
        : 'You’ve already joined this event. Your photos and shots left are all there.'
    : null;

  const errorCode = join.error instanceof ApiRequestError ? join.error.code : undefined;
  // The host lets each new guest in (they typed the code): ask, then wait here while the host decides.
  const declined = event.approval === 'declined' || errorCode === 'JOIN_DECLINED';
  const [asked, setAsked] = useState(event.approval === 'waiting');
  const waiting = !mine && !declined && (event.approval === 'waiting' || (asked && errorCode === 'APPROVAL_PENDING'));
  // Removed by the host, or turned down: trying again can't help. A full event can still make room.
  const shutOut =
    declined || (join.error instanceof ApiRequestError && join.error.status === 403 && errorCode !== 'EVENT_FULL' && errorCode !== 'APPROVAL_PENDING');

  function go(eventId: string, role: Parameters<typeof openEvent>[1]) {
    router.dismissAll();
    openEvent(eventId, role);
  }

  function enter() {
    if (shutOut) {
      router.back();
      return;
    }
    if (mine) {
      go(mine.eventId, mine.role);
      return;
    }
    join.mutate(code, {
      onSuccess: (detail) => go(detail.id, detail.role),
      onError: (e) => {
        if (e instanceof ApiRequestError && e.code === 'APPROVAL_PENDING') {
          setAsked(true);
          refresh();
        }
      },
    });
  }

  // While waiting, the invite is checked every few seconds: let in → open the event; approval switched off → join now.
  const letIn = asked ? (mine ?? null) : null;
  const approvalOff = asked && !mine && event.approval === null;
  useEffect(() => {
    if (letIn) go(letIn.eventId, letIn.role);
  }, [letIn]);
  useEffect(() => {
    if (approvalOff && !join.isPending && !join.isSuccess) join.mutate(code, { onSuccess: (detail) => go(detail.id, detail.role) });
  }, [approvalOff, code, join]);

  return (
    <View style={[styles.screen, { paddingTop: insets.top }]}>
      <FocusStatusBar style={dark ? 'light' : 'dark'} />
      <View style={styles.top}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={() => router.back()} style={styles.close}>
          <X size={19} color={colors.ink} />
        </Pressable>
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        <EventBadge event={event} size={78} />
        <Text variant="eyebrow" style={{ color: colors.primaryText, letterSpacing: 1.8 }}>
          {inviteLine(event.type)}
        </Text>
        <Text variant="display" align="center">
          {event.name}
        </Text>
        {(event.startsAt || event.location) && (
          <View>
            {event.startsAt && (
              <Text variant="caption" color="muted" align="center">
                {longDates(event)}
              </Text>
            )}
            {event.location && (
              <Pressable accessibilityRole="link" accessibilityHint="Opens the venue in Maps" hitSlop={8} onPress={() => openVenue(event.location!, event.place)}>
                <Text variant="caption" color="muted" align="center" style={styles.venueLink}>
                  {event.location}
                </Text>
              </Pressable>
            )}
          </View>
        )}
        {/* Typed a code by mistake: who's hosting says whose event this is, with the way back. */}
        {!mine && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Hosted by ${event.hostName}. Not your event? Enter a different code`}
            hitSlop={8}
            onPress={() => router.replace('/join-code')}>
            <Text variant="caption" color="muted" align="center">
              Hosted by {event.hostName} · <Text variant="caption" style={styles.notMine}>Not your event?</Text>
            </Text>
          </Pressable>
        )}
        {event.tagline && (
          <Text align="center" emphasis style={styles.tagline}>
            “{event.tagline}”
          </Text>
        )}
        <View style={styles.card}>
          {rows.map((r, i) => (
            <View key={r.title} style={[styles.row, i > 0 && styles.divider]}>
              <View style={styles.icon}>
                <r.icon size={18} color={colors.primaryText} />
              </View>
              <View style={styles.flex}>
                <Text variant="bodyStrong">{r.title}</Text>
                <Text variant="caption" color="muted">
                  {r.caption}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
      <View style={[styles.foot, { paddingBottom: insets.bottom + space.md }]}>
        {declined ? (
          <Banner tone="danger">The host didn’t let you in to this event. If that’s a mistake, ask them for the invite link.</Banner>
        ) : waiting ? (
          <Banner icon={Clock}>{`We’ve asked ${event.hostName.split(' ')[0]} to let you in. Keep this open: you’ll go straight in when they do.`}</Banner>
        ) : (
          join.isError && errorCode !== 'APPROVAL_PENDING' && <Banner tone="danger">{join.error.message}</Banner>
        )}
        {event.approval === 'ask' && !join.isError && (
          <Text variant="caption" color="muted" align="center">
            {event.hostName.split(' ')[0]} lets each new guest in. Came by invite link or QR code? Use that instead to go straight in.
          </Text>
        )}
        {already && <Banner icon={CheckCircle2}>{already}</Banner>}
        <Pressable
          accessibilityRole="button"
          disabled={join.isPending || waiting}
          onPress={enter}
          style={({ pressed }) => [styles.enter, (pressed || join.isPending || waiting) && { opacity: 0.85 }]}>
          <Text variant="bodyStrong" style={{ color: colors.onPrimary }}>
            {mine
              ? 'Open event'
              : join.isPending
                ? 'Joining…'
                : shutOut
                  ? 'Close'
                  : waiting
                    ? 'Waiting for the host…'
                    : join.isError
                      ? 'Try again'
                      : event.approval === 'ask'
                        ? 'Ask to join'
                        : 'Enter the event'}
          </Text>
          {!shutOut && !waiting && <ArrowRight size={18} color={colors.onPrimary} />}
        </Pressable>
        {me.data && !mine && (
          <Text variant="caption" color="muted" align="center">
            Joining as {me.data.name}
            {me.data.email ? ` · ${me.data.email}` : ''}
          </Text>
        )}
      </View>
    </View>
  );
}

function NotFound({ message, paused }: { message: string; paused?: string }) {
  const styles = useStyles();
  return (
    <View style={[styles.screen, styles.notFound]}>
      <Text variant="h2" align="center">
        {paused ?? 'We couldn’t find that event'}
      </Text>
      <Text color="muted" align="center">
        {message}
      </Text>
      {paused ? (
        <Button label="Scan the QR code" onPress={() => router.replace('/join-scan')} />
      ) : (
        <Button label="Try another code" onPress={() => router.replace('/join-code')} />
      )}
      <Button label="Close" variant="ghost" onPress={() => (router.canGoBack() ? router.back() : router.replace('/events'))} />
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  venueLink: { textDecorationLine: 'underline' },
  notMine: { textDecorationLine: 'underline', color: colors.ink },
  screen: { flex: 1, backgroundColor: colors.paper },
  top: { height: 54, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center' },
  close: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  body: { paddingHorizontal: 26, paddingTop: space.xs, paddingBottom: space.lg, alignItems: 'center', gap: space.md },
  tagline: { opacity: 0.85, fontSize: 15, lineHeight: 22 },
  card: { alignSelf: 'stretch', marginTop: 6, borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: 13, paddingHorizontal: 14 },
  divider: { borderTopWidth: 0.5, borderTopColor: colors.line },
  icon: { width: 36, height: 36, borderRadius: 11, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1, gap: 1 },
  foot: { paddingHorizontal: 22, paddingTop: space.md, gap: space.sm },
  enter: { height: 52, borderRadius: 16, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  notFound: { justifyContent: 'center', padding: space['2xl'], gap: space.md },
}));
