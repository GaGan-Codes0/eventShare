import { shootingPhase, type EventSummary } from '@eventshare/shared';

const RANK = { open: 0, early: 1, closed: 2 } as const;

/**
 * Your events in the order they matter: ones happening now, then the next to come, then past ones
 * with the latest first.
 */
export function byWhen(events: EventSummary[], now = Date.now()): EventSummary[] {
  const time = (e: EventSummary) => (e.startsAt ? new Date(e.startsAt).getTime() : now);
  // As a guest sees it: a host's own camera works early, but the event is still coming up.
  const phase = (e: EventSummary) => shootingPhase('member', e.startsAt, now);
  return [...events].sort((a, b) => {
    const pa = phase(a);
    const pb = phase(b);
    if (pa !== pb) return RANK[pa] - RANK[pb];
    return pa === 'early' ? time(a) - time(b) : time(b) - time(a);
  });
}
