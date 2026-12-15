import type { EventDetail, EventSummary, User } from '@eventshare/shared';
import type { QueryClient } from '@tanstack/react-query';
import { File, Paths } from 'expo-file-system';

import { getSessionUser, subscribeSession } from './session';

/**
 * The last answers for you, your events and each event you've opened, kept on the phone. The app
 * opens from them straight away, so the camera works with no signal (photos wait in the upload
 * queue) and everything is asked for again as soon as there is one.
 */
type Saved<T> = { data: T; at: number };
type Snapshot = {
  /** Whose it is: never shown to another account on the same phone. */
  userId: string;
  me?: Saved<User>;
  events?: Saved<EventSummary[]>;
  event: Record<string, Saved<EventDetail>>;
};

const file = new File(Paths.document, 'offline.json');
/** Several answers usually arrive together; they're written once. */
const WRITE_AFTER_MS = 800;

/** Puts what was saved for the signed-in user into the cache, then keeps the file up to date. */
export async function restoreOffline(qc: QueryClient) {
  // These stay in memory while the app is open; photo lists keep the usual, shorter time (usePhotos).
  qc.setQueryDefaults(['me'], { gcTime: Infinity });
  qc.setQueryDefaults(['events'], { gcTime: Infinity });
  try {
    const userId = getSessionUser()?.id;
    if (userId && file.exists) {
      const saved = JSON.parse(await file.text()) as Snapshot;
      if (saved.userId === userId) {
        const put = (key: readonly string[], entry: Saved<unknown> | undefined) => entry && qc.setQueryData(key, entry.data, { updatedAt: entry.at });
        put(['me'], saved.me);
        put(['events'], saved.events);
        for (const [id, entry] of Object.entries(saved.event)) put(['events', id], entry);
      }
    }
  } catch {
    // Unreadable: the app starts from the network, as it always did.
  }
  keepSaved(qc);
}

function keepSaved(qc: QueryClient) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const write = () => {
    timer = null;
    const userId = getSessionUser()?.id;
    if (!userId) return;
    const saved = <T>(key: readonly string[]): Saved<T> | undefined => {
      const state = qc.getQueryState<T>(key);
      return state?.data === undefined ? undefined : { data: state.data, at: state.dataUpdatedAt };
    };
    const events = saved<EventSummary[]>(['events']);
    const snapshot: Snapshot = { userId, me: saved<User>(['me']), events, event: {} };
    for (const query of qc.getQueryCache().findAll({ queryKey: ['events'] })) {
      const id = query.queryKey[1] as string | undefined;
      if (!id || query.queryKey.length !== 2) continue;
      // Events you're no longer in aren't kept.
      if (events && !events.data.some((e) => e.id === id)) continue;
      const entry = saved<EventDetail>(['events', id]);
      if (entry) snapshot.event[id] = entry;
    }
    try {
      file.write(JSON.stringify(snapshot));
    } catch {
      // Only a convenience: a full phone must not break anything.
    }
  };

  qc.getQueryCache().subscribe((change) => {
    if (change.type !== 'updated' || change.action.type !== 'success') return;
    const [root, id] = change.query.queryKey as string[];
    const kept = change.query.queryKey.length === 1 ? root === 'me' || root === 'events' : change.query.queryKey.length === 2 && root === 'events' && Boolean(id);
    if (kept && !timer) timer = setTimeout(write, WRITE_AFTER_MS);
  });

  // Signed out: nothing of theirs stays behind.
  subscribeSession(() => {
    if (getSessionUser()) return;
    if (timer) clearTimeout(timer);
    timer = null;
    try {
      if (file.exists) file.delete();
    } catch {
      // It names its owner, so nobody else is ever shown it.
    }
  });
}
