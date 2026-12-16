import type {
  ArchiveStatus,
  ArchiveScope,
  ArchiveSummary,
  BlockedUser,
  ChangePlanInput,
  RestorePlanResult,
  CreateEventInput,
  EventDetail,
  EventPreview,
  JoinRequest,
  MyPhotographerInvite,
  NotificationsPage,
  PurchaseDetail,
  RestorePurchaseResult,
  PurchasesOverview,
  ApplyPurchaseInput,
  EventSummary,
  InvitePhotographerInput,
  InvitePhotographerResult,
  Member,
  Page,
  Photo,
  PhotoLikes,
  PhotographerInvite,
  PhotoListFilter,
  PhotoVisibility,
  RefillRequest,
  RemoveMemberInput,
  ReportReason,
  UpdateEventInput,
  UpdateMemberInput,
  UpdateProfileInput,
  User,
} from '@eventshare/shared';
import { FACE_MODEL, joinEventSchema } from '@eventshare/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData, type Query } from '@tanstack/react-query';
import { useEffect } from 'react';

import { api, isRetryable } from './client';

export const keys = {
  me: ['me'] as const,
  events: ['events'] as const,
  event: (id: string) => ['events', id] as const,
  members: (id: string) => ['events', id, 'members'] as const,
  joinRequests: (id: string) => ['events', id, 'join-requests'] as const,
  invites: (id: string) => ['events', id, 'photographer-invites'] as const,
  refills: (id: string) => ['events', id, 'refill-requests'] as const,
  /** Every filtered list of an event's photos sits under this key, so one invalidation refreshes them all. */
  photos: (id: string) => ['events', id, 'photos'] as const,
  photoList: (id: string, filter: PhotoListFilter) => ['events', id, 'photos', filter] as const,
  blocks: ['me', 'blocks'] as const,
  myInvites: ['me', 'invites'] as const,
  purchases: ['me', 'purchases'] as const,
  purchase: (id: string) => ['me', 'purchases', id] as const,
  notifications: ['me', 'notifications'] as const,
};

/** No connection: what's on screen is the last we knew, and it's asked for again until it comes. */
const RECONNECT_EVERY_MS = 10_000;
const untilConnected = (query: Pick<Query, 'state'>) => (query.state.status === 'error' && isRetryable(query.state.error) ? RECONNECT_EVERY_MS : false);

export function useMe() {
  return useQuery({ queryKey: keys.me, queryFn: () => api<User>('/me') });
}

/** Invites to photograph other people's events, waiting on the home screen. Checked again every minute. */
export function useMyInvites() {
  return useQuery({ queryKey: keys.myInvites, queryFn: () => api<MyPhotographerInvite[]>('/me/invites'), refetchInterval: 60_000 });
}

export function useAnswerMyInvite() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, accept }: { id: string; accept: boolean }) =>
      accept ? api<EventDetail>(`/me/invites/${id}/accept`, { method: 'POST' }) : api<void>(`/me/invites/${id}/decline`, { method: 'POST' }).then(() => null),
    onSuccess: (event) => {
      if (event) qc.setQueryData(keys.event(event.id), event);
      return Promise.all([qc.invalidateQueries({ queryKey: keys.myInvites }), qc.invalidateQueries({ queryKey: keys.events })]);
    },
  });
}

/** Account → Purchases. Always asked fresh: it's where people come when something went wrong. */
export function useMyPurchases(enabled = true) {
  return useQuery({ queryKey: keys.purchases, queryFn: () => api<PurchasesOverview>('/me/purchases'), enabled, staleTime: 0 });
}

export function useApplyPurchase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: ApplyPurchaseInput) => api<EventDetail>('/me/purchases/apply', { body: input }),
    onSuccess: (event) => {
      qc.setQueryData(keys.event(event.id), event);
      return Promise.all([qc.invalidateQueries({ queryKey: keys.purchases }), qc.invalidateQueries({ queryKey: keys.events })]);
    },
  });
}

/** Purchases → one payment: its details and status, worded by the server. */
export function usePurchase(transactionId: string) {
  return useQuery({ queryKey: keys.purchase(transactionId), queryFn: () => api<PurchaseDetail>(`/me/purchases/${encodeURIComponent(transactionId)}`), staleTime: 0 });
}

/** Restore this purchase: re-checked with the App Store, its package put back if it went missing. */
export function useRestorePurchase(transactionId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<RestorePurchaseResult>(`/me/purchases/${encodeURIComponent(transactionId)}/restore`, { method: 'POST' }),
    onSuccess: (result) => {
      qc.setQueryData(keys.purchase(transactionId), result.detail);
      return Promise.all([qc.invalidateQueries({ queryKey: keys.purchases, exact: true }), qc.invalidateQueries({ queryKey: keys.events })]);
    },
  });
}

/** Notifications: who's joining, invites, date reminders. Checked every minute while the app is open. */
export function useNotifications() {
  return useQuery({ queryKey: keys.notifications, queryFn: () => api<NotificationsPage>('/me/notifications'), refetchInterval: 60_000 });
}

export function useMarkNotificationsRead() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ids?: string[]) => api<void>('/me/notifications/read', { body: ids ? { ids } : {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.notifications }),
  });
}

/** Adding an email: step 1 sends a code to it, step 2 confirms it. */
export function useSendEmailCode() {
  return useMutation({ mutationFn: (email: string) => api<void>('/me/email/code', { body: { email } }) });
}

export function useVerifyEmail() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { email: string; code: string }) => api<User>('/me/email/verify', { body: input }),
    onSuccess: (user) => {
      qc.setQueryData(keys.me, user);
      // Invites sent to that email can find you now.
      void qc.invalidateQueries({ queryKey: keys.myInvites });
      void qc.invalidateQueries({ queryKey: keys.notifications });
    },
  });
}

/** Saves your name (and, when your sign-in email is hidden, an email to reach you at). */
export function useUpdateProfile() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateProfileInput) => api<User>('/me', { method: 'PATCH', body: input }),
    onSuccess: (user) => {
      qc.setQueryData(keys.me, user);
      // Your name shows on member lists and photos too.
      void qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

export function useEvents() {
  return useQuery({ queryKey: keys.events, queryFn: () => api<EventSummary[]>('/events'), refetchInterval: untilConnected });
}

export function useEvent(id: string | null) {
  return useQuery({
    queryKey: keys.event(id ?? ''),
    queryFn: () => api<EventDetail>(`/events/${id}`),
    enabled: Boolean(id),
    refetchInterval: untilConnected,
  });
}

/** How many of your events are fetched ahead of being opened. */
const READY_EVENTS = 5;

/**
 * Fetches the first few events you haven't opened yet, so they open at once, and at all when the
 * venue has no signal. `events` is in the order they matter (byWhen).
 */
export function useEventsReady(events: EventSummary[] | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    for (const { id } of events?.slice(0, READY_EVENTS) ?? []) {
      if (qc.getQueryData(keys.event(id))) continue;
      void qc.prefetchQuery({ queryKey: keys.event(id), queryFn: () => api<EventDetail>(`/events/${id}`) });
    }
  }, [events, qc]);
}

export function useMembers(id: string | null) {
  return useQuery({
    queryKey: keys.members(id ?? ''),
    queryFn: () => api<Member[]>(`/events/${id}/members`),
    enabled: Boolean(id),
  });
}

/**
 * Gallery, newest first. New photos arrive through useLiveEvent; the slow full refresh only
 * keeps the signed links of older photos from expiring in a long session.
 */
export function usePhotos(id: string | null, filter: PhotoListFilter = 'all', options: { refetchOnMount?: boolean } = {}) {
  return useInfiniteQuery({
    queryKey: keys.photoList(id ?? '', filter),
    queryFn: ({ pageParam }) =>
      api<Page<Photo>>(`/events/${id}/photos?filter=${filter}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: Boolean(id),
    refetchInterval: 20 * 60_000,
    gcTime: 5 * 60_000,
    ...options,
  });
}

/** The invite behind a typed code or a link's token. While the host is deciding, it's asked for again every few seconds. */
export function useJoinPreview(code: string | null) {
  return useQuery({
    queryKey: ['join', code],
    queryFn: () => api<EventPreview>(`/join/${encodeURIComponent(code ?? '')}`),
    enabled: joinEventSchema.safeParse({ code }).success,
    retry: false,
    refetchInterval: (query) => (query.state.data?.approval === 'waiting' ? 5_000 : false),
  });
}

/** Host: who typed the code and is waiting to be let in. */
export function useJoinRequests(eventId: string | null, enabled = true) {
  return useQuery({
    queryKey: keys.joinRequests(eventId ?? ''),
    queryFn: () => api<JoinRequest[]>(`/events/${eventId}/join-requests`),
    enabled: Boolean(eventId) && enabled,
  });
}

export function useAnswerJoinRequest(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, approve }: { userId: string; approve: boolean }) =>
      api<void>(`/events/${eventId}/join-requests/${userId}`, { method: 'POST', body: { approve } }),
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: keys.event(eventId) }), qc.invalidateQueries({ queryKey: keys.members(eventId) })]),
  });
}

export function useCreateEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateEventInput) => api<EventDetail>('/events', { body: input }),
    onSuccess: (event) => {
      // Known straight away, so the event opens even if the connection drops right after.
      qc.setQueryData(keys.event(event.id), event);
      return qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

export function useJoinEvent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (code: string) => api<EventDetail>('/join', { body: { code } }),
    onSuccess: (event) => {
      qc.setQueryData(keys.event(event.id), event);
      return qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

/** Host removes someone with a reason; optionally bans them and deletes what they added. */
export function useRemoveMember(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, ...input }: RemoveMemberInput & { userId: string }) =>
      api<void>(`/events/${eventId}/members/${userId}/remove`, { method: 'POST', body: input }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.event(eventId) }),
  });
}

/** Host changes: shown at once (the screen re-themes as you tap), then confirmed by the server. */
export function useUpdateEvent(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateEventInput) => api<EventDetail>(`/events/${eventId}`, { method: 'PATCH', body: input }),
    onMutate: (input) => {
      const before = qc.getQueryData<EventDetail>(keys.event(eventId));
      // Only plain fields can be shown early; image keys and names wait for the server.
      const { logoKey: _l, posterKey: _p, ...shown } = input;
      if (before) qc.setQueryData(keys.event(eventId), { ...before, ...shown } as EventDetail);
      return { before };
    },
    onError: (_err, _input, ctx) => {
      if (ctx?.before) qc.setQueryData(keys.event(eventId), ctx.before);
    },
    onSuccess: (event, input) => {
      qc.setQueryData(keys.event(eventId), event);
      void qc.invalidateQueries({ queryKey: keys.events });
      // Own colours are saved to the host's profile, for their other events.
      if (input.theme) void qc.invalidateQueries({ queryKey: keys.me });
    },
  });
}

/** Host moves the event to a bigger package. */
/** Host: Restore purchases. Applies a store payment that never reached this event. */
export function useRestorePlan(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<RestorePlanResult>(`/events/${eventId}/plan/restore`, { method: 'POST' }),
    onSuccess: ({ event }) => {
      qc.setQueryData(keys.event(eventId), event);
      void qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

export function useChangePlan(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: ChangePlanInput) => api<EventDetail>(`/events/${eventId}/plan`, { body }),
    onSuccess: (event) => {
      qc.setQueryData(keys.event(eventId), event);
      void qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

/** Host makes a guest the event's photographer, or back. */
/** Host: email invites to be a photographer that haven't been taken up yet. */
export function usePhotographerInvites(eventId: string | null, enabled = true) {
  return useQuery({
    queryKey: keys.invites(eventId ?? ''),
    queryFn: () => api<PhotographerInvite[]>(`/events/${eventId}/photographer-invites`),
    enabled: Boolean(eventId) && enabled,
  });
}

/** Host invites someone by email; someone already in the event becomes the photographer at once. */
export function useInvitePhotographer(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: InvitePhotographerInput) =>
      api<InvitePhotographerResult>(`/events/${eventId}/photographer-invites`, { body: input }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.invites(eventId) });
      void qc.invalidateQueries({ queryKey: keys.members(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
    },
  });
}

export function useCancelPhotographerInvite(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => api<void>(`/events/${eventId}/photographer-invites/${inviteId}`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.invites(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
    },
  });
}

export function useSetMemberRole(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string } & UpdateMemberInput) =>
      api<Member>(`/events/${eventId}/members/${userId}`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.members(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
    },
  });
}

/** Host: send a photographer's invite email again. */
export function useResendInvite(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => api<PhotographerInvite>(`/events/${eventId}/photographer-invites/${inviteId}/resend`, { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.invites(eventId) }),
  });
}

export function useRotateCode(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<EventDetail>(`/events/${eventId}/rotate-code`, { method: 'POST' }),
    onSuccess: (event) => qc.setQueryData(keys.event(eventId), event),
  });
}

export function useDeletePhoto(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (photoId: string) => api<void>(`/photos/${photoId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.event(eventId) }),
  });
}

export function useSetPhotoVisibility(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ photoId, visibility }: { photoId: string; visibility: PhotoVisibility }) =>
      api<Photo>(`/photos/${photoId}`, { method: 'PATCH', body: { visibility } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.photos(eventId) }),
  });
}

/** Report a photo as objectionable: it disappears for you, goes back to the host's review, and Klickers is told. */
export function useReportPhoto(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ photoId, reason }: { photoId: string; reason: ReportReason }) =>
      api<void>(`/photos/${photoId}/report`, { method: 'POST', body: { reason } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.photos(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
    },
  });
}

/** People you blocked. You see nothing they add, in any event. */
export function useBlockedUsers() {
  return useQuery({ queryKey: keys.blocks, queryFn: () => api<BlockedUser[]>('/me/blocks') });
}

/** Block or unblock someone. Every album refreshes, since their photos come and go everywhere. */
export function useSetBlocked() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, blocked }: { userId: string; blocked: boolean }) =>
      api<void>(`/me/blocks/${userId}`, { method: blocked ? 'PUT' : 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.blocks });
      void qc.invalidateQueries({ queryKey: keys.events });
    },
  });
}

/** Host approves a guest photo waiting for review. Declining is deleting it. */
export function useApprovePhoto(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (photoId: string) => api<Photo>(`/photos/${photoId}`, { method: 'PATCH', body: { approved: true } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.photos(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
    },
  });
}

/**
 * Like or unlike. The heart and count change the moment it's tapped, in every cached list;
 * the server's answer then sets the true count (or the old one comes back if it failed).
 */
export function useLikePhoto(eventId: string) {
  const qc = useQueryClient();
  const patch = (photoId: string, change: (p: Photo) => Partial<Photo>) =>
    qc.setQueriesData<InfiniteData<Page<Photo>>>({ queryKey: keys.photos(eventId) }, (data) =>
      data
        ? { ...data, pages: data.pages.map((page) => ({ ...page, items: page.items.map((p) => (p.id === photoId ? { ...p, ...change(p) } : p)) })) }
        : data,
    );
  return useMutation({
    mutationFn: ({ photoId, liked }: { photoId: string; liked: boolean }) =>
      api<PhotoLikes>(`/photos/${photoId}/like`, { method: liked ? 'PUT' : 'DELETE' }),
    onMutate: async ({ photoId, liked }) => {
      await qc.cancelQueries({ queryKey: keys.photos(eventId) });
      let before: PhotoLikes | undefined;
      patch(photoId, (p) => {
        before ??= { likeCount: p.likeCount, likedByMe: p.likedByMe };
        if (p.likedByMe === liked) return {};
        return { likedByMe: liked, likeCount: Math.max(0, p.likeCount + (liked ? 1 : -1)) };
      });
      return { before };
    },
    onError: (_err, { photoId }, ctx) => {
      if (ctx?.before) patch(photoId, () => ctx.before!);
    },
    onSuccess: (likes, { photoId }) => patch(photoId, () => likes),
  });
}

/** Find my photos: opt in with your selfie's faceprint (the selfie itself never leaves the phone). */
export function useSetFaceProfile(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (embedding: number[]) =>
      api<void>(`/events/${eventId}/face-profile`, { method: 'PUT', body: { model: FACE_MODEL, embedding, consent: true } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
      void qc.invalidateQueries({ queryKey: keys.photoList(eventId, 'me') });
    },
  });
}

/** Opt out: your faceprint is deleted. */
export function useDeleteFaceProfile(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/events/${eventId}/face-profile`, { method: 'DELETE' }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.event(eventId) });
      void qc.invalidateQueries({ queryKey: keys.photoList(eventId, 'me') });
    },
  });
}

/** A guest asks the hosts for more shots. */
export function useRequestRefill(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/events/${eventId}/refill-requests`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.event(eventId), exact: true }),
  });
}

/** Host: guests waiting for more shots. */
export function useRefillRequests(eventId: string | null, enabled = true) {
  return useQuery({
    queryKey: keys.refills(eventId ?? ''),
    queryFn: () => api<RefillRequest[]>(`/events/${eventId}/refill-requests`),
    enabled: Boolean(eventId) && enabled,
  });
}

/** Host: allows a guest's top-up (the server adds half the event's shots per guest), or rejects it. */
export function useDecideRefill(eventId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ requestId, allow }: { requestId: string; allow: boolean }) =>
      api<void>(`/events/${eventId}/refill-requests/${requestId}/${allow ? 'approve' : 'decline'}`, { method: 'POST' }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: keys.refills(eventId) });
      void qc.invalidateQueries({ queryKey: keys.members(eventId) });
      void qc.invalidateQueries({ queryKey: keys.event(eventId), exact: true });
    },
  });
}

/** Host: counts and sizes for "Download all". */
export function useArchiveSummary(eventId: string | null) {
  return useQuery({
    queryKey: ['events', eventId ?? '', 'archive'],
    queryFn: () => api<ArchiveSummary>(`/events/${eventId}/archive`),
    enabled: Boolean(eventId),
  });
}

/**
 * Host: asks for the ZIP of originals. The server reuses one if the photos haven't changed, else
 * builds it in the background; ask again until it says ready.
 */
export function requestArchive(eventId: string, scope: ArchiveScope) {
  return api<ArchiveStatus>(`/events/${eventId}/archive`, { body: { scope } });
}

export function getDownloadUrl(photoId: string) {
  return api<{ url: string }>(`/photos/${photoId}/download`);
}
