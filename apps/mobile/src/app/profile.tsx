import { router, useLocalSearchParams } from 'expo-router';
import { Aperture, CalendarClock, ChevronLeft, ChevronRight, Grid3x3, Pencil, UserCog } from 'lucide-react-native';
import { Image } from 'expo-image';
import { useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Switch, View } from 'react-native';

import { LegalLinks } from '@/components/legal-links';
import { initialsOf, Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { LeaveEventButton } from '@/features/events/leave-event-button';
import { backToDashboard, backToMyEvents } from '@/features/events/open-event';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { useGuestView } from '@/store/shell';
import { useMe } from '@/services/api/hooks';
import { setPreference, usePreferences } from '@/store/preferences';
import { defaultTheme, makeStyles, ThemeProvider, useCurrentEventTheme, useTheme } from '@/theme';

const ROLE_NAME = { host: 'Host', photographer: 'Designated photographer', member: 'Guest' } as const;

/**
 * You, as in the prototype: who you're signed in as; inside an event, your role there, your
 * roll and the ways out; then Sign out.
 */
function Profile() {
  const { colors } = useTheme();
  const styles = useStyles();
  const me = useMe();
  const prefs = usePreferences();
  const { event } = useCurrentEvent();
  const guestView = useGuestView();
  // Opened from inside an event (?from=event), or from Your events.
  const fromEvent = useLocalSearchParams<{ from?: string }>().from === 'event';
  const name = me.data?.name ?? '';
  /**
   * Each row here closes this sheet and then goes somewhere. A second quick tap would close what's
   * under the sheet too (or push a screen twice), so only the first tap counts.
   */
  const leaving = useRef(false);
  const once = (go: () => void) => () => {
    if (leaving.current) return;
    leaving.current = true;
    go();
  };

  // Out of the event to My events (you stay a member and can come back). A host looking at
  // their event as a guest goes back to running it instead.
  const hostGuestView = event?.role === 'host' && guestView;

  const used = event && (event.photoLimit === null ? `${event.photosUsed} shots taken` : `${event.photosUsed} of ${event.photoLimit} used`);

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
      {/* Tap to edit your name and email. A missing email (Apple's "Hide my email") invites adding one. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Edit profile"
        onPress={once(() => {
          router.back();
          router.push('/edit-profile');
        })}
        style={({ pressed }) => [styles.me, pressed && { opacity: 0.7 }]}>
        <View style={styles.avatar}>
          {me.data?.avatarUrl ? (
            <Image source={{ uri: me.data.avatarUrl }} style={StyleSheet.absoluteFill} contentFit="cover" />
          ) : (
            <Text style={styles.avatarText}>{initialsOf(name)}</Text>
          )}
        </View>
        <View style={styles.flex}>
          <Text style={styles.name}>{name}</Text>
          <Text variant="caption" color={me.data?.email ? 'muted' : 'accent'} numberOfLines={1}>
            {me.data?.email ?? 'Add your email'}
          </Text>
        </View>
        <View style={styles.edit}>
          <Pencil size={14} color={colors.ink} />
          <Text style={styles.editText}>Edit</Text>
        </View>
      </Pressable>

      {fromEvent && event && (
        <View style={styles.group}>
          <View style={styles.card}>
            <View style={styles.cardIcon}>
              <Aperture size={18} color={colors.accent} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.cardTitle}>
                {ROLE_NAME[event.role]} at {event.name}
              </Text>
              <Text variant="caption" color="muted">
                {used}
              </Text>
            </View>
          </View>
          <View style={styles.card}>
            <View style={styles.cardIcon}>
              <Grid3x3 size={18} color={colors.accent} />
            </View>
            <View style={styles.flex}>
              <Text style={styles.cardTitle}>Camera grid</Text>
              <Text variant="caption" color="muted">
                Lines on the camera to help you frame a shot.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Camera grid"
              value={prefs.cameraGrid}
              onValueChange={(on) => setPreference('cameraGrid', on)}
              trackColor={{ true: colors.primary, false: colors.lineStrong }}
              thumbColor={colors.surface}
              ios_backgroundColor={colors.lineStrong}
            />
          </View>
          {/* Your own choice: hide the host's date stamp on your phone (originals never have it). */}
          {event.dateStamp && (
            <View style={styles.card}>
              <View style={styles.cardIcon}>
                <CalendarClock size={18} color={colors.accent} />
              </View>
              <View style={styles.flex}>
                <Text style={styles.cardTitle}>Date stamp on photos</Text>
                <Text variant="caption" color="muted">
                  Only on your phone; originals never have it.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Date stamp on photos"
                value={prefs.dateStamp}
                onValueChange={(on) => setPreference('dateStamp', on)}
                trackColor={{ true: colors.primary, false: colors.lineStrong }}
                thumbColor={colors.surface}
                ios_backgroundColor={colors.lineStrong}
              />
            </View>
          )}
          <Pressable
            accessibilityRole="button"
            onPress={once(() => {
              router.back();
              if (hostGuestView) backToDashboard();
              else backToMyEvents();
            })}
            style={({ pressed }) => [styles.leave, pressed && { opacity: 0.85 }]}>
            <ChevronLeft size={17} color={colors.ink} />
            <Text style={styles.leaveText}>{hostGuestView ? 'Back to the dashboard' : 'Back to my events'}</Text>
          </Pressable>
          {/* For good, unlike Back to my events. The host deletes theirs from Rules. */}
          {event.role !== 'host' && <LeaveEventButton event={event} />}
        </View>
      )}

      {/* Purchases, blocked people, Sign out and Delete account live on their own page. */}
      <Pressable
        accessibilityRole="button"
        onPress={once(() => {
          router.back();
          router.push('/account');
        })}
        style={({ pressed }) => [styles.card, pressed && { opacity: 0.8 }]}>
        <View style={styles.cardIcon}>
          <UserCog size={18} color={colors.accent} />
        </View>
        <View style={styles.flex}>
          <Text style={styles.cardTitle}>Account</Text>
          <Text variant="caption" color="muted">
            Purchases, Restore purchases, Sign out
          </Text>
        </View>
        <ChevronRight size={16} color={colors.subtle} />
      </Pressable>
      <LegalLinks />
    </ScrollView>
  );
}

/** In the open event's theme when opened from an event. */
export default function ProfileScreen() {
  const eventTheme = useCurrentEventTheme();
  const fromEvent = useLocalSearchParams<{ from?: string }>().from === 'event';
  return (
    <ThemeProvider theme={fromEvent ? eventTheme : defaultTheme}>
      <Profile />
    </ThemeProvider>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: space.xl, paddingTop: space['2xl'], paddingBottom: space['3xl'], gap: space.lg },
  me: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  flex: { flex: 1, gap: 2 },
  avatar: { width: 48, height: 48, borderRadius: 24, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  // The prototype's sheet: initials in DM Sans, the name semibold.
  avatarText: { fontFamily: fonts.sansSemiBold, fontSize: 15, lineHeight: 18, color: colors.ink },
  name: { fontFamily: fonts.sansSemiBold, fontSize: 17, lineHeight: 22, color: colors.ink },
  edit: { flexDirection: 'row', alignItems: 'center', gap: 5, height: 32, paddingHorizontal: 12, borderRadius: radius.full, backgroundColor: colors.sage },
  editText: { fontFamily: fonts.sansSemiBold, fontSize: 13, lineHeight: 16, color: colors.ink },
  group: { gap: space.sm + 2 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: 14,
    borderRadius: 16,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  cardIcon: { width: 38, height: 38, borderRadius: radius.md, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  cardTitle: { fontFamily: fonts.sansSemiBold, fontSize: 14.5, lineHeight: 19, color: colors.ink },
  leave: { height: 48, borderRadius: 14, backgroundColor: colors.sage, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  leaveText: { fontFamily: fonts.sansSemiBold, fontSize: 14.5, lineHeight: 18, color: colors.ink },
}));
