import { randomBytes, randomInt, randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  DEFAULT_GUEST_PHOTO_LIMIT,
  INVITE_TOKEN,
  WRONG_CODES_PER_HOUR,
  type JoinRequest,
  dayOver,
  eventDayCount,
  eventDaysProblem,
  MAX_SAVED_COLORS,
  ownColorsOf,
  sameColors,
  type EventTheme,
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  MAX_EVENT_IMAGE_BYTES,
  HOST_PHOTO_LIMIT,
  PLANS,
  hasCustomLimits,
  limitsFor,
  photoLimitFor,
  upgradesFrom,
  upgradeProductId,
  type ChangePlanInput,
  type RestorePlanResult,
  REFILL_RETRY_AFTER_MS,
  VIDEO_LIMIT_MS,
  VOICE_LIMIT_MS,
  type ApiError,
  type EventLimits,
  type Plan,
  type PlanId,
  type CreateEventImageUploadInput,
  type CreateEventData,
  type EventImageKind,
  type EventImageUpload,
  type EventDetail,
  type EventPreview,
  type EventRole,
  type EventSummary,
  type InvitePhotographerData,
  type InvitePhotographerResult,
  type Member,
  type PhotographerInvite,
  type MyPhotographerInvite,
  type PurchaseRecord,
  type UnusedPurchase,
  type PurchasesOverview,
  type ApplyPurchaseInput,
  PLAN_IDS,
  type PurchaseDetail,
  type RestorePurchaseResult,
  type InviteRole,
  upgradeFromProductId,
  upgradePriceInr,
  shootingPhase,
  type EventIdentity,
  type EventPlace,
  type EventRules,
  type UpdateEventData,
  REMOVAL_REASON_LABEL,
  type RemoveMemberData,
  type UpdateMemberInput,
} from '@eventshare/shared';
import { and, count, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';

import { DB, type Db } from '../db/db.module.js';
import { eventArchives, eventJoinRequests, eventMembers, eventPurchases, events, eventTurnedAway, faceProfiles, photoFaces, photographerInvites, photoLikes, photoReports, photos, shotRefillRequests, userBlocks, users } from '../db/schema.js';
import { MailService } from '../mail/mail.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { RevenueCatService } from '../purchases/revenuecat.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { RedisService } from '../redis/redis.service.js';
import { StorageService } from '../storage/storage.service.js';

type EventRow = typeof events.$inferSelect;

const IMAGE_EXTENSIONS: Record<CreateEventImageUploadInput['contentType'], string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
type MemberRow = typeof eventMembers.$inferSelect;
/** The db itself or an open transaction. */
type Conn = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/** The cheapest package above this one that allows it, to name in the refusal. */
function upgradeFor(plan: PlanId, allows: (p: Plan) => boolean) {
  return upgradesFrom(plan).find(allows);
}

/**
 * "That needs Celebration": refused because of the event's package, never a dead end for the host.
 * Past the biggest package, the way on is a custom package (Packages → Custom package in the app).
 */
function planRequired(what: string, plan: PlanId, allows: (p: Plan) => boolean): never {
  const next = upgradeFor(plan, allows);
  const body: ApiError = {
    statusCode: 403,
    code: 'PLAN_REQUIRED',
    message: next
      ? `${next.name} includes ${what.charAt(0).toLowerCase()}${what.slice(1)}. Upgrade this event to use it.`
      : `${what} isn't included in this event's package. For more, ask us about a custom package from Packages.`,
  };
  throw new ForbiddenException(body);
}

/** What this event allows: its package's limits, raised by a custom package if it has one. */
export function limitsOf(event: Pick<EventRow, 'plan' | 'customLimits'>): EventLimits {
  return limitsFor(event.plan, event.customLimits);
}

/** When the gallery closes: the package's (or custom) days, counted from the event's last day (or creation). */
export function accessEndsAt(event: Pick<EventRow, 'plan' | 'customLimits' | 'startsAt' | 'endsAt' | 'createdAt'>) {
  const last = event.endsAt ?? event.startsAt;
  const from = last && last > event.createdAt ? last : event.createdAt;
  return new Date(from.getTime() + limitsOf(event).accessDays * 24 * 60 * 60_000);
}

type NextDays = { startsAt: Date | null; endsAt: Date | null; changed: boolean };

/**
 * The event's days after an update. Moving the first day without sending the last (apps from
 * before multi-day events) keeps the event's length; a last day equal to the first is one day.
 */
function nextDays(event: Pick<EventRow, 'startsAt' | 'endsAt'>, input: Pick<UpdateEventData, 'startsAt' | 'endsAt'>): NextDays {
  const startsAt = input.startsAt === undefined ? event.startsAt : input.startsAt ? new Date(input.startsAt) : null;
  let endsAt: Date | null;
  if (input.endsAt !== undefined) endsAt = input.endsAt ? new Date(input.endsAt) : null;
  else if (event.endsAt && event.startsAt && startsAt) endsAt = new Date(event.endsAt.getTime() + (startsAt.getTime() - event.startsAt.getTime()));
  else endsAt = null;
  if (!startsAt || (endsAt && eventDayCount({ startsAt, endsAt }) <= 1 && endsAt.getTime() >= startsAt.getTime())) endsAt = null;
  const changed = startsAt?.getTime() !== event.startsAt?.getTime() || endsAt?.getTime() !== event.endsAt?.getTime();
  return { startsAt, endsAt, changed };
}

/** "Bride & Groom" for a wedding with both names, else the title. */
export function displayName(e: Pick<EventRow, 'type' | 'name' | 'partner1' | 'partner2' | 'joiner'>) {
  return e.type === 'wedding' && e.partner1 && e.partner2 ? `${e.partner1} ${e.joiner} ${e.partner2}` : e.name;
}

/** Guests see each other's photos once the album opens. The host always sees everything. */
export function albumOpen(event: Pick<EventRow, 'albumOpensAt'>, role: EventRole) {
  return role === 'host' || !event.albumOpensAt || event.albumOpensAt.getTime() <= Date.now();
}

/**
 * Which photos of an event this person may see: the host sees all. Others never see hidden
 * photos; they see their own (even while waiting for review or before the album opens), and
 * everyone else's approved ones once the album is open, except photos they reported and anything
 * from people they blocked.
 */
/** The venue's map point as stored on the event (all null when the venue was only typed). */
function placeColumns(place: EventPlace | null) {
  return { locationAddress: place?.address || null, locationLat: place?.latitude ?? null, locationLng: place?.longitude ?? null };
}

export function visibleTo(event: Pick<EventRow, 'id' | 'albumOpensAt'>, role: EventRole, userId: string): SQL {
  const base = and(eq(photos.eventId, event.id), eq(photos.status, 'ready'), isNull(photos.deletedAt))!;
  if (role === 'host') return base;
  const others = albumOpen(event, role) ? and(eq(photos.pendingReview, false), notMutedBy(userId))! : sql`false`;
  return and(base, eq(photos.visibility, 'visible'), or(eq(photos.uploaderId, userId), others))!;
}

/** Not reported by this person, and not added by someone they blocked. */
export function notMutedBy(userId: string): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${photoReports} WHERE ${photoReports.photoId} = ${photos.id} AND ${photoReports.reporterId} = ${userId})
    AND NOT EXISTS (SELECT 1 FROM ${userBlocks} WHERE ${userBlocks.blockerId} = ${userId} AND ${userBlocks.blockedId} = ${photos.uploaderId})`;
}

export function generateJoinCode(): string {
  let code = '';
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) code += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
  return code;
}

@Injectable()
export class EventsService {
  private readonly log = new Logger(EventsService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly storage: StorageService,
    private readonly mail: MailService,
    private readonly realtime: RealtimeService,
    private readonly revenueCat: RevenueCatService,
    private readonly redis: RedisService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Every email that finds this person's invites: the sign-in one, and a profile email they confirmed. */
  private async emailsOf(userId: string): Promise<string[]> {
    const u = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!u) return [];
    const all = [u.email, u.contactEmailVerifiedAt ? u.contactEmail : null].filter((e): e is string => Boolean(e));
    return [...new Set(all.map((e) => e.toLowerCase()))];
  }

  /** The account an email belongs to (its sign-in email, or a confirmed profile email). */
  private userByEmail(email: string) {
    return this.db.query.users.findFirst({
      where: and(isNull(users.deletedAt), or(eq(users.email, email), and(eq(users.contactEmail, email), isNotNull(users.contactEmailVerifiedAt)))),
    });
  }

  /** This person's open invite to the event, if any (a photographer one over a guest one). */
  private async openInviteFor(eventId: string, userId: string) {
    const emails = await this.emailsOf(userId);
    if (!emails.length) return undefined;
    const rows = await this.db
      .select()
      .from(photographerInvites)
      .where(and(this.openInvites(eventId), inArray(photographerInvites.email, emails)))
      .orderBy(photographerInvites.createdAt);
    return rows.find((r) => r.role === 'photographer') ?? rows[0];
  }

  /** The hosts of an event, to tell them who's joining. */
  private async hostIds(eventId: string) {
    const rows = await this.db
      .select({ userId: eventMembers.userId })
      .from(eventMembers)
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.role, 'host'), eq(eventMembers.status, 'active')));
    return rows.map((r) => r.userId);
  }

  private async nameOf(userId: string) {
    return (await this.db.query.users.findFirst({ where: eq(users.id, userId) }))?.name ?? 'Someone';
  }

  /** The notification for an invite waiting on someone (the same words in the list and the push). */
  private inviteNotice(invite: { id: string; role: InviteRole; eventId: string }, hostName: string, eventName: string) {
    const guest = invite.role === 'member';
    return {
      kind: 'invite',
      title: guest ? `${hostName} invited you to ${eventName}` : `${hostName} invited you to photograph ${eventName}`,
      body: guest ? 'Tap to accept and join the shared album.' : 'Tap to accept: you’ll shoot as the event’s photographer, and your photos go live instantly.',
      eventId: invite.eventId,
      action: { type: 'invites' as const },
      dedupeKey: `invite:${invite.id}`,
    };
  }

  /** Makes sure each open invite for this person is in their notifications (e.g. after they confirm an email). */
  async notifyOpenInvites(userId: string) {
    for (const invite of await this.myInvites(userId)) {
      await this.notifications.notify([userId], this.inviteNotice(invite, invite.hostName, invite.event.name));
    }
  }

  /**
   * The authorization check every event-scoped route goes through.
   * Removed members and outsiders get a 404 (we don't reveal that the event exists).
   */
  async requireMember(eventId: string, userId: string): Promise<{ event: EventRow; role: EventRole; member: MemberRow }> {
    const [row] = await this.db
      .select({ event: events, role: eventMembers.role, member: eventMembers })
      .from(eventMembers)
      .innerJoin(events, eq(events.id, eventMembers.eventId))
      .where(
        and(
          eq(eventMembers.eventId, eventId),
          eq(eventMembers.userId, userId),
          eq(eventMembers.status, 'active'),
          isNull(events.deletedAt),
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Event not found');
    return row;
  }

  async requireHost(eventId: string, userId: string) {
    const m = await this.requireMember(eventId, userId);
    if (m.role !== 'host') throw new ForbiddenException('Only the host can do that');
    return m;
  }

  async create(userId: string, input: CreateEventData): Promise<EventDetail> {
    if (input.startsAt && dayOver(input.startsAt)) throw new BadRequestException('That day has passed. Pick today or a later date.');
    // A last day that is the first is a one-day event.
    const endsAt = input.startsAt && input.endsAt && eventDayCount({ startsAt: input.startsAt, endsAt: input.endsAt }) > 1 ? new Date(input.endsAt) : null;
    const event = await this.db.transaction(async (tx) => {
      const fields = {
        type: input.type,
        name: input.name ?? '',
        partner1: input.partner1 || null,
        partner2: input.partner2 || null,
        joiner: input.joiner,
      };
      const [created] = await tx
        .insert(events)
        .values({
          ownerId: userId,
          ...fields,
          name: displayName(fields),
          organizer: input.organizer ?? null,
          tagline: input.tagline ?? null,
          location: input.location || null,
          ...placeColumns(input.location ? (input.place ?? null) : null),
          startsAt: input.startsAt ? new Date(input.startsAt) : null,
          endsAt,
          joinCode: await this.freshJoinCode(tx),
          // New events start on Free; the host picks more shots after upgrading.
          guestPhotoLimit: Math.min(input.guestPhotoLimit ?? DEFAULT_GUEST_PHOTO_LIMIT, PLANS.free.maxGuestShots),
          revealMode: input.revealMode ?? 'live',
          albumOpensAt: input.albumOpensAt ? new Date(input.albumOpensAt) : null,
          // Own colours come with the paid packages; a new event is on Free, so it keeps the ready-made theme's.
          theme: input.theme
            ? { ...input.theme, ...(!PLANS.free.customColors && { accent: null, background: null, text: null }) }
            : null,
          prompts: input.prompts ?? [],
        })
        .returning();
      await tx.insert(eventMembers).values({ eventId: created.id, userId, role: 'host' });
      return created;
    });
    return this.detail(event.id, userId);
  }

  async listMine(userId: string): Promise<EventSummary[]> {
    const rows = await this.db
      .select({ event: events, member: eventMembers })
      .from(eventMembers)
      .innerJoin(events, eq(events.id, eventMembers.eventId))
      .where(and(eq(eventMembers.userId, userId), eq(eventMembers.status, 'active'), isNull(events.deletedAt)))
      .orderBy(desc(sql`coalesce(${events.startsAt}, ${events.createdAt})`));
    return Promise.all(rows.map((r) => this.toSummary(r.event, r.member)));
  }

  async detail(eventId: string, userId: string): Promise<EventDetail> {
    const { event, member } = await this.requireMember(eventId, userId);
    return {
      ...(await this.toSummary(event, member)),
      joinCode: event.joinCode,
      inviteToken: event.inviteToken,
      ownerId: event.ownerId,
      createdAt: event.createdAt.toISOString(),
    };
  }

  /**
   * The event a typed code or an invite token opens. Typing codes that match nothing stops for an
   * hour after WRONG_CODES_PER_HOUR of them, so codes can't be tried one after another; invite
   * tokens (links and QR codes) can't be guessed and aren't held up by it.
   */
  private async findByCode(code: string, userId: string) {
    const viaLink = INVITE_TOKEN.test(code);
    const misses = `join-misses:${userId}`;
    if (!viaLink && (await this.redis.getCount(misses)) >= WRONG_CODES_PER_HOUR) {
      throw new HttpException(
        { statusCode: 429, code: 'TOO_MANY_WRONG_CODES', message: 'Too many codes that don’t match an event. Try again in an hour, or scan the QR code on your invite.' },
        429,
      );
    }
    const event = await this.db.query.events.findFirst({
      where: and(viaLink ? eq(events.inviteToken, code) : eq(events.joinCode, code), isNull(events.deletedAt)),
    });
    if (!event) {
      if (!viaLink) await this.redis.countUp(misses, 60 * 60);
      throw new NotFoundException(viaLink ? 'This invite link no longer works. Ask the host for a new one.' : "That code doesn't match an event");
    }
    return { event, viaLink };
  }

  /** Where this person stands with an event that approves new guests, when they came by typed code. */
  private async approvalFor(event: EventRow, userId: string, viaLink: boolean): Promise<EventPreview['approval']> {
    if (!event.approveGuests || viaLink || (await this.isInvitedPhotographer(event.id, userId))) return null;
    const request = await this.db.query.eventJoinRequests.findFirst({
      where: and(eq(eventJoinRequests.eventId, event.id), eq(eventJoinRequests.userId, userId)),
    });
    return !request ? 'ask' : request.declinedAt ? 'declined' : 'waiting';
  }

  private async isInvitedPhotographer(eventId: string, userId: string) {
    return (await this.openInviteFor(eventId, userId))?.role === 'photographer';
  }

  async preview(code: string, userId: string): Promise<EventPreview> {
    const { event, viaLink } = await this.findByCode(code, userId);
    const mine = await this.db.query.eventMembers.findFirst({
      where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId), eq(eventMembers.status, 'active')),
    });
    const host = await this.db.query.users.findFirst({ where: eq(users.id, event.ownerId) });
    const shooters = await this.db
      .select({ name: users.name })
      .from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, event.id), eq(eventMembers.role, 'photographer'), eq(eventMembers.status, 'active')));
    return {
      ...(await this.identity(event)),
      hostName: host?.name ?? 'Your host',
      memberCount: await this.memberCount(event.id),
      guestPhotoLimit: event.guestPhotoLimit,
      photographers: shooters.map((s) => s.name.split(' ')[0] ?? s.name),
      revealMode: event.revealMode,
      albumOpensAt: event.albumOpensAt?.toISOString() ?? null,
      requireReview: event.requireReview,
      membership: mine ? { eventId: event.id, role: mine.role } : null,
      approval: mine ? null : await this.approvalFor(event, userId, viaLink),
    };
  }

  async join(userId: string, code: string): Promise<EventDetail> {
    const { event, viaLink } = await this.findByCode(code, userId);
    const existing = await this.db.query.eventMembers.findFirst({
      where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId)),
    });
    if (existing?.status === 'removed' && existing.banned) {
      throw new ForbiddenException('The host removed you from this event');
    }
    // Removed but not banned: they can come back, as a guest, if there's room.
    const rejoining = existing?.status === 'removed';
    let joinedNow = false;
    if (!existing || rejoining) {
      // Invited photographers have their own slot; everyone else counts against the package.
      const invite = await this.openInviteFor(event.id, userId);
      const invited = invite?.role === 'photographer';
      const { maxGuests } = limitsOf(event);
      if (!invited && (await this.guestCount(event.id)) >= maxGuests) {
        // Noted once per person, so the host sees that people are waiting to get in.
        const [noted] = await this.db
          .insert(eventTurnedAway)
          .values({ eventId: event.id, userId })
          .onConflictDoNothing()
          .returning({ userId: eventTurnedAway.userId });
        if (noted) {
          await this.realtime.touch(event.id, 'rev');
          await this.notifications.notify(await this.hostIds(event.id), {
            kind: 'turned_away',
            title: `${await this.nameOf(userId)} couldn’t join ${event.name}`,
            body: `It’s full (${maxGuests} guests). Make room in People, or upgrade the package to let more in.`,
            eventId: event.id,
            action: { type: 'people', eventId: event.id },
            dedupeKey: `turned_away:${event.id}:${userId}`,
          });
        }
        const body: ApiError = {
          statusCode: 403,
          code: 'EVENT_FULL',
          message: `This event is full (${maxGuests} guests). We've let the host know you tried to join. Ask them to make room so you can get in.`,
        };
        throw new ForbiddenException(body);
      }
      // A typed code, on an event that approves new guests: the host is asked, and they wait.
      // Anyone invited by email (photographer or guest) is expected, so never waits.
      if (!invite && event.approveGuests && !viaLink) await this.askToJoin(event, userId);
      await this.db.delete(eventTurnedAway).where(and(eq(eventTurnedAway.eventId, event.id), eq(eventTurnedAway.userId, userId)));
      if (rejoining) {
        await this.db
          .update(eventMembers)
          .set({ status: 'active', role: 'member', removedAt: null, removedReason: null, removedNote: null })
          .where(and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId)));
      } else {
        await this.db.insert(eventMembers).values({ eventId: event.id, userId, role: 'member' }).onConflictDoNothing();
      }
      joinedNow = true;
    }
    // Invited by email to shoot this event: they come in as the photographer.
    const claimed = await this.claimInvite(event.id, userId);
    if (claimed || joinedNow) {
      const name = await this.nameOf(userId);
      const hosts = (await this.hostIds(event.id)).filter((id) => id !== userId);
      await this.notifications.notify(
        hosts,
        claimed
          ? {
              kind: 'invite_answered',
              title: `${name} accepted your invite`,
              body: claimed.role === 'photographer' ? `They’re photographing ${event.name}.` : `They’ve joined ${event.name}.`,
              eventId: event.id,
              action: { type: 'people', eventId: event.id },
              dedupeKey: `invite_accepted:${claimed.id}`,
            }
          : {
              kind: 'joined',
              title: `${name} joined ${event.name}`,
              body: 'See everyone who’s in, and what they add, in People.',
              eventId: event.id,
              action: { type: 'people', eventId: event.id },
              dedupeKey: `joined:${event.id}:${userId}`,
            },
      );
    }
    return this.detail(event.id, userId);
  }

  async members(eventId: string, userId: string): Promise<Member[]> {
    const { role } = await this.requireMember(eventId, userId);
    const rows = await this.db
      .select({ m: eventMembers, u: users })
      .from(eventMembers)
      .innerJoin(users, eq(users.id, eventMembers.userId))
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.status, 'active')))
      .orderBy(desc(sql`${eventMembers.role} = 'host'`), desc(sql`${eventMembers.role} = 'photographer'`), eventMembers.joinedAt);
    return rows.map(({ m, u }) => ({
      userId: u.id,
      name: u.name,
      avatarUrl: u.avatarUrl,
      role: m.role,
      joinedAt: m.joinedAt.toISOString(),
      photosUsed: m.photosUsed,
      bonusShots: m.bonusShots,
      ...(role === 'host' && { email: u.email }),
    }));
  }

  async update(eventId: string, hostId: string, input: UpdateEventData): Promise<EventDetail> {
    const { event } = await this.requireHost(eventId, hostId);
    this.checkPlan(event, input);
    const days = nextDays(event, input);
    await this.checkDate(event, days);
    if (input.logoKey) await this.checkImage(eventId, 'logo', input.logoKey);
    if (input.posterKey) await this.checkImage(eventId, 'poster', input.posterKey);
    if (input.frameKey) await this.checkImage(eventId, 'frame', input.frameKey);
    const { startsAt: _s, endsAt: _e, albumOpensAt, place, ...rest } = input;
    // One frame at a time: picking a ready-made frame drops the uploaded one, and the other way round.
    if (input.frameTemplate) rest.frameKey = null;
    if (input.frameKey) rest.frameTemplate = null;
    const next = { ...event, ...rest };
    if (next.type === 'wedding' && (!next.partner1 || !next.partner2)) throw new BadRequestException('Add both names');
    await this.db
      .update(events)
      .set({
        ...rest,
        ...(days.changed && { startsAt: days.startsAt, endsAt: days.endsAt }),
        ...(albumOpensAt !== undefined && { albumOpensAt: albumOpensAt ? new Date(albumOpensAt) : null }),
        // A picked place goes with its name; a newly typed name (or none) drops the old place.
        ...(place !== undefined ? placeColumns(next.location ? place : null) : rest.location !== undefined && placeColumns(null)),
        // Going back to live opens the album now.
        ...(input.revealMode === 'live' && { albumOpensAt: null }),
        name: displayName(next),
      })
      .where(eq(events.id, eventId));
    if (input.theme) await this.saveColors(hostId, eventId, input.theme);
    // Find my photos switched off: every guest's selfie faceprint for the event is deleted.
    if (input.findMyPhotos === false) await this.db.delete(faceProfiles).where(eq(faceProfiles.eventId, eventId));
    // Approval switched off: whoever was still waiting gets in by joining again (their app retries).
    if (input.approveGuests === false) {
      await this.db.delete(eventJoinRequests).where(and(eq(eventJoinRequests.eventId, eventId), isNull(eventJoinRequests.declinedAt)));
    }
    await this.realtime.touch(eventId, 'rev');
    // The old picture isn't used anywhere once replaced or removed: delete it, without making the host wait.
    for (const [old, now] of [
      [event.logoKey, input.logoKey],
      [event.posterKey, input.posterKey],
      [event.frameKey, rest.frameKey],
    ] as const) {
      if (now !== undefined && old && old !== now) void this.storage.delete(old).catch(() => undefined);
    }
    return this.detail(eventId, hostId);
  }

  /**
   * A host can move the event's days to today or later (a running event can still get more days).
   * Once the camera has closed on an event that has photos, its days stay: moving them would reopen
   * a finished event (and its gallery's time).
   */
  private async checkDate(event: EventRow, days: NextDays) {
    if (!days.changed) return;
    const problem = eventDaysProblem(days);
    if (problem) throw new BadRequestException(problem);
    const moved = (a: Date | null, b: Date | null) => a?.getTime() !== b?.getTime();
    if (days.startsAt && moved(days.startsAt, event.startsAt) && dayOver(days.startsAt)) {
      throw new BadRequestException('That day has passed. Pick today or a later date.');
    }
    if (days.endsAt && moved(days.endsAt, event.endsAt) && dayOver(days.endsAt)) {
      throw new BadRequestException('That day has passed. Pick today or a later date.');
    }
    if (shootingPhase('host', event) !== 'closed') return;
    const [taken] = await this.db
      .select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.eventId, event.id), isNull(photos.deletedAt)))
      .limit(1);
    if (taken) throw new BadRequestException('This event has finished, so its date can’t be changed. Create a new event instead.');
  }

  /**
   * Host deletes the event for everyone: its photos, faceprints and ZIPs go, and the code stops
   * working. Payments stay on record. Files are removed from storage after the rows.
   */
  async remove(eventId: string, hostId: string) {
    const { event } = await this.requireHost(eventId, hostId);
    const now = new Date();
    const keys = await this.db.transaction(async (tx) => {
      const gone = await tx
        .update(photos)
        .set({ deletedAt: now })
        .where(and(eq(photos.eventId, eventId), isNull(photos.deletedAt)))
        .returning({ id: photos.id, storageKey: photos.storageKey, thumbKey: photos.thumbKey, previewKey: photos.previewKey });
      await tx.delete(photoFaces).where(eq(photoFaces.eventId, eventId));
      if (gone.length) await tx.delete(photoLikes).where(inArray(photoLikes.photoId, gone.map((p) => p.id)));
      await tx.delete(faceProfiles).where(eq(faceProfiles.eventId, eventId));
      await tx.delete(eventTurnedAway).where(eq(eventTurnedAway.eventId, eventId));
      await tx.delete(eventJoinRequests).where(eq(eventJoinRequests.eventId, eventId));
      const archives = await tx.delete(eventArchives).where(eq(eventArchives.eventId, eventId)).returning({ key: eventArchives.key });
      await tx.update(photographerInvites).set({ cancelledAt: now }).where(this.openInvites(eventId));
      await tx.update(events).set({ deletedAt: now }).where(eq(events.id, eventId));
      return [...gone.flatMap((p) => [p.storageKey, p.thumbKey, p.previewKey]), event.logoKey, event.posterKey, event.frameKey, ...archives.map((a) => a.key)].filter(
        (k): k is string => Boolean(k),
      );
    });
    // Everyone who has it open hears about it, asks again, and is told it's gone.
    await this.realtime.touch(eventId, 'rev');
    void this.storage.deleteMany(keys).then((failed) => {
      if (failed) this.log.warn(`Event deletion: ${failed} of ${keys.length} files could not be removed`);
    });
  }

  /**
   * A guest or photographer leaves. Their photos stay in the album, their selfie's faceprint goes,
   * and they can come back with the code (as a guest, with the shots they had left).
   */
  async leave(eventId: string, userId: string) {
    const { role } = await this.requireMember(eventId, userId);
    if (role === 'host') throw new BadRequestException('You’re hosting this event. You can delete it instead.');
    await this.db.transaction(async (tx) => {
      await tx
        .update(eventMembers)
        .set({ status: 'removed', removedAt: new Date(), banned: false, removedReason: null, removedNote: null })
        .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId), eq(eventMembers.status, 'active')));
      await tx.delete(faceProfiles).where(and(eq(faceProfiles.eventId, eventId), eq(faceProfiles.userId, userId)));
    });
    await this.realtime.touch(eventId, 'rev');
  }

  /** Asks the host to let this person in (once), then refuses the join for now. */
  private async askToJoin(event: EventRow, userId: string): Promise<never> {
    const [asked] = await this.db
      .insert(eventJoinRequests)
      .values({ eventId: event.id, userId })
      .onConflictDoNothing()
      .returning({ userId: eventJoinRequests.userId });
    if (asked) {
      await this.realtime.touch(event.id, 'rev');
      await this.notifications.notify(await this.hostIds(event.id), {
        kind: 'join_request',
        title: `${await this.nameOf(userId)} wants to join ${event.name}`,
        body: 'Let them in, or turn them down, in People.',
        eventId: event.id,
        action: { type: 'people', eventId: event.id },
        dedupeKey: `join_request:${event.id}:${userId}`,
      });
    }
    const request = asked ? null : await this.db.query.eventJoinRequests.findFirst({ where: and(eq(eventJoinRequests.eventId, event.id), eq(eventJoinRequests.userId, userId)) });
    const declined = Boolean(request?.declinedAt);
    const body: ApiError = declined
      ? { statusCode: 403, code: 'JOIN_DECLINED', message: 'The host didn’t let you in to this event. If that’s a mistake, ask them for the invite link.' }
      : { statusCode: 403, code: 'APPROVAL_PENDING', message: 'We’ve asked the host to let you in. You’ll get in as soon as they do.' };
    throw new ForbiddenException(body);
  }

  /** Host: who's waiting to be let in, oldest first. */
  async joinRequests(eventId: string, hostId: string): Promise<JoinRequest[]> {
    await this.requireHost(eventId, hostId);
    const rows = await this.db
      .select({ userId: users.id, name: users.name, avatarUrl: users.avatarUrl, requestedAt: eventJoinRequests.createdAt })
      .from(eventJoinRequests)
      .innerJoin(users, eq(users.id, eventJoinRequests.userId))
      .where(and(eq(eventJoinRequests.eventId, eventId), isNull(eventJoinRequests.declinedAt), isNull(users.deletedAt)))
      .orderBy(eventJoinRequests.createdAt);
    return rows.map((r) => ({ ...r, requestedAt: r.requestedAt.toISOString() }));
  }

  /** Host: let someone in (if there's room for another guest) or turn them down. */
  async answerJoinRequest(eventId: string, hostId: string, userId: string, approve: boolean): Promise<void> {
    const { event } = await this.requireHost(eventId, hostId);
    const where = and(eq(eventJoinRequests.eventId, eventId), eq(eventJoinRequests.userId, userId), isNull(eventJoinRequests.declinedAt));
    const request = await this.db.query.eventJoinRequests.findFirst({ where });
    if (!request) throw new NotFoundException('They’re no longer waiting');
    if (!approve) {
      await this.db.update(eventJoinRequests).set({ declinedAt: new Date() }).where(where);
      await this.realtime.touch(eventId, 'rev');
      await this.notifications.notify([userId], {
        kind: 'join_answered',
        title: event.name,
        body: 'The host didn’t let you in. If that’s a mistake, ask them for the invite link.',
        eventId,
        action: { type: 'none' },
        dedupeKey: `join_declined:${eventId}:${userId}`,
      });
      return;
    }
    const { maxGuests } = limitsOf(event);
    if ((await this.guestCount(eventId)) >= maxGuests) {
      const body: ApiError = { statusCode: 403, code: 'EVENT_FULL', message: `The event is full (${maxGuests} guests). Make room, or upgrade, to let them in.` };
      throw new ForbiddenException(body);
    }
    const existing = await this.db.query.eventMembers.findFirst({ where: and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)) });
    if (existing?.banned) throw new BadRequestException('You removed them from this event for good');
    await this.db.transaction(async (tx) => {
      if (existing) {
        await tx
          .update(eventMembers)
          .set({ status: 'active', role: 'member', removedAt: null, removedReason: null, removedNote: null })
          .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
      } else {
        await tx.insert(eventMembers).values({ eventId, userId, role: 'member' }).onConflictDoNothing();
      }
      await tx.delete(eventJoinRequests).where(and(eq(eventJoinRequests.eventId, eventId), eq(eventJoinRequests.userId, userId)));
      await tx.delete(eventTurnedAway).where(and(eq(eventTurnedAway.eventId, eventId), eq(eventTurnedAway.userId, userId)));
    });
    await this.realtime.touch(eventId, 'rev');
    await this.notifications.notify([userId], {
      kind: 'join_answered',
      title: `You’re in: ${event.name}`,
      body: 'The host let you in. Open the event to start taking photos.',
      eventId,
      action: { type: 'event', eventId, as: 'member' },
      dedupeKey: `join_approved:${eventId}:${userId}`,
    });
  }

  /**
   * Keeps the host's own colours on their profile for their other events: one set per event (the
   * latest, so trying colours out doesn't fill the list), newest first.
   */
  private async saveColors(userId: string, eventId: string, theme: EventTheme) {
    const own = ownColorsOf(theme);
    if (!own) return;
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId), columns: { savedColors: true } });
    const others = (user?.savedColors ?? []).filter((c) => c.eventId !== eventId && !sameColors(c, own));
    const savedColors = [{ ...own, eventId }, ...others].slice(0, MAX_SAVED_COLORS);
    await this.db.update(users).set({ savedColors }).where(eq(users.id, userId));
  }

  /**
   * Refuses changes the event's package doesn't include. Values the event already has are
   * always fine (events from before packages keep everything).
   */
  private checkPlan(event: EventRow, input: UpdateEventData) {
    const plan = PLANS[event.plan];
    const limit = input.guestPhotoLimit;
    if (limit !== undefined && limit !== event.guestPhotoLimit) {
      if (limit === null) planRequired('Unlimited shots', event.plan, () => false);
      if (limit > limitsOf(event).maxGuestShots) planRequired(`${limit} shots per guest`, event.plan, (p) => p.maxGuestShots >= limit);
    }
    if (!plan.branding) {
      const allows = (p: Plan) => p.branding;
      if (input.requireReview && !event.requireReview) planRequired('Approving photos', event.plan, allows);
      if (input.logoKey && input.logoKey !== event.logoKey) planRequired('Your logo', event.plan, allows);
      if ((input.frameKey && input.frameKey !== event.frameKey) || input.frameTemplate) planRequired('Photo frames', event.plan, allows);
    }
    if (!plan.customColors && input.theme) {
      const now = ownColorsOf(input.theme);
      const before = ownColorsOf(event.theme);
      if (now && !(before && sameColors(now, before))) planRequired('Your own colours', event.plan, (p) => p.customColors);
    }
  }

  /**
   * Host: move the event to a bigger package. Paid with a store payment (`transactionId`), which
   * RevenueCat must confirm was made by this host for this move, and which can only be used once.
   * Without one, only a test server (PLAN_SELF_UPGRADE) upgrades.
   */
  async changePlan(eventId: string, hostId: string, input: ChangePlanInput, freeUpgrades: boolean): Promise<EventDetail> {
    const { event } = await this.requireHost(eventId, hostId);
    const { plan, transactionId } = input;
    if (!upgradesFrom(event.plan).some((p) => p.id === plan)) throw new BadRequestException('Pick a bigger package than this one');

    if (!transactionId) {
      if (!freeUpgrades) throw new ForbiddenException('Buy the package in the app to upgrade.');
      await this.db.update(events).set({ plan }).where(eq(events.id, eventId));
    } else {
      // The payment must be for this exact move (e.g. Party to Branded pays only the difference).
      const paid = await this.revenueCat.findPurchase(hostId, upgradeProductId(event.plan, plan), transactionId);
      if (!paid) throw new BadRequestException("We couldn't find that payment. If you were charged, write to support@klyra.co.in.");
      await this.db.transaction(async (tx) => {
        const [saved] = await tx
          .insert(eventPurchases)
          .values({ eventId, userId: hostId, plan, ...paid })
          .onConflictDoNothing({ target: eventPurchases.transactionId })
          .returning({ id: eventPurchases.id });
        if (!saved) throw new ConflictException('This payment has already been used for an upgrade.');
        await tx.update(events).set({ plan }).where(eq(events.id, eventId));
      });
    }
    // More room now: the people turned away so far can simply try again.
    await this.db.delete(eventTurnedAway).where(eq(eventTurnedAway.eventId, eventId));
    await this.realtime.touch(eventId, 'rev');
    return this.detail(eventId, hostId);
  }

  /**
   * Host: Restore purchases. Looks for a store payment this host made that never reached an event
   * (app closed or deleted mid-upgrade, a new phone) and fits this event's next step up, and applies
   * the biggest one. `restored` is null when there was nothing to apply.
   */
  async restorePlan(eventId: string, hostId: string): Promise<RestorePlanResult> {
    const { event } = await this.requireHost(eventId, hostId);
    const targets = upgradesFrom(event.plan);
    if (!targets.length) return { restored: null, event: await this.detail(eventId, hostId) };

    const paid = await this.revenueCat.purchases(hostId);
    const used = new Set(
      (await this.db.select({ id: eventPurchases.transactionId }).from(eventPurchases).where(eq(eventPurchases.userId, hostId))).map((r) => r.id),
    );
    let best: { plan: PlanId; purchase: (typeof paid)[number] } | null = null;
    for (const p of targets) {
      const purchase = paid.find((x) => x.productId === upgradeProductId(event.plan, p.id) && !used.has(x.transactionId));
      if (purchase) best = { plan: p.id, purchase };
    }
    if (!best) return { restored: null, event: await this.detail(eventId, hostId) };

    const { storeTransactionId: _, ...purchase } = best.purchase;
    const plan = best.plan;
    await this.db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(eventPurchases)
        .values({ eventId, userId: hostId, plan, ...purchase })
        .onConflictDoNothing({ target: eventPurchases.transactionId })
        .returning({ id: eventPurchases.id });
      if (!saved) throw new ConflictException('This payment has already been used for an upgrade.');
      await tx.update(events).set({ plan }).where(eq(events.id, eventId));
    });
    await this.db.delete(eventTurnedAway).where(eq(eventTurnedAway.eventId, eventId));
    await this.realtime.touch(eventId, 'rev');
    return { restored: plan, event: await this.detail(eventId, hostId) };
  }

  /** Step 1 of a logo / poster / frame change: a signed upload. Step 2 is PATCH with the key. */
  async createImageUpload(eventId: string, hostId: string, input: CreateEventImageUploadInput): Promise<EventImageUpload> {
    await this.requireHost(eventId, hostId);
    const key = `events/${eventId}/${input.kind}/${randomUUID()}.${IMAGE_EXTENSIONS[input.contentType]}`;
    const url = await this.storage.presignUpload(key, input.contentType, input.byteSize);
    return { key, upload: { url, headers: { 'Content-Type': input.contentType } } };
  }

  /**
   * A key saved as the logo, poster or frame must be this event's, uploaded, and really an image.
   * A frame must also have see-through parts, or it would cover the whole photo.
   */
  private async checkImage(eventId: string, kind: EventImageKind, key: string) {
    if (!key.startsWith(`events/${eventId}/${kind}/`) || key.includes('..')) {
      throw new BadRequestException(`That isn't an uploaded ${kind} for this event`);
    }
    const head = await this.storage.head(key);
    if (!head) throw new BadRequestException(`Upload the ${kind} first`);
    if (head.size > MAX_EVENT_IMAGE_BYTES) throw new BadRequestException(`The ${kind} is too big`);
    const meta = await sharp(await this.storage.read(key))
      .metadata()
      .catch(() => null);
    if (!meta?.width || !meta.height) throw new BadRequestException(`The ${kind} isn't an image`);
    if (kind === 'frame' && !meta.hasAlpha) {
      throw new BadRequestException('The frame needs a see-through middle: use a PNG with a transparent window');
    }
  }

  /** Host makes a guest the photographer, or back. Photos they already took stay theirs. */
  async setMemberRole(eventId: string, hostId: string, targetUserId: string, input: UpdateMemberInput): Promise<Member> {
    const { event } = await this.requireHost(eventId, hostId);
    const target = await this.db.query.users.findFirst({ where: eq(users.id, targetUserId) });
    if (input.role === 'photographer') {
      // Their own open invite (if any) is the slot they're taking, so it doesn't count twice.
      const own = await this.openInviteFor(eventId, targetUserId);
      if ((await this.slotsUsed(eventId, targetUserId, own?.role === 'photographer' ? own.email : undefined)) >= limitsOf(event).photographers) this.slotsFull(event);
    }
    const updated = await this.db
      .update(eventMembers)
      .set({ role: input.role })
      .where(
        and(
          eq(eventMembers.eventId, eventId),
          eq(eventMembers.userId, targetUserId),
          eq(eventMembers.status, 'active'),
          sql`${eventMembers.role} <> 'host'`,
        ),
      )
      .returning();
    const member = updated.length ? (await this.members(eventId, hostId)).find((m) => m.userId === targetUserId) : undefined;
    if (!member) throw new NotFoundException('Not a guest in this event');
    // Picked from the guests after being invited by email: that invite is done.
    if (input.role === 'photographer' && target) {
      await this.closeInvite(eventId, await this.emailsOf(targetUserId), targetUserId);
      await this.notifications.notify([targetUserId], {
        kind: 'role',
        title: `You’re a photographer at ${event.name}`,
        body: 'Your photos skip review and go live instantly, with a Photographer badge.',
        eventId,
        action: { type: 'event', eventId, as: 'member' },
        dedupeKey: `photographer:${eventId}:${targetUserId}:${Date.now()}`,
      });
    }
    return member;
  }

  /**
   * Photographer slots in use: active photographers plus open email invites. A person being
   * promoted (and their own invite) can be left out, so they don't count against themselves.
   */
  private async slotsUsed(eventId: string, exceptUserId?: string, exceptEmail?: string) {
    const [[shooters], [invites]] = await Promise.all([
      this.db
        .select({ n: count() })
        .from(eventMembers)
        .where(
          and(
            eq(eventMembers.eventId, eventId),
            eq(eventMembers.role, 'photographer'),
            eq(eventMembers.status, 'active'),
            ...(exceptUserId ? [ne(eventMembers.userId, exceptUserId)] : []),
          ),
        ),
      this.db
        .select({ n: count() })
        .from(photographerInvites)
        .where(and(this.openInvites(eventId), eq(photographerInvites.role, 'photographer'), ...(exceptEmail ? [ne(photographerInvites.email, exceptEmail)] : []))),
    ]);
    return (shooters?.n ?? 0) + (invites?.n ?? 0);
  }

  private openInvites(eventId: string) {
    return and(eq(photographerInvites.eventId, eventId), isNull(photographerInvites.acceptedAt), isNull(photographerInvites.cancelledAt));
  }

  private slotsFull(event: EventRow): never {
    const slots = limitsOf(event).photographers;
    const next = upgradeFor(event.plan, (p) => p.photographers > slots);
    const body: ApiError = {
      statusCode: 409,
      code: 'PHOTOGRAPHER_SLOTS_FULL',
      message: `${slots === 1 ? 'The photographer slot is' : `All ${slots} photographer slots are`} taken. Remove one first${next ? `, or upgrade to ${next.name} for ${next.photographers}` : ''}.`,
    };
    throw new ConflictException(body);
  }

  private toInvite(row: typeof photographerInvites.$inferSelect): PhotographerInvite {
    return { id: row.id, name: row.name, email: row.email, role: row.role, invitedAt: row.createdAt.toISOString(), emailed: Boolean(row.emailedAt) };
  }

  /** Host: the email invites still waiting to be taken up ("Invite sent"). */
  async photographerInvites(eventId: string, hostId: string): Promise<PhotographerInvite[]> {
    await this.requireHost(eventId, hostId);
    const rows = await this.db.select().from(photographerInvites).where(this.openInvites(eventId)).orderBy(photographerInvites.createdAt);
    return rows.map((r) => this.toInvite(r));
  }

  /**
   * Host invites someone by email to shoot the event. It takes a photographer slot right away;
   * if that email is already in the event, they become the photographer now.
   * (The invite email itself comes later: for now the host shares the code with them.)
   */
  async invitePhotographer(eventId: string, hostId: string, input: InvitePhotographerData): Promise<InvitePhotographerResult> {
    const { event } = await this.requireHost(eventId, hostId);
    const host = await this.db.query.users.findFirst({ where: eq(users.id, hostId) });
    if ((await this.emailsOf(hostId)).includes(input.email)) throw new BadRequestException("That's your own email. You're already the host.");
    const role: InviteRole = input.role ?? 'photographer';

    const [open] = await this.db
      .select({ id: photographerInvites.id })
      .from(photographerInvites)
      .where(and(this.openInvites(eventId), eq(photographerInvites.email, input.email)))
      .limit(1);
    if (open) throw new ConflictException(`${input.email} already has an invite`);

    const user = await this.userByEmail(input.email);
    const member = user
      ? await this.db.query.eventMembers.findFirst({
          where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, user.id), eq(eventMembers.status, 'active')),
        })
      : undefined;
    if (user && member) {
      if (member.role === 'host') throw new BadRequestException(`${user.name} is a host of this event`);
      if (role === 'member') throw new ConflictException(`${user.name} is already in this event`);
      if (member.role === 'photographer') throw new ConflictException(`${user.name} is already a photographer`);
      return { status: 'joined', member: await this.setMemberRole(eventId, hostId, user.id, { role: 'photographer' }) };
    }

    if (role === 'photographer' && (await this.slotsUsed(eventId)) >= limitsOf(event).photographers) this.slotsFull(event);
    try {
      const [row] = await this.db
        .insert(photographerInvites)
        .values({ eventId, name: input.name, email: input.email, invitedBy: hostId, role })
        .returning();
      const hostName = host?.name ?? 'Your host';
      // Already on Klickers with that email: it shows in their notifications (and on their phone) now.
      if (user) await this.notifications.notify([user.id], this.inviteNotice({ id: row.id, role, eventId }, hostName, event.name));
      const sent = await this.sendInviteMail(event, hostName, row);
      if (!sent) return { status: 'invited', invite: this.toInvite(row) };
      const [emailed] = await this.db.update(photographerInvites).set({ emailedAt: new Date() }).where(eq(photographerInvites.id, row.id)).returning();
      return { status: 'invited', invite: this.toInvite(emailed) };
    } catch (err) {
      // Two invites to the same email at the same moment: the unique index keeps one.
      if ((err as { code?: string }).code === '23505') throw new ConflictException(`${input.email} already has an invite`);
      throw err;
    }
  }

  /** Host withdraws an invite; its slot frees up. */
  async cancelPhotographerInvite(eventId: string, hostId: string, inviteId: string) {
    await this.requireHost(eventId, hostId);
    const updated = await this.db
      .update(photographerInvites)
      .set({ cancelledAt: new Date() })
      .where(and(eq(photographerInvites.id, inviteId), this.openInvites(eventId)))
      .returning({ id: photographerInvites.id });
    if (updated.length === 0) throw new NotFoundException('Invite not found');
  }

  private sendInviteMail(event: EventRow, hostName: string, invite: { email: string; name: string; role: InviteRole }) {
    return this.mail.photographerInvite({
      to: invite.email,
      name: invite.name,
      role: invite.role,
      hostName,
      eventName: event.name,
      eventKind: event.type === 'wedding' ? 'the wedding of' : '',
      joinCode: event.joinCode,
      inviteToken: event.inviteToken,
      dateLabel: event.startsAt
        ? [event.startsAt, ...(event.endsAt ? [event.endsAt] : [])]
            .map((d) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }))
            .join(' to ')
        : null,
    });
  }

  /** Host: send an invite's email again (it didn't arrive, or the first one failed). */
  async resendPhotographerInvite(eventId: string, hostId: string, inviteId: string): Promise<PhotographerInvite> {
    const { event } = await this.requireHost(eventId, hostId);
    const invite = await this.db.query.photographerInvites.findFirst({
      where: and(eq(photographerInvites.id, inviteId), this.openInvites(eventId)),
    });
    if (!invite) throw new NotFoundException('Invite not found');
    const host = await this.db.query.users.findFirst({ where: eq(users.id, hostId) });
    if (!(await this.sendInviteMail(event, host?.name ?? 'Your host', invite))) {
      throw new ServiceUnavailableException(`The email to ${invite.email} didn't go out. Share the event code with them instead: they join as the photographer with that email.`);
    }
    const [emailed] = await this.db.update(photographerInvites).set({ emailedAt: new Date() }).where(eq(photographerInvites.id, invite.id)).returning();
    return this.toInvite(emailed);
  }

  /** Invites to photograph other people's events, for this person's email, still open. */
  async myInvites(userId: string): Promise<MyPhotographerInvite[]> {
    const emails = await this.emailsOf(userId);
    if (!emails.length) return [];
    const rows = await this.db
      .select({ invite: photographerInvites, event: events, hostName: users.name })
      .from(photographerInvites)
      .innerJoin(events, eq(events.id, photographerInvites.eventId))
      .innerJoin(users, eq(users.id, photographerInvites.invitedBy))
      .where(and(inArray(photographerInvites.email, emails), isNull(photographerInvites.acceptedAt), isNull(photographerInvites.cancelledAt), isNull(events.deletedAt)))
      .orderBy(desc(photographerInvites.createdAt));
    const out: MyPhotographerInvite[] = [];
    for (const { invite, event, hostName } of rows) {
      // Already photographing (or hosting) it, or already in it for a guest invite: nothing to accept.
      const member = await this.db.query.eventMembers.findFirst({
        where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId)),
      });
      if (member?.banned) continue;
      if (member?.status === 'active' && (member.role !== 'member' || invite.role === 'member')) continue;
      if (out.some((o) => o.eventId === event.id)) continue;
      out.push({ id: invite.id, role: invite.role, eventId: event.id, hostName, invitedAt: invite.createdAt.toISOString(), event: await this.identity(event) });
    }
    return out;
  }

  /** Accept an invite from the home screen: in as the photographer, as if they'd opened the invite link. */
  async acceptMyInvite(userId: string, inviteId: string): Promise<EventDetail> {
    const invite = (await this.myInvites(userId)).find((i) => i.id === inviteId);
    if (!invite) throw new NotFoundException('That invite was cancelled or has already been used');
    const event = await this.db.query.events.findFirst({ where: eq(events.id, invite.eventId) });
    if (!event) throw new NotFoundException('That event no longer exists');
    return this.join(userId, event.inviteToken);
  }

  /** Not taking it: the invite closes and the host gets the photographer slot back. */
  async declineMyInvite(userId: string, inviteId: string): Promise<void> {
    const invite = (await this.myInvites(userId)).find((i) => i.id === inviteId);
    if (!invite) throw new NotFoundException('That invite was cancelled or has already been used');
    const [row] = await this.db.update(photographerInvites).set({ cancelledAt: new Date() }).where(eq(photographerInvites.id, inviteId)).returning();
    await this.realtime.touch(invite.eventId, 'rev');
    if (row) {
      await this.notifications.notify([row.invitedBy], {
        kind: 'invite_answered',
        title: `${await this.nameOf(userId)} declined your invite`,
        body: row.role === 'photographer' ? `They won’t be photographing ${invite.event.name}. The photographer slot is free again.` : `They won’t be joining ${invite.event.name}.`,
        eventId: invite.eventId,
        action: { type: 'people', eventId: invite.eventId },
        dedupeKey: `invite_declined:${row.id}`,
      });
    }
  }

  /**
   * Account → Purchases: every upgrade this person paid for, and any store payment that never
   * reached an event (with the events it can still upgrade). The store is asked live; if it can't
   * be reached, the applied ones still show.
   */
  async myPurchases(userId: string): Promise<PurchasesOverview> {
    const rows = await this.db
      .select({ p: eventPurchases, eventName: events.name, deletedAt: events.deletedAt })
      .from(eventPurchases)
      .leftJoin(events, eq(events.id, eventPurchases.eventId))
      .where(eq(eventPurchases.userId, userId))
      .orderBy(desc(eventPurchases.purchasedAt));
    const applied: PurchaseRecord[] = rows.map(({ p, eventName, deletedAt }) => {
      const move = upgradeFromProductId(p.productId) ?? { from: 'free' as PlanId, to: p.plan };
      return {
        transactionId: p.transactionId,
        from: move.from,
        plan: p.plan,
        priceInr: upgradePriceInr(move.from, p.plan),
        eventId: deletedAt ? null : p.eventId,
        eventName: deletedAt ? null : eventName,
        purchasedAt: p.purchasedAt.toISOString(),
        store: p.store,
        sandbox: p.sandbox,
      };
    });
    let paid: Awaited<ReturnType<RevenueCatService['purchases']>>;
    try {
      paid = await this.revenueCat.purchases(userId);
    } catch {
      return { applied, unused: [], storeChecked: false };
    }
    const used = new Set(rows.map((r) => r.p.transactionId));
    const hosted = await this.db
      .select({ id: events.id, name: events.name, plan: events.plan })
      .from(events)
      .where(and(eq(events.ownerId, userId), isNull(events.deletedAt)))
      .orderBy(desc(events.createdAt));
    const unused: UnusedPurchase[] = [];
    for (const p of paid) {
      if (used.has(p.transactionId)) continue;
      const move = upgradeFromProductId(p.productId);
      if (!move) continue;
      unused.push({
        transactionId: p.transactionId,
        from: move.from,
        plan: move.to,
        priceInr: upgradePriceInr(move.from, move.to),
        purchasedAt: p.purchasedAt.toISOString(),
        store: p.store,
        sandbox: p.sandbox,
        events: hosted.filter((e) => e.plan === move.from).map(({ id, name }) => ({ id, name })),
      });
    }
    return { applied, unused: unused.reverse(), storeChecked: true };
  }

  /** Account → Purchases: put a payment that never reached an event onto one of your events. */
  async applyPurchase(userId: string, input: ApplyPurchaseInput): Promise<EventDetail> {
    const unused = (await this.myPurchases(userId)).unused.find((p) => p.transactionId === input.transactionId);
    if (!unused) throw new BadRequestException('That payment has already been used, or we couldn’t find it. Tap Restore purchases and try again.');
    const { event } = await this.requireHost(input.eventId, userId);
    if (event.plan !== unused.from) {
      throw new BadRequestException(`This payment upgrades an event on ${PLANS[unused.from].name}; ${event.name} is on ${PLANS[event.plan].name}.`);
    }
    return this.changePlan(input.eventId, userId, { plan: unused.plan, transactionId: unused.transactionId }, false);
  }

  /**
   * Purchases → one payment: what it bought, for which event, and whether it's in place. The
   * words are made here, so they can change without an app update.
   */
  async purchaseDetail(userId: string, transactionId: string): Promise<PurchaseDetail> {
    const row = await this.db.query.eventPurchases.findFirst({ where: and(eq(eventPurchases.transactionId, transactionId), eq(eventPurchases.userId, userId)) });
    if (!row) {
      const unused = (await this.myPurchases(userId)).unused.find((p) => p.transactionId === transactionId);
      if (!unused) throw new NotFoundException('We couldn’t find that payment');
      return {
        transactionId,
        title: moveName(unused.from, unused.plan),
        priceInr: unused.priceInr,
        sandbox: unused.sandbox,
        status: { tone: 'notice', text: 'Paid, not used yet: it didn’t reach an event. Put it on one below.' },
        rows: paymentRows(unused, 'Not used yet'),
        eventId: null,
        unused,
        restoreHint: 'Restore checks your payments with the App Store again. You’re never charged twice.',
      };
    }
    const event = await this.db.query.events.findFirst({ where: eq(events.id, row.eventId) });
    const move = upgradeFromProductId(row.productId) ?? { from: 'free' as PlanId, to: row.plan };
    const live = event && !event.deletedAt ? event : null;
    const behind = live && PLAN_IDS.indexOf(live.plan) < PLAN_IDS.indexOf(row.plan);
    const record = { from: move.from, plan: row.plan, priceInr: upgradePriceInr(move.from, row.plan), purchasedAt: row.purchasedAt.toISOString(), store: row.store, sandbox: row.sandbox, transactionId };
    return {
      transactionId,
      title: moveName(move.from, row.plan),
      priceInr: record.priceInr,
      sandbox: row.sandbox,
      status: !live
        ? { tone: 'danger', text: 'The event this paid for has been deleted. Write to us if you need help with it.' }
        : behind
          ? { tone: 'notice', text: `${live.name} isn’t on ${PLANS[row.plan].name} right now. Tap Restore this purchase to put it back.` }
          : { tone: 'ok', text: `In place: ${live.name} is on ${PLANS[live.plan].name}.` },
      rows: paymentRows(record, live?.name ?? 'A deleted event'),
      eventId: live?.id ?? null,
      unused: null,
      restoreHint: 'Restore checks this payment with the App Store and puts its package back on the event if anything’s missing. You’re never charged again.',
    };
  }

  /** Restore this purchase: checks it with the payment service and puts its package back if the event lost it. */
  async restorePurchase(userId: string, transactionId: string): Promise<RestorePurchaseResult> {
    const row = await this.db.query.eventPurchases.findFirst({ where: and(eq(eventPurchases.transactionId, transactionId), eq(eventPurchases.userId, userId)) });
    if (!row) {
      const detail = await this.purchaseDetail(userId, transactionId);
      return { message: 'This payment is safe, but it hasn’t reached an event yet. Pick the event to put it on.', detail };
    }
    let confirmed: boolean | null = null;
    try {
      confirmed = Boolean(await this.revenueCat.findPurchase(userId, row.productId, transactionId));
    } catch {
      confirmed = null;
    }
    const event = await this.db.query.events.findFirst({ where: eq(events.id, row.eventId) });
    let message: string;
    if (!event || event.deletedAt) {
      message = 'The event this paid for was deleted, so there’s nothing to put it back on. Write to us and we’ll help.';
    } else if (confirmed === false) {
      message = 'The App Store no longer lists this payment (it may have been refunded). Write to us if that’s not right.';
    } else if (PLAN_IDS.indexOf(event.plan) < PLAN_IDS.indexOf(row.plan)) {
      await this.db.update(events).set({ plan: row.plan }).where(eq(events.id, event.id));
      await this.realtime.touch(event.id, 'rev');
      message = `Restored: ${event.name} is back on ${PLANS[row.plan].name}.`;
    } else {
      message = confirmed === null ? `${event.name} is on ${PLANS[event.plan].name}, as paid. (The App Store didn’t answer just now; nothing needed it.)` : `All good: the App Store confirms this payment, and ${event.name} is on ${PLANS[event.plan].name}.`;
    }
    return { message, detail: await this.purchaseDetail(userId, transactionId) };
  }

  /** On joining: an open invite for this person's email makes them the photographer. */
  private async claimInvite(eventId: string, userId: string) {
    const invite = await this.openInviteFor(eventId, userId);
    if (!invite) return null;
    // The invite already holds the slot, so no limit check here. Hosts stay hosts.
    if (invite.role === 'photographer') {
      await this.db
        .update(eventMembers)
        .set({ role: 'photographer' })
        .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId), eq(eventMembers.status, 'active'), eq(eventMembers.role, 'member')));
    }
    await this.closeInvite(eventId, await this.emailsOf(userId), userId);
    return invite;
  }

  private async closeInvite(eventId: string, emails: string[], userId: string) {
    if (!emails.length) return;
    await this.db
      .update(photographerInvites)
      .set({ acceptedBy: userId, acceptedAt: new Date() })
      .where(and(this.openInvites(eventId), inArray(photographerInvites.email, emails)));
  }

  /**
   * Takes one photo slot for this person, or refuses once they've used their allowance.
   * A single conditional UPDATE, so two uploads at the same moment can't both slip past the limit.
   */
  async reservePhotoSlot(conn: Conn, eventId: string, userId: string) {
    const { event, member: me } = await this.requireMember(eventId, userId);
    if (me.role === 'photographer') {
      // One allowance for all the photographers: taken one at a time per event, so it can't overshoot.
      await conn.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`photographer-pool:${eventId}`}))`);
      const pool = limitsOf(event).photographerPhotos;
      if ((await this.photographerPhotosUsed(conn, eventId)) >= pool) {
        const next = upgradeFor(event.plan, (p) => p.photographerPhotos > pool);
        const body: ApiError = {
          statusCode: 403,
          code: 'PHOTO_LIMIT_REACHED',
          message: `The photographers have used all ${pool.toLocaleString('en-IN')} photos for this event${next ? `. The host can upgrade to ${next.name} for ${next.photographerPhotos.toLocaleString('en-IN')}` : ''}.`,
        };
        throw new ForbiddenException(body);
      }
      await conn
        .update(eventMembers)
        .set({ photosUsed: sql`${eventMembers.photosUsed} + 1` })
        .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId)));
      return;
    }
    const limit = sql`CASE ${eventMembers.role}
      WHEN 'host' THEN ${HOST_PHOTO_LIMIT}::int
      ELSE coalesce((SELECT ${events.guestPhotoLimit} FROM ${events} WHERE ${events.id} = ${eventId}) + ${eventMembers.bonusShots}, 2147483647)
    END`;
    const reserved = await conn
      .update(eventMembers)
      .set({ photosUsed: sql`${eventMembers.photosUsed} + 1` })
      .where(
        and(
          eq(eventMembers.eventId, eventId),
          eq(eventMembers.userId, userId),
          eq(eventMembers.status, 'active'),
          sql`${eventMembers.photosUsed} < ${limit}`,
        ),
      )
      .returning({ photosUsed: eventMembers.photosUsed });
    if (reserved.length) return;

    const { member } = await this.requireMember(eventId, userId);
    const body: ApiError = {
      statusCode: 403,
      code: 'PHOTO_LIMIT_REACHED',
      message: `You've used all ${photoLimitFor(member.role, event.guestPhotoLimit, member.bonusShots) ?? 0} of your photos for this event`,
    };
    throw new ForbiddenException(body);
  }

  /**
   * Takes `ms` of this person's video or voice time, or refuses if that would go past their
   * limit. Like reservePhotoSlot, one conditional UPDATE, so concurrent uploads can't overshoot.
   * A negative `ms` gives time back (a recording turned out shorter than reserved).
   */
  async reserveMediaTime(conn: Conn, eventId: string, userId: string, kind: 'video' | 'voice', ms: number, adjust = false) {
    const { event, member: me } = await this.requireMember(eventId, userId);
    const plan = limitsOf(event);
    // Photographers share a number of videos instead of a time limit: a new video takes one,
    // and correcting a video's length afterwards (adjust) changes nothing for them.
    if (kind === 'video' && me.role === 'photographer') {
      if (adjust) return;
      if (ms > VIDEO_LIMIT_MS) throw new BadRequestException('Videos can be up to 5 minutes long');
      await conn.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`photographer-videos:${eventId}`}))`);
      if ((await this.photographerVideos(conn, eventId)) >= plan.photographerVideos) {
        const next = upgradeFor(event.plan, (p) => p.photographerVideos > plan.photographerVideos);
        const body: ApiError = {
          statusCode: 403,
          code: 'VIDEO_LIMIT_REACHED',
          message: `The photographers have added all ${plan.photographerVideos} videos for this event${next ? `. The host can upgrade to ${next.name} for ${next.photographerVideos}` : ''}.`,
        };
        throw new ForbiddenException(body);
      }
      return;
    }
    const column = kind === 'video' ? eventMembers.videoMsUsed : eventMembers.voiceMsUsed;
    const limit = this.mediaLimitMs(event, me.role, kind);
    const next = sql`greatest(0, ${column} + ${ms}::int)`;
    const reserved = await conn
      .update(eventMembers)
      .set(kind === 'video' ? { videoMsUsed: next } : { voiceMsUsed: next })
      .where(
        and(
          eq(eventMembers.eventId, eventId),
          eq(eventMembers.userId, userId),
          eq(eventMembers.status, 'active'),
          ms > 0 ? sql`${column} + ${ms}::int <= ${limit}::int` : sql`true`,
        ),
      )
      .returning({ used: column });
    if (reserved.length) return;

    const { member } = await this.requireMember(eventId, userId);
    const used = kind === 'video' ? member.videoMsUsed : member.voiceMsUsed;
    const left = Math.max(0, limit - used);
    const fmt = (t: number) => `${Math.floor(t / 60_000)}:${String(Math.floor((t % 60_000) / 1000)).padStart(2, '0')}`;
    const body: ApiError = {
      statusCode: 403,
      code: kind === 'video' ? 'VIDEO_LIMIT_REACHED' : 'VOICE_LIMIT_REACHED',
      message:
        left === 0
          ? `You've used all ${fmt(limit)} of your ${kind === 'video' ? 'video' : 'voice-note'} time for this event`
          : `That's longer than the ${fmt(left)} of ${kind === 'video' ? 'video' : 'voice-note'} time you have left`,
    };
    throw new ForbiddenException(body);
  }

  /** Video or voice time for someone in this role: the package's for guests, the usual for the host. */
  private mediaLimitMs(event: EventRow, role: EventRole, kind: 'video' | 'voice') {
    if (role === 'member') return kind === 'video' ? limitsOf(event).guestVideoMs : limitsOf(event).guestVoiceMs;
    return kind === 'video' ? VIDEO_LIMIT_MS : VOICE_LIMIT_MS;
  }

  /**
   * Host removes someone, with a reason. Removed people can rejoin with the code; banned people
   * can't. Optionally everything they added here goes too. Abuse reasons are sent to Klickers.
   * Older app builds send no reason: that was always a ban.
   */
  async removeMember(eventId: string, hostId: string, targetUserId: string, input: RemoveMemberData | null = null) {
    const { event } = await this.requireHost(eventId, hostId);
    if (targetUserId === event.ownerId) throw new BadRequestException("The event's creator can't be removed");
    const ban = input?.ban ?? true;
    const note = input?.note || null;
    const updated = await this.db
      .update(eventMembers)
      .set({ status: 'removed', removedAt: new Date(), banned: ban, removedReason: input?.reason ?? null, removedNote: note })
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, targetUserId), eq(eventMembers.status, 'active')))
      .returning();
    if (updated.length === 0) throw new NotFoundException('Not a member of this event');

    let photosDeleted = 0;
    if (input?.deletePhotos) {
      const gone = await this.db
        .update(photos)
        .set({ deletedAt: new Date() })
        .where(and(eq(photos.eventId, eventId), eq(photos.uploaderId, targetUserId), isNull(photos.deletedAt)))
        .returning({ id: photos.id });
      photosDeleted = gone.length;
    }
    await this.realtime.touch(eventId, 'rev');

    if (input && (input.reason === 'objectionable' || input.reason === 'harassment')) {
      const people = await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [targetUserId, hostId]));
      const nameOf = (id: string) => people.find((u) => u.id === id)?.name ?? 'Unknown';
      void this.mail.memberRemoved({
        eventId,
        eventName: event.name,
        reason: REMOVAL_REASON_LABEL[input.reason],
        note,
        banned: ban,
        photosDeleted,
        memberId: targetUserId,
        memberName: nameOf(targetUserId),
        hostId,
        hostName: nameOf(hostId),
      });
    }
  }

  async rotateCode(eventId: string, hostId: string): Promise<EventDetail> {
    await this.requireHost(eventId, hostId);
    // The old code and the old links both stop working.
    await this.db
      .update(events)
      .set({ joinCode: await this.freshJoinCode(this.db), inviteToken: randomBytes(16).toString('hex') })
      .where(eq(events.id, eventId));
    return this.detail(eventId, hostId);
  }

  private async hasFaceProfile(eventId: string, userId: string) {
    const [row] = await this.db
      .select({ userId: faceProfiles.userId })
      .from(faceProfiles)
      .where(and(eq(faceProfiles.eventId, eventId), eq(faceProfiles.userId, userId)))
      .limit(1);
    return Boolean(row);
  }

  /** A 6-digit code no event is using (a million codes: check rather than hope). */
  private async freshJoinCode(conn: Conn) {
    for (let i = 0; i < 20; i++) {
      const code = generateJoinCode();
      const [taken] = await conn.select({ id: events.id }).from(events).where(eq(events.joinCode, code)).limit(1);
      if (!taken) return code;
    }
    throw new ConflictException('Please try again');
  }

  private async guestCount(eventId: string) {
    const [r] = await this.db
      .select({ n: count() })
      .from(eventMembers)
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.status, 'active'), eq(eventMembers.role, 'member')));
    return r?.n ?? 0;
  }

  /** Photos all the photographers have taken here: they share one allowance. */
  private async photographerPhotosUsed(conn: Conn, eventId: string) {
    const [r] = await conn
      .select({ n: sql<number>`coalesce(sum(${eventMembers.photosUsed}), 0)::int` })
      .from(eventMembers)
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.role, 'photographer'), eq(eventMembers.status, 'active')));
    return r?.n ?? 0;
  }

  /** Videos the photographers have added here (they share a number of videos). */
  private async photographerVideos(conn: Conn, eventId: string) {
    const [r] = await conn
      .select({ n: count() })
      .from(photos)
      .innerJoin(eventMembers, and(eq(eventMembers.eventId, photos.eventId), eq(eventMembers.userId, photos.uploaderId)))
      .where(and(eq(photos.eventId, eventId), eq(photos.kind, 'video'), isNull(photos.deletedAt), eq(eventMembers.role, 'photographer')));
    return r?.n ?? 0;
  }

  private async memberCount(eventId: string) {
    const [r] = await this.db
      .select({ n: count() })
      .from(eventMembers)
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.status, 'active')));
    return r?.n ?? 0;
  }

  private async imageUrls(event: EventRow) {
    const [posterUrl, logoUrl, frameUrl] = await Promise.all(
      [event.posterKey, event.logoKey, event.frameKey].map((key) => (key ? this.storage.presignDownload(key) : null)),
    );
    return { posterUrl, logoUrl, frameUrl };
  }

  private async identity(event: EventRow): Promise<EventIdentity> {
    return {
      name: event.name,
      type: event.type,
      partner1: event.partner1,
      partner2: event.partner2,
      joiner: event.joiner,
      organizer: event.organizer,
      tagline: event.tagline,
      location: event.location,
      place:
        event.location && event.locationLat !== null && event.locationLng !== null
          ? { address: event.locationAddress ?? '', latitude: event.locationLat, longitude: event.locationLng }
          : null,
      startsAt: event.startsAt?.toISOString() ?? null,
      endsAt: event.endsAt?.toISOString() ?? null,
      theme: event.theme,
      frameTemplate: event.frameTemplate,
      ...(await this.imageUrls(event)),
    };
  }

  private rules(event: EventRow, role: EventRole): EventRules {
    return {
      guestPhotoLimit: event.guestPhotoLimit,
      revealMode: event.revealMode,
      albumOpensAt: event.albumOpensAt?.toISOString() ?? null,
      albumOpen: albumOpen(event, role),
      requireReview: event.requireReview,
      allowDownloads: event.allowDownloads,
      allowLibraryUploads: event.allowLibraryUploads,
      dateStamp: event.dateStamp,
      findMyPhotos: event.findMyPhotos,
      approveGuests: event.approveGuests,
      hasFaceProfile: false, // filled in per person by toSummary
      filter: event.filter,
      prompts: event.prompts,
    };
  }

  private async toSummary(event: EventRow, member: MemberRow): Promise<EventSummary> {
    const identity = await this.identity(event);
    // Counts are of the shared album: visible, approved, finished photos.
    const shared = and(
      eq(photos.eventId, event.id),
      eq(photos.status, 'ready'),
      eq(photos.visibility, 'visible'),
      eq(photos.pendingReview, false),
      isNull(photos.deletedAt),
    );
    const [[p], [pending], slots, memberCount, guestCount, poolUsed, [away], [waiting]] = await Promise.all([
      this.db.select({ n: count() }).from(photos).where(shared),
      member.role === 'host'
        ? this.db
            .select({ n: count() })
            .from(photos)
            .where(and(eq(photos.eventId, event.id), eq(photos.pendingReview, true), isNull(photos.deletedAt)))
        : Promise.resolve([{ n: 0 }]),
      this.slotsUsed(event.id),
      this.memberCount(event.id),
      this.guestCount(event.id),
      member.role === 'photographer' ? this.photographerPhotosUsed(this.db, event.id) : Promise.resolve(0),
      member.role === 'host'
        ? this.db.select({ n: count() }).from(eventTurnedAway).where(eq(eventTurnedAway.eventId, event.id))
        : Promise.resolve([{ n: 0 }]),
      member.role === 'host'
        ? this.db
            .select({ n: count() })
            .from(eventJoinRequests)
            .where(and(eq(eventJoinRequests.eventId, event.id), isNull(eventJoinRequests.declinedAt)))
        : Promise.resolve([{ n: 0 }]),
    ]);
    const limits = limitsOf(event);
    const photographer = member.role === 'photographer';
    // Without a poster from the host, the newest photo you can see is the cover.
    const [latest] = await this.db
      .select({ thumbKey: photos.thumbKey })
      .from(photos)
      .where(and(visibleTo(event, member.role, member.userId), eq(photos.visibility, 'visible'), isNotNull(photos.thumbKey)))
      .orderBy(desc(photos.createdAt))
      .limit(1);
    return {
      ...identity,
      ...this.rules(event, member.role),
      id: event.id,
      coverUrl: identity.posterUrl ?? (latest?.thumbKey ? await this.storage.presignDownload(latest.thumbKey) : null),
      role: member.role,
      plan: event.plan,
      accessEndsAt: accessEndsAt(event).toISOString(),
      limits,
      customPackage: hasCustomLimits(event.plan, event.customLimits),
      turnedAway: away?.n ?? 0,
      joinRequestCount: waiting?.n ?? 0,
      guestCount,
      memberCount,
      // Slots taken, open email invites included (as the prototype counts them).
      photographerCount: slots,
      photoCount: p?.n ?? 0,
      pendingReviewCount: pending?.n ?? 0,
      hasFaceProfile: event.findMyPhotos ? await this.hasFaceProfile(event.id, member.userId) : false,
      // Photographers see the allowance they share, and how much of it all of them have used.
      photoLimit: photographer ? limits.photographerPhotos : photoLimitFor(member.role, event.guestPhotoLimit, member.bonusShots),
      ...(await this.refillState(event, member)),
      photosUsed: photographer ? poolUsed : member.photosUsed,
      videoLimitMs: this.mediaLimitMs(event, member.role, 'video'),
      videoMsUsed: member.videoMsUsed,
      voiceLimitMs: this.mediaLimitMs(event, member.role, 'voice'),
      voiceMsUsed: member.voiceMsUsed,
    };
  }

  /** Guests: their own request. Hosts: how many are waiting. */
  private async refillState({ id: eventId, startsAt, endsAt }: { id: string; startsAt: Date | null; endsAt: Date | null }, member: MemberRow) {
    if (member.role === 'host') {
      if (shootingPhase('host', { startsAt, endsAt }) === 'closed') return { refillStatus: null, pendingRefillCount: 0 };
      const [waiting] = await this.db
        .select({ n: count() })
        .from(shotRefillRequests)
        .innerJoin(eventMembers, and(eq(eventMembers.eventId, shotRefillRequests.eventId), eq(eventMembers.userId, shotRefillRequests.userId), eq(eventMembers.status, 'active')))
        .where(and(eq(shotRefillRequests.eventId, eventId), eq(shotRefillRequests.status, 'pending')));
      return { refillStatus: null, pendingRefillCount: waiting?.n ?? 0 };
    }
    const [last] = await this.db
      .select({ status: shotRefillRequests.status, decidedAt: shotRefillRequests.decidedAt })
      .from(shotRefillRequests)
      .where(and(eq(shotRefillRequests.eventId, eventId), eq(shotRefillRequests.userId, member.userId)))
      .orderBy(desc(shotRefillRequests.createdAt))
      .limit(1);
    const recentlyDeclined = last?.status === 'declined' && last.decidedAt && Date.now() - last.decidedAt.getTime() < REFILL_RETRY_AFTER_MS;
    return { refillStatus: last?.status === 'pending' ? ('pending' as const) : recentlyDeclined ? ('declined' as const) : null, pendingRefillCount: 0 };
  }
}

/** "Celebration", or "Party → Celebration" for an upgrade. */
function moveName(from: PlanId, plan: PlanId) {
  return from === 'free' ? PLANS[plan].name : `${PLANS[from].name} → ${PLANS[plan].name}`;
}

const STORES: Record<string, string> = { app_store: 'App Store', mac_app_store: 'Mac App Store', play_store: 'Google Play', stripe: 'Card', promotional: 'Given by Klickers' };

/** The label/value rows on a payment's page. */
function paymentRows(p: { from: PlanId; plan: PlanId; priceInr: number; purchasedAt: string; store: string; sandbox: boolean; transactionId: string }, event: string) {
  const when = new Date(p.purchasedAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
  return [
    { label: 'Package', value: moveName(p.from, p.plan) },
    { label: 'Event', value: event },
    { label: 'Amount', value: `₹${p.priceInr.toLocaleString('en-IN')}${p.sandbox ? ' (test payment, nobody was charged)' : ''}` },
    { label: 'Paid on', value: when },
    { label: 'Paid with', value: STORES[p.store.toLowerCase()] ?? p.store },
    { label: 'Payment id', value: p.transactionId },
  ];
}
