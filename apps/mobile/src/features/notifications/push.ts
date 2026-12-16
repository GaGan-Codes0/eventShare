import type { NotificationAction } from '@eventshare/shared';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import { openEvent } from '@/features/events/open-event';
import { api } from '@/services/api/client';
import { setCurrentEvent } from '@/store/current-event';
import { markEventOpened } from '@/store/recent-events';
import { setGuestView } from '@/store/shell';

/** While the app is open, a notification still shows as a banner (and lands in the list). */
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: true }),
});

let registered: string | null = null;

/**
 * Asks once to allow notifications, then gives the server this phone's push address. Quietly does
 * nothing where push isn't possible (a simulator, or notifications turned off).
 */
export async function registerForPush() {
  if (Platform.OS !== 'ios') return;
  try {
    let { status } = await Notifications.getPermissionsAsync();
    if (status === 'undetermined') status = (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return;
    const { data: token } = await Notifications.getDevicePushTokenAsync();
    if (typeof token !== 'string' || token === registered) return;
    await api('/me/push-token', { body: { token, platform: 'ios', sandbox: __DEV__ } });
    registered = token;
  } catch {
    // Simulators have no push address; a failed register is tried again next launch.
  }
}

/** Signing out: this phone stops getting that account's notifications. */
export async function unregisterPush() {
  const token = registered;
  registered = null;
  if (!token) return;
  await api('/me/push-token/remove', { body: { token } }).catch(() => undefined);
}

/** The app icon's number. */
export function setBadge(count: number) {
  void Notifications.setBadgeCountAsync(count).catch(() => undefined);
}

/** Where a tapped notification goes. Unknown kinds (from a newer server) just open the list. */
export function followAction(action: NotificationAction | undefined) {
  switch (action?.type) {
    case 'event':
      openEvent(action.eventId, action.as);
      return;
    case 'people':
      setGuestView(false);
      setCurrentEvent(action.eventId);
      markEventOpened(action.eventId);
      router.navigate('/(tabs)/people');
      return;
    case 'invites':
      router.navigate('/events');
      return;
    case 'purchases':
      router.push('/purchases');
      return;
    case 'profile':
      router.push('/edit-profile');
      return;
    case 'none':
      return;
    default:
      router.push('/notifications');
  }
}

/** Our fields from a push (sent under "body"), wherever this version of the library puts them. */
export function actionOf(n: Notifications.Notification): NotificationAction | undefined {
  const data = n.request.content.data as { action?: NotificationAction; body?: { action?: NotificationAction } } | undefined;
  const trigger = n.request.trigger as { payload?: { body?: { action?: NotificationAction } } } | null;
  return data?.action ?? data?.body?.action ?? trigger?.payload?.body?.action;
}
