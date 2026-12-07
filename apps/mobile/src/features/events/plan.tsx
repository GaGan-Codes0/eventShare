import { limitsFor, PLANS, type EventLimits, type EventSummary, type Plan, type PlanId } from '@eventshare/shared';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Lock, Star } from 'lucide-react-native';
import { Alert, Linking, Pressable, View } from 'react-native';

import { Text } from '@/components/ui';
import { links, SUPPORT_EMAIL } from '@/constants/links';
import { makeStyles, useTheme } from '@/theme';

type HasPlan = Pick<EventSummary, 'plan'> & Partial<Pick<EventSummary, 'limits' | 'customPackage'>>;

/** What the event allows: its package's limits, raised by a custom package if Klickers set one. */
export function limitsOf(event: HasPlan): EventLimits {
  return event.limits ?? limitsFor(event.plan);
}

/** The event's package, with the event's own limits (a custom package raises them). */
export function planOf(event: HasPlan): Plan {
  return { ...PLANS[event.plan], ...limitsOf(event) };
}

/** "Celebration", or "Custom package" once Klickers has set one for the event. */
export function packageName(event: HasPlan): string {
  return event.customPackage ? 'Custom package' : PLANS[event.plan].name;
}

/** Opens the packages sheet for the current event. */
export function openPlans() {
  router.push('/plans');
}

/** Who custom packages are for. No prices or payment in the app: they're agreed with Klickers. */
export const CUSTOM_PACKAGE_FOR = 'For large or company events';

/**
 * Starts an email to Klickers about a custom package, with the event's details filled in. If the
 * phone can't send email, shows the address and offers the support page instead.
 */
export function contactForCustomPackage(event?: Pick<EventSummary, 'name' | 'plan' | 'guestCount'> & { joinCode?: string; customPackage?: boolean }) {
  const subject = event ? `Custom package: ${event.name}` : 'Custom package';
  const lines = [
    'Hi Klickers,',
    '',
    "We'd like a custom package.",
    '',
    ...(event
      ? [`Event: ${event.name}`, ...(event.joinCode ? [`Event code: ${event.joinCode}`] : []), `Package now: ${packageName(event)}`, `Guests so far: ${event.guestCount}`]
      : []),
    'Guests we expect: ',
    'Shots per guest: ',
    'Photographers: ',
    'Event date(s) and venue(s): ',
    'Company or organiser: ',
  ];
  const url = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(lines.join('\n'))}`;
  Linking.openURL(url).catch(() =>
    Alert.alert('Write to us', `Email ${SUPPORT_EMAIL} with your event's name and code, and how many guests and shots you need.`, [
      { text: 'OK', style: 'cancel' },
      {
        text: 'Open support page',
        onPress: () => void WebBrowser.openBrowserAsync(links.support, { presentationStyle: WebBrowser.WebBrowserPresentationStyle.PAGE_SHEET }).catch(() => undefined),
      },
    ]),
  );
}

/**
 * Tells the host why something is locked and how to get it: the package that includes it, or
 * (past the biggest package) a custom package. Every locked control's tap goes here.
 */
export function explainLocked(what: string, needs: Plan | null, event?: Parameters<typeof contactForCustomPackage>[0]) {
  if (needs) {
    Alert.alert(`${what} comes with ${needs.name}`, `Upgrade this event to ${needs.name} or a bigger package to use it. Guests keep everything they've already taken.`, [
      { text: 'Not now', style: 'cancel' },
      { text: 'See packages', onPress: openPlans },
    ]);
  } else {
    Alert.alert(`${what} needs a custom package`, "No package includes it. For large or company events we can set up a custom package: write to us and we'll get back to you.", [
      { text: 'Not now', style: 'cancel' },
      { text: 'Contact us', onPress: () => contactForCustomPackage(event) },
    ]);
  }
}

/** "₹2,499" */
export function rupees(n: number) {
  return `₹${n.toLocaleString('en-IN')}`;
}

/** "12 Jan 2027": the day the gallery closes. */
export function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A small "🔒 Celebration" pill on something the package doesn't include; tapping it shows the packages. */
export function PlanLock({ plan }: { plan: Plan }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`Comes with ${plan.name}. See packages`} hitSlop={6} onPress={openPlans} style={styles.lock}>
      <Lock size={11} color={colors.ink} />
      <Text style={styles.lockText}>{plan.name}</Text>
    </Pressable>
  );
}

/** A row's note when it's locked: "Comes with Branded Event". */
export function LockedNote({ plan }: { plan: Plan }) {
  const styles = useStyles();
  return (
    <View style={styles.note}>
      <PlanLock plan={plan} />
    </View>
  );
}

/** How many stars each paid package shows. */
const STARS: Record<PlanId, number> = { free: 0, party: 1, celebration: 2, branded: 3 };

/** A paid event's package as stars: one for Party, two for Celebration, three for Branded Event. Nothing for Free. */
export function PlanTag({ event, onCover }: { event: HasPlan; onCover?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const count = STARS[event.plan];
  if (!count) return null;
  const color = onCover ? '#273C32' : colors.onPrimary;
  return (
    <View accessible accessibilityLabel={event.customPackage ? 'Custom package' : `${PLANS[event.plan].name} package`} style={[styles.tag, onCover && styles.tagCover]}>
      {Array.from({ length: count }, (_, i) => (
        <Star key={i} size={10} color={color} fill={color} strokeWidth={2} />
      ))}
    </View>
  );
}

const useStyles = makeStyles(({ colors, fonts }) => ({
  lock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: colors.sage,
  },
  lockText: { fontFamily: fonts.sansSemiBold, fontSize: 11.5, lineHeight: 14, color: colors.ink },
  note: { marginTop: 4 },
  tag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: colors.primary,
  },
  tagCover: { backgroundColor: 'rgba(255,255,255,0.92)', paddingHorizontal: 8, paddingVertical: 5 },
}));
