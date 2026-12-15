import { PLAN_IDS, PLANS, updateEventSchema, type PlanId, type UpdateEventInput } from '@eventshare/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { Building2, Check, Lock } from 'lucide-react-native';
import { useEffect, useRef } from 'react';
import { ScrollView, View } from 'react-native';

import { toast } from '@/components/toast';
import { Button, LoadingState, Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { contactForCustomPackage, CUSTOM_PACKAGE_FOR, packageFeatures, planOf } from '@/features/events/plan';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { useUpgrade } from '@/features/purchases/use-upgrade';
import { useUpdateEvent } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/** What to switch on once paid, if the tap that opened this sent one (and it's a change the server takes). */
function parseApply(raw: string | undefined): UpdateEventInput | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return updateEventSchema.safeParse(value).success ? (value as UpdateEventInput) : null;
  } catch {
    return null;
  }
}

/**
 * Host tapped something their package doesn't include: says which package has it and lets them
 * buy it right here, then switches on what they tapped. Past the biggest package, it's a custom
 * package, which is agreed with Klickers (no price or payment in the app).
 */
export default function Unlock() {
  const { colors } = useTheme();
  const styles = useStyles();
  const params = useLocalSearchParams<{ what?: string; plan?: string; apply?: string; from?: string }>();
  const { id, event } = useCurrentEvent();
  const { priceOf, upgrade, picked, working, ready } = useUpgrade();
  const update = useUpdateEvent(id ?? '');
  /** Opened by New event for the package picked there: pay straight away, then carry on to the invite. */
  const fromCreate = params.from === 'create';
  const started = useRef(false);

  useEffect(() => {
    if (!fromCreate || !ready || started.current || !event) return;
    started.current = true;
    void buy();
    // Only once the sheet has everything it needs; `buy` is re-made every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromCreate, ready, event]);

  /** Closes the sheet: back where it was opened, or on to sharing the new event. */
  function close() {
    if (fromCreate) router.replace('/invite');
    else if (router.canGoBack()) router.back();
  }

  if (!event) return <LoadingState />;
  const what = params.what || 'This';
  const needs = params.plan && (PLAN_IDS as readonly string[]).includes(params.plan) ? PLANS[params.plan as PlanId] : null;
  const current = planOf(event);
  const included = needs !== null && PLAN_IDS.indexOf(current.id) >= PLAN_IDS.indexOf(needs.id);
  const apply = parseApply(params.apply);

  async function buy() {
    if (!needs) return;
    if (!(await upgrade(needs))) return;
    if (apply) {
      try {
        await update.mutateAsync(apply);
      } catch {
        toast(`You’re on ${needs.name}, but ${what.toLowerCase()} didn’t switch on. Please pick it again.`);
      }
    }
    close();
  }

  if (!needs) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
        <View style={styles.icon}>
          <Building2 size={22} color={colors.ink} />
        </View>
        <Text variant="h2">{what} needs a custom package</Text>
        <Text color="muted">
          No package includes it. {CUSTOM_PACKAGE_FOR}, we set up a custom package for the event: write to us and we’ll get back to you.
        </Text>
        <Button label="Contact us" fullWidth onPress={() => contactForCustomPackage(event)} />
        <Button label="Not now" variant="ghost" fullWidth onPress={() => router.back()} />
      </ScrollView>
    );
  }

  if (included) {
    return (
      <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
        <View style={styles.icon}>
          <Check size={22} color={colors.accent} />
        </View>
        <Text variant="h2">{what} is included</Text>
        <Text color="muted">
          {event.name} is on {current.name}, which includes it.
        </Text>
        <Button label="Done" fullWidth onPress={close} />
      </ScrollView>
    );
  }

  const paid = current.priceInr > 0;
  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.body}>
      <View style={styles.icon}>
        <Lock size={20} color={colors.ink} />
      </View>
      {fromCreate ? (
        <>
          <Text variant="h2">Upgrade {event.name} to {needs.name}</Text>
          <Text color="muted">
            Your event is made, on {current.name} for now. Pay once for {needs.name}
            {apply ? ` and your ${what.toLowerCase()} switch on straight away` : ''}. If you skip this, you can upgrade any time from Overview.
          </Text>
        </>
      ) : (
        <>
          <Text variant="h2">
            {what} {/colours$/i.test(what) ? 'come' : 'comes'} with {needs.name}
          </Text>
          <Text color="muted">
            Upgrade {event.name} to use it{apply ? ', and we’ll switch it on straight away' : ''}. One payment for this event; guests keep everything
            they’ve already taken.
          </Text>
        </>
      )}

      <View style={styles.card}>
        <Text variant="bodyStrong">{needs.name} gives you</Text>
        {packageFeatures(needs).map((f) => (
          <View key={f} style={styles.feature}>
            <Check size={15} color={colors.accent} />
            <Text variant="caption" style={styles.flex}>
              {f}
            </Text>
          </View>
        ))}
      </View>

      <Button
        label={paid ? `Upgrade for ${priceOf(needs)} more` : `Upgrade for ${priceOf(needs)}`}
        fullWidth
        loading={picked === needs.id || update.isPending}
        disabled={working || update.isPending}
        onPress={() => void buy()}
      />
      <View style={styles.row}>
        <View style={styles.flex}>
          <Button label={fromCreate ? 'Skip for now' : 'Not now'} variant="ghost" fullWidth disabled={working} onPress={close} />
        </View>
        {!fromCreate && (
          <View style={styles.flex}>
            <Button label="See all packages" variant="ghost" fullWidth disabled={working} onPress={() => router.replace('/plans')} />
          </View>
        )}
      </View>
    </ScrollView>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { paddingHorizontal: space.xl, paddingTop: space['2xl'], paddingBottom: space['3xl'], gap: space.md },
  icon: { width: 46, height: 46, borderRadius: 14, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  card: { gap: space.sm, padding: 16, borderRadius: radius.lg, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line },
  feature: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm },
  flex: { flex: 1 },
  row: { flexDirection: 'row', gap: space.sm },
}));
