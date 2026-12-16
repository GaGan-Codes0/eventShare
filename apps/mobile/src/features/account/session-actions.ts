import { useState } from 'react';
import { Alert } from 'react-native';

import { unregisterPush } from '@/features/notifications/push';
import { discardUserItems } from '@/features/uploads/queue';
import { api } from '@/services/api/client';
import { setSession } from '@/services/api/session';
import { setCurrentEvent } from '@/store/current-event';
import { setGuestView, setShellTab } from '@/store/shell';

/** Out of the account on this phone. SessionWatch clears the data; the signed-in screens drop away. */
export async function signOut() {
  await unregisterPush();
  setCurrentEvent(null);
  setGuestView(false);
  setShellTab('join');
  await setSession(null);
}

/** Delete account, asked twice: it can't be undone, and a host's events go with the account. */
export function useDeleteAccount(userId: string | undefined) {
  const [deleting, setDeleting] = useState(false);

  async function remove() {
    setDeleting(true);
    try {
      await api('/me', { method: 'DELETE' });
      if (userId) discardUserItems(userId);
      await signOut();
    } catch (e) {
      setDeleting(false);
      Alert.alert('Could not delete your account', e instanceof Error ? e.message : 'Please try again.');
    }
  }

  function confirm() {
    Alert.alert(
      'Delete your account?',
      'This removes your account and the photos, videos and voice notes you added. Events you host are deleted for everyone. This can’t be undone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete account',
          style: 'destructive',
          onPress: () =>
            Alert.alert('Are you sure?', 'Your account will be deleted right away.', [
              { text: 'Keep my account', style: 'cancel' },
              { text: 'Delete', style: 'destructive', onPress: () => void remove() },
            ]),
        },
      ],
    );
  }

  return { deleting, confirm };
}
