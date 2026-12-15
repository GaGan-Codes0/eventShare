import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  type OnModuleInit,
} from '@nestjs/common';
import {
  MULTIPART_PART_BYTES,
  MULTIPART_THRESHOLD_BYTES,
  PHOTO_PAGE_SIZE,
  type ApiError,
  type CreateUploadInput,
  LATE_UPLOAD_GRACE_MS,
  shootingPhase,
  shootingWindow,
  type EventRole,
  type MediaKind,
  type Page,
  type Photo,
  type PhotoLikes,
  type PhotoListFilter,
  REPORT_REASON_LABEL,
  type ReportReason,
  type UpdatePhotoInput,
  type UploadTicket,
} from '@eventshare/shared';
import { and, count, desc, eq, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import sharp from 'sharp';

import { DB, type Db } from '../db/db.module.js';
import { eventMembers, events, photoLikes, photoReports, photos, users } from '../db/schema.js';
import { albumOpen, EventsService, visibleTo } from '../events/events.service.js';
import { FacesService } from '../faces/faces.service.js';
import { MailService } from '../mail/mail.service.js';
import { mediaDurationMs } from '../media/duration.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { QueueService } from '../redis/queue.service.js';
import { StorageService } from '../storage/storage.service.js';

type PhotoRow = typeof photos.$inferSelect;
type CreateUploadData = Omit<CreateUploadInput, 'source' | 'kind'> & { source: 'camera' | 'library'; kind: MediaKind };
/** What a photo's card needs besides the row: who took it and its likes, as seen by the viewer. */
type PhotoExtras = { uploaderName: string; uploaderRole: EventRole; likeCount: number; likedByMe: boolean; reportReasons: ReportReason[] };

function forbidden(code: ApiError['code'], message: string) {
  const body: ApiError = { statusCode: 403, code, message };
  return new ForbiddenException(body);
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/png': 'png',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/aac': 'aac',
};

const VERIFY_QUEUE = 'verify-thumbnail';
const FINISH_QUEUE = 'finish-upload';
/** Checks 2, 4, 8… minutes apart: about an hour for a photo, about 8 hours for a big video. */
const PHOTO_TRIES = 6;
const BIG_FILE_TRIES = 9;
const FINISH_JOB = (photoId: string, attempts: number) => ({
  jobId: `finish-${photoId}`,
  delay: 2 * 60_000,
  attempts,
  backoff: { type: 'exponential', delay: 2 * 60_000 },
  removeOnFail: true,
});

/** Every stored file a finished photo links to. */
const fileKeys = (p: PhotoRow) => (p.status === 'ready' ? [p.storageKey, p.thumbKey, p.previewKey].filter((k): k is string => Boolean(k)) : []);

/** The phone's own measurement may be off by a frame or two; past this the file's length wins. */
const DURATION_SLACK_MS = 1000;

function encodeCursor(row: { createdAt: Date; id: string }) {
  return Buffer.from(`${row.createdAt.toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [iso, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const createdAt = new Date(iso ?? '');
  if (!id || Number.isNaN(createdAt.getTime())) throw new BadRequestException('Bad cursor');
  return { createdAt, id };
}

/** Rolls back a photo-slot reservation when a concurrent retry already created the row. */
class LostRace extends Error {}

@Injectable()
export class PhotosService implements OnModuleInit {
  private readonly log = new Logger(PhotosService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly events: EventsService,
    private readonly storage: StorageService,
    private readonly faces: FacesService,
    private readonly queue: QueueService,
    private readonly realtime: RealtimeService,
    private readonly mail: MailService,
  ) {}

  onModuleInit() {
    this.queue.register<{ photoId: string }>(VERIFY_QUEUE, async ({ photoId }) => void (await this.verifyThumbnail(photoId)), 2);
    this.queue.register<{ photoId: string }>(FINISH_QUEUE, ({ photoId }) => this.finishInBackground(photoId), 5);
  }

  /**
   * Step 1 of an upload. Idempotent per (uploader, clientUploadId): a retry gets the same
   * photo back, and once it's complete there is nothing left to upload.
   */
  async createUpload(eventId: string, userId: string, input: CreateUploadData): Promise<UploadTicket> {
    const { event, role } = await this.events.requireMember(eventId, userId);
    if (input.source === 'library' && role === 'member' && !event.allowLibraryUploads) {
      throw forbidden('LIBRARY_UPLOADS_OFF', 'The hosts turned off camera-roll uploads for this event');
    }

    let row = await this.db.query.photos.findFirst({
      where: and(eq(photos.uploaderId, userId), eq(photos.clientUploadId, input.clientUploadId)),
    });
    if (row && row.eventId !== eventId) throw new ConflictException('Upload id already used for another event');

    if (!row) {
      this.requireShootingOpen(event.startsAt, role, input.takenAt);
      const id = crypto.randomUUID();
      const base = `events/${eventId}/photos/${id}`;
      // A new photo takes one slot of the uploader's allowance, a video or voice note its length
      // of their time; retries of it (found above) don't.
      row = await this.db
        .transaction(async (tx) => {
          if (input.kind === 'photo') await this.events.reservePhotoSlot(tx, eventId, userId);
          else await this.events.reserveMediaTime(tx, eventId, userId, input.kind, input.durationMs ?? 0);
          const [created] = await tx
            .insert(photos)
            .values({
              id,
              eventId,
              uploaderId: userId,
              clientUploadId: input.clientUploadId,
              storageKey: `${base}/original.${EXTENSIONS[input.contentType]}`,
              thumbKey: input.kind === 'voice' ? null : `${base}/thumb.jpg`,
              previewKey: input.kind === 'photo' && input.previewByteSize ? `${base}/preview.jpg` : null,
              kind: input.kind,
              durationMs: input.kind === 'photo' ? null : (input.durationMs ?? null),
              contentType: input.contentType,
              byteSize: input.byteSize,
              width: input.width,
              height: input.height,
              takenAt: input.takenAt ? new Date(input.takenAt) : null,
              // Guest photos wait for the host when the event asks for review; photographers skip the queue.
              pendingReview: event.requireReview && role === 'member',
              prompt: input.prompt ?? null,
            })
            .onConflictDoNothing()
            .returning();
          // A concurrent retry of the same photo created it first: roll back to hand the slot back.
          if (!created) throw new LostRace();
          return created;
        })
        .catch((err: unknown) => {
          if (err instanceof LostRace) return undefined;
          throw err;
        });
      // Lost a race with a concurrent retry: use the row it created.
      row ??= await this.db.query.photos.findFirst({
        where: and(eq(photos.uploaderId, userId), eq(photos.clientUploadId, input.clientUploadId)),
      });
      if (!row) throw new ConflictException('Please retry');
    }

    if (row.status === 'ready') return { photoId: row.id, status: row.status, original: null, thumb: null, preview: null, multipart: null };

    const inPieces = input.multipart === true && row.byteSize >= MULTIPART_THRESHOLD_BYTES;
    const jpeg = (url: string | null) => (url ? { url, headers: { 'Content-Type': 'image/jpeg' } } : null);
    const [originalUrl, thumbUrl, previewUrl, multipart] = await Promise.all([
      inPieces ? null : this.storage.presignUpload(row.storageKey, row.contentType, row.byteSize),
      row.thumbKey && input.thumbByteSize ? this.storage.presignUpload(row.thumbKey, 'image/jpeg', input.thumbByteSize) : null,
      row.previewKey && input.previewByteSize ? this.storage.presignUpload(row.previewKey, 'image/jpeg', input.previewByteSize) : null,
      inPieces ? this.partLinks(row) : null,
    ]);
    // If the phone goes to sleep before it can say it's done, the server finishes the photo itself.
    if (row.kind === 'photo' || inPieces) await this.queue.add(FINISH_QUEUE, { photoId: row.id }, FINISH_JOB(row.id, inPieces ? BIG_FILE_TRIES : PHOTO_TRIES));
    return {
      photoId: row.id,
      status: row.status,
      original: originalUrl ? { url: originalUrl, headers: { 'Content-Type': row.contentType } } : null,
      thumb: jpeg(thumbUrl),
      preview: jpeg(previewUrl),
      multipart,
    };
  }

  /** One signed link per piece. A retry keeps the same upload, so finished pieces stay finished. */
  /** New shots only: a photo whose upload already began can always finish. */
  private requireShootingOpen(startsAt: Date | null, role: EventRole, takenAt: string | undefined) {
    const phase = shootingPhase(role, startsAt);
    if (phase === 'open') return;
    if (phase === 'early') throw forbidden('SHOOTING_NOT_OPEN', 'The camera opens on the day of the event');
    // Taken before closing on a phone that had no signal: it still gets in, for a while.
    const closesAt = shootingWindow(startsAt)!.closesAt;
    const takenInTime = takenAt !== undefined && new Date(takenAt).getTime() < closesAt;
    if (!takenInTime || Date.now() > closesAt + LATE_UPLOAD_GRACE_MS) {
      throw forbidden('SHOOTING_CLOSED', 'The camera closed 48 hours after the event day');
    }
  }

  private async partLinks(row: PhotoRow) {
    let uploadId = row.multipartUploadId;
    if (!uploadId) {
      uploadId = await this.storage.createMultipart(row.storageKey, row.contentType);
      await this.db.update(photos).set({ multipartUploadId: uploadId }).where(eq(photos.id, row.id));
    }
    const count = Math.ceil(row.byteSize / MULTIPART_PART_BYTES);
    const parts = await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const number = i + 1;
        const size = number < count ? MULTIPART_PART_BYTES : row.byteSize - MULTIPART_PART_BYTES * (count - 1);
        return { number, url: await this.storage.presignPart(row.storageKey, uploadId, number, size) };
      }),
    );
    return { uploadId, partBytes: MULTIPART_PART_BYTES, parts };
  }

  /** Joins a big file's pieces. Safe to repeat if the phone never heard the answer last time. */
  private async joinParts(row: PhotoRow, parts: { number: number; etag: string }[] | undefined) {
    const uploadId = row.multipartUploadId!;
    const count = Math.ceil(row.byteSize / MULTIPART_PART_BYTES);
    if (new Set(parts?.map((p) => p.number)).size !== count || parts?.some((p) => p.number > count)) {
      throw new BadRequestException('Some pieces are missing');
    }
    const joined = await this.storage.completeMultipart(row.storageKey, uploadId, parts!);
    if (!joined && !(await this.storage.head(row.storageKey))) {
      // Storage dropped an abandoned upload: start again (the phone sees a new upload id).
      await this.db.update(photos).set({ multipartUploadId: null }).where(eq(photos.id, row.id));
      throw new ServiceUnavailableException('Upload expired, starting again');
    }
    await this.db.update(photos).set({ multipartUploadId: null }).where(eq(photos.id, row.id));
  }

  /** Step 2: the phone says both files are uploaded. We verify before showing it to anyone. */
  async complete(photoId: string, userId: string, parts?: { number: number; etag: string }[]): Promise<Photo> {
    const row = await this.db.query.photos.findFirst({ where: and(eq(photos.id, photoId), isNull(photos.deletedAt)) });
    if (!row || row.uploaderId !== userId) throw new NotFoundException('Photo not found');
    await this.events.requireMember(row.eventId, userId);
    if (row.status === 'ready') return this.dtoFor(row, userId);
    if (row.multipartUploadId) await this.joinParts(row, parts);

    if (!(await this.filesArrived(row))) throw new BadRequestException('Upload not finished');
    return this.dtoFor(await this.markReady(row), userId);
  }

  private async filesArrived(row: PhotoRow) {
    const files = await Promise.all([row.storageKey, row.thumbKey, row.previewKey].map((key) => (key ? this.storage.head(key) : 'none')));
    return files.every(Boolean);
  }

  /** The phone went quiet: if its files arrived anyway, put the photo live. Retried for about an hour. */
  private async finishInBackground(photoId: string) {
    const row = await this.db.query.photos.findFirst({ where: and(eq(photos.id, photoId), isNull(photos.deletedAt)) });
    if (row?.status !== 'pending') return;
    if (row.multipartUploadId) {
      const parts = await this.storage.listParts(row.storageKey, row.multipartUploadId);
      if (parts.length < Math.ceil(row.byteSize / MULTIPART_PART_BYTES)) throw new Error('still uploading');
      await this.joinParts(row, parts);
    }
    if (!(await this.filesArrived(row))) throw new Error('still uploading');
    await this.markReady(row);
  }

  /** Checks the files are what was promised, and puts the photo live. */
  private async markReady(row: PhotoRow): Promise<PhotoRow> {
    const original = await this.storage.head(row.storageKey);
    if (original?.size !== row.byteSize) {
      await this.setStatus(row.id, 'failed');
      throw new BadRequestException('Uploaded file size does not match');
    }

    // A video can be finished by the phone and the server at the same moment: only one may
    // adjust the person's video time.
    if (row.kind !== 'photo') {
      const [claimed] = await this.db
        .update(photos)
        .set({ status: 'processing' })
        .where(and(eq(photos.id, row.id), eq(photos.status, 'pending')))
        .returning({ id: photos.id });
      if (!claimed) {
        const now = await this.db.query.photos.findFirst({ where: eq(photos.id, row.id) });
        if (now?.status === 'ready') return now;
        throw new ServiceUnavailableException('Already being finished');
      }
    }
    let durationMs: number | null = null;
    try {
      if (row.kind !== 'photo') durationMs = await this.checkDuration(row);
    } catch (err) {
      // checkDuration marks a refused file as failed itself; anything else can be tried again.
      await this.db.update(photos).set({ status: 'pending' }).where(and(eq(photos.id, row.id), eq(photos.status, 'processing')));
      throw err;
    }
    const [ready] = await this.db.update(photos).set({ status: 'ready', durationMs }).where(eq(photos.id, row.id)).returning();

    // Decoding images is the heavy part, so it happens on the queue and the phone doesn't wait.
    // A file that turns out not to be an image is pulled moments later.
    if (ready.thumbKey) {
      const queued = await this.queue.add(VERIFY_QUEUE, { photoId: ready.id }, { attempts: 3, backoff: { type: 'exponential', delay: 2000 } });
      if (!queued && !(await this.verifyThumbnail(ready.id))) throw new BadRequestException('Preview image is invalid');
    }
    await this.realtime.touch(ready.eventId, 'new');
    return ready;
  }

  /** Makes sure a thumbnail really is an image; if not, takes the photo down. False when it was bad. */
  private async verifyThumbnail(photoId: string): Promise<boolean> {
    const row = await this.db.query.photos.findFirst({ where: eq(photos.id, photoId) });
    if (!row?.thumbKey) return true;
    const bytes = await this.storage.read(row.thumbKey); // A storage hiccup throws, and the job is retried.
    try {
      const meta = await sharp(bytes).metadata();
      if (!meta.width || !meta.height) throw new Error('no dimensions');
      return true;
    } catch (err) {
      this.log.warn(`Invalid thumbnail for photo ${row.id}: ${String(err)}`);
      await this.setStatus(row.id, 'failed');
      await this.realtime.touch(row.eventId, 'rev');
      return false;
    }
  }

  /**
   * A video or voice note's true length, from the file. Time was reserved for the length the
   * phone reported: give back what it overstated, take what it understated (refusing the upload
   * if that goes past the person's limit). Files we can't read keep the reported length.
   */
  private async checkDuration(row: PhotoRow): Promise<number | null> {
    const kind = row.kind as 'video' | 'voice';
    const reported = row.durationMs ?? 0;
    const actual = await mediaDurationMs((start, end) => this.storage.readRange(row.storageKey, start, end), row.byteSize).catch(
      (err: unknown) => {
        this.log.warn(`Couldn't read the length of ${row.id}: ${String(err)}`);
        return null;
      },
    );
    if (actual === null) return reported;
    const delta = actual - reported;
    if (Math.abs(delta) <= DURATION_SLACK_MS) return actual;
    try {
      await this.events.reserveMediaTime(this.db, row.eventId, row.uploaderId, kind, delta, true);
    } catch (err) {
      // Longer than the time they have: refuse it and give back what was reserved.
      await this.events.reserveMediaTime(this.db, row.eventId, row.uploaderId, kind, -reported, true);
      await this.setStatus(row.id, 'failed');
      throw err;
    }
    return actual;
  }

  /**
   * Newest first, cursor-paginated. Guests see the shared album once it opens (approved, visible
   * photos) plus their own; the host sees everything, and can list the review queue and hidden ones.
   */
  async list(eventId: string, userId: string, cursor?: string, filter: PhotoListFilter = 'all', limit = PHOTO_PAGE_SIZE): Promise<Page<Photo>> {
    const { event, role } = await this.events.requireMember(eventId, userId);
    if ((filter === 'review' || filter === 'hidden') && role !== 'host') throw new ForbiddenException('Only the host can do that');

    const conditions: SQL[] = [visibleTo(event, role, userId)];
    if (filter === 'photographers') conditions.push(eq(eventMembers.role, 'photographer'));
    if (filter === 'guests') conditions.push(eq(eventMembers.role, 'member'));
    if (filter === 'mine') conditions.push(eq(photos.uploaderId, userId));
    if (filter === 'me') {
      // Photos with a face matching this person's opted-in selfie.
      const ids = await this.faces.matchingPhotoIds(eventId, userId);
      if (ids.length === 0) return { items: [], nextCursor: null };
      conditions.push(inArray(photos.id, ids));
    }
    if (filter === 'review') conditions.push(eq(photos.pendingReview, true));
    if (filter === 'hidden') conditions.push(eq(photos.visibility, 'hidden'));
    if (cursor) {
      const c = decodeCursor(cursor);
      conditions.push(or(lt(photos.createdAt, c.createdAt), and(eq(photos.createdAt, c.createdAt), lt(photos.id, c.id)))!);
    }

    const rows = await this.withExtras(userId)
      .where(and(...conditions))
      .orderBy(desc(photos.createdAt), desc(photos.id))
      .limit(limit + 1);

    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const urls = await this.storage.signedUrls(page.flatMap(({ p }) => fileKeys(p)));
    return {
      items: page.map(({ p, ...extras }) => this.toDto(p, extras, urls)),
      nextCursor: rows.length > limit && last ? encodeCursor(last.p) : null,
    };
  }

  /** Photos with their uploader's name and role, and likes as seen by `viewerId`. */
  private withExtras(viewerId: string) {
    return this.db
      .select({
        p: photos,
        uploaderName: users.name,
        uploaderRole: sql<EventRole>`coalesce(${eventMembers.role}, 'member')`,
        likeCount: sql<number>`(SELECT count(*)::int FROM ${photoLikes} WHERE ${photoLikes.photoId} = ${photos.id})`,
        likedByMe: sql<boolean>`EXISTS (SELECT 1 FROM ${photoLikes} WHERE ${photoLikes.photoId} = ${photos.id} AND ${photoLikes.userId} = ${viewerId})`,
        // Why it was reported, for the event's host only (empty for everyone else).
        reportReasons: sql<ReportReason[]>`coalesce((SELECT json_agg(DISTINCT ${photoReports.reason}) FROM ${photoReports}
          WHERE ${photoReports.photoId} = ${photos.id} AND ${photos.pendingReview}
          AND EXISTS (SELECT 1 FROM ${events} WHERE ${events.id} = ${photos.eventId} AND ${events.ownerId} = ${viewerId})), '[]'::json)`,
      })
      .from(photos)
      .innerJoin(users, eq(users.id, photos.uploaderId))
      .leftJoin(eventMembers, and(eq(eventMembers.eventId, photos.eventId), eq(eventMembers.userId, photos.uploaderId)));
  }

  private async dtoFor(row: PhotoRow, viewerId: string): Promise<Photo> {
    const [found] = await this.withExtras(viewerId).where(eq(photos.id, row.id)).limit(1);
    if (!found) throw new NotFoundException('Photo not found');
    const { p, ...extras } = found;
    const urls = await this.storage.signedUrls(fileKeys(p));
    return this.toDto(p, extras, urls);
  }

  /** Uploader can delete their own photo; the host can delete any. Soft delete, purged later. */
  async remove(photoId: string, userId: string) {
    const row = await this.findForUser(photoId, userId);
    const { role } = await this.events.requireMember(row.eventId, userId);
    if (row.uploaderId !== userId && role !== 'host') throw new ForbiddenException('You can only delete your own photos');
    await this.db.update(photos).set({ deletedAt: new Date() }).where(eq(photos.id, row.id));
    await this.realtime.touch(row.eventId, 'rev');
  }

  /** Host only: hide or unhide a photo, or approve a guest photo waiting for review. */
  async update(photoId: string, userId: string, input: UpdatePhotoInput): Promise<Photo> {
    const row = await this.findForUser(photoId, userId);
    await this.events.requireHost(row.eventId, userId);
    const [updated] = await this.db
      .update(photos)
      .set({
        ...(input.visibility && { visibility: input.visibility }),
        ...(input.approved && { pendingReview: false }),
      })
      .where(eq(photos.id, row.id))
      .returning();
    await this.realtime.touch(row.eventId, 'rev');
    return this.dtoFor(updated, userId);
  }

  /**
   * Signed link to the untouched original, as a file download. Guests can't save others' photos
   * when the host turned saving off; everyone can always save their own.
   */
  async downloadUrl(photoId: string, userId: string) {
    const row = await this.findForUser(photoId, userId);
    const { event, role } = await this.events.requireMember(row.eventId, userId);
    if (row.status !== 'ready' || !this.canSee(row, event, role, userId)) throw new NotFoundException('Photo not found');
    if (role !== 'host' && row.uploaderId !== userId && !event.allowDownloads) {
      throw forbidden('DOWNLOADS_OFF', 'The hosts turned off saving photos for this event');
    }
    const ext = row.storageKey.split('.').pop();
    return { url: await this.storage.presignDownload(row.storageKey, `eventshare-${row.id}.${ext}`) };
  }

  /** Like or unlike a photo you can see. */
  async setLiked(photoId: string, userId: string, liked: boolean): Promise<PhotoLikes> {
    const row = await this.findForUser(photoId, userId);
    const { event, role } = await this.events.requireMember(row.eventId, userId);
    if (row.status !== 'ready' || !this.canSee(row, event, role, userId)) throw new NotFoundException('Photo not found');
    if (liked) await this.db.insert(photoLikes).values({ photoId: row.id, userId }).onConflictDoNothing();
    else await this.db.delete(photoLikes).where(and(eq(photoLikes.photoId, row.id), eq(photoLikes.userId, userId)));
    const [[n], [mine]] = await Promise.all([
      this.db.select({ n: count() }).from(photoLikes).where(eq(photoLikes.photoId, row.id)),
      this.db.select({ n: count() }).from(photoLikes).where(and(eq(photoLikes.photoId, row.id), eq(photoLikes.userId, userId))),
    ]);
    return { likeCount: n?.n ?? 0, likedByMe: (mine?.n ?? 0) > 0 };
  }

  /**
   * Report a photo as objectionable (App Store rule 1.2). The reporter stops seeing it at once, it
   * goes back to the host's review queue (out of everyone else's album until approved), and
   * Klickers is emailed to act on it. Reporting the same photo again changes nothing.
   */
  async report(photoId: string, userId: string, reason: ReportReason): Promise<void> {
    const row = await this.findForUser(photoId, userId);
    const { event, role } = await this.events.requireMember(row.eventId, userId);
    if (row.uploaderId === userId) throw new BadRequestException("You can't report your own photo. You can delete it instead.");
    // Already reported (and so hidden from them now): nothing more to do.
    const before = await this.db.query.photoReports.findFirst({ where: and(eq(photoReports.photoId, row.id), eq(photoReports.reporterId, userId)), columns: { id: true } });
    if (before) return;
    if (row.status !== 'ready' || !this.canSee(row, event, role, userId)) throw new NotFoundException('Photo not found');

    const [saved] = await this.db
      .insert(photoReports)
      .values({ photoId: row.id, eventId: row.eventId, reporterId: userId, reason })
      .onConflictDoNothing()
      .returning({ id: photoReports.id });
    if (!saved) return;
    // The host's own photos have no one above them in the event: Klickers reviews those from the email.
    if (row.uploaderId !== event.ownerId) await this.db.update(photos).set({ pendingReview: true }).where(eq(photos.id, row.id));
    await this.realtime.touch(row.eventId, 'rev');

    const people = await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [row.uploaderId, userId]));
    const nameOf = (id: string) => people.find((u) => u.id === id)?.name ?? 'Unknown';
    const key = row.previewKey ?? row.thumbKey ?? row.storageKey;
    void this.mail.photoReport({
      reason: REPORT_REASON_LABEL[reason],
      eventId: event.id,
      eventName: event.name,
      photoId: row.id,
      kind: row.kind,
      uploaderId: row.uploaderId,
      uploaderName: nameOf(row.uploaderId),
      reporterId: userId,
      reporterName: nameOf(userId),
      link: await this.storage.presignDownload(key).catch(() => null),
    });
  }

  /** The same rule as visibleTo(), for one photo. */
  private canSee(row: PhotoRow, event: { albumOpensAt: Date | null }, role: EventRole, userId: string) {
    if (role === 'host') return true;
    if (row.visibility !== 'visible') return false;
    return row.uploaderId === userId || (!row.pendingReview && albumOpen(event, role));
  }

  private async findForUser(photoId: string, userId: string) {
    const row = await this.db.query.photos.findFirst({ where: and(eq(photos.id, photoId), isNull(photos.deletedAt)) });
    if (!row) throw new NotFoundException('Photo not found');
    await this.events.requireMember(row.eventId, userId);
    return row;
  }

  private async setStatus(id: string, status: PhotoRow['status']) {
    await this.db.update(photos).set({ status }).where(eq(photos.id, id));
  }

  private toDto(row: PhotoRow, extras: PhotoExtras, urls: Map<string, string>): Photo {
    const ready = row.status === 'ready';
    const thumbUrl = ready && row.thumbKey ? (urls.get(row.thumbKey) ?? null) : null;
    const previewUrl = ready && row.previewKey ? (urls.get(row.previewKey) ?? null) : null;
    const url = ready ? (urls.get(row.storageKey) ?? null) : null;
    return {
      id: row.id,
      eventId: row.eventId,
      uploader: { id: row.uploaderId, name: extras.uploaderName, role: extras.uploaderRole },
      status: row.status,
      visibility: row.visibility,
      pendingReview: row.pendingReview,
      ...(extras.reportReasons.length > 0 && { reportReasons: extras.reportReasons }),
      prompt: row.prompt,
      likeCount: Number(extras.likeCount),
      likedByMe: Boolean(extras.likedByMe),
      width: row.width,
      height: row.height,
      takenAt: row.takenAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      kind: row.kind,
      durationMs: row.durationMs,
      thumbUrl,
      previewUrl,
      url,
    };
  }
}
