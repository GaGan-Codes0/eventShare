import {
  invitePhotographerSchema,
  refillShotsFor,
  REMOVAL_NOTE_MAX,
  REMOVAL_REASON_LABEL,
  REMOVAL_REASONS,
  upgradesFrom,
  type EventDetail,
  type Member,
  type PhotographerInvite,
  type JoinRequest,
  type RefillRequest,
  type RemovalReason,
} from '@eventshare/shared';
import { router } from 'expo-router';
import { Aperture, Ban, Check, Lock, Mail, MoreHorizontal, Plus, Share2, Trash2, UserMinus, UserPlus, X } from 'lucide-react-native';
import { useState, type ReactNode } from 'react';
import { Alert, Modal, Pressable, RefreshControl, ScrollView, Share, Switch, TextInput, View } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { toast } from '@/components/toast';
import { Button, initialsOf, LoadingState, Text, TextField } from '@/components/ui';
import { radius, screenPadding, space } from '@/constants/theme';
import { HostHeader } from '@/features/events/event-header';
import { packageName, planOf, PlanLock, unlock } from '@/features/events/plan';
import { NoEventYet } from '@/features/events/no-event';
import { useCurrentEvent } from '@/features/events/use-current-event';
import { useAnswerJoinRequest, useCancelPhotographerInvite, useDecideRefill, useJoinRequests, useResendInvite, useInvitePhotographer, useMe, useMembers, usePhotographerInvites, useRefillRequests, useRemoveMember, useSetMemberRole } from '@/services/api/hooks';
import { usePullToRefresh } from '@/hooks/use-pull-to-refresh';
import { makeStyles, useTheme } from '@/theme';
import { formatCode, joinLink } from '@/utils/format';

/** Host: the designated photographers (up to 3) and every guest with their shots used. */
export default function People() {
  const { id, event } = useCurrentEvent();
  if (!id) return <NoEventYet title="People" />;
  if (!event) return <LoadingState />;
  return <PeopleBody event={event} />;
}

function PeopleBody({ event }: { event: EventDetail }) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  const me = useMe();
  const members = useMembers(event.id);
  const remove = useRemoveMember(event.id);
  const setRole = useSetMemberRole(event.id);
  const invites = usePhotographerInvites(event.id);
  // People who typed the code while "Approve new guests" is on (or still waiting from before it went off).
  const waiting = useJoinRequests(event.id, event.approveGuests || (event.joinRequestCount ?? 0) > 0);
  const letIn = useAnswerJoinRequest(event.id);
  const pull = usePullToRefresh(() => [members.refetch(), invites.refetch(), waiting.refetch()]);
  const invite = useInvitePhotographer(event.id);
  const cancelInvite = useCancelPhotographerInvite(event.id);
  const resend = useResendInvite(event.id);
  const refills = useRefillRequests(event.id);
  const decide = useDecideRefill(event.id);
  const [picking, setPicking] = useState(false);
  /** Inviting a guest by email (not a photographer: no slot, and they come in as a guest). */
  const [guestForm, setGuestForm] = useState<{ name: string; email: string } | null>(null);
  const [menuFor, setMenuFor] = useState<Member | null>(null);
  /** The remove sheet: who, why (and the host's own words for "other"), ban or not, and their photos. */
  const [removing, setRemoving] = useState<Member | null>(null);
  const [removal, setRemoval] = useState<{ reason: RemovalReason | null; note: string; ban: boolean; deletePhotos: boolean }>({
    reason: null,
    note: '',
    ban: false,
    deletePhotos: false,
  });
  const [form, setForm] = useState({ name: '', email: '' });

  const list = members.data ?? [];
  const shooters = list.filter((m) => m.role === 'photographer');
  const guests = list.filter((m) => m.role === 'member');
  const pending = invites.data ?? [];
  const pendingShooters = pending.filter((i) => i.role !== 'member');
  const pendingGuests = pending.filter((i) => i.role === 'member');
  // An open photographer invite holds its slot until it's taken up or cancelled.
  const taken = shooters.length + pendingShooters.length;
  const plan = planOf(event);
  const slots = plan.photographers;
  const pool = plan.photographerPhotos.toLocaleString('en-IN');
  const full = taken >= slots;
  const moreSlots = upgradesFrom(event.plan).find((p) => p.photographers > slots);
  /** Every slot is taken: says so, with the way to more (a bigger package, or a custom one). */
  const noSlots = () => unlock(`More than ${slots} photographer${slots === 1 ? '' : 's'}`, moreSlots ?? null);

  function answer(request: RefillRequest, allow: boolean) {
    decide.mutate(
      { requestId: request.id, allow },
      {
        onSuccess: () => toast(allow ? `Gave ${request.name.split(' ')[0]} ${request.shots} more shots` : `Told ${request.name.split(' ')[0]} not now`),
        onError: (e) => Alert.alert("Couldn't save that", e.message),
      },
    );
  }

  function answerJoin(request: JoinRequest, approve: boolean) {
    const first = request.name.split(' ')[0];
    letIn.mutate(
      { userId: request.userId, approve },
      {
        onSuccess: () => toast(approve ? `${first} is in` : `${first} won’t be let in`),
        onError: (e) => Alert.alert(approve ? `Couldn't let ${first} in` : "Couldn't save that", e.message),
      },
    );
  }

  function sendInvite() {
    const parsed = invitePhotographerSchema.safeParse(form);
    if (!parsed.success) return toast('Add a name and a valid email');
    if (full) return noSlots();
    invite.mutate(parsed.data, {
      onSuccess: (res) => {
        setPicking(false);
        setForm({ name: '', email: '' });
        const first = (res.status === 'joined' ? res.member.name : res.invite.name).split(' ')[0];
        if (res.status === 'joined') toast(`${first} is already here, and now a designated photographer`);
        else if (res.invite.emailed) toast(`Invite sent to ${res.invite.email}`);
        // The email couldn't go out: the invite still holds, so the host passes on the code.
        else toast(`${first} is invited, but the email didn't go out. Share the event code; they join as photographer with ${res.invite.email}`);
      },
      onError: (e) => Alert.alert("Couldn't invite", e.message),
    });
  }

  function sendGuestInvite() {
    const parsed = invitePhotographerSchema.safeParse({ ...guestForm, role: 'member' });
    if (!parsed.success) return toast('Add a name and a valid email');
    invite.mutate(parsed.data, {
      onSuccess: (res) => {
        setGuestForm(null);
        if (res.status === 'invited') toast(res.invite.emailed ? `Invite sent to ${res.invite.email}` : `${res.invite.name.split(' ')[0]} is invited, but the email didn't go out. Share the event code with them.`);
      },
      onError: (e) => Alert.alert("Couldn't invite", e.message),
    });
  }

  function sendAgain(i: PhotographerInvite) {
    resend.mutate(i.id, {
      onSuccess: () => toast(`Invite sent to ${i.email}`),
      onError: (e) => Alert.alert('The email didn’t go out', e.message),
    });
  }

  /** The fallback that always works: the code (and link), from the host's own phone. */
  function shareCode(i: PhotographerInvite) {
    const first = i.name.split(' ')[0] || i.name;
    void Share.share({
      message:
        i.role === 'member'
          ? `Hi ${first}, join ${event.name} on Klickers: open this link or enter the code ${formatCode(event.joinCode)}:\n${joinLink(event)}`
          : `Hi ${first}, you're the photographer for ${event.name} on Klickers. Sign in with ${i.email}, then open this link or enter the code ${formatCode(event.joinCode)}:\n${joinLink(event)}`,
    });
  }

  function confirmCancel(i: PhotographerInvite) {
    Alert.alert(`Cancel ${i.name}'s invite?`, i.role === 'member' ? 'The invite goes away from their app. They can still join with the code.' : 'Their photographer slot frees up. If they join later, they come in as a guest.', [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Cancel invite',
        style: 'destructive',
        onPress: () =>
          cancelInvite.mutate(i.id, {
            onSuccess: () => toast(`${i.name.split(' ')[0]}'s invite cancelled`),
            onError: (e) => Alert.alert("Couldn't cancel", e.message),
          }),
      },
    ]);
  }
  const limit = event.guestPhotoLimit;

  function promote(m: Member) {
    if (full) return noSlots();
    setRole.mutate(
      { userId: m.userId, role: 'photographer' },
      {
        onSuccess: () => {
          setPicking(false);
          setMenuFor(null);
          toast(`${m.name.split(' ')[0]} is now a designated photographer`);
        },
        onError: (e) => Alert.alert("Couldn't change their role", e.message),
      },
    );
  }

  function demote(m: Member) {
    Alert.alert(`Make ${m.name} a guest again?`, `They go back to the guest roll. Photos they already took stay.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Make guest',
        onPress: () =>
          setRole.mutate(
            { userId: m.userId, role: 'member' },
            {
              onSuccess: () => toast(`${m.name.split(' ')[0]} is no longer a photographer`),
              onError: (e) => Alert.alert("Couldn't change their role", e.message),
            },
          ),
      },
    ]);
  }

  function startRemove(m: Member) {
    setMenuFor(null);
    setRemoval({ reason: null, note: '', ban: false, deletePhotos: false });
    setRemoving(m);
  }

  const noteNeeded = removal.reason === 'other' && removal.note.trim().length === 0;
  const canRemove = removal.reason !== null && !noteNeeded;

  function submitRemove() {
    const m = removing;
    if (!m || !removal.reason) return toast('Choose a reason first');
    if (noteNeeded) return toast('Write a few words about why');
    const first = m.name.split(' ')[0];
    remove.mutate(
      { userId: m.userId, reason: removal.reason, note: removal.note.trim() || undefined, ban: removal.ban, deletePhotos: removal.deletePhotos },
      {
        onSuccess: () => {
          setRemoving(null);
          void members.refetch();
          toast(removal.ban ? `${first} is banned from the event` : `${first} removed. They can rejoin with the code`);
        },
        onError: (e) => Alert.alert("Couldn't remove", e.message),
      },
    );
  }

  const used = (m: Member) => (limit === null ? `${m.photosUsed} shots` : `${m.photosUsed} of ${limit + m.bonusShots} shots`);
  const isMe = (m: Member) => m.userId === me.data?.id;

  return (
    <View style={styles.screen}>
      <HostHeader event={event} title="People" />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl {...pull} />
        }>
        {(waiting.data?.length ?? 0) > 0 && (
          <>
            <Text variant="eyebrow">Waiting to join · {waiting.data?.length}</Text>
            <Text variant="caption" color="muted">
              They typed the event code. Let in the people you know; anyone you turn down can’t ask again with the code.
            </Text>
            {waiting.data?.map((r) => (
              <View key={r.userId} style={styles.card}>
                <View style={styles.cardTop}>
                  <Initials name={r.name} />
                  <View style={styles.flex}>
                    <Text variant="bodyStrong" numberOfLines={1}>
                      {r.name}
                    </Text>
                    <Text variant="caption" color="muted">
                      Asked {new Date(r.requestedAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })} · joins as a guest
                    </Text>
                  </View>
                </View>
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Let ${r.name} in`}
                    disabled={letIn.isPending}
                    onPress={() => answerJoin(r, true)}
                    style={({ pressed }) => [styles.refillGive, pressed && { opacity: 0.85 }]}>
                    <Text variant="label" style={{ color: colors.onPrimary }}>
                      Let in
                    </Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Turn ${r.name} down`} disabled={letIn.isPending} onPress={() => answerJoin(r, false)} style={styles.refillNo}>
                    <Text variant="label">Turn down</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </>
        )}

        {(refills.data?.length ?? 0) > 0 && (
          <>
            <Text variant="eyebrow">Asking for more shots · {refills.data?.length}</Text>
            {event.guestPhotoLimit !== null && (
              <Text variant="caption" color="muted">
                A top-up adds half of each guest’s {event.guestPhotoLimit} shots: up to {refillShotsFor(event.guestPhotoLimit)} more. {packageName(event)} allows up to{' '}
                {plan.maxGuestShots} shots per guest.
              </Text>
            )}
            {refills.data?.map((r) => (
              <View key={r.id} style={styles.card}>
                <View style={styles.cardTop}>
                  <Initials name={r.name} />
                  <View style={styles.flex}>
                    <Text variant="bodyStrong" numberOfLines={1}>
                      {r.name}
                    </Text>
                    <Text variant="caption" color="muted">
                      Used {r.photosUsed} of {r.photoLimit} shots · asking for {r.shots} more
                    </Text>
                  </View>
                </View>
                <View style={styles.row}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Allow ${r.name} ${r.shots} more shots`}
                    disabled={decide.isPending}
                    onPress={() => answer(r, true)}
                    style={({ pressed }) => [styles.refillGive, pressed && { opacity: 0.85 }]}>
                    <Text variant="label" style={{ color: colors.onPrimary }}>
                      Allow +{r.shots}
                    </Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Reject ${r.name}’s request`} disabled={decide.isPending} onPress={() => answer(r, false)} style={styles.refillNo}>
                    <Text variant="label">Reject</Text>
                  </Pressable>
                </View>
              </View>
            ))}
          </>
        )}

        <Text variant="eyebrow">
          Designated photographers · {taken}/{slots}
        </Text>
        <Text variant="caption" color="muted">
          {slots === 1 ? 'One photographer' : `Up to ${slots} people`}, sharing {pool} photos and {plan.photographerVideos} video
          {plan.photographerVideos === 1 ? '' : 's'}. Their photos skip review, go live instantly and carry a Photographer badge.
        </Text>

        {shooters.map((p) => (
          <View key={p.userId} style={styles.card}>
            <View style={styles.cardTop}>
              <Initials name={p.name} badge />
              <View style={styles.flex}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {p.name}
                  {isMe(p) ? ' (you)' : ''}
                </Text>
                <Text variant="caption" color="muted" numberOfLines={1}>
                  {p.email ?? `Joined ${new Date(p.joinedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`}
                </Text>
              </View>
              <View style={styles.statusPill}>
                <Text variant="caption" style={{ color: colors.primaryText }}>
                  Shooting
                </Text>
              </View>
            </View>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${Math.min(100, (p.photosUsed / plan.photographerPhotos) * 100)}%` }]} />
            </View>
            <View style={styles.cardFoot}>
              <Text variant="caption" color="muted" style={{ fontFamily: fonts.mono }}>
                {p.photosUsed} of {pool} shared uploads
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${p.name} as photographer`} hitSlop={8} onPress={() => demote(p)}>
                <Text variant="label" color="danger">
                  Remove
                </Text>
              </Pressable>
            </View>
          </View>
        ))}

        {pendingShooters.map((i) => (
          <View key={i.id} style={styles.card}>
            <View style={styles.cardTop}>
              <Initials name={i.name} badge />
              <View style={styles.flex}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {i.name}
                </Text>
                <Text variant="caption" color="muted" numberOfLines={1}>
                  {i.email}
                </Text>
              </View>
              <View style={[styles.statusPill, i.emailed ? styles.invitedPill : styles.unsentPill]}>
                <Text variant="caption" style={i.emailed ? styles.invitedText : styles.unsentText}>
                  {i.emailed ? 'Invite sent' : 'Email not sent'}
                </Text>
              </View>
            </View>
            {/* The invite also waits in their app once they sign in with this email. */}
            <Text variant="caption" color="muted">
              {i.emailed
                ? `It's also waiting in their Klickers app once they sign in with ${i.email}.`
                : `The email didn't go out. They'll still see the invite in Klickers when they sign in with ${i.email}, or send them the event code.`}
            </Text>
            <View style={styles.track} />
            <View style={styles.cardFoot}>
              <Text variant="caption" color="muted" style={{ fontFamily: fonts.mono }}>
                0 of {pool} shared uploads
              </Text>
            </View>
            <View style={styles.inviteActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Send ${i.name}'s invite email again`}
                disabled={resend.isPending}
                onPress={() => sendAgain(i)}
                style={({ pressed }) => [styles.inviteAction, pressed && { backgroundColor: colors.sage }]}>
                <Mail size={14} color={colors.ink} />
                <Text variant="label">{resend.isPending && resend.variables === i.id ? 'Sending…' : 'Send again'}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Share the event code with ${i.name}`}
                onPress={() => shareCode(i)}
                style={({ pressed }) => [styles.inviteAction, pressed && { backgroundColor: colors.sage }]}>
                <Share2 size={14} color={colors.ink} />
                <Text variant="label">Share code</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`Cancel ${i.name}'s invite`} hitSlop={8} onPress={() => confirmCancel(i)} style={styles.inviteRemove}>
                <Text variant="label" color="danger">
                  Remove
                </Text>
              </Pressable>
            </View>
          </View>
        ))}

        {Array.from({ length: Math.max(0, slots - taken) }, (_, i) => (
          <Pressable key={i} accessibilityRole="button" onPress={() => setPicking(true)} style={({ pressed }) => [styles.slot, pressed && { backgroundColor: colors.field }]}>
            <View style={styles.slotIcon}>
              <Plus size={19} color={colors.ink} />
            </View>
            <View style={styles.flex}>
              <Text variant="bodyStrong">Add photographer {taken + i + 1}</Text>
              <Text variant="caption" color="muted">
                Invite by email, or pick a guest
              </Text>
            </View>
          </Pressable>
        ))}
        {/* Every slot taken: one more, locked, named with the package that has it (or Custom). */}
        {full && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Add photographer ${slots + 1}: ${moreSlots ? `comes with ${moreSlots.name}` : 'needs a custom package'}`}
            onPress={noSlots}
            style={({ pressed }) => [styles.slot, styles.slotLocked, pressed && { backgroundColor: colors.field }]}>
            <View style={styles.slotIcon}>
              <Lock size={17} color={colors.muted} />
            </View>
            <View style={styles.flex}>
              <Text variant="bodyStrong" color="muted">
                Add photographer {slots + 1}
              </Text>
              <Text variant="caption" color="muted">
                {moreSlots ? `${moreSlots.name} has ${moreSlots.photographers}` : 'More with a custom package'}
              </Text>
            </View>
            <PlanLock plan={moreSlots ?? null} what={`More than ${slots} photographer${slots === 1 ? '' : 's'}`} />
          </Pressable>
        )}

        <View style={styles.guestHead}>
          <Text variant="eyebrow">Guests · {guests.length}</Text>
          <View style={styles.headActions}>
            <Pressable accessibilityRole="button" accessibilityLabel="Invite a guest by email" hitSlop={8} onPress={() => setGuestForm({ name: '', email: '' })} style={styles.row}>
              <Mail size={15} color={colors.primaryText} />
              <Text variant="label" style={{ color: colors.primaryText }}>
                By email
              </Text>
            </Pressable>
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => router.push('/invite')} style={styles.row}>
              <UserPlus size={15} color={colors.primaryText} />
              <Text variant="label" style={{ color: colors.primaryText }}>
                Invite
              </Text>
            </Pressable>
          </View>
        </View>
        {/* Guests invited by email who haven't joined yet. */}
        {pendingGuests.map((i) => (
          <View key={i.id} style={styles.guest}>
            <Initials name={i.name} />
            <View style={[styles.flex, styles.guestText]}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {i.name}
              </Text>
              <Text variant="caption" color={i.emailed ? 'muted' : 'danger'} numberOfLines={1}>
                {i.emailed ? `Invited · ${i.email}` : `Email not sent · ${i.email}`}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={`Send ${i.name}'s invite email again`} hitSlop={6} disabled={resend.isPending} onPress={() => sendAgain(i)} style={styles.more}>
              <Mail size={18} color={colors.muted} />
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={`Cancel ${i.name}'s invite`} hitSlop={6} onPress={() => confirmCancel(i)} style={styles.more}>
              <X size={18} color={colors.muted} />
            </Pressable>
          </View>
        ))}
        {members.isPending ? (
          <LoadingState />
        ) : guests.length === 0 ? (
          <Text variant="caption" color="muted">
            No guests yet. Share the QR or code to get people in.
          </Text>
        ) : (
          guests.map((g) => (
            <View key={g.userId} style={styles.guest}>
              <Initials name={g.name} />
              <View style={[styles.flex, styles.guestText]}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {g.name}
                </Text>
                <View style={styles.row}>
                  <View style={styles.miniTrack}>
                    <View style={[styles.miniFill, { width: limit ? `${Math.min(100, (g.photosUsed / (limit + g.bonusShots)) * 100)}%` : '0%' }]} />
                  </View>
                  <Text variant="caption" color="muted">
                    {used(g)}
                  </Text>
                </View>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={`Options for ${g.name}`} hitSlop={6} onPress={() => setMenuFor(g)} style={styles.more}>
                <MoreHorizontal size={20} color={colors.muted} />
              </Pressable>
            </View>
          ))
        )}
      </ScrollView>

      <Sheet visible={picking} onClose={() => setPicking(false)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={() => setPicking(false)} style={styles.close}>
          <X size={16} color={colors.ink} />
        </Pressable>
        <Text variant="eyebrow">Designated photographer</Text>
        <Text variant="h2">
          Who’s <Text variant="h2" emphasis>shooting?</Text>
        </Text>
        <Text variant="caption" color="muted">
          Photographers share {pool} uploads, get a Photographer badge on every shot, and their photos skip review.
        </Text>
        <Field value={form.name} placeholder="Name" onChange={(name) => setForm((f) => ({ ...f, name }))} />
        <Field value={form.email} placeholder="Email" email onChange={(email) => setForm((f) => ({ ...f, email }))} />
        <Button label="Send invite" leadingIcon={Mail} fullWidth loading={invite.isPending} onPress={sendInvite} />
        <Text variant="caption" color="muted">
          We email them the event code. When they join with this email, they come in as the photographer.
        </Text>
        <Text variant="eyebrow" style={styles.pickHead}>
          Or pick someone who’s here
        </Text>
        {guests.length === 0 ? (
          <Text variant="caption" color="muted">
            Nobody has joined yet. Invite guests first.
          </Text>
        ) : (
          [...guests]
            .sort((a, b) => b.photosUsed - a.photosUsed)
            .slice(0, 8)
            .map((g) => (
              <Pressable key={g.userId} accessibilityRole="button" onPress={() => promote(g)} style={styles.pick}>
                <Initials name={g.name} />
                <View style={styles.flex}>
                  <Text variant="bodyStrong">{g.name}</Text>
                  <Text variant="caption" color="muted">
                    {g.photosUsed} shots so far
                  </Text>
                </View>
                <Plus size={18} color={colors.primaryText} />
              </Pressable>
            ))
        )}
      </Sheet>

      <Sheet visible={Boolean(guestForm)} onClose={() => setGuestForm(null)}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={() => setGuestForm(null)} style={styles.close}>
          <X size={16} color={colors.ink} />
        </Pressable>
        <Text variant="eyebrow">Invite a guest</Text>
        <Text variant="h2">
          Who’s <Text variant="h2" emphasis>coming?</Text>
        </Text>
        <Text variant="caption" color="muted">
          We email them the invite, and it waits in their Klickers app with Accept. They skip the approval queue.
        </Text>
        <Field value={guestForm?.name ?? ''} placeholder="Name" onChange={(name) => setGuestForm((f) => ({ email: f?.email ?? '', name }))} />
        <Field value={guestForm?.email ?? ''} placeholder="Email" email onChange={(email) => setGuestForm((f) => ({ name: f?.name ?? '', email }))} />
        <Button label="Send invite" leadingIcon={Mail} fullWidth loading={invite.isPending} onPress={sendGuestInvite} />
      </Sheet>

      <Sheet visible={Boolean(menuFor)} onClose={() => setMenuFor(null)}>
        {menuFor && (
          <>
            <View style={styles.row}>
              <Initials name={menuFor.name} size={46} />
              <View style={styles.flex}>
                <Text variant="h3">{menuFor.name}</Text>
                <Text variant="caption" color="muted">
                  {used(menuFor)} used
                </Text>
              </View>
            </View>
            <View style={styles.menu}>
              <Pressable accessibilityRole="button" onPress={() => promote(menuFor)} style={[styles.menuRow, full && { opacity: 0.45 }]}>
                <Aperture size={19} color={colors.accent} />
                <View style={styles.flex}>
                  <Text variant="body">Make designated photographer</Text>
                  <Text variant="caption" color="muted">
                    {full
                      ? `No slots left. Remove one first, or ${moreSlots ? `upgrade to ${moreSlots.name}` : 'ask us about a custom package'}.`
                      : `Shares ${pool} uploads, with a badge on every shot`}
                  </Text>
                </View>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => startRemove(menuFor)} style={[styles.menuRow, styles.menuDivider]}>
                <Trash2 size={19} color={colors.danger} />
                <Text variant="body" color="danger">
                  Remove or ban
                </Text>
              </Pressable>
            </View>
          </>
        )}
      </Sheet>

      <Sheet visible={Boolean(removing)} onClose={() => setRemoving(null)}>
        {removing && (
          <>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={() => setRemoving(null)} style={styles.close}>
              <X size={16} color={colors.ink} />
            </Pressable>
            <Text variant="eyebrow">Remove from event</Text>
            <Text variant="h2">Remove {removing.name.split(' ')[0]}?</Text>
            <Text variant="caption" color="muted">
              Why are you removing them? They won&apos;t see your reason.
            </Text>
            <View style={styles.menu} accessibilityRole="radiogroup">
              {REMOVAL_REASONS.map((r, i) => (
                <Choice
                  key={r}
                  label={REMOVAL_REASON_LABEL[r]}
                  selected={removal.reason === r}
                  divider={i > 0}
                  onPress={() => setRemoval((v) => ({ ...v, reason: r, ban: r === 'objectionable' || r === 'harassment' ? true : v.ban }))}
                />
              ))}
            </View>
            {removal.reason === 'other' && (
              <TextField
                label="Your reason"
                value={removal.note}
                onChangeText={(note) => setRemoval((v) => ({ ...v, note }))}
                placeholder="A few words about why"
                maxLength={REMOVAL_NOTE_MAX}
                multiline
                autoFocus
                style={styles.noteInput}
              />
            )}
            {removal.reason !== null && (removal.reason === 'objectionable' || removal.reason === 'harassment') && (
              <Text variant="caption" color="muted">
                We&apos;ll also let the Klickers team know, so they can check this person&apos;s account.
              </Text>
            )}

            <View style={styles.menu} accessibilityRole="radiogroup">
              <Choice icon={UserMinus} label="Remove" caption="They can rejoin later with the event code" selected={!removal.ban} onPress={() => setRemoval((v) => ({ ...v, ban: false }))} />
              <Choice icon={Ban} label="Ban" caption="They can never rejoin this event" selected={removal.ban} divider onPress={() => setRemoval((v) => ({ ...v, ban: true }))} />
            </View>

            <View style={[styles.menu, styles.menuRow]}>
              <Trash2 size={19} color={colors.danger} />
              <View style={styles.flex}>
                <Text variant="body">Also delete what they added</Text>
                <Text variant="caption" color="muted">
                  Their photos, videos and voice notes in this event
                </Text>
              </View>
              <Switch
                accessibilityLabel="Also delete what they added"
                value={removal.deletePhotos}
                onValueChange={(deletePhotos) => setRemoval((v) => ({ ...v, deletePhotos }))}
                trackColor={{ true: colors.primary, false: colors.lineStrong }}
                thumbColor={colors.surface}
                ios_backgroundColor={colors.lineStrong}
              />
            </View>

            <Button
              label={removal.ban ? `Ban ${removing.name.split(' ')[0]}` : `Remove ${removing.name.split(' ')[0]}`}
              variant="danger"
              fullWidth
              disabled={!canRemove}
              loading={remove.isPending}
              onPress={submitRemove}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}

/** One option in a list where only one can be picked. */
function Choice({
  label,
  caption,
  icon: Icon,
  selected,
  divider,
  onPress,
}: {
  label: string;
  caption?: string;
  icon?: typeof Ban;
  selected: boolean;
  divider?: boolean;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.menuRow, divider && styles.menuDivider, pressed && { backgroundColor: colors.field }]}>
      {Icon && <Icon size={19} color={colors.accent} />}
      <View style={styles.flex}>
        <Text variant="body">{label}</Text>
        {caption && (
          <Text variant="caption" color="muted">
            {caption}
          </Text>
        )}
      </View>
      <View style={[styles.radio, selected && styles.radioOn]}>{selected && <Check size={13} color={colors.onPrimary} strokeWidth={3} />}</View>
    </Pressable>
  );
}

function Initials({ name, badge, size = 38 }: { name: string; badge?: boolean; size?: number }) {
  const { fonts } = useTheme();
  const styles = useStyles();
  return (
    <View style={[styles.initials, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={{ fontFamily: fonts.serif, fontSize: size * 0.37 }}>{initialsOf(name)}</Text>
      {badge && (
        <View style={styles.initialsBadge}>
          <Aperture size={11} color="#FFFFFF" />
        </View>
      )}
    </View>
  );
}

function Field({ value, placeholder, onChange, email }: { value: string; placeholder: string; onChange: (t: string) => void; email?: boolean }) {
  const { colors, fonts } = useTheme();
  const styles = useStyles();
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.subtle}
      autoCapitalize={email ? 'none' : 'words'}
      autoCorrect={false}
      keyboardType={email ? 'email-address' : 'default'}
      autoComplete={email ? 'email' : 'name'}
      textContentType={email ? 'emailAddress' : 'name'}
      maxLength={email ? 254 : 80}
      style={[styles.field, { fontFamily: fonts.sans, color: colors.ink }]}
    />
  );
}

/** A bottom sheet over the screen, like the prototype's. It rises with the keyboard. */
function Sheet({ visible, onClose, children }: { visible: boolean; onClose: () => void; children: ReactNode }) {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={styles.sheetWrap}>
        <Pressable accessibilityLabel="Close" style={styles.backdrop} onPress={onClose} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + space.xl }]}>
          <View style={styles.grabber} />
          <ScrollView contentContainerStyle={styles.sheetBody} keyboardShouldPersistTaps="handled" bounces={false}>
            {children}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const useStyles = makeStyles(({ colors }) => ({
  screen: { flex: 1, backgroundColor: colors.paper },
  body: { padding: screenPadding, paddingBottom: space['4xl'], gap: space.md },
  flex: { flex: 1, minWidth: 0, gap: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  card: { borderRadius: 18, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, padding: 14, gap: space.sm + 2 },
  cardTop: { flexDirection: 'row', alignItems: 'center', gap: space.sm + 2 },
  statusPill: { paddingHorizontal: space.sm, paddingVertical: 3, borderRadius: space.sm, backgroundColor: colors.sage },
  track: { height: 6, borderRadius: 3, backgroundColor: colors.field, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 3, backgroundColor: colors.primary },
  cardFoot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  slot: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: colors.lineStrong,
  },
  slotLocked: { backgroundColor: colors.field },
  slotIcon: { width: 38, height: 38, borderRadius: radius.md, backgroundColor: colors.sage, alignItems: 'center', justifyContent: 'center' },
  refillGive: { flex: 1, height: 40, borderRadius: radius.md, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  refillNo: { flex: 1, height: 40, borderRadius: radius.md, backgroundColor: colors.field, alignItems: 'center', justifyContent: 'center' },
  guestHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: space.lg },
  headActions: { flexDirection: 'row', alignItems: 'center', gap: space.lg },
  guest: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm + 3, borderBottomWidth: 0.5, borderBottomColor: colors.line },
  guestText: { gap: space.xs },
  miniTrack: { width: 56, height: 4, borderRadius: 2, backgroundColor: colors.field, overflow: 'hidden' },
  miniFill: { height: '100%', backgroundColor: colors.sageDeep },
  more: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  initials: { backgroundColor: colors.sage, borderWidth: 1, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  initialsBadge: {
    position: 'absolute',
    right: -3,
    bottom: -3,
    width: 18,
    height: 18,
    borderRadius: 9,
    // Always dark, so the white aperture reads on light and dark themes alike.
    backgroundColor: '#273C32',
    borderWidth: 2,
    borderColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetWrap: { flex: 1 },
  backdrop: { flex: 1, backgroundColor: colors.overlay },
  sheet: { maxHeight: '88%', backgroundColor: colors.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: space.xl, paddingTop: space.sm + 2 },
  sheetBody: { gap: space.md, paddingBottom: space.xs },
  close: {
    position: 'absolute',
    top: 0,
    right: 0,
    zIndex: 1,
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.field,
    alignItems: 'center',
    justifyContent: 'center',
  },
  field: { height: 46, paddingHorizontal: 14, borderRadius: radius.md, borderWidth: 1, borderColor: colors.lineStrong, backgroundColor: colors.surface, fontSize: 15 },
  invitedPill: { backgroundColor: '#F3E9D6' },
  invitedText: { color: '#806F46' },
  unsentPill: { backgroundColor: colors.dangerBg },
  unsentText: { color: colors.danger },
  inviteActions: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginTop: space.xs },
  inviteAction: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 34, paddingHorizontal: 12, borderRadius: 17, backgroundColor: colors.field, borderWidth: 1, borderColor: colors.line },
  inviteRemove: { marginLeft: 'auto', paddingHorizontal: space.xs },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.lineStrong, marginBottom: space.xs },
  pickHead: { marginTop: space.sm },
  pick: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.sm + 2, borderBottomWidth: 0.5, borderBottomColor: colors.line },
  menu: { borderRadius: radius.lg + 2, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.line, overflow: 'hidden' },
  menuRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: 14 },
  menuDivider: { borderTopWidth: 0.5, borderTopColor: colors.line },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: colors.lineStrong, alignItems: 'center', justifyContent: 'center' },
  radioOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  noteInput: { height: 84, paddingTop: 12, textAlignVertical: 'top' },
}));
