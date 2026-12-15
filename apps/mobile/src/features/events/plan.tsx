import { limitsFor, PLANS, type EventLimits, type EventSummary, type Plan, type PlanId, type UpdateEventInput } from '@eventshare/shared';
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
 * A locked control was tapped: opens the Unlock sheet, which says which package has it and lets
 * the host buy that package right there (or, past the biggest package, ask for a custom one).
 * `apply` is what to switch on once they've paid, e.g. the shot count they tapped.
 */
export function unlock(what: string, needs: Plan | null, apply?: UpdateEventInput) {
  router.push({
    pathname: '/unlock',
    params: { what, plan: needs?.id ?? 'custom', ...(apply ? { apply: JSON.stringify(apply) } : {}) },
  });
}

const secs = (ms: number) => `${Math.round(ms / 1000)}-second`;

/** What each package gives, in the order hosts compare them. */
export function packageFeatures(p: Plan): string[] {
  return [
    `${p.maxGuests} guests, up to ${p.maxGuestShots} photos each`,
    `One ${secs(p.guestVideoMs)} video and a voice message per guest`,
    `${p.photographers === 1 ? 'One photographer' : `${p.photographers} photographers`}: ${p.photographerPhotos.toLocaleString('en-IN')} photos and ${p.photographerVideos} video${p.photographerVideos === 1 ? '' : 's'}`,
    'Ready-made themes, Me search and saving photos',
    ...(p.customColors ? ['Your own colours, kept for your next events'] : []),
    ...(p.customLook ? ['Your own name font'] : []),
    ...(p.downloadAll ? ['Download every original as a ZIP'] : []),
    ...(p.branding ? ['Your logo, photo frames and approving photos'] : []),
    `Gallery open for ${p.accessDays === 365 ? '12 months' : `${p.accessDays} days`}`,
  ];
}

/** "₹2,499" */
export function rupees(n: number) {
  return `₹${n.toLocaleString('en-IN')}`;
}

/** "12 Jan 2027": the day the gallery closes. */
export function shortDate(iso: string) {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The name a lock shows: the package that has it, or "Custom" when none does. */
export function lockName(plan: Plan | null) {
  return plan?.name ?? 'Custom';
}

/**
 * A small "🔒 Celebration" pill on something the package doesn't include ("🔒 Custom" when no
 * package does). Tapping it opens the Unlock sheet for `what`, where the host can buy it; `inert`
 * when there's no event yet.
 */
export function PlanLock({ plan, what, inert }: { plan: Plan | null; what?: string; inert?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const label = plan ? `Comes with ${plan.name}` : 'Needs a custom package';
  const pill = (
    <>
      <Lock size={11} color={colors.ink} />
      <Text style={styles.lockText}>{lockName(plan)}</Text>
    </>
  );
  if (inert) {
    return (
      <View accessible accessibilityLabel={label} style={styles.lock}>
        {pill}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}. ${plan ? 'Upgrade' : 'Contact us'}`}
      hitSlop={6}
      onPress={() => unlock(what ?? 'This', plan)}
      style={styles.lock}>
      {pill}
    </Pressable>
  );
}

/** A row's note when it's locked: "Comes with Branded Event". */
export function LockedNote({ plan, what, inert }: { plan: Plan | null; what?: string; inert?: boolean }) {
  const styles = useStyles();
  return (
    <View style={styles.note}>
      <PlanLock plan={plan} what={what} inert={inert} />
    </View>
  );
}

/** How many stars each paid package shows. */
const STARS: Record<PlanId, number> = { free: 0, party: 1, celebration: 2, branded: 3 };

/** A paid event's package: its name, after one star for Party, two for Celebration, three for Branded Event. Nothing for Free. */
export function PlanTag({ event, onCover }: { event: HasPlan; onCover?: boolean }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const count = STARS[event.plan];
  if (!count) return null;
  const color = onCover ? '#273C32' : colors.onPrimary;
  return (
    <View accessible accessibilityLabel={event.customPackage ? 'Custom package' : `${packageName(event)} package`} style={[styles.tag, onCover && styles.tagCover]}>
      {Array.from({ length: count }, (_, i) => (
        <Star key={i} size={10} color={color} fill={color} strokeWidth={2} />
      ))}
      <Text numberOfLines={1} style={[styles.tagText, { color }]}>
        {packageName(event)}
      </Text>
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
    flexShrink: 1,
    alignSelf: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: colors.primary,
  },
  tagText: { flexShrink: 1, marginLeft: 2, fontFamily: fonts.sansSemiBold, fontSize: 10, lineHeight: 12 },
  tagCover: { backgroundColor: 'rgba(255,255,255,0.92)', paddingHorizontal: 8, paddingVertical: 5 },
}));
