import { useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { useEffect, useSyncExternalStore } from 'react';

import { keys, useNotifications } from '@/services/api/hooks';
import { getSessionUser, subscribeSession } from '@/services/api/session';

import { actionOf, followAction, registerForPush, setBadge } from './push';

/**
 * Signed in: registers this phone for push, keeps the app icon's number right, refreshes the list
 * when a notification arrives, and opens the right screen when one is tapped (also from cold start).
 */
export function PushSync() {
  const signedIn = useSyncExternalStore(subscribeSession, () => Boolean(getSessionUser()));
  if (!signedIn) return null;
  return <Signed />;
}

function Signed() {
  const qc = useQueryClient();
  const list = useNotifications();
  const unread = list.data?.unread;

  useEffect(() => {
    void registerForPush();
  }, []);

  useEffect(() => {
    if (unread !== undefined) setBadge(unread);
  }, [unread]);

  useEffect(() => {
    const received = Notifications.addNotificationReceivedListener(() => {
      void qc.invalidateQueries({ queryKey: keys.notifications });
      void qc.invalidateQueries({ queryKey: keys.myInvites });
    });
    const tapped = Notifications.addNotificationResponseReceivedListener((r) => {
      void qc.invalidateQueries({ queryKey: keys.notifications });
      followAction(actionOf(r.notification));
    });
    // Opened by tapping a notification while the app was closed.
    const last = Notifications.getLastNotificationResponse();
    if (last) {
      Notifications.clearLastNotificationResponse();
      setTimeout(() => followAction(actionOf(last.notification)), 600);
    }
    return () => {
      received.remove();
      tapped.remove();
    };
  }, [qc]);

  return null;
}
