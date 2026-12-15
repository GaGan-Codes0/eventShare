import { PLANS, upgradePriceInr, type Plan, type PlanId } from '@eventshare/shared';
import { useEffect, useRef, useState } from 'react';
import { Alert } from 'react-native';

import { toast } from '@/components/toast';
import { planOf, rupees } from '@/features/events/plan';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { ApiRequestError } from '@/services/api/client';
import { useChangePlan, useMe, useRestorePlan } from '@/services/api/hooks';

import { buyPlan, paymentsEnabled, pendingUpgrade, setPendingUpgrade, storePrices, syncStorePurchases } from './store';

/** Asks before upgrading when there's no store sheet to do it (test builds without payments). */
function confirmWithoutStore(p: Plan, price: string) {
  return new Promise<boolean>((resolve) =>
    Alert.alert(`Upgrade to ${p.name}?`, `${price} for this event, paid once.`, [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Upgrade', onPress: () => resolve(true) },
    ]),
  );
}

/**
 * Paying to move the current event to a bigger package: the store's prices, the payment itself,
 * and finishing a payment that went through while the upgrade didn't reach us. Used by the
 * Packages sheet and by every locked control's Unlock sheet, so both pay the same way.
 */
export function useUpgrade() {
  const { id, event } = useCurrentEvent();
  const change = useChangePlan(id ?? '');
  const restore = useRestorePlan(id ?? '');
  const me = useMe().data;
  const [picked, setPicked] = useState<PlanId | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [prices, setPrices] = useState<Partial<Record<PlanId, string>>>({});
  const retried = useRef(false);
  /** Set the moment Pay or Restore is tapped, before the screen redraws: a second tap does nothing. */
  const busy = useRef(false);

  // The store's own price (in the person's currency) once it loads; our rupee price until then.
  const currentPlan = event?.plan;
  useEffect(() => {
    if (!me || !currentPlan) return;
    storePrices(me.id, currentPlan).then(setPrices, () => undefined);
  }, [me, currentPlan]);

  // A payment that went through while the upgrade itself didn't reach us: apply it now.
  useEffect(() => {
    if (!id || retried.current) return;
    retried.current = true;
    void pendingUpgrade(id).then(async (pending) => {
      if (!pending) return;
      try {
        await change.mutateAsync({ plan: pending.plan, transactionId: pending.transactionId });
        await setPendingUpgrade(id, null);
        toast(`Your payment went through: now on ${PLANS[pending.plan].name}`);
      } catch (e) {
        // Already applied, or not a payment we can use: stop retrying. Anything else retries next time.
        if (e instanceof ApiRequestError && (e.status === 400 || e.status === 409)) await setPendingUpgrade(id, null);
      }
    });
  }, [id, change]);

  const current = event ? planOf(event) : null;
  /** What moving to `p` costs this event: the store's price once loaded, else ours (only the difference from a paid package). */
  const priceOf = (p: Plan) => prices[p.id] ?? (current ? rupees(upgradePriceInr(current.id, p.id)) : rupees(p.priceInr));

  /** Pays for `p` and moves the event to it. True once the event is on `p`; false if they backed out or it failed (already said why). */
  async function upgrade(p: Plan): Promise<boolean> {
    if (!id || !me || !current || p.id === 'free' || busy.current) return false;
    busy.current = true;
    try {
      // With real payments the store's own sheet is the confirmation.
      if (!paymentsEnabled && !(await confirmWithoutStore(p, priceOf(p)))) return false;
      setPicked(p.id);
      let transactionId: string | undefined;
      if (paymentsEnabled) {
        const paid = await buyPlan(me.id, current.id, p.id);
        if (!paid) return false; // Backed out of the store sheet.
        transactionId = paid;
        await setPendingUpgrade(id, { eventId: id, plan: p.id, transactionId });
      }
      await change.mutateAsync({ plan: p.id, transactionId });
      if (transactionId) await setPendingUpgrade(id, null);
      toast(`${event?.name ?? 'Your event'} is now on ${p.name}`);
      return true;
    } catch (e) {
      const paidButNotApplied = paymentsEnabled && !(e instanceof ApiRequestError && e.status < 500);
      toast(
        paidButNotApplied && (await pendingUpgrade(id))
          ? "Payment received. We'll finish the upgrade next time you open Packages."
          : e instanceof Error
            ? e.message
            : 'Could not upgrade. Please try again.',
      );
      return false;
    } finally {
      busy.current = false;
      setPicked(null);
    }
  }

  /**
   * Restore purchases (App Store rule 3.1.1): finishes an upgrade the phone was still holding, then
   * asks the store for this account's payments and applies any that never reached this event.
   */
  async function restorePurchases() {
    if (!id || !me || !current || busy.current) return;
    busy.current = true;
    setRestoring(true);
    try {
      const pending = await pendingUpgrade(id);
      if (pending) {
        try {
          await change.mutateAsync({ plan: pending.plan, transactionId: pending.transactionId });
          await setPendingUpgrade(id, null);
          return toast(`Restored: ${event?.name ?? 'Your event'} is on ${PLANS[pending.plan].name}`);
        } catch (e) {
          if (e instanceof ApiRequestError && (e.status === 400 || e.status === 409)) await setPendingUpgrade(id, null);
        }
      }
      await syncStorePurchases(me.id);
      const { restored } = await restore.mutateAsync();
      toast(
        restored
          ? `Restored: ${event?.name ?? 'Your event'} is on ${PLANS[restored].name}`
          : current.id === 'free'
            ? 'No unused purchases found for this account.'
            : `Your purchase is already on this event: ${current.name}.`,
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Could not restore purchases. Please try again.');
    } finally {
      busy.current = false;
      setRestoring(false);
    }
  }

  return {
    prices,
    priceOf,
    upgrade,
    restorePurchases,
    /** The package being paid for right now. */
    picked,
    restoring,
    /** Everything `upgrade` needs has loaded (the event, its package and the signed-in account). */
    ready: !!(id && me && current),
    /** A payment, restore or upgrade is under way: other buttons wait. */
    working: picked !== null || restoring || change.isPending,
  };
}
