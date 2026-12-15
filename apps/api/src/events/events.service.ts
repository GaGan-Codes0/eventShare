import { randomInt, randomUUID } from 'node:crypto';

import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import {
  DEFAULT_GUEST_PHOTO_LIMIT,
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
  eventDayOver,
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
import { eventArchives, eventMembers, eventPurchases, events, eventTurnedAway, faceProfiles, photoFaces, photographerInvites, photoLikes, photoReports, photos, shotRefillRequests, userBlocks, users } from '../db/schema.js';
import { MailService } from '../mail/mail.service.js';
import { RevenueCatService } from '../purchases/revenuecat.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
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

/** When the gallery closes: the event's days (package or custom), counted from the event day (or creation). */
export function accessEndsAt(event: Pick<EventRow, 'plan' | 'customLimits' | 'startsAt' | 'createdAt'>) {
  const from = event.startsAt && event.startsAt > event.createdAt ? event.startsAt : event.createdAt;
  return new Date(from.getTime() + limitsOf(event).accessDays * 24 * 60 * 60_000);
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
  ) {}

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
    if (input.startsAt && eventDayOver(input.startsAt)) throw new BadRequestException('That day has passed. Pick today or a later date.');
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
          joinCode: await this.freshJoinCode(tx),
          // New events start on Free; the host picks more shots after upgrading.
          guestPhotoLimit: Math.min(input.guestPhotoLimit ?? DEFAULT_GUEST_PHOTO_LIMIT, PLANS.free.maxGuestShots),
          revealMode: input.revealMode ?? 'live',
          albumOpensAt: input.albumOpensAt ? new Date(input.albumOpensAt) : null,
          // Own colours come with Celebration; Free keeps the ready-made theme's.
          theme: input.theme ? { ...input.theme, accent: PLANS.free.customLook ? input.theme.accent : null } : null,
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
      ownerId: event.ownerId,
      createdAt: event.createdAt.toISOString(),
    };
  }

  private async findByCode(code: string) {
    const event = await this.db.query.events.findFirst({
      where: and(eq(events.joinCode, code), isNull(events.deletedAt)),
    });
    if (!event) throw new NotFoundException("That code doesn't match an event");
    return event;
  }

  async preview(code: string, userId: string): Promise<EventPreview> {
    const event = await this.findByCode(code);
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
    };
  }

  async join(userId: string, code: string): Promise<EventDetail> {
    const event = await this.findByCode(code);
    const existing = await this.db.query.eventMembers.findFirst({
      where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId)),
    });
    if (existing?.status === 'removed' && existing.banned) {
      throw new ForbiddenException('The host removed you from this event');
    }
    // Removed but not banned: they can come back, as a guest, if there's room.
    const rejoining = existing?.status === 'removed';
    if (!existing || rejoining) {
      // Invited photographers have their own slot; everyone else counts against the package.
      const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
      const [invited] = user?.email
        ? await this.db
            .select({ id: photographerInvites.id })
            .from(photographerInvites)
            .where(and(this.openInvites(event.id), eq(photographerInvites.email, user.email)))
            .limit(1)
        : [];
      const { maxGuests } = limitsOf(event);
      if (!invited && (await this.guestCount(event.id)) >= maxGuests) {
        // Noted once per person, so the host sees that people are waiting to get in.
        const [noted] = await this.db
          .insert(eventTurnedAway)
          .values({ eventId: event.id, userId })
          .onConflictDoNothing()
          .returning({ userId: eventTurnedAway.userId });
        if (noted) await this.realtime.touch(event.id, 'rev');
        const body: ApiError = {
          statusCode: 403,
          code: 'EVENT_FULL',
          message: `This event is full (${maxGuests} guests). We've let the host know you tried to join. Ask them to make room so you can get in.`,
        };
        throw new ForbiddenException(body);
      }
      await this.db.delete(eventTurnedAway).where(and(eq(eventTurnedAway.eventId, event.id), eq(eventTurnedAway.userId, userId)));
      if (rejoining) {
        await this.db
          .update(eventMembers)
          .set({ status: 'active', role: 'member', removedAt: null, removedReason: null, removedNote: null })
          .where(and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, userId)));
      } else {
        await this.db.insert(eventMembers).values({ eventId: event.id, userId, role: 'member' }).onConflictDoNothing();
      }
    }
    // Invited by email to shoot this event: they come in as the photographer.
    await this.claimInvite(event.id, userId);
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
    await this.checkDate(event, input);
    if (input.logoKey) await this.checkImage(eventId, 'logo', input.logoKey);
    if (input.posterKey) await this.checkImage(eventId, 'poster', input.posterKey);
    if (input.frameKey) await this.checkImage(eventId, 'frame', input.frameKey);
    const { startsAt, albumOpensAt, place, ...rest } = input;
    // One frame at a time: picking a ready-made frame drops the uploaded one, and the other way round.
    if (input.frameTemplate) rest.frameKey = null;
    if (input.frameKey) rest.frameTemplate = null;
    const next = { ...event, ...rest };
    if (next.type === 'wedding' && (!next.partner1 || !next.partner2)) throw new BadRequestException('Add both names');
    await this.db
      .update(events)
      .set({
        ...rest,
        ...(startsAt !== undefined && { startsAt: startsAt ? new Date(startsAt) : null }),
        ...(albumOpensAt !== undefined && { albumOpensAt: albumOpensAt ? new Date(albumOpensAt) : null }),
        // A picked place goes with its name; a newly typed name (or none) drops the old place.
        ...(place !== undefined ? placeColumns(next.location ? place : null) : rest.location !== undefined && placeColumns(null)),
        // Going back to live opens the album now.
        ...(input.revealMode === 'live' && { albumOpensAt: null }),
        name: displayName(next),
      })
      .where(eq(events.id, eventId));
    // Find my photos switched off: every guest's selfie faceprint for the event is deleted.
    if (input.findMyPhotos === false) await this.db.delete(faceProfiles).where(eq(faceProfiles.eventId, eventId));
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
   * A host can move the event to today or later. Once the camera has closed on an event that has
   * photos, its date stays: moving it would reopen a finished event (and its gallery's time).
   */
  private async checkDate(event: EventRow, input: UpdateEventData) {
    if (!input.startsAt || new Date(input.startsAt).getTime() === event.startsAt?.getTime()) return;
    if (eventDayOver(input.startsAt)) throw new BadRequestException('That day has passed. Pick today or a later date.');
    if (shootingPhase('host', event.startsAt) !== 'closed') return;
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
    if (!plan.customLook && input.theme?.accent && input.theme.accent !== event.theme?.accent) {
      planRequired('Your own colours and fonts', event.plan, (p) => p.customLook);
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
      if ((await this.slotsUsed(eventId, targetUserId, target?.email ?? undefined)) >= limitsOf(event).photographers) this.slotsFull(event);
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
    if (input.role === 'photographer' && target?.email) await this.closeInvite(eventId, target.email, targetUserId);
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
        .where(and(this.openInvites(eventId), ...(exceptEmail ? [ne(photographerInvites.email, exceptEmail)] : []))),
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
    return { id: row.id, name: row.name, email: row.email, invitedAt: row.createdAt.toISOString(), emailed: Boolean(row.emailedAt) };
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
    if (host?.email === input.email) throw new BadRequestException("That's your own email. You're already the host.");

    const [open] = await this.db
      .select({ id: photographerInvites.id })
      .from(photographerInvites)
      .where(and(this.openInvites(eventId), eq(photographerInvites.email, input.email)))
      .limit(1);
    if (open) throw new ConflictException(`${input.email} already has an invite`);

    const user = await this.db.query.users.findFirst({ where: eq(users.email, input.email) });
    const member = user
      ? await this.db.query.eventMembers.findFirst({
          where: and(eq(eventMembers.eventId, event.id), eq(eventMembers.userId, user.id), eq(eventMembers.status, 'active')),
        })
      : undefined;
    if (user && member) {
      if (member.role === 'photographer') throw new ConflictException(`${user.name} is already a photographer`);
      if (member.role === 'host') throw new BadRequestException(`${user.name} is a host of this event`);
      return { status: 'joined', member: await this.setMemberRole(eventId, hostId, user.id, { role: 'photographer' }) };
    }

    if ((await this.slotsUsed(eventId)) >= limitsOf(event).photographers) this.slotsFull(event);
    try {
      const [row] = await this.db
        .insert(photographerInvites)
        .values({ eventId, name: input.name, email: input.email, invitedBy: hostId })
        .returning();
      const sent = await this.mail.photographerInvite({
        to: input.email,
        name: input.name,
        hostName: host?.name ?? 'Your host',
        eventName: event.name,
        eventKind: event.type === 'wedding' ? 'the wedding of' : '',
        joinCode: event.joinCode,
        dateLabel: event.startsAt
          ? event.startsAt.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' })
          : null,
      });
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

  /** On joining: an open invite for this person's email makes them the photographer. */
  private async claimInvite(eventId: string, userId: string) {
    const user = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user?.email) return;
    const [invite] = await this.db
      .select({ id: photographerInvites.id })
      .from(photographerInvites)
      .where(and(this.openInvites(eventId), eq(photographerInvites.email, user.email)))
      .limit(1);
    if (!invite) return;
    // The invite already holds the slot, so no limit check here. Hosts stay hosts.
    await this.db
      .update(eventMembers)
      .set({ role: 'photographer' })
      .where(and(eq(eventMembers.eventId, eventId), eq(eventMembers.userId, userId), eq(eventMembers.status, 'active'), eq(eventMembers.role, 'member')));
    await this.closeInvite(eventId, user.email, userId);
  }

  private async closeInvite(eventId: string, email: string, userId: string) {
    await this.db
      .update(photographerInvites)
      .set({ acceptedBy: userId, acceptedAt: new Date() })
      .where(and(this.openInvites(eventId), eq(photographerInvites.email, email)));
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
    await this.db.update(events).set({ joinCode: await this.freshJoinCode(this.db) }).where(eq(events.id, eventId));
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
    const [[p], [pending], slots, memberCount, guestCount, poolUsed, [away]] = await Promise.all([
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
  private async refillState({ id: eventId, startsAt }: { id: string; startsAt: Date | null }, member: MemberRow) {
    if (member.role === 'host') {
      if (shootingPhase('host', startsAt) === 'closed') return { refillStatus: null, pendingRefillCount: 0 };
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
