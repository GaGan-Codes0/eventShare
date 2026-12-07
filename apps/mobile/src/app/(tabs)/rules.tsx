import {
  CUSTOM_GUEST_PHOTO_LIMITS,
  GUEST_PHOTO_LIMITS,
  planWith,
  upgradesFrom,
  type EventDetail,
  type GuestPhotoLimit,
  type UpdateEventInput,
} from '@eventshare/shared';
import { Aperture, CalendarClock, ChevronRight, Download, ImagePlus, Lock, ScanFace, ShieldCheck, type LucideIcon } from 'lucide-react-native';
import { Alert, Pressable, ScrollView, Switch, View } from 'react-native';

import { toast } from '@/components/toast';
import { LoadingState, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { HostHeader } from '@/features/events/event-header';
import { contactForCustomPackage, explainLocked, LockedNote, planOf } from '@/features/events/plan';
import { opensAt, RevealOptions } from '@/features/events/look-pickers';
import { NoEventYet } from '@/features/events/no-event';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { useUpdateEvent } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

const SHOT_NOTE = 'A limited roll keeps every shot intentional: most event-camera apps give guests 10 to 25.';

/** Host: how many shots guests get, when the album opens, and the event's rules. */
export default function Rules() {
  const { id, event } = useCurrentEvent();
  if (!id) return <NoEventYet title="Rules" />;
  if (!event) return <LoadingState />;
  return <RulesBody event={event} />;
}

function RulesBody({ event }: { event: EventDetail }) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  const update = useUpdateEvent(event.id);
  const plan = planOf(event);

  function save(change: UpdateEventInput, done?: string) {
    update.mutate(change, {
      onSuccess: () => done && toast(done),
      onError: (e) => Alert.alert("Couldn't save", e.message),
    });
  }

  // Shot choices: the usual four, plus the bigger rolls a custom package allows.
  const shotChoices: (number | null)[] = [
    ...GUEST_PHOTO_LIMITS,
    ...CUSTOM_GUEST_PHOTO_LIMITS.filter((n) => n <= plan.maxGuestShots),
    ...(event.guestPhotoLimit === null ? [null] : []),
  ];
  // No package gives more shots than this event has: the way on is a custom package.
  const shotsTopped = !upgradesFrom(event.plan).some((p) => p.maxGuestShots > plan.maxGuestShots);

  const rules: { title: string; caption: string; icon: LucideIcon; on: boolean; change: (on: boolean) => UpdateEventInput; locked?: boolean }[] = [
    {
      title: 'Review guest photos first',
      caption: 'Guest shots wait for your OK. Photographers skip the queue.',
      icon: ShieldCheck,
      on: event.requireReview,
      change: (on) => ({ requireReview: on }),
      // Turning it on comes with Branded; an event that already has it can still turn it off.
      locked: !plan.branding && !event.requireReview,
    },
    {
      title: 'Guests can save photos',
      caption: 'Download originals from the album.',
      icon: Download,
      on: event.allowDownloads,
      change: (on) => ({ allowDownloads: on }),
    },
    {
      title: 'Camera-roll uploads',
      caption: 'Add photos taken earlier. They count toward the roll.',
      icon: ImagePlus,
      on: event.allowLibraryUploads,
      change: (on) => ({ allowLibraryUploads: on }),
    },
    {
      title: 'Date stamp on photos',
      caption: 'A small monogram and date, like a disposable camera. Guests can hide it on their phone; originals stay clean.',
      icon: CalendarClock,
      on: event.dateStamp,
      change: (on) => ({ dateStamp: on }),
    },
    {
      title: 'Find my photos',
      caption: 'Guests who take a selfie see the photos their face is in. Off deletes everyone’s faceprints.',
      icon: ScanFace,
      on: event.findMyPhotos,
      change: (on) => ({ findMyPhotos: on }),
    },
  ];

  return (
    <View style={styles.screen}>
      <HostHeader event={event} title="Camera & rules" />
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Text variant="bodyStrong">Shots per guest</Text>
        <View style={styles.shots} accessibilityRole="radiogroup" accessibilityLabel="Shots per guest">
          {/* No ∞: every guest gets a roll. Older events that had no limit still show it until changed. */}
          {shotChoices.map((n) => {
            const selected = event.guestPhotoLimit === n;
            // More shots than the event allows: shown, locked, and a tap says which package has them.
            const locked = !selected && (n === null || n > plan.maxGuestShots);
            if (locked) {
              const needs = n === null ? undefined : upgradesFrom(event.plan).find((p) => p.maxGuestShots >= n);
              return (
                <Pressable
                  key={String(n)}
                  accessibilityRole="button"
                  accessibilityLabel={`${n} shots: comes with ${needs?.name ?? 'a custom package'}`}
                  onPress={() => explainLocked(`${n} shots per guest`, needs ?? null, event)}
                  style={[styles.shot, styles.shotLocked]}>
                  <Lock size={11} color={colors.muted} />
                  <Text style={[styles.shotText, { fontFamily: fonts.mono, color: colors.muted }]}>{n}</Text>
                </Pressable>
              );
            }
            return (
              <Pressable
                key={String(n)}
                accessibilityRole="radio"
                accessibilityState={{ selected }}
                accessibilityLabel={n === null ? 'No limit' : `${n} shots`}
                onPress={() => save({ guestPhotoLimit: n as GuestPhotoLimit | null })}
                style={[styles.shot, selected && styles.shotOn]}>
                <Text style={[styles.shotText, { fontFamily: fonts.mono, color: selected ? colors.onPrimary : colors.ink }]}>
                  {n === null ? '∞' : n}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text variant="caption" color="muted">
          {`This event allows up to ${plan.maxGuestShots} shots per guest. `}
          {SHOT_NOTE}
          {event.guestPhotoLimit !== null && !(GUEST_PHOTO_LIMITS as readonly number[]).includes(event.guestPhotoLimit)
            ? ` This event is on ${event.guestPhotoLimit}, an older choice.`
            : ''}
        </Text>
        {shotsTopped && (
          <Pressable
            accessibilityRole="button"
            accessibilityHint="Writes to Klickers about a custom package"
            onPress={() => contactForCustomPackage(event)}
            style={({ pressed }) => [styles.more, pressed && { opacity: 0.7 }]}>
            <Text variant="label" style={styles.flex}>
              Need more than {plan.maxGuestShots} shots per guest? Ask about a custom package
            </Text>
            <ChevronRight size={16} color={colors.ink} />
          </Pressable>
        )}
        <View style={styles.note}>
          <Aperture size={16} color={colors.ink} />
          <Text variant="caption">
            Designated photographers share {plan.photographerPhotos.toLocaleString('en-IN')} photos and {plan.photographerVideos} video
            {plan.photographerVideos === 1 ? '' : 's'}
          </Text>
        </View>

        <Text variant="bodyStrong" style={styles.section}>
          When guests see the album
        </Text>
        <RevealOptions value={event.revealMode} onChange={(mode) => save({ revealMode: mode, albumOpensAt: opensAt(mode, event.startsAt) })} />

        <Text variant="bodyStrong" style={styles.section}>
          Rules
        </Text>
        <View style={styles.group}>
          {rules.map((rule, i) => (
            // A locked rule's whole row explains itself when tapped (its switch can't be turned on).
            <Pressable
              key={rule.title}
              accessibilityRole={rule.locked ? 'button' : undefined}
              accessibilityHint={rule.locked ? `Comes with ${planWith('branding').name}` : undefined}
              disabled={!rule.locked}
              onPress={() => explainLocked(rule.title, planWith('branding'), event)}
              style={[styles.option, i > 0 && styles.divider]}>
              <rule.icon size={18} color={colors.ink} />
              <View style={styles.flex}>
                <Text variant="bodyStrong">{rule.title}</Text>
                <Text variant="caption" color="muted">
                  {rule.caption}
                </Text>
                {rule.locked && <LockedNote plan={planWith('branding')} />}
              </View>
              <View pointerEvents={rule.locked ? 'none' : 'auto'}>
                <Switch
                  accessibilityLabel={rule.title}
                  value={rule.on}
                  disabled={rule.locked}
                  onValueChange={(on) => save(rule.change(on))}
                  trackColor={{ true: colors.primary, false: colors.lineStrong }}
                  thumbColor={colors.surface}
                  ios_backgroundColor={colors.lineStrong}
                />
              </View>
            </Pressable>
          ))}
        </View>

      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { padding: screenPadding, paddingBottom: space['4xl'], gap: space.sm + 2 },
  section: { marginTop: space.lg },
  flex: { flex: 1, gap: 2 },
  shots: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  shot: { flexGrow: 1, flexBasis: '20%', height: 48, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  shotOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  shotLocked: { flexDirection: 'row', gap: 3, backgroundColor: colors.field, borderStyle: 'dashed' },
  shotText: { fontSize: 15 },
  note: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: colors.warm },
  more: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.sm },
  group: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg - 2 },
  divider: { borderTopWidth: 1, borderTopColor: colors.line },
}));
