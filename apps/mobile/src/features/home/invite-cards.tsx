import type { MyPhotographerInvite } from '@eventshare/shared';
import { Aperture } from 'lucide-react-native';
import { Alert, View } from 'react-native';

import { toast } from '@/components/toast';
import { Button, Text } from '@/components/ui';
import { radius, space } from '@/constants/theme';
import { EventBadge } from '@/features/events/event-card';
import { longDates } from '@/features/events/identity';
import { openEvent } from '@/features/events/open-event';
import { useAnswerMyInvite, useMyInvites } from '@/services/api/hooks';
import { makeStyles, useTheme } from '@/theme';

/**
 * A host invited you, by your email, to photograph their event: it waits here until you accept
 * (in as the photographer, no code needed) or say no (the host gets the slot back).
 */
export function InviteCards() {
  const invites = useMyInvites();
  const list = invites.data ?? [];
  if (!list.length) return null;
  return (
    <View style={{ gap: space.sm }}>
      {list.map((i) => (
        <InviteCard key={i.id} invite={i} />
      ))}
    </View>
  );
}

function InviteCard({ invite }: { invite: MyPhotographerInvite }) {
  const { colors } = useTheme();
  const styles = useStyles();
  const answer = useAnswerMyInvite();
  const host = invite.hostName.split(' ')[0] || invite.hostName;
  const when = invite.event.startsAt ? longDates(invite.event) : null;
  const guest = invite.role === 'member';

  // Awaited rather than mutate's callbacks: the card goes away as soon as the invite is used,
  // and callbacks tied to a card that's gone never run.
  async function accept() {
    try {
      const event = await answer.mutateAsync({ id: invite.id, accept: true });
      if (event) openEvent(event.id, event.role);
    } catch (e) {
      Alert.alert('Couldn’t accept the invite', e instanceof Error ? e.message : 'Please try again.');
    }
  }

  function decline() {
    Alert.alert(
      guest ? `Not going to ${invite.event.name}?` : `Not photographing ${invite.event.name}?`,
      guest ? `${host} is told, and the invite goes away.` : `${host} gets the photographer slot back, and the invite goes away.`,
      [
      { text: 'Keep the invite', style: 'cancel' },
      {
        text: 'Decline invite',
        style: 'destructive',
        onPress: () =>
          void answer
            .mutateAsync({ id: invite.id, accept: false })
            .then(() => toast('Invite declined'))
            .catch((e: Error) => Alert.alert('Couldn’t decline', e.message)),
      },
      ],
    );
  }

  return (
    <View style={styles.card} accessibilityLabel={`${invite.hostName} invited you to ${guest ? '' : 'photograph '}${invite.event.name}`}>
      <View style={styles.eyebrowRow}>
        <Aperture size={14} color={colors.primaryText} />
        <Text variant="eyebrow" style={{ color: colors.primaryText }}>
          {guest ? 'You’re invited' : 'Photographer invite'}
        </Text>
      </View>
      <View style={styles.top}>
        <EventBadge event={invite.event} size={52} />
        <View style={styles.flex}>
          <Text variant="bodyStrong" numberOfLines={2}>
            {invite.event.name}
          </Text>
          <Text variant="caption" color="muted" numberOfLines={2}>
            {invite.hostName} {guest ? 'invited you' : 'asked you to photograph it'}
            {when ? ` · ${when}` : ''}
          </Text>
        </View>
      </View>
      <Text variant="caption" color="muted">
        {guest ? 'Join to take photos and see everyone else’s, all in one shared album.' : 'Your photos skip review, go live straight away and carry a Photographer badge.'}
      </Text>
      <View style={styles.actions}>
        <Button label="Accept" onPress={() => void accept()} loading={answer.isPending && answer.variables?.accept} disabled={answer.isPending} style={styles.flex} />
        <Button label="Decline" variant="secondary" onPress={decline} disabled={answer.isPending} style={styles.flex} />
      </View>
    </View>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  card: {
    padding: space.lg,
    gap: space.md,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1.5,
    borderColor: colors.primary,
  },
  eyebrowRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  top: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  flex: { flex: 1, gap: 2 },
  actions: { flexDirection: 'row', gap: space.sm },
}));
