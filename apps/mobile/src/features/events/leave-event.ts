import type { EventSummary } from '@eventshare/shared';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { backToMyEvents } from './open-event';

import { discardEventItems } from '@/features/uploads/queue';
import { api } from '@/services/api/client';
import { keys } from '@/services/api/hooks';

/** Events this phone is leaving or deleting itself, so nobody is told "you've been removed". */
const leaving = new Set<string>();

export function isLeaving(eventId: string) {
  return leaving.has(eventId);
}

/** Back to My events, with nothing of the event left on screen or in memory. */
export function forgetEvent(qc: QueryClient, eventId: string) {
  backToMyEvents();
  qc.setQueryData<EventSummary[]>(keys.events, (list) => list?.filter((e) => e.id !== eventId));
  qc.removeQueries({ queryKey: keys.event(eventId) });
  void qc.invalidateQueries({ queryKey: keys.events, exact: true });
}

/** A guest or photographer leaves the event, or its host deletes it for everyone. */
export function useLeaveEvent(eventId: string, how: 'leave' | 'delete') {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () =>
      how === 'leave' ? api<void>(`/events/${eventId}/leave`, { method: 'POST' }) : api<void>(`/events/${eventId}`, { method: 'DELETE' }),
    onMutate: () => void leaving.add(eventId),
    onError: () => void leaving.delete(eventId),
    onSuccess: () => {
      // The server would refuse anything still waiting on this phone.
      discardEventItems(eventId);
      forgetEvent(qc, eventId);
      // Left for good only until the same person joins again with the code.
      setTimeout(() => leaving.delete(eventId), 5000);
    },
  });
}
