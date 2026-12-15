import {
  CUSTOM_GUEST_PHOTO_LIMITS,
  GUEST_PHOTO_LIMITS,
  PLANS,
  planWith,
  upgradesFrom,
  type EventDetail,
  type GuestPhotoLimit,
  type UpdateEventInput,
} from '@eventshare/shared';
import { Aperture, CalendarClock, Download, ImagePlus, Lock, ScanFace, ShieldCheck, UserCheck, type LucideIcon } from 'lucide-react-native';
import { Alert, Pressable, ScrollView, Switch, View } from 'react-native';

import { toast } from '@/components/toast';
import { LoadingState, Text } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { HostHeader } from '@/features/events/event-header';
import { LeaveEventButton } from '@/features/events/leave-event-button';
import { lockName, LockedNote, planOf, unlock } from '@/features/events/plan';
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
  // The bigger rolls only a custom package has: one locked "50+" chip (more than the biggest package roll) says so, on every package.
  const biggestRoll = Math.max(plan.maxGuestShots, PLANS.branded.maxGuestShots);
  const nextCustomRoll = CUSTOM_GUEST_PHOTO_LIMITS.find((n) => n > biggestRoll);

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
    {
      title: 'Approve new guests',
      caption: 'Anyone who types the code waits for you to let them in, from People. Your invite link and QR code still get guests straight in.',
      icon: UserCheck,
      on: event.approveGuests,
      change: (on) => ({ approveGuests: on }),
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
            // More shots than the event allows: shown, locked, named with the package that has them.
            const locked = !selected && (n === null || n > plan.maxGuestShots);
            if (locked) {
              const needs = n === null ? null : (upgradesFrom(event.plan).find((p) => p.maxGuestShots >= n) ?? null);
              return (
                <Pressable
                  key={String(n)}
                  accessibilityRole="button"
                  accessibilityLabel={`${n} shots: ${needs ? `comes with ${needs.name}` : 'needs a custom package'}`}
                  onPress={() => unlock(`${n} shots per guest`, needs, { guestPhotoLimit: n as GuestPhotoLimit | null })}
                  style={[styles.shot, styles.shotLocked]}>
                  <View style={styles.shotRow}>
                    <Lock size={11} color={colors.muted} />
                    <Text style={[styles.shotText, { fontFamily: fonts.mono, color: colors.muted }]}>{n}</Text>
                  </View>
                  <Text numberOfLines={1} adjustsFontSizeToFit style={styles.shotPlan}>
                    {lockName(needs)}
                  </Text>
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
          {nextCustomRoll && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`More than ${biggestRoll} shots: needs a custom package`}
              onPress={() => unlock(`More than ${biggestRoll} shots per guest`, null)}
              style={[styles.shot, styles.shotLocked]}>
              <View style={styles.shotRow}>
                <Lock size={11} color={colors.muted} />
                <Text style={[styles.shotText, { fontFamily: fonts.mono, color: colors.muted }]}>{biggestRoll}+</Text>
              </View>
              <Text numberOfLines={1} adjustsFontSizeToFit style={styles.shotPlan}>
                {lockName(null)}
              </Text>
            </Pressable>
          )}
        </View>
        <Text variant="caption" color="muted">
          {`This event allows up to ${plan.maxGuestShots} shots per guest. `}
          {SHOT_NOTE}
          {event.guestPhotoLimit !== null && !(GUEST_PHOTO_LIMITS as readonly number[]).includes(event.guestPhotoLimit)
            ? ` This event is on ${event.guestPhotoLimit}, an older choice.`
            : ''}
        </Text>
        <View style={styles.note}>
          <Aperture size={16} color={colors.ink} />
          <Text variant="caption" style={styles.flex}>
            Designated photographers share {plan.photographerPhotos.toLocaleString('en-IN')} photos and {plan.photographerVideos} video
            {plan.photographerVideos === 1 ? '' : 's'}
          </Text>
        </View>

        <Text variant="bodyStrong" style={styles.section}>
          When guests see the album
        </Text>
        <RevealOptions value={event.revealMode} onChange={(mode) => save({ revealMode: mode, albumOpensAt: opensAt(mode, event) })} />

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
              onPress={() => unlock(rule.title, planWith('branding'), rule.change(true))}
              style={[styles.option, i > 0 && styles.divider]}>
              <rule.icon size={18} color={colors.ink} />
              <View style={styles.flex}>
                <Text variant="bodyStrong">{rule.title}</Text>
                <Text variant="caption" color="muted">
                  {rule.caption}
                </Text>
                {rule.locked && <LockedNote plan={planWith('branding')} what={rule.title} />}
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
        <LeaveEventButton event={event} />
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { padding: screenPadding, paddingBottom: space['4xl'], gap: space.sm + 2 },
  section: { marginTop: space.lg },
  flex: { flex: 1, gap: 2 },
  shots: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  // Five to a row (the usual four and the locked 50+), so none is left stretched on its own line.
  shot: { flexGrow: 1, flexBasis: '17%', height: 56, borderRadius: radius.md, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
  shotOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  shotLocked: { gap: 1, paddingHorizontal: 4, backgroundColor: colors.field, borderStyle: 'dashed' },
  shotRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  shotText: { fontSize: 15 },
  /** The package a locked shot count comes with, under the number. */
  shotPlan: { fontFamily: fonts.sansSemiBold, fontSize: 10.5, lineHeight: 13, color: colors.muted },
  note: { flexDirection: 'row', alignItems: 'center', gap: space.sm, padding: space.md, borderRadius: radius.md, backgroundColor: colors.warm },
  group: { borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  option: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg - 2 },
  divider: { borderTopWidth: 1, borderTopColor: colors.line },
}));
