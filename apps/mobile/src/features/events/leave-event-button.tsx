import type { EventDetail } from '@eventshare/shared';
import { router } from 'expo-router';
import { LogOut, Trash2 } from 'lucide-react-native';
import { ActivityIndicator, Alert, Pressable } from 'react-native';

import { toast } from '@/components/toast';
import { Text } from '@/components/ui';
import { space } from '@/constants/theme';
import { useUploadQueue } from '@/features/uploads/use-upload-queue';
import { makeStyles, useTheme } from '@/theme';
import { plural } from '@/utils/format';

import { useLeaveEvent } from './leave-event';

/** Guests and photographers leave the event; its host deletes it for everyone. Always asked first. */
export function LeaveEventButton({ event }: { event: EventDetail }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const host = event.role === 'host';
  const go = useLeaveEvent(event.id, host ? 'delete' : 'leave');
  const waiting = useUploadQueue(event.id).pending;
  const lost = waiting ? ` ${plural(waiting, 'upload')} still on this phone won’t be sent.` : '';

  const run = () =>
    go.mutate(undefined, {
      onSuccess: () => toast(host ? `${event.name} is deleted` : `You’ve left ${event.name}`),
      onError: (e) => Alert.alert(host ? "Couldn't delete the event" : "Couldn't leave the event", e.message),
    });

  function ask() {
    if (!host) {
      Alert.alert(`Leave ${event.name}?`, `Photos you’ve added stay in the album. You can come back with the event’s code.${lost}`, [
        { text: 'Stay', style: 'cancel' },
        { text: 'Leave', style: 'destructive', onPress: run },
      ]);
      return;
    }
    Alert.alert(
      `Delete ${event.name}?`,
      `The event and every photo in it go for everyone, and the code stops working. A package you paid for isn’t moved to another event.${lost}`,
      [
        { text: 'Cancel', style: 'cancel' },
        ...(event.photoCount > 0 ? [{ text: 'Download photos first', onPress: () => router.push('/download') }] : []),
        {
          text: 'Delete event',
          style: 'destructive' as const,
          // Asked twice, like deleting an account: there's no way back.
          onPress: () =>
            Alert.alert('Are you sure?', 'This can’t be undone.', [
              { text: 'Keep the event', style: 'cancel' },
              { text: 'Delete', style: 'destructive', onPress: run },
            ]),
        },
      ],
    );
  }

  const Icon = host ? Trash2 : LogOut;
  return (
    <Pressable accessibilityRole="button" disabled={go.isPending} onPress={ask} style={({ pressed }) => [styles.button, pressed && { opacity: 0.7 }]}>
      {go.isPending ? <ActivityIndicator color={colors.danger} /> : <Icon size={16} color={colors.danger} />}
      <Text variant="label" color="danger">
        {host ? 'Delete event' : 'Leave event'}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles(() => ({
  button: { height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
}));
