import {
  GUEST_PHOTO_LIMITS,
  PLAN_IDS,
  PLANS,
  planWith,
  upgradesFrom,
  type CreateEventInput,
  type EventPlace,
  type EventTheme,
  type EventType,
  type FontPairing,
  type GuestPhotoLimit,
  type Plan,
  type PlanId,
  type PhotoFilter,
  type PosterFrame,
  type RevealMode,
  type ThemePreset,
  type UpdateEventInput,
} from '@eventshare/shared';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { ArrowRight, Briefcase, Cake, Camera, ChevronLeft, Heart, ImagePlus, Lock, Sparkle, type LucideIcon } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Alert, Pressable, Switch, TextInput, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { toast } from '@/components/toast';
import { Text } from '@/components/ui';
import { FocusStatusBar } from '@/components/focus-status-bar';
import { radius, screenPadding, space } from '@/constants/theme';
import { DateField, middayOf } from '@/features/events/date-field';
import { EventBadge } from '@/features/events/event-card';
import { uploadEventImage } from '@/features/events/event-images';
import { isBlocked, screenMedia } from '@/features/safety/screen';
import { inviteLine, longDates, stampText } from '@/features/events/identity';
import { FontGrid, FramePicker, LookPicker, opensAt, RevealOptions, ThemeGrid } from '@/features/events/look-pickers';
import { openEvent } from '@/features/events/open-event';
import { contactForCustomPackage, LockedNote, lockName, rupees } from '@/features/events/plan';
import { PackageRow, PackageSheet, type PackageReason } from '@/features/purchases/package-list';
import { storePrices } from '@/features/purchases/store';
import { VenueField } from '@/features/events/venue-field';
import { api } from '@/services/api/client';
import { useCreateEvent, useMe } from '@/services/api/hooks';
import { defaultTheme, makeStyles, themeFor, ThemeProvider, useTheme } from '@/theme';

/** How long after a step change the footer button ignores taps: longer than a double tap. */
const STEP_SETTLE_MS = 450;

const TYPES: { value: EventType; label: string; hint: string; icon: LucideIcon }[] = [
  { value: 'wedding', label: 'Wedding', hint: 'Two names, one shared roll', icon: Heart },
  { value: 'corporate', label: 'Corporate', hint: 'Summits, offsites, launches', icon: Briefcase },
  { value: 'birthday', label: 'Birthday', hint: 'Milestones and parties', icon: Cake },
  { value: 'other', label: 'Something else', hint: 'Reunions, festivals, trips', icon: Sparkle },
];

/** Each kind of event starts with a fitting look, shot list and welcome line; all can be changed. */
const TYPE_DEFAULTS: Record<EventType, { theme: ThemePreset; font: FontPairing; tagline: string; titlePh: string }> = {
  wedding: {
    theme: 'sage',
    font: 'romantic',
    tagline: 'Thank you for being here. Shoot everything.',
    titlePh: '',
  },
  corporate: {
    theme: 'navy',
    font: 'modern',
    tagline: 'One shared roll for the whole room.',
    titlePh: 'Northwind Summit 2026',
  },
  birthday: { theme: 'blush', font: 'bold', tagline: 'Catch the chaos.', titlePh: 'Kabir turns 30' },
  other: { theme: 'marigold', font: 'classic', tagline: 'Every photo, everyone’s.', titlePh: 'Goa reunion' },
};

type Wizard = {
  type: EventType;
  partner1: string;
  partner2: string;
  title: string;
  organizer: string;
  date: Date;
  /** The last day of an event over several days; null for one day. */
  endDate: Date | null;
  venue: string;
  /** The venue's map point, when it was picked from the suggestions. */
  place: EventPlace | null;
  tagline: string;
  theme: ThemePreset;
  accent: string | null;
  font: FontPairing;
  frame: PosterFrame;
  filter: PhotoFilter;
  logoUri: string | null;
  posterUri: string | null;
  dateStamp: boolean;
  shots: GuestPhotoLimit | null;
  /** The package picked on the last step; paid for right after the event is made. */
  plan: PlanId;
  reveal: RevealMode;
};

/** New event in four steps: what, who/when/where, the look, the camera rules. */
export default function CreateEvent() {
  const insets = useSafeAreaInsets();
  const styles = useStyles();
  const create = useCreateEvent();
  const [step, setStep] = useState(0);
  /**
   * True just after the step changed. Continue and Create event share one button, so the second tap
   * of a double tap would land on the next step and skip it (or create the event before its camera
   * rules were seen). Taps in that moment are ignored.
   */
  const settling = useRef(false);
  const creating = useRef(false);
  const go = (to: number) => {
    settling.current = true;
    setTimeout(() => (settling.current = false), STEP_SETTLE_MS);
    setStep(to);
  };
  const [w, setW] = useState<Wizard>({
    type: 'wedding',
    partner1: '',
    partner2: '',
    title: '',
    organizer: '',
    date: new Date(),
    endDate: null,
    venue: '',
    place: null,
    tagline: TYPE_DEFAULTS.wedding.tagline,
    theme: 'sage',
    accent: null,
    font: 'romantic',
    frame: 'none',
    filter: 'natural',
    logoUri: null,
    posterUri: null,
    dateStamp: true,
    // New events start on Free; more shots come with an upgrade.
    shots: PLANS.free.maxGuestShots as GuestPhotoLimit,
    plan: 'free',
    reveal: 'live',
  });
  const set = (change: Partial<Wizard>) => setW((v) => ({ ...v, ...change }));
  /** Height of the venue suggestions, so the form scrolls them clear of the keyboard. */
  const [venueList, setVenueList] = useState(0);
  const chosen = PLANS[w.plan];
  /** The package popup, when open: where it starts, why it opened, and the shots that were tapped. */
  const [packages, setPackages] = useState<{ initial: PlanId; reason: PackageReason | null; shots?: GuestPhotoLimit } | null>(null);
  const me = useMe().data;
  // Own colours from the host's other events, shown locked: a new event starts on Free.
  const saved = me?.savedColors ?? [];
  const [prices, setPrices] = useState<Partial<Record<PlanId, string>>>({});
  useEffect(() => {
    if (me) storePrices(me.id, 'free').then(setPrices, () => undefined);
  }, [me]);
  /** The store's price once loaded (in the person's currency), ours until then. */
  const priceOf = (p: Plan) => prices[p.id] ?? rupees(p.priceInr);
  const wedding = w.type === 'wedding';
  const display = wedding ? `${w.partner1.trim() || 'Name'} & ${w.partner2.trim() || 'Name'}` : w.title.trim() || 'Your event';
  const theme: EventTheme = { preset: w.theme, accent: w.accent, fonts: w.font, frame: w.frame };

  function back() {
    if (step === 0) router.back();
    else go(step - 1);
  }

  function next() {
    if (settling.current) return;
    if (step === 1) {
      const ok = wedding ? w.partner1.trim() && w.partner2.trim() : w.title.trim().length >= 2;
      if (!ok) return toast(wedding ? 'Add both names to continue' : 'Give your event a name');
    }
    if (step < 3) return go(step + 1);
    submit();
  }

  function submit() {
    if (creating.current) return;
    creating.current = true;
    const startsAt = middayOf(w.date);
    const endsAt = w.endDate ? middayOf(w.endDate) : null;
    const input: CreateEventInput = {
      type: w.type,
      ...(wedding ? { partner1: w.partner1.trim(), partner2: w.partner2.trim() } : { name: w.title.trim(), organizer: w.organizer.trim() || null }),
      location: w.venue.trim() || undefined,
      place: w.venue.trim() ? w.place : null,
      startsAt,
      endsAt,
      guestPhotoLimit: w.shots,
      revealMode: w.reveal,
      albumOpensAt: opensAt(w.reveal, { startsAt, endsAt }),
      // eventShare's own look stays "no theme", so it follows any future change to the default.
      theme: w.theme === 'sage' && w.font === 'classic' && !w.accent && w.frame === 'none' ? null : theme,
      tagline: w.tagline.trim() || null,
    };
    create.mutate(input, {
      onSuccess: async (event) => {
        await finishLook(event.id, w);
        router.dismissAll();
        openEvent(event.id, event.role);
        if (w.plan === 'free') {
          router.push('/invite');
        } else {
          // Pay for the picked package now; the sheet goes on to the invite whether they pay or skip.
          const shots = w.shots !== null && w.shots > PLANS.free.maxGuestShots ? w.shots : null;
          router.push({
            pathname: '/unlock',
            params: {
              from: 'create',
              plan: w.plan,
              what: shots ? `${shots} shots per guest` : chosen.name,
              ...(shots ? { apply: JSON.stringify({ guestPhotoLimit: shots }) } : {}),
            },
          });
        }
        // At the top: the invite sheet's Share button is at the bottom.
        toast('Your event is live. Share the code', 'top');
      },
      onError: (e) => {
        creating.current = false;
        Alert.alert("Couldn't create the event", e.message);
      },
    });
  }

  async function pick(kind: 'logo' | 'poster') {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: true, aspect: kind === 'logo' ? [1, 1] : [9, 10], quality: 1 });
    if (res.canceled) return;
    // Checked now, so the host hears straight away rather than after the event is made.
    try {
      await screenMedia(res.assets[0].uri, 'image');
    } catch (err) {
      if (isBlocked(err)) return Alert.alert('This image can’t be used', err.message);
    }
    set(kind === 'logo' ? { logoUri: res.assets[0].uri } : { posterUri: res.assets[0].uri });
  }

  return (
    <View style={styles.screen}>
      <FocusStatusBar style="dark" />
      <View style={[styles.top, { paddingTop: insets.top }]}>
        <View style={styles.topRow}>
          <Pressable accessibilityRole="button" accessibilityLabel={step === 0 ? 'Close' : 'Back'} hitSlop={10} onPress={back} style={styles.backBtn}>
            <ChevronLeft size={22} color={defaultTheme.colors.ink} />
          </Pressable>
          <Text variant="title" style={styles.flex}>
            New event
          </Text>
          <Text variant="mono" style={{ color: defaultTheme.colors.accent }}>
            {step + 1} / 4
          </Text>
        </View>
        <View style={styles.segs}>
          {[0, 1, 2, 3].map((i) => (
            <View key={i} style={[styles.seg, i <= step && styles.segOn]} />
          ))}
        </View>
      </View>

      {/* The look step keeps a preview on screen while the options scroll beneath it. */}
      {step === 2 && (
        <View style={styles.pinned}>
          <ThemeProvider theme={themeFor(theme)}>
            <LookPreview w={w} display={display} />
          </ThemeProvider>
        </View>
      )}
      <KeyboardAwareScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" bottomOffset={24 + venueList}>
        {step === 0 && (
          <>
            <Heading eyebrow="Let’s set it up" title="What are you " emphasis="celebrating?" />
            <View style={styles.types}>
              {TYPES.map((t) => {
                const selected = w.type === t.value;
                return (
                  <Pressable
                    key={t.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() =>
                      set({
                        type: t.value,
                        theme: TYPE_DEFAULTS[t.value].theme,
                        font: TYPE_DEFAULTS[t.value].font,
                        // Their own words stay; the suggested line follows the kind of event.
                        ...(w.tagline === TYPE_DEFAULTS[w.type].tagline && { tagline: TYPE_DEFAULTS[t.value].tagline }),
                      })
                    }
                    style={[styles.type, selected && styles.typeOn]}>
                    <View style={styles.typeIcon}>
                      <t.icon size={19} color={defaultTheme.colors.ink} />
                    </View>
                    <View style={styles.gap2}>
                      <Text variant="bodyStrong">{t.label}</Text>
                      <Text variant="caption" color="muted">
                        {t.hint}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </>
        )}

        {step === 1 && (
          <>
            <Heading eyebrow="Details" title="Who, when, " emphasis="where." caption="Guests see this the moment they join." />
            {wedding ? (
              <View style={styles.pair}>
                <Labeled label="First name" style={styles.flex}>
                  <Input value={w.partner1} onChange={(partner1) => set({ partner1 })} placeholder="Bride" />
                </Labeled>
                <Labeled label="Second name" style={styles.flex}>
                  <Input value={w.partner2} onChange={(partner2) => set({ partner2 })} placeholder="Groom" />
                </Labeled>
              </View>
            ) : (
              <>
                <Labeled label="Event name">
                  <Input value={w.title} onChange={(title) => set({ title })} placeholder={TYPE_DEFAULTS[w.type].titlePh} />
                </Labeled>
                <Labeled label={w.type === 'corporate' ? 'Company or team' : 'Hosted by'}>
                  <Input value={w.organizer} onChange={(organizer) => set({ organizer })} placeholder={w.type === 'corporate' ? 'Northwind Labs' : 'Your name'} />
                </Labeled>
              </>
            )}
            <Labeled label="Date">
              <DateField
                value={{ startsAt: w.date.toISOString(), endsAt: w.endDate?.toISOString() ?? null }}
                onChange={(d) => set({ date: new Date(d.startsAt), endDate: d.endsAt ? new Date(d.endsAt) : null })}
                inputStyle={styles.input}
              />
            </Labeled>
            <Labeled label="Venue">
              <VenueField value={{ text: w.venue, place: w.place }} onChange={(v) => set({ venue: v.text, place: v.place })} inputStyle={styles.input} onListHeight={setVenueList} />
            </Labeled>
            <Labeled label="Welcome note">
              <Input value={w.tagline} onChange={(tagline) => set({ tagline })} placeholder="A line for your guests" capitalize="sentences" maxLength={200} />
            </Labeled>
          </>
        )}

        {step === 2 && (
          <>
            <Heading eyebrow="The look" title="Make it " emphasis="yours." caption="Everything here can be changed later in Design." />
            <Text variant="bodyStrong">Colour theme</Text>
            <ThemeGrid
              value={w.theme}
              saved={PLANS.free.customColors ? undefined : saved}
              savedLocked
              onChange={(preset) => set({ theme: preset, accent: null })}
              onPickSaved={() =>
                Alert.alert(
                  `Your colours come with ${planWith('customColors').name}`,
                  `Pick ${planWith('customColors').name} or bigger in the last step. Once the event is made, choose your colours in Design.`,
                )
              }
            />
            {PLANS.free.customLook && (
              <>
                <Text variant="bodyStrong" style={styles.mt}>
                  Name font
                </Text>
                <FontGrid value={w.font} name={display} onChange={(font) => set({ font })} />
              </>
            )}
            {!PLANS.free.customColors && (
              <View>
                <Text variant="caption" color="muted">
                  Your own colours come with {planWith('customColors').name}, the name font with {planWith('customLook').name}, and your logo with{' '}
                  {planWith('branding').name}. Pick a package in the last step, then set them in Design.
                </Text>
                <LockedNote plan={planWith('customColors')} inert />
              </View>
            )}
            {PLANS.free.branding && (
              <ImageRow title="Logo" caption="Optional. We’ll use your monogram." uri={w.logoUri} contain onPick={() => pick('logo')} onRemove={() => set({ logoUri: null })} />
            )}
            <ImageRow
              title="Cover photo"
              caption="Optional. Without one, the newest photo is used."
              uri={w.posterUri}
              onPick={() => pick('poster')}
              onRemove={() => set({ posterUri: null })}
            />
            <Text variant="bodyStrong" style={styles.mt}>
              Poster frame
            </Text>
            <FramePicker value={w.frame} onChange={(frame) => set({ frame })} />
            <View style={styles.gap2}>
              <Text variant="bodyStrong" style={styles.mt}>
                Photo look
              </Text>
              <Text variant="caption" color="muted">
                A shared film style for every camera at the event. Originals stay untouched.
              </Text>
            </View>
            <LookPicker value={w.filter} sample={w.posterUri} onChange={(filter) => set({ filter })} />
            <View style={styles.logoRow}>
              <View style={styles.flex}>
                <Text variant="bodyStrong">Date stamp on photos</Text>
                <Text variant="caption" color="muted">
                  Adds <Text style={styles.stamp}>{stampText({ ...namesOf(w), name: display }, w.date.toISOString())}</Text> in the corner. Guests can hide it.
                </Text>
              </View>
              <Switch
                accessibilityLabel="Date stamp on photos"
                value={w.dateStamp}
                onValueChange={(dateStamp) => set({ dateStamp })}
                trackColor={{ true: defaultTheme.colors.primaryText, false: defaultTheme.colors.lineStrong }}
                thumbColor={defaultTheme.colors.surface}
                ios_backgroundColor={defaultTheme.colors.lineStrong}
              />
            </View>
          </>
        )}

        {step === 3 && (
          <>
            <Heading eyebrow="Camera rules" title="Load the " emphasis="film." />
            <Text variant="bodyStrong">Package</Text>
            <ThemeProvider theme={defaultTheme}>
              <PackageRow value={w.plan} prices={prices} onPress={() => setPackages({ initial: w.plan, reason: null })} />
              {packages && (
                <PackageSheet
                  initial={packages.initial}
                  reason={packages.reason}
                  prices={prices}
                  onClose={() => setPackages(null)}
                  onPick={(plan) => {
                    const want = packages.shots;
                    set({ plan, shots: want && want <= PLANS[plan].maxGuestShots ? want : fitShots(w.shots, PLANS[plan]) });
                    setPackages(null);
                  }}
                />
              )}
            </ThemeProvider>

            <Text variant="bodyStrong" style={styles.mt}>
              Guests
            </Text>
            <View style={styles.shots}>
              {PLAN_IDS.map((id) => {
                const p = PLANS[id];
                const selected = id === w.plan;
                if (p.maxGuests > chosen.maxGuests) {
                  // A bigger package: names it, and tapping opens the packages with it picked.
                  return (
                    <Pressable
                      key={id}
                      accessibilityRole="button"
                      accessibilityLabel={`${p.maxGuests} guests: comes with ${p.name}`}
                      onPress={() =>
                        setPackages({
                          initial: id,
                          reason: {
                            title: `${p.maxGuests} guests come with ${p.name}`,
                            body: `${chosen.name} has room for ${chosen.maxGuests} guests. ${p.name} has ${p.maxGuests}, with up to ${p.maxGuestShots} shots each; you pay once, right after the event is made.`,
                          },
                        })
                      }
                      style={[styles.shot, styles.shotLocked]}>
                      <View style={styles.shotRow}>
                        <Lock size={11} color={defaultTheme.colors.muted} />
                        <Text style={[styles.shotText, { color: defaultTheme.colors.muted }]}>{p.maxGuests}</Text>
                      </View>
                      <Text numberOfLines={1} adjustsFontSizeToFit style={styles.shotPlan}>
                        {p.name}
                      </Text>
                    </Pressable>
                  );
                }
                // The picked package, or a smaller one to go back to.
                return (
                  <Pressable
                    key={id}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    accessibilityLabel={`${p.maxGuests} guests, ${p.name}`}
                    onPress={() => !selected && set({ plan: id, shots: fitShots(w.shots, p) })}
                    style={[styles.shot, selected && styles.shotOn]}>
                    <Text style={[styles.shotText, selected && { color: defaultTheme.colors.onPrimary }]}>{p.maxGuests}</Text>
                    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.shotPlan, selected && { color: defaultTheme.colors.onPrimary }]}>
                      {p.name}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`More than ${MOST_GUESTS} guests: needs a custom package`}
                onPress={() => contactForCustomPackage()}
                style={[styles.shot, styles.shotLocked]}>
                <View style={styles.shotRow}>
                  <Lock size={11} color={defaultTheme.colors.muted} />
                  <Text style={[styles.shotText, { color: defaultTheme.colors.muted }]}>{MOST_GUESTS}+</Text>
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={styles.shotPlan}>
                  {lockName(null)}
                </Text>
              </Pressable>
            </View>

            <Text variant="bodyStrong" style={styles.mt}>
              Shots per guest
            </Text>
            <View style={styles.shots}>
              {GUEST_PHOTO_LIMITS.map((n) => {
                const selected = w.shots === n;
                if (n > chosen.maxGuestShots) {
                  // Not in the picked package: names the one that has it, and tapping switches to it.
                  const needs = upgradesFrom(w.plan).find((p) => p.maxGuestShots >= n) ?? null;
                  return (
                    <Pressable
                      key={String(n)}
                      accessibilityRole="button"
                      accessibilityLabel={`${n} shots: comes with ${lockName(needs)}`}
                      onPress={() =>
                        needs
                          ? setPackages({
                              initial: needs.id,
                              shots: n,
                              reason: {
                                title: `${n} shots per guest come with ${needs.name}`,
                                body: `${chosen.name} gives each guest ${chosen.maxGuestShots}. Pick a package with ${n} or more; you pay once, right after the event is made.`,
                              },
                            })
                          : contactForCustomPackage()
                      }
                      style={[styles.shot, styles.shotLocked]}>
                      <View style={styles.shotRow}>
                        <Lock size={11} color={defaultTheme.colors.muted} />
                        <Text style={[styles.shotText, { color: defaultTheme.colors.muted }]}>{n}</Text>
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
                    accessibilityLabel={`${n} shots`}
                    onPress={() => set({ shots: n })}
                    style={[styles.shot, selected && styles.shotOn]}>
                    <Text style={[styles.shotText, selected && { color: defaultTheme.colors.onPrimary }]}>{n}</Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`More than ${MOST_SHOTS} shots: needs a custom package`}
                onPress={() => contactForCustomPackage()}
                style={[styles.shot, styles.shotLocked]}>
                <View style={styles.shotRow}>
                  <Lock size={11} color={defaultTheme.colors.muted} />
                  <Text style={[styles.shotText, { color: defaultTheme.colors.muted }]}>{MOST_SHOTS}+</Text>
                </View>
                <Text numberOfLines={1} adjustsFontSizeToFit style={styles.shotPlan}>
                  {lockName(null)}
                </Text>
              </Pressable>
            </View>
            <Text variant="caption" color="muted">
              {chosen.id === 'free'
                ? `${chosen.name} gives each guest ${chosen.maxGuestShots} shots, for up to ${chosen.maxGuests} guests. Tap a locked number to see the package that has it.`
                : `${chosen.name}: up to ${chosen.maxGuestShots} shots each for ${chosen.maxGuests} guests. You’ll pay ${priceOf(chosen)} right after the event is made; skip it and the event starts on ${PLANS.free.name}.`}
            </Text>
            <Text variant="bodyStrong" style={styles.mt}>
              When guests see the album
            </Text>
            <RevealOptions value={w.reveal} onChange={(reveal) => set({ reveal })} />
          </>
        )}
      </KeyboardAwareScrollView>

      <View style={[styles.foot, { paddingBottom: insets.bottom + space.md }]}>
        <Pressable
          accessibilityRole="button"
          disabled={create.isPending}
          onPress={next}
          style={({ pressed }) => [styles.next, (pressed || create.isPending) && { opacity: 0.85 }]}>
          <Text variant="bodyStrong" style={{ color: defaultTheme.colors.onPrimary }}>
            {create.isPending ? 'Creating…' : step === 3 ? (chosen.id === 'free' ? 'Create event' : `Create event · ${priceOf(chosen)}`) : 'Continue'}
          </Text>
          <ArrowRight size={18} color={defaultTheme.colors.onPrimary} />
        </Pressable>
      </View>
    </View>
  );
}

const namesOf = (w: Wizard) => ({
  type: w.type,
  partner1: w.partner1.trim() || 'N',
  partner2: w.partner2.trim() || 'N',
  joiner: '&' as const,
  organizer: w.organizer || null,
});

/**
 * What can only be saved once the event exists: the logo and cover go up, then the photo look
 * and stamp setting (when not the defaults) are saved with them in one go.
 */
async function finishLook(eventId: string, w: Wizard) {
  const change: UpdateEventInput = {};
  const failed: string[] = [];
  for (const [kind, uri] of [
    ['logo', w.logoUri],
    ['poster', w.posterUri],
  ] as const) {
    if (!uri) continue;
    try {
      const { key } = await uploadEventImage(eventId, kind, uri);
      if (kind === 'logo') change.logoKey = key;
      else change.posterKey = key;
    } catch {
      failed.push(kind === 'logo' ? 'logo' : 'cover photo');
    }
  }
  if (w.filter !== 'natural') change.filter = w.filter;
  if (!w.dateStamp) change.dateStamp = false;
  try {
    if (Object.keys(change).length) await api(`/events/${eventId}`, { method: 'PATCH', body: change });
  } catch {
    failed.push('look');
  }
  if (failed.length) toast(`Event created. Add the ${failed.join(' and ')} again from Design`);
}

/** The event as it'll appear on "Your events": cover, frame, badge and name in the chosen look. */
/** What guests see when they open the invite, in the chosen look (the prototype's preview card). */
function LookPreview({ w, display }: { w: Wizard; display: string }) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.preview, { backgroundColor: colors.paper, borderColor: colors.line }]}>
      <EventBadge event={{ ...namesOf(w), name: display, logoUrl: w.logoUri }} size={46} />
      <Text variant="eyebrow" style={{ color: colors.primaryText }}>
        {inviteLine(w.type)}
      </Text>
      <Text variant="h1" align="center" numberOfLines={2}>
        {display}
      </Text>
      <Text variant="caption" color="muted">
        {longDates({ startsAt: w.date.toISOString(), endsAt: w.endDate?.toISOString() ?? null })}
      </Text>
      <View style={[styles.previewCta, { backgroundColor: colors.primary }]}>
        <Camera size={15} color={colors.onPrimary} />
        <Text variant="label" style={{ color: colors.onPrimary }}>
          Open camera
        </Text>
      </View>
    </View>
  );
}

type ImageRowProps = { title: string; caption: string; uri: string | null; contain?: boolean; onPick: () => void; onRemove: () => void };

function ImageRow({ title, caption, uri, contain, onPick, onRemove }: ImageRowProps) {
  const styles = useStyles();
  return (
    <View style={styles.logoRow}>
      <View style={styles.logoIcon}>
        {uri ? (
          <Image source={{ uri }} style={contain ? styles.logoImg : styles.coverImg} contentFit={contain ? 'contain' : 'cover'} />
        ) : (
          <ImagePlus size={19} color={defaultTheme.colors.ink} />
        )}
      </View>
      <View style={styles.flex}>
        <Text variant="bodyStrong">{title}</Text>
        <Text variant="caption" color="muted">
          {caption}
        </Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`${uri ? 'Remove' : 'Upload'} ${title.toLowerCase()}`} onPress={uri ? onRemove : onPick} style={styles.small}>
        <Text variant="label" color={uri ? 'danger' : 'ink'}>
          {uri ? 'Remove' : 'Upload'}
        </Text>
      </Pressable>
    </View>
  );
}

function Heading({ eyebrow, title, emphasis, caption }: { eyebrow: string; title: string; emphasis: string; caption?: string }) {
  const styles = useStyles();
  return (
    <View style={styles.heading}>
      <Text variant="eyebrow">{eyebrow}</Text>
      <Text variant="h1">
        {title}
        <Text variant="h1" emphasis>
          {emphasis}
        </Text>
      </Text>
      {caption && (
        <Text variant="caption" color="muted">
          {caption}
        </Text>
      )}
    </View>
  );
}

function Labeled({ label, children, style }: { label: string; children: React.ReactNode; style?: object }) {
  const styles = useStyles();
  return (
    <View style={[styles.labeled, style]}>
      <Text variant="label" color="accent">
        {label}
      </Text>
      {children}
    </View>
  );
}

type InputProps = { value: string; onChange: (t: string) => void; placeholder?: string; capitalize?: 'words' | 'sentences'; maxLength?: number };

/** The biggest roll `plan` allows that isn't more than `shots`, after switching to a smaller package. */
/** The most any package has: more than this needs a custom package. */
const MOST_GUESTS = Math.max(...PLAN_IDS.map((id) => PLANS[id].maxGuests));
const MOST_SHOTS = Math.max(...PLAN_IDS.map((id) => PLANS[id].maxGuestShots));

function fitShots(shots: GuestPhotoLimit | null, plan: Plan): GuestPhotoLimit {
  const allowed = GUEST_PHOTO_LIMITS.filter((n) => n <= plan.maxGuestShots);
  return allowed.filter((n) => shots === null || n <= shots).at(-1) ?? allowed[0];
}

function Input({ value, onChange, placeholder, capitalize = 'words', maxLength = 80 }: InputProps) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.subtle}
      autoCapitalize={capitalize}
      maxLength={maxLength}
      style={[styles.input, { fontFamily: fonts.sans, color: colors.ink }]}
    />
  );
}

// The wizard is eventShare's own screen (the event has no look yet), apart from the preview.
const useStyles = makeStyles(() => {
  const colors = defaultTheme.colors;
  return {
    screen: { flex: 1, backgroundColor: colors.paper },
    top: { backgroundColor: colors.paper },
    topRow: { height: 54, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: space.sm, paddingRight: screenPadding },
    backBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
    segs: { flexDirection: 'row', gap: space.xs, paddingHorizontal: screenPadding, paddingBottom: space.xs },
    seg: { flex: 1, height: 3, borderRadius: 2, backgroundColor: colors.lineStrong },
    segOn: { backgroundColor: colors.primary },
    preview: { borderRadius: 20, borderWidth: 1, paddingVertical: space.lg, paddingHorizontal: 18, alignItems: 'center', gap: 6 },
    previewCta: { marginTop: space.xs, height: 36, paddingHorizontal: 18, borderRadius: radius.md, flexDirection: 'row', alignItems: 'center', gap: 6 },
    pinned: { paddingHorizontal: screenPadding, paddingTop: space.md, paddingBottom: space.md + 4, borderBottomWidth: 0.5, borderBottomColor: colors.line },
    stamp: { fontFamily: defaultTheme.fonts.mono, fontSize: 11.5 },
    coverImg: { width: '100%', height: '100%' },
    body: { padding: screenPadding, paddingTop: space.xl, paddingBottom: space['2xl'], gap: space.lg - 2 },
    flex: { flex: 1, gap: 2 },
    gap2: { gap: 2 },
    mt: { marginTop: space.xs },
    heading: { gap: 6, marginBottom: space.xs },
    types: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm + 2 },
    type: {
      width: '48.3%',
      minHeight: 136,
      justifyContent: 'space-between',
      gap: space.md,
      padding: space.lg,
      paddingHorizontal: 14,
      borderRadius: 18,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.line,
    },
    typeOn: { backgroundColor: colors.sage, borderWidth: 2, borderColor: colors.primary },
    typeIcon: {
      width: 38,
      height: 38,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.line,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pair: { flexDirection: 'row', gap: space.sm + 2 },
    labeled: { gap: 6 },
    input: {
      height: 46,
      paddingHorizontal: 14,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: colors.lineStrong,
      backgroundColor: colors.surface,
      fontSize: 15,
    },
    logoRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.md, borderRadius: radius.lg + 2, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
    logoIcon: { width: 40, height: 40, borderRadius: radius.md, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    logoImg: { width: '76%', height: '76%' },
    small: { height: 36, paddingHorizontal: space.md, borderRadius: 10, backgroundColor: colors.field, borderWidth: 1, borderColor: colors.lineStrong, justifyContent: 'center' },
    shots: { flexDirection: 'row', gap: 6 },
    shotLocked: { opacity: 0.7, borderStyle: 'dashed' },
    shotRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    shotPlan: { fontSize: 10, color: colors.muted, paddingHorizontal: 2 },
    shot: { flex: 1, height: 52, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    shotOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    shotText: { fontFamily: defaultTheme.fonts.mono, fontSize: 16, color: colors.ink },
    foot: { paddingHorizontal: screenPadding, paddingTop: space.md, borderTopWidth: 0.5, borderTopColor: colors.line, backgroundColor: colors.paper },
    next: { height: 50, borderRadius: 14, backgroundColor: colors.primary, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  };
});
