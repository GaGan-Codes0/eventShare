/**
 * Core flow, end to end, against the local stack (`docker compose up -d` + apps/api/.env with
 * AUTH_DEV_BYPASS=true): create → join → upload → gallery → permissions.
 */
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PLANS, upgradeProductId, type PlanId } from '@eventshare/shared';
import { eq } from 'drizzle-orm';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import sharp from 'sharp';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { WebSocket } from 'ws';

import { AppModule } from './../src/app.module.js';
import { ENV, loadEnv } from './../src/config/env.js';
import { DB, type Db } from './../src/db/db.module.js';
import { events as eventsTable, users as usersTable } from './../src/db/schema.js';
import { RemindersService } from './../src/notifications/reminders.service.js';
import { MailService } from './../src/mail/mail.service.js';
import { PhotosService } from './../src/photos/photos.service.js';
import { RevenueCatService, type VerifiedPurchase } from './../src/purchases/revenuecat.service.js';
import { RealtimeGateway } from './../src/realtime/realtime.gateway.js';
import { StorageService } from './../src/storage/storage.service.js';

describe('core flow (e2e)', () => {
  let app: INestApplication<App>;
  const run = randomUUID().slice(0, 8);
  const host = `host${run}`;
  const guest = `guest${run}`;
  const outsider = `out${run}`;
  const as = (user: string) => ({ 'x-dev-user': user });

  let original: Buffer;
  let thumb: Buffer;

  /**
   * Stands in for RevenueCat (the app store's record of payments): the payments each test host
   * has made. Everything after that is the real upgrade path, which checks the payment is this
   * host's, for this exact move, and spends it once.
   */
  const payments = new Map<string, VerifiedPurchase[]>();
  const store = {
    purchases: async (userId: string) => payments.get(userId) ?? [],
    findPurchase: async (userId: string, productId: string, transactionId: string) =>
      (payments.get(userId) ?? []).find((p) => p.productId === productId && p.transactionId === transactionId) ?? null,
  };
  /** The host buys a bigger package for the event in the app, and the app hands the payment to the API. */
  const upgrade = async (who: Record<string, string>, eventId: string, plan: PlanId) => {
    const http = () => request(app.getHttpServer());
    const userId = (await http().get('/me').set(who).expect(200)).body.id as string;
    const from = (await http().get(`/events/${eventId}`).set(who).expect(200)).body.plan as PlanId;
    const transactionId = `test-${randomUUID()}`;
    const paid = { transactionId, productId: upgradeProductId(from, plan), store: 'test_store', sandbox: true, purchasedAt: new Date() };
    payments.set(userId, [...(payments.get(userId) ?? []), paid]);
    const res = await http().post(`/events/${eventId}/plan`).set(who).send({ plan, transactionId }).expect(200);
    expect(res.body.plan).toBe(plan);
    return { ...res.body, transactionId } as { plan: PlanId; transactionId: string };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RevenueCatService)
      .useValue(store)
      // As in production: no free upgrades, whatever the local .env says.
      .overrideProvider(ENV)
      .useFactory({ factory: () => ({ ...loadEnv(), PLAN_SELF_UPGRADE: false }) })
      .compile();
    app = moduleRef.createNestApplication();
    app.get(RealtimeGateway).attach(app.getHttpServer() as unknown as Server);
    await app.listen(0);
    original = await sharp({ create: { width: 2000, height: 1500, channels: 3, background: '#385447' } })
      .jpeg({ quality: 95 })
      .toBuffer();
    thumb = await sharp(original).resize(720).jpeg({ quality: 80 }).toBuffer();
  });

  afterAll(async () => {
    await app.close();
  });

  it('shares photos between members, untouched, and enforces permissions', async () => {
    const http = () => request(app.getHttpServer());

    const created = await http().post('/events').set(as(host)).send({ name: 'Riya & Arjun', location: 'Jaipur' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    expect(created.body.role).toBe('host');

    // Not a member yet: the event is invisible.
    await http().get(`/events/${eventId}`).set(as(guest)).expect(404);

    const preview = await http().get(`/join/${joinCode}`).set(as(guest)).expect(200);
    expect(preview.body).toMatchObject({ name: 'Riya & Arjun', memberCount: 1, membership: null });
    // The host scanning their own code is told they're already in it.
    expect((await http().get(`/join/${joinCode}`).set(as(host)).expect(200)).body.membership).toEqual({ eventId, role: 'host' });

    // Codes are 6 digits; spaces and dashes don't matter.
    expect(joinCode).toMatch(/^\d{6}$/);
    const loose = `${joinCode.slice(0, 3)} ${joinCode.slice(3)}`;
    const joined = await http().post('/join').set(as(guest)).send({ code: loose }).expect(201);
    expect(joined.body).toMatchObject({ role: 'member', memberCount: 2 });
    expect((await http().get(`/join/${joinCode}`).set(as(guest)).expect(200)).body.membership).toEqual({ eventId, role: 'member' });
    // Joining again changes nothing: same membership, same count.
    expect((await http().post('/join').set(as(guest)).send({ code: joinCode }).expect(201)).body).toMatchObject({ role: 'member', memberCount: 2 });

    // Upload: ticket → PUT both files straight to storage → complete.
    const clientUploadId = randomUUID();
    const body = { clientUploadId, contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length };
    const ticket = await http().post(`/events/${eventId}/photos/uploads`).set(as(guest)).send(body).expect(201);
    const { photoId } = ticket.body as { photoId: string };

    await http().post(`/photos/${photoId}/complete`).set(as(guest)).expect(400); // nothing uploaded yet
    for (const [target, bytes] of [
      [ticket.body.original, original],
      [ticket.body.thumb, thumb],
    ] as const) {
      const res = await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      expect(res.status).toBe(200);
    }
    const done = await http().post(`/photos/${photoId}/complete`).set(as(guest)).expect(201);
    expect(done.body.status).toBe('ready');

    // Retrying the same upload is a no-op.
    const retry = await http().post(`/events/${eventId}/photos/uploads`).set(as(guest)).send(body).expect(201);
    expect(retry.body).toMatchObject({ photoId, original: null, thumb: null });

    // The host sees it, and the original comes back byte-for-byte.
    const gallery = await http().get(`/events/${eventId}/photos`).set(as(host)).expect(200);
    expect(gallery.body.items).toHaveLength(1);
    const downloaded = Buffer.from(await (await fetch(gallery.body.items[0].url)).arrayBuffer());
    expect(downloaded.equals(original)).toBe(true);

    // The newest photo is the event's cover in everyone's events list.
    const listed = (await http().get('/events').set(as(guest))).body.find((e: { id: string }) => e.id === eventId);
    const cover = Buffer.from(await (await fetch(listed.coverUrl)).arrayBuffer());
    expect(cover.equals(thumb)).toBe(true);

    // Outsiders and guests are kept in their lane.
    await http().get(`/events/${eventId}/photos`).set(as(outsider)).expect(404);
    await http().patch(`/photos/${photoId}`).set(as(guest)).send({ visibility: 'hidden' }).expect(403);

    // Host hides it: guests stop seeing it, the host still does.
    await http().patch(`/photos/${photoId}`).set(as(host)).send({ visibility: 'hidden' }).expect(200);
    expect((await http().get(`/events/${eventId}/photos`).set(as(guest))).body.items).toHaveLength(0);
    expect((await http().get(`/events/${eventId}/photos`).set(as(host))).body.items).toHaveLength(1);
    // A hidden photo never becomes the event's cover.
    const hiddenCover = (await http().get('/events').set(as(host))).body.find((e: { id: string }) => e.id === eventId);
    expect(hiddenCover.coverUrl).toBeNull();

    // Host removes the guest: access gone, and the code no longer lets them back in.
    const guestId = (await http().get('/me').set(as(guest))).body.id as string;
    await http().delete(`/events/${eventId}/members/${guestId}`).set(as(host)).expect(204);
    await http().get(`/events/${eventId}/photos`).set(as(guest)).expect(404);
    await http().post('/join').set(as(guest)).send({ code: joinCode }).expect(403);
  });

  it('caps photos per role and lets the host make a guest the photographer', async () => {
    const http = () => request(app.getHttpServer());
    const host2 = `host2${run}`;
    const shooter = `shoot${run}`;
    let eventId = '';
    const startUpload = (user: string, clientUploadId = randomUUID()) =>
      http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(user))
        .send({ clientUploadId, contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length });

    await http().post('/events').set(as(host2)).send({ name: 'Sangeet', guestPhotoLimit: 30 }).expect(400);
    // A new event starts on Free: 10 shots per guest whatever was asked for, and the host has 1,000.
    const created = await http().post('/events').set(as(host2)).send({ name: 'Sangeet', guestPhotoLimit: 24 }).expect(201);
    eventId = created.body.id;
    expect(created.body).toMatchObject({ plan: 'free', guestPhotoLimit: 10, photoLimit: 1000, photosUsed: 0 });

    // Only the host changes the guest allowance, only to 10, 24, 36 or 50, and only as far as the package goes.
    const joined = await http().post('/join').set(as(shooter)).send({ code: created.body.joinCode }).expect(201);
    expect(joined.body).toMatchObject({ role: 'member', photoLimit: 10 });
    await http().patch(`/events/${eventId}`).set(as(shooter)).send({ guestPhotoLimit: 36 }).expect(403);
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ guestPhotoLimit: 40 }).expect(400);
    const tooMany = await http().patch(`/events/${eventId}`).set(as(host2)).send({ guestPhotoLimit: 24 }).expect(403);
    expect(tooMany.body).toMatchObject({ code: 'PLAN_REQUIRED', message: 'Party includes 24 shots per guest. Upgrade this event to use it.' });
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ guestPhotoLimit: 10 }).expect(200);

    // 8 photos, then 5 at once with 2 slots left: exactly 2 get through.
    for (let i = 0; i < 8; i++) await startUpload(shooter).expect(201);
    const burst = await Promise.all(Array.from({ length: 5 }, () => startUpload(shooter)));
    expect(burst.map((r) => r.status).sort((a, b) => a - b)).toEqual([201, 201, 403, 403, 403]);
    expect(burst.find((r) => r.status === 403)!.body).toMatchObject({
      code: 'PHOTO_LIMIT_REACHED',
      message: "You've used all 10 of your photos for this event",
    });

    // Upgrading: only the host, only with a payment for this move, and never back down.
    await http().post(`/events/${eventId}/plan`).set(as(shooter)).send({ plan: 'party' }).expect(403);
    await http().post(`/events/${eventId}/plan`).set(as(host2)).send({ plan: 'party' }).expect(403); // no payment
    await http().post(`/events/${eventId}/plan`).set(as(host2)).send({ plan: 'party', transactionId: `fake-${run}` }).expect(400);
    const party = await upgrade(as(host2), eventId, 'party');
    // One payment upgrades one event.
    const other = await http().post('/events').set(as(host2)).send({ name: 'Mehndi' }).expect(201);
    await http().post(`/events/${other.body.id}/plan`).set(as(host2)).send({ plan: 'party', transactionId: party.transactionId }).expect(409);
    await http().post(`/events/${eventId}/plan`).set(as(host2)).send({ plan: 'free' }).expect(400);

    // A photo that already has its slot can still be retried at the limit; a new one can't.
    const kept = randomUUID();
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ guestPhotoLimit: 24 }).expect(200);
    await startUpload(shooter, kept).expect(201);
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ guestPhotoLimit: 10 }).expect(200);
    await startUpload(shooter, kept).expect(201);
    await startUpload(shooter).expect(403);

    // Promoted to photographer: the package's photographer allowance (500 on Party), listed right after the host.
    const shooterId = (await http().get('/me').set(as(shooter))).body.id as string;
    const hostId = (await http().get('/me').set(as(host2))).body.id as string;
    await http().patch(`/events/${eventId}/members/${shooterId}`).set(as(shooter)).send({ role: 'photographer' }).expect(403);
    await http().patch(`/events/${eventId}/members/${hostId}`).set(as(host2)).send({ role: 'member' }).expect(404);
    await http().patch(`/events/${eventId}/members/${shooterId}`).set(as(host2)).send({ role: 'host' }).expect(400);
    const promoted = await http()
      .patch(`/events/${eventId}/members/${shooterId}`)
      .set(as(host2))
      .send({ role: 'photographer' })
      .expect(200);
    expect(promoted.body).toMatchObject({ role: 'photographer', photosUsed: 11 });
    await startUpload(shooter).expect(201);
    const asShooter = await http().get(`/events/${eventId}`).set(as(shooter)).expect(200);
    expect(asShooter.body).toMatchObject({ role: 'photographer', photoLimit: 500, photosUsed: 12 });
    const members = await http().get(`/events/${eventId}/members`).set(as(host2)).expect(200);
    expect(members.body.map((m: { role: string }) => m.role)).toEqual(['host', 'photographer']);

    // Photographers still can't moderate other people's photos.
    const hostPhoto = await startUpload(host2).expect(201);
    await http().patch(`/photos/${hostPhoto.body.photoId}`).set(as(shooter)).send({ visibility: 'hidden' }).expect(403);
    await http().delete(`/photos/${hostPhoto.body.photoId}`).set(as(shooter)).expect(403);

    // Back to guest: already over the guest allowance, so no more photos.
    await http().patch(`/events/${eventId}/members/${shooterId}`).set(as(host2)).send({ role: 'member' }).expect(200);
    await startUpload(shooter).expect(403);

    // The host's theme reaches guests and the join preview; guests can't change it.
    expect(created.body.theme).toBeNull();
    const theme = { preset: 'blush', accent: '#a2475e', fonts: 'romantic', frame: 'polaroid' };
    await http().patch(`/events/${eventId}`).set(as(shooter)).send({ theme }).expect(403);
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ theme: { ...theme, accent: 'pink' } }).expect(400);
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ theme: { ...theme, frame: 'neon' } }).expect(400);
    // Their own colours come with every paid package (Mehndi is still free); the logo (below) with Branded.
    const ownLook = await http().patch(`/events/${other.body.id}`).set(as(host2)).send({ theme }).expect(403);
    expect(ownLook.body.code).toBe('PLAN_REQUIRED');
    await http().patch(`/events/${other.body.id}`).set(as(host2)).send({ theme: { ...theme, accent: null, background: '#101210' } }).expect(403);
    await http().patch(`/events/${other.body.id}`).set(as(host2)).send({ theme: { ...theme, accent: null } }).expect(200);
    const themed = await http().patch(`/events/${eventId}`).set(as(host2)).send({ theme }).expect(200);
    expect(themed.body.theme).toEqual({ ...theme, accent: '#A2475E' });
    expect((await http().get(`/events/${eventId}`).set(as(shooter))).body.theme).toEqual(themed.body.theme);
    expect((await http().get(`/join/${created.body.joinCode}`).set(as(`late${run}`))).body.theme).toEqual(themed.body.theme);
    // All three colours; each event keeps one set on the host's profile (its latest), newest first.
    const three = { ...theme, accent: '#0E7A70', background: '#fff8ec', text: '#3b2413' };
    const recoloured = await http().patch(`/events/${eventId}`).set(as(host2)).send({ theme: three }).expect(200);
    expect(recoloured.body.theme).toMatchObject({ accent: '#0E7A70', background: '#FFF8EC', text: '#3B2413' });
    const me = await http().get('/me').set(as(host2)).expect(200);
    expect(me.body.savedColors).toEqual([{ accent: '#0E7A70', background: '#FFF8EC', text: '#3B2413', eventId }]);
    // Using saved colours on another event still needs that event to be on a paid package.
    await http().patch(`/events/${other.body.id}`).set(as(host2)).send({ theme: three }).expect(403);
    await upgrade(as(host2), eventId, 'branded'); // pays only the difference from Party
    const reset = await http().patch(`/events/${eventId}`).set(as(host2)).send({ theme: null }).expect(200);
    expect(reset.body.theme).toBeNull();

    // The host's poster replaces the newest photo as the cover; only real, uploaded images of this event count.
    const png = await sharp({ create: { width: 400, height: 400, channels: 4, background: '#A2475E' } }).png().toBuffer();
    const image = { kind: 'poster', contentType: 'image/png', byteSize: png.length };
    await http().post(`/events/${eventId}/images`).set(as(shooter)).send(image).expect(403);
    await http().post(`/events/${eventId}/images`).set(as(host2)).send({ ...image, byteSize: 16 * 1024 * 1024 }).expect(400);
    const poster = await http().post(`/events/${eventId}/images`).set(as(host2)).send(image).expect(201);
    expect(poster.body.key).toMatch(new RegExp(`^events/${eventId}/poster/.+\\.png$`));
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ posterKey: poster.body.key }).expect(400); // not uploaded yet
    const put = await fetch(poster.body.upload.url, { method: 'PUT', headers: poster.body.upload.headers, body: new Uint8Array(png) });
    expect(put.status).toBe(200);
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ logoKey: poster.body.key }).expect(400); // a poster isn't a logo
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ posterKey: `events/${randomUUID()}/poster/x.png` }).expect(400);
    const withPoster = await http().patch(`/events/${eventId}`).set(as(host2)).send({ posterKey: poster.body.key }).expect(200);
    // Replacing the poster deletes the old picture from storage (in the background).
    const second = await http().post(`/events/${eventId}/images`).set(as(host2)).send(image).expect(201);
    await fetch(second.body.upload.url, { method: 'PUT', headers: second.body.upload.headers, body: new Uint8Array(png) });
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ posterKey: second.body.key }).expect(200);
    const storage = app.get(StorageService);
    for (let i = 0; i < 20 && (await storage.head(poster.body.key)); i++) await new Promise((done) => setTimeout(done, 100));
    expect(await storage.head(poster.body.key)).toBeNull();
    expect(await storage.head(second.body.key)).not.toBeNull();
    expect(withPoster.body.posterUrl).toContain('/poster/');
    expect(withPoster.body.coverUrl).toContain('/poster/');
    expect((await http().get(`/join/${created.body.joinCode}`).set(as(`late${run}`))).body.posterUrl).toContain('/poster/');
    const fake = await http().post(`/events/${eventId}/images`).set(as(host2)).send({ ...image, kind: 'logo', byteSize: 5 }).expect(201);
    await fetch(fake.body.upload.url, { method: 'PUT', headers: fake.body.upload.headers, body: new TextEncoder().encode('hello') });
    await http().patch(`/events/${eventId}`).set(as(host2)).send({ logoKey: fake.body.key }).expect(400); // not an image
    const cleared = await http().patch(`/events/${eventId}`).set(as(host2)).send({ posterKey: null }).expect(200);
    expect(cleared.body).toMatchObject({ posterUrl: null, logoUrl: null });
    expect(cleared.body.coverUrl).toBeNull(); // no finished photos in this event to fall back on
  });

  it('applies the host rules: names, review, reveal, camera roll, saving, likes, photographer slots', async () => {
    const http = () => request(app.getHttpServer());
    const h = `wedhost${run}`;
    const g1 = `wedg1${run}`;
    const g2 = `wedg2${run}`;
    let eventId = '';
    /** Ticket → PUT both files → complete. Returns the photo id. */
    const upload = async (user: string, extra: Record<string, unknown> = {}) => {
      const ticket = await http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(user))
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length, ...extra })
        .expect(201);
      for (const [target, bytes] of [
        [ticket.body.original, original],
        [ticket.body.thumb, thumb],
      ] as const) {
        await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      }
      await http().post(`/photos/${ticket.body.photoId}/complete`).set(as(user)).expect(201);
      return ticket.body.photoId as string;
    };
    const album = async (user: string, filter = 'all') =>
      ((await http().get(`/events/${eventId}/photos?filter=${filter}`).set(as(user)).expect(200)).body.items as { id: string }[]).map((p) => p.id);

    // A wedding is named after the couple; without both names it's refused.
    await http().post('/events').set(as(h)).send({ type: 'wedding', partner1: 'Bride' }).expect(400);
    const created = await http()
      .post('/events')
      .set(as(h))
      .send({ type: 'wedding', partner1: 'Bride', partner2: 'Groom', tagline: 'Shoot everything.', prompts: ['The first look'] })
      .expect(201);
    eventId = created.body.id;
    expect(created.body).toMatchObject({
      name: 'Bride & Groom',
      type: 'wedding',
      joiner: '&',
      plan: 'free',
      guestPhotoLimit: 10, // Free's most; more shots come with a bigger package
      revealMode: 'live',
      albumOpen: true,
      requireReview: false,
      allowDownloads: true,
      allowLibraryUploads: true,
      dateStamp: true,
      filter: 'natural',
      prompts: ['The first look'],
    });
    const renamed = await http().patch(`/events/${eventId}`).set(as(h)).send({ joiner: 'and', filter: 'golden' }).expect(200);
    expect(renamed.body).toMatchObject({ name: 'Bride and Groom', filter: 'golden' });
    await http().post('/join').set(as(g1)).send({ code: created.body.joinCode }).expect(201);
    await http().post('/join').set(as(g2)).send({ code: created.body.joinCode }).expect(201);

    // Review, 3 photographers and Download all need Branded: refused on Free, then the host upgrades.
    const review = await http().patch(`/events/${eventId}`).set(as(h)).send({ requireReview: true }).expect(403);
    expect(review.body.code).toBe('PLAN_REQUIRED');
    await upgrade(as(h), eventId, 'branded');

    // No limit isn't offered in any package any more; 50 is the most.
    expect((await http().patch(`/events/${eventId}`).set(as(h)).send({ guestPhotoLimit: null }).expect(403)).body.code).toBe('PLAN_REQUIRED');
    const most = await http().patch(`/events/${eventId}`).set(as(h)).send({ guestPhotoLimit: 50 }).expect(200);
    expect(most.body.guestPhotoLimit).toBe(50);
    expect((await http().get(`/events/${eventId}`).set(as(g1))).body.photoLimit).toBe(50);

    // Review first: a guest's photo waits for the host; its taker still sees it, others don't.
    await http().patch(`/events/${eventId}`).set(as(h)).send({ requireReview: true }).expect(200);
    const waiting = await upload(g1, { prompt: 'The first look' });
    expect(await album(g1)).toContain(waiting);
    expect(await album(g2)).not.toContain(waiting);
    expect(await album(h, 'review')).toEqual([waiting]);
    await http().get(`/events/${eventId}/photos?filter=review`).set(as(g1)).expect(403);
    expect((await http().get(`/events/${eventId}`).set(as(h))).body.pendingReviewCount).toBe(1);
    await http().patch(`/photos/${waiting}`).set(as(g1)).send({ approved: true }).expect(403);
    const approved = await http().patch(`/photos/${waiting}`).set(as(h)).send({ approved: true }).expect(200);
    expect(approved.body).toMatchObject({ pendingReview: false, prompt: 'The first look', uploader: { role: 'member' } });
    expect(await album(g2)).toContain(waiting);

    // Album opens later: until then guests see only their own photos.
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const locked = await http().patch(`/events/${eventId}`).set(as(h)).send({ revealMode: 'morning', albumOpensAt: later }).expect(200);
    expect(locked.body.albumOpen).toBe(true); // the host always sees it
    expect((await http().get(`/events/${eventId}`).set(as(g2))).body.albumOpen).toBe(false);
    expect(await album(g2)).toEqual([]);
    expect(await album(g1)).toEqual([waiting]);
    await http().get(`/photos/${waiting}/download`).set(as(g2)).expect(404);
    await http().patch(`/events/${eventId}`).set(as(h)).send({ revealMode: 'live' }).expect(200);
    expect(await album(g2)).toContain(waiting);

    // Camera roll off: guests can only shoot with the camera.
    await http().patch(`/events/${eventId}`).set(as(h)).send({ allowLibraryUploads: false, requireReview: false }).expect(200);
    const blocked = await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(g2))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length, source: 'library' })
      .expect(403);
    expect(blocked.body.code).toBe('LIBRARY_UPLOADS_OFF');
    const own = await upload(g2);

    // Saving off: guests can't save others' photos, but can save their own; the host always can.
    await http().patch(`/events/${eventId}`).set(as(h)).send({ allowDownloads: false }).expect(200);
    expect((await http().get(`/photos/${waiting}/download`).set(as(g2)).expect(403)).body.code).toBe('DOWNLOADS_OFF');
    await http().get(`/photos/${own}/download`).set(as(g2)).expect(200);
    await http().get(`/photos/${waiting}/download`).set(as(h)).expect(200);

    // Likes: one per person.
    await http().put(`/photos/${waiting}/like`).set(as(g2)).expect(200);
    expect((await http().put(`/photos/${waiting}/like`).set(as(h)).expect(200)).body).toEqual({ likeCount: 2, likedByMe: true });
    expect((await http().delete(`/photos/${waiting}/like`).set(as(h)).expect(200)).body).toEqual({ likeCount: 1, likedByMe: false });
    const listed = (await http().get(`/events/${eventId}/photos`).set(as(g2))).body.items.find((p: { id: string }) => p.id === waiting);
    expect(listed).toMatchObject({ likeCount: 1, likedByMe: true });

    // At most 3 photographers.
    const ids: string[] = [];
    for (const u of ['ph1', 'ph2', 'ph3', 'ph4'].map((n) => `${n}${run}`)) {
      await http().post('/join').set(as(u)).send({ code: created.body.joinCode }).expect(201);
      ids.push((await http().get('/me').set(as(u))).body.id);
    }
    for (const id of ids.slice(0, 3)) await http().patch(`/events/${eventId}/members/${id}`).set(as(h)).send({ role: 'photographer' }).expect(200);
    const full = await http().patch(`/events/${eventId}/members/${ids[3]}`).set(as(h)).send({ role: 'photographer' }).expect(409);
    expect(full.body.code).toBe('PHOTOGRAPHER_SLOTS_FULL');
    const preview = await http().get(`/join/${created.body.joinCode}`).set(as(`late2${run}`)).expect(200);
    expect(preview.body).toMatchObject({ name: 'Bride and Groom', type: 'wedding', tagline: 'Shoot everything.', guestPhotoLimit: 50 });
    expect(preview.body.photographers).toHaveLength(3);
    expect(await album(g2, 'photographers')).toEqual([]);
    expect(await album(g2, 'guests')).toEqual(expect.arrayContaining([waiting, own]));
    expect(await album(g2, 'mine')).toEqual([own]);

    // Download all: host only; originals in a ZIP with a folder per person.
    await http().get(`/events/${eventId}/archive`).set(as(g2)).expect(403);
    const summary = await http().get(`/events/${eventId}/archive`).set(as(h)).expect(200);
    expect(summary.body.all.count).toBe(2);
    expect(summary.body.all.bytes).toBe(2 * original.length);
    expect(summary.body.photographers.count).toBe(0);
    await http().post(`/events/${eventId}/archive`).set(as(h)).send({ scope: 'photographers' }).expect(404);
    // Built in the background: ask until it's ready.
    const ready = async () => {
      for (let i = 0; i < 50; i++) {
        const res = await http().post(`/events/${eventId}/archive`).set(as(h)).send({ scope: 'all' }).expect(201);
        if (res.body.status === 'ready') return res.body as { url: string; count: number; bytes: number };
        expect(res.body.status).toBe('building');
        await new Promise((done) => setTimeout(done, 200));
      }
      throw new Error('ZIP never got ready');
    };
    const zipKey = (url: string) => new URL(url).pathname;
    const archive = await ready();
    expect(archive).toMatchObject({ count: 2, bytes: 2 * original.length });
    const zip = Buffer.from(await (await fetch(archive.url)).arrayBuffer());
    expect(zip.subarray(0, 2).toString()).toBe('PK');
    expect(zip.length).toBeGreaterThan(2 * original.length); // stored, not recompressed
    expect(zip.includes(Buffer.from(`Wedg1${run}/001 `))).toBe(true); // dev users are named after their handle
    expect(zip.includes(original)).toBe(true); // the original's bytes, untouched

    // Photos unchanged: the same ZIP again. A new photo: a new ZIP, and the old one is deleted.
    expect(zipKey((await ready()).url)).toBe(zipKey(archive.url));
    await upload(g1);
    const after = await ready();
    expect(after.count).toBe(3);
    expect(zipKey(after.url)).not.toBe(zipKey(archive.url));
    const storage = app.get(StorageService);
    const oldKey = decodeURIComponent(zipKey(archive.url)).replace(/^\/[^/]+\//, ''); // drop the bucket
    for (let i = 0; i < 20 && (await storage.head(oldKey)); i++) await new Promise((done) => setTimeout(done, 100));
    expect(await storage.head(oldKey)).toBeNull();
  });

  it('signs up and logs in with email + password', async () => {
    const http = () => request(app.getHttpServer());
    const email = `Riya.${run}@Example.com`;
    const password = 'correct horse battery';

    const signup = await http().post('/auth/signup').send({ name: 'Riya Sharma', email, password }).expect(201);
    expect(signup.body.user).toMatchObject({ name: 'Riya Sharma', email: email.toLowerCase() });
    expect(JSON.stringify(signup.body)).not.toContain('argon2'); // the hash never leaves the server

    // The token works on protected routes.
    const me = await http().get('/me').set('Authorization', `Bearer ${signup.body.token}`).expect(200);
    expect(me.body).toMatchObject({ id: signup.body.user.id, emailHidden: false, needsProfile: false });

    // Edit profile: the name changes; a visible sign-in email stays (it's how they sign in), whatever is sent.
    const bearer = { Authorization: `Bearer ${signup.body.token}` };
    const edited = await http().patch('/me').set(bearer).send({ name: '  Riya S. ', email: `other${run}@example.com` }).expect(200);
    expect(edited.body).toMatchObject({ name: 'Riya S.', email: email.toLowerCase() });
    await http().patch('/me').set(bearer).send({ name: '' }).expect(400);
    await http().patch('/me').set(bearer).send({ name: 'Riya', email: 'not an email' }).expect(400);
    await http().patch('/me').send({ name: 'Nobody' }).expect(401);

    // One account per email (case-insensitive).
    await http().post('/auth/signup').send({ name: 'Copy', email: email.toUpperCase(), password }).expect(409);
    await http().post('/auth/signup').send({ name: 'Short', email: `s${run}@example.com`, password: 'short' }).expect(400);

    const login = await http().post('/auth/login').send({ email: email.toLowerCase(), password }).expect(200);
    expect(login.body.user.id).toBe(signup.body.user.id);

    // Wrong password and unknown email get the same answer.
    const wrong = await http().post('/auth/login').send({ email, password: 'nope nope nope' }).expect(401);
    const unknown = await http().post('/auth/login').send({ email: `nobody${run}@example.com`, password }).expect(401);
    expect(wrong.body.message).toBe(unknown.body.message);

    // Tampered or garbage tokens are rejected.
    const tampered = `${login.body.token.slice(0, -4)}AAAA`;
    await http().get('/me').set('Authorization', `Bearer ${tampered}`).expect(401);
    await http().get('/me').set('Authorization', 'Bearer abc.def.ghi').expect(401);
  });

  it('invites photographers by email: slots, joining as photographer, cancelling', async () => {
    const http = () => request(app.getHttpServer());
    const password = 'correct horse battery';
    const account = async (name: string) => {
      const email = `${name.toLowerCase()}.${run}@example.com`;
      const res = await http().post('/auth/signup').send({ name, email, password }).expect(201);
      return { email, auth: { Authorization: `Bearer ${res.body.token}` } };
    };
    const kabir = await account('Kabir'); // invited before he has joined
    const meera = await account('Meera'); // already a guest when invited

    const created = await http().post('/events').set(as(host)).send({ name: 'Invite test', location: 'Goa' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    const invites = `/events/${eventId}/photographer-invites`;
    const slots = async () => (await http().get(`/events/${eventId}`).set(as(host)).expect(200)).body.photographerCount as number;

    // Invite by email (stored lowercased); it takes a slot at once.
    const first = await http().post(invites).set(as(host)).send({ name: 'Kabir', email: kabir.email.toUpperCase() }).expect(201);
    // No mail service in tests: the invite holds, marked as not emailed.
    expect(first.body).toMatchObject({ status: 'invited', invite: { name: 'Kabir', email: kabir.email, emailed: false } });
    expect(await slots()).toBe(1);
    await http().post(invites).set(as(host)).send({ name: 'Kabir again', email: kabir.email }).expect(409);
    await http().post(invites).set(as(host)).send({ name: 'No email', email: 'not-an-email' }).expect(400);

    // Free has one photographer slot, and Kabir's invite holds it.
    await http().post('/join').set(meera.auth).send({ code: joinCode }).expect(201);
    const freeFull = await http().post(invites).set(as(host)).send({ name: 'Meera', email: meera.email }).expect(409);
    expect(freeFull.body).toMatchObject({
      code: 'PHOTOGRAPHER_SLOTS_FULL',
      message: 'The photographer slot is taken. Remove one first, or upgrade to Celebration for 2.',
    });
    await upgrade(as(host), eventId, 'branded'); // 3 slots

    // Someone already in the event becomes the photographer straight away.
    const second = await http().post(invites).set(as(host)).send({ name: 'Meera', email: meera.email }).expect(201);
    expect(second.body).toMatchObject({ status: 'joined', member: { name: 'Meera', role: 'photographer' } });
    expect(await slots()).toBe(2);

    // The third slot can be an invite too; a fourth is refused until one frees up.
    const third = await http().post(invites).set(as(host)).send({ name: 'Ishita', email: `ishita.${run}@example.com` }).expect(201);
    const full = await http().post(invites).set(as(host)).send({ name: 'Farhan', email: `farhan.${run}@example.com` }).expect(409);
    expect(full.body.code).toBe('PHOTOGRAPHER_SLOTS_FULL');
    await http().delete(`${invites}/${third.body.invite.id}`).set(as(host)).expect(204);
    await http().delete(`${invites}/${third.body.invite.id}`).set(as(host)).expect(404);
    expect(await slots()).toBe(2);

    // Only the host manages invites.
    await http().get(invites).set(meera.auth).expect(403);
    const open = await http().get(invites).set(as(host)).expect(200);
    expect(open.body.map((i: { email: string }) => i.email)).toEqual([kabir.email]);

    // Kabir joins with the code and comes in as the photographer; his invite is used up.
    const joined = await http().post('/join').set(kabir.auth).send({ code: joinCode }).expect(201);
    expect(joined.body.role).toBe('photographer');
    expect((await http().get(invites).set(as(host)).expect(200)).body).toEqual([]);
    expect(await slots()).toBe(2);

    // The host sees members' emails; guests don't.
    const forHost = await http().get(`/events/${eventId}/members`).set(as(host)).expect(200);
    expect(forHost.body.find((m: { name: string }) => m.name === 'Kabir')).toMatchObject({ role: 'photographer', email: kabir.email });
    const forMeera = await http().get(`/events/${eventId}/members`).set(meera.auth).expect(200);
    expect(forMeera.body.every((m: { email?: string }) => m.email === undefined)).toBe(true);
  });

  it('shows photographer invites on the invited person\'s home screen, to accept or decline', async () => {
    const http = () => request(app.getHttpServer());
    const account = async (name: string) => {
      const email = `${name.toLowerCase()}.inv${run}@example.com`;
      const res = await http().post('/auth/signup').send({ name, email, password: 'correct horse battery' }).expect(201);
      return { email, auth: { Authorization: `Bearer ${res.body.token}` } };
    };
    const tara = await account('Tara');
    const vik = await account('Vik');
    const h = `invhost${run}`;
    await http().patch('/me').set(as(h)).send({ name: 'Nisha Rao' }).expect(200);
    const created = await http().post('/events').set(as(h)).send({ name: 'Wedding shoot' }).expect(201);
    const eventId = created.body.id as string;
    await upgrade(as(h), eventId, 'celebration'); // 2 photographer slots
    const invites = `/events/${eventId}/photographer-invites`;
    const t = (await http().post(invites).set(as(h)).send({ name: 'Tara', email: tara.email }).expect(201)).body.invite as { id: string; emailed: boolean };
    const v = (await http().post(invites).set(as(h)).send({ name: 'Vik', email: vik.email }).expect(201)).body.invite as { id: string };

    // The invite waits on Tara's home screen, with the event and who sent it. Nobody else sees it.
    const mine = (await http().get('/me/invites').set(tara.auth).expect(200)).body;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: t.id, eventId, hostName: 'Nisha Rao', event: { name: 'Wedding shoot' } });
    expect((await http().get('/me/invites').set(as(`stranger${run}`)).expect(200)).body).toEqual([]);
    await http().post(`/me/invites/${t.id}/accept`).set(vik.auth).expect(404);

    // No mail service in tests: sending again says so, and the invite stays.
    expect(t.emailed).toBe(false);
    await http().post(`${invites}/${t.id}/resend`).set(as(h)).expect(503);
    await http().post(`${invites}/${t.id}/resend`).set(tara.auth).expect(404);

    // Accept: in as the photographer, and the invite is gone from her home screen and the host's list.
    const joined = await http().post(`/me/invites/${t.id}/accept`).set(tara.auth).expect(201);
    expect(joined.body).toMatchObject({ id: eventId, role: 'photographer' });
    expect((await http().get('/me/invites').set(tara.auth).expect(200)).body).toEqual([]);

    // Decline: the slot goes back to the host.
    await http().post(`/me/invites/${v.id}/decline`).set(vik.auth).expect(204);
    expect((await http().get(invites).set(as(h)).expect(200)).body).toEqual([]);
    await http().post(`/me/invites/${v.id}/accept`).set(vik.auth).expect(404);
    expect((await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body.photographerCount).toBe(1);
  });

  it('lists what you bought, and puts a payment that never reached its event onto one', async () => {
    const http = () => request(app.getHttpServer());
    const h = `buyer${run}`;
    const who = as(h);
    const userId = (await http().get('/me').set(who).expect(200)).body.id as string;
    const a = (await http().post('/events').set(who).send({ name: 'Paid party' }).expect(201)).body.id as string;
    const b = (await http().post('/events').set(who).send({ name: 'Second party' }).expect(201)).body.id as string;
    const c = (await http().post('/events').set(who).send({ name: 'Third party' }).expect(201)).body.id as string;
    await upgrade(who, a, 'party');
    await upgrade(who, c, 'party');

    // Paid in the store for Free → Celebration, but the app closed before telling us.
    const lost = `lost-${randomUUID()}`;
    payments.set(userId, [
      ...(payments.get(userId) ?? []),
      { transactionId: lost, productId: upgradeProductId('free', 'celebration'), store: 'app_store', sandbox: true, purchasedAt: new Date() },
    ]);
    const overview = (await http().get('/me/purchases').set(who).expect(200)).body;
    expect(overview.storeChecked).toBe(true);
    expect(overview.applied.map((p: { eventName: string; from: string; plan: string }) => [p.eventName, p.from, p.plan]).sort()).toEqual([
      ['Paid party', 'free', 'party'],
      ['Third party', 'free', 'party'],
    ]);
    expect(overview.unused).toHaveLength(1);
    // Only an event still on Free can take it.
    expect(overview.unused[0]).toMatchObject({ transactionId: lost, from: 'free', plan: 'celebration', sandbox: true, events: [{ id: b, name: 'Second party' }] });

    // Not onto an event on another package, nor someone else's event; then onto the right one, once.
    expect((await http().post('/me/purchases/apply').set(who).send({ transactionId: lost, eventId: a }).expect(400)).body.message).toMatch(/Paid party is on Party/);
    const other = (await http().post('/events').set(as(`notmine${run}`)).send({ name: 'Not yours' }).expect(201)).body.id as string;
    await http().post('/me/purchases/apply').set(who).send({ transactionId: lost, eventId: other }).expect(404);
    expect((await http().post('/me/purchases/apply').set(who).send({ transactionId: lost, eventId: b }).expect(201)).body.plan).toBe('celebration');
    await http().post('/me/purchases/apply').set(who).send({ transactionId: lost, eventId: b }).expect(400);
    const after = (await http().get('/me/purchases').set(who).expect(200)).body;
    expect(after.unused).toEqual([]);
    expect(after.applied.find((p: { transactionId: string }) => p.transactionId === lost)).toMatchObject({ eventName: 'Second party', plan: 'celebration', priceInr: expect.any(Number) });

    // One payment's page: in place; and if the event somehow lost the package, Restore puts it back.
    const detail = (await http().get(`/me/purchases/${lost}`).set(who).expect(200)).body;
    expect(detail).toMatchObject({ title: 'Celebration', eventId: b, unused: null, status: { tone: 'ok' } });
    expect(detail.rows.map((r: { label: string }) => r.label)).toEqual(['Package', 'Event', 'Amount', 'Paid on', 'Paid with', 'Payment id']);
    await app.get<Db>(DB).update(eventsTable).set({ plan: 'free' }).where(eq(eventsTable.id, b));
    expect((await http().get(`/me/purchases/${lost}`).set(who).expect(200)).body.status.tone).toBe('notice');
    const restored = (await http().post(`/me/purchases/${lost}/restore`).set(who).expect(201)).body;
    expect(restored.message).toBe('Restored: Second party is back on Celebration.');
    expect((await http().get(`/events/${b}`).set(who).expect(200)).body.plan).toBe('celebration');
    expect((await http().post(`/me/purchases/${lost}/restore`).set(who).expect(201)).body.message).toMatch(/^All good/);
    await http().get(`/me/purchases/${lost}`).set(as(`notmine${run}`)).expect(404);
  });

  it('tells hosts who joins, invites guests by email, and reminds everyone of the dates', async () => {
    const http = () => request(app.getHttpServer());
    const h = as(`nhost${run}`);
    const g = as(`nguest${run}`);
    await http().patch('/me').set(h).send({ name: 'Mira Host' }).expect(200);
    await http().patch('/me').set(g).send({ name: 'Ravi Guest' }).expect(200);
    const tomorrow = new Date();
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    tomorrow.setUTCHours(6, 30, 0, 0); // midday in India
    const created = (await http().post('/events').set(h).send({ name: 'Notify party', startsAt: tomorrow.toISOString() }).expect(201)).body;
    const eventId = created.id as string;
    type Page = { items: { id: string; kind: string; title: string; body: string; read: boolean; action: { type: string } }[]; unread: number };
    const page = async (who: Record<string, string>) => (await http().get('/me/notifications').set(who).expect(200)).body as Page;

    // Someone joins: the host hears about it, once, and it opens People.
    await http().post('/join').set(g).send({ code: created.joinCode }).expect(201);
    await http().post('/join').set(g).send({ code: created.joinCode }).expect(201);
    let host = await page(h);
    expect(host.items.filter((n) => n.kind === 'joined')).toHaveLength(1);
    expect(host.items[0]).toMatchObject({ kind: 'joined', title: 'Ravi Guest joined Notify party', read: false, action: { type: 'people' } });
    expect(host.unread).toBe(1);
    await http().post('/me/notifications/read').set(h).send({}).expect(204);
    expect((await page(h)).unread).toBe(0);

    // A guest invite by email to someone already on Klickers: it's in their notifications at once,
    // they accept as a guest (no photographer slot), and the host is told.
    const email = `lena.n${run}@example.com`;
    const lena = (await http().post('/auth/signup').send({ name: 'Lena', email, password: 'correct horse battery' }).expect(201)).body.token as string;
    const lenaAuth = { Authorization: `Bearer ${lena}` };
    const invite = (await http().post(`/events/${eventId}/photographer-invites`).set(h).send({ name: 'Lena', email, role: 'member' }).expect(201)).body.invite;
    expect(invite).toMatchObject({ role: 'member' });
    const lenaPage = await page(lenaAuth);
    expect(lenaPage.items[0]).toMatchObject({ kind: 'invite', title: 'Mira Host invited you to Notify party', action: { type: 'invites' } });
    const mine = (await http().get('/me/invites').set(lenaAuth).expect(200)).body;
    expect(mine[0]).toMatchObject({ id: invite.id, role: 'member' });
    expect((await http().post(`/me/invites/${invite.id}/accept`).set(lenaAuth).expect(201)).body.role).toBe('member');
    host = await page(h);
    expect(host.items[0]).toMatchObject({ kind: 'invite_answered', title: 'Lena accepted your invite', body: 'They’ve joined Notify party.' });

    // A phone registers for push (none is sent in tests: no APNs key).
    await http().post('/me/push-token').set(g).send({ token: `tok${run}abcdef`, platform: 'ios', sandbox: true }).expect(204);
    await http().post('/me/push-token/remove').set(g).send({ token: `tok${run}abcdef` }).expect(204);

    // Reminders: the day before (from 9am), then the first morning; each once.
    const reminders = app.get(RemindersService);
    const opens = tomorrow.getTime() - 12 * 3600_000;
    await reminders.run(opens - 10 * 3600_000);
    await reminders.run(opens - 9 * 3600_000);
    const guestPage = await page(g);
    expect(guestPage.items.filter((n) => n.kind === 'starts_tomorrow')).toHaveLength(1);
    expect(guestPage.items.find((n) => n.kind === 'starts_tomorrow')).toMatchObject({ title: 'Tomorrow: Notify party', action: { type: 'event' } });
    await reminders.run(opens + 9 * 3600_000);
    expect((await page(h)).items.find((n) => n.kind === 'starts_today')).toMatchObject({ title: 'Notify party is today' });
  });

  it('confirms an added email with a code, and invites to it then find the account', async () => {
    const http = () => request(app.getHttpServer());
    const handle = `hidden${run}`;
    const who = as(handle);
    const me = (await http().get('/me').set(who).expect(200)).body;
    // As if they'd signed in with Apple's "Hide my email".
    await app.get<Db>(DB).update(usersTable).set({ email: `${run}x@privaterelay.appleid.com` }).where(eq(usersTable.id, me.id));
    expect((await http().get('/me').set(who).expect(200)).body).toMatchObject({ emailHidden: true, needsEmail: true });

    const codes = new Map<string, string>();
    const mail = app.get(MailService);
    const original = mail.emailCode.bind(mail);
    mail.emailCode = async (m) => {
      codes.set(m.to, m.code);
      return true;
    };
    try {
      const email = `real.${run}@example.com`;
      await http().post('/me/email/code').set(who).send({ email }).expect(204);
      await http().post('/me/email/code').set(who).send({ email }).expect(429);
      const code = codes.get(email)!;
      const wrong = code === '000000' ? '111111' : '000000';
      await http().post('/me/email/verify').set(who).send({ email, code: wrong }).expect(400);
      await http().post('/me/email/verify').set(who).send({ email: `other.${run}@example.com`, code }).expect(400);
      const verified = (await http().post('/me/email/verify').set(who).send({ email, code }).expect(201)).body;
      expect(verified).toMatchObject({ email, needsEmail: false });

      // A photographer invite to that address now waits for them, and makes them the photographer.
      const host = as(`ehost${run}`);
      const event = (await http().post('/events').set(host).send({ name: 'Email party' }).expect(201)).body;
      const invite = (await http().post(`/events/${event.id}/photographer-invites`).set(host).send({ name: 'Hidden', email }).expect(201)).body.invite;
      expect((await http().get('/me/invites').set(who).expect(200)).body[0]).toMatchObject({ id: invite.id, role: 'photographer' });
      expect((await http().get('/me/notifications').set(who).expect(200)).body.items[0]).toMatchObject({ kind: 'invite', title: expect.stringContaining('photograph Email party') });
      expect((await http().post(`/me/invites/${invite.id}/accept`).set(who).expect(201)).body.role).toBe('photographer');
    } finally {
      mail.emailCode = original;
    }
  });

  it('takes videos and voice notes, within their own time limits, checked against the file', async () => {
    const http = () => request(app.getHttpServer());
    const box = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(8 + body.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body]);
    };
    /** A tiny but well-formed MP4 / M4A whose movie header says it lasts `ms`, with moov after mdat (as phones write it). */
    const media = (ms: number, brand = 'isom') => {
      const mvhd = Buffer.alloc(100);
      mvhd.writeUInt32BE(1000, 12); // timescale: 1 unit = 1 ms
      mvhd.writeUInt32BE(ms, 16);
      return Buffer.concat([box('ftyp', Buffer.from(`${brand}\0\0\0\0`, 'latin1')), box('mdat', Buffer.alloc(4096, 7)), box('moov', box('mvhd', mvhd))]);
    };
    const created = await http().post('/events').set(as(host)).send({ name: 'Video test', location: 'Pune' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    const g = `vid${run}`;
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const used = async () => {
      const e = (await http().get(`/events/${eventId}`).set(as(g)).expect(200)).body;
      return { video: e.videoMsUsed, voice: e.voiceMsUsed, photos: e.photosUsed, videoLimit: e.videoLimitMs, voiceLimit: e.voiceLimitMs };
    };
    const send = async (kind: 'video' | 'voice', file: Buffer, reportedMs: number, contentType: string, expectStatus = 201) => {
      const body = {
        clientUploadId: randomUUID(),
        kind,
        contentType,
        byteSize: file.length,
        durationMs: reportedMs,
        ...(kind === 'video' && { thumbByteSize: thumb.length }),
      };
      const ticket = await http().post(`/events/${eventId}/photos/uploads`).set(as(g)).send(body).expect(expectStatus);
      if (expectStatus !== 201) return ticket;
      for (const [target, bytes] of [
        [ticket.body.original, file],
        [ticket.body.thumb, thumb],
      ] as const) {
        if (target) await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      }
      return http().post(`/photos/${ticket.body.photoId}/complete`).set(as(g));
    };

    // Every package gives each guest 30 seconds of video and a minute of voice notes.
    expect(await used()).toEqual({ video: 0, voice: 0, photos: 0, videoLimit: 30_000, voiceLimit: 60_000 });

    // A 20-second video: ready, with its length, and it doesn't use a photo shot.
    const one = await send('video', media(20_000), 20_000, 'video/mp4');
    expect(one.status).toBe(201);
    expect(one.body).toMatchObject({ kind: 'video', durationMs: 20_000, status: 'ready' });
    expect(one.body.thumbUrl).toBeTruthy();
    expect(await used()).toMatchObject({ video: 20_000, photos: 0 });

    // Claims 5 s but the file is 25 s long: past the 30 seconds, so it's refused and the time comes back.
    const liar = await send('video', media(25_000), 5_000, 'video/quicktime');
    expect(liar.status).toBe(403);
    expect(liar.body.code).toBe('VIDEO_LIMIT_REACHED');
    expect((await used()).video).toBe(20_000);

    // Asking for more than is left is refused up front.
    const tooLong = await send('video', media(11_000), 11_000, 'video/mp4', 403);
    expect(tooLong.body.code).toBe('VIDEO_LIMIT_REACHED');

    // Voice notes: no thumbnail, their own minute, shared across all of a person's notes.
    const v1 = await send('voice', media(40_000, 'M4A '), 40_000, 'audio/mp4');
    expect(v1.body).toMatchObject({ kind: 'voice', durationMs: 40_000, thumbUrl: null });
    const v2 = await send('voice', media(30_000, 'M4A '), 30_000, 'audio/x-m4a', 403);
    expect(v2.body.code).toBe('VOICE_LIMIT_REACHED');
    expect(await used()).toMatchObject({ video: 20_000, voice: 40_000, photos: 0 });

    // The wrong kind of file for the kind is rejected.
    await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(g))
      .send({ clientUploadId: randomUUID(), kind: 'voice', contentType: 'video/mp4', byteSize: 10, durationMs: 1000 })
      .expect(400);

    // Both show in the album with everyone else's photos.
    const album = await http().get(`/events/${eventId}/photos`).set(as(host)).expect(200);
    expect(album.body.items.map((p: { kind: string }) => p.kind).sort()).toEqual(['video', 'voice']);
  });

  it('keeps a venue picked from a map with its address and point, and drops it when the venue is retyped', async () => {
    const http = () => request(app.getHttpServer());
    const place = { address: 'Lake Pichola, Udaipur, Rajasthan 313001, India', latitude: 24.5754, longitude: 73.6802 };
    const created = await http()
      .post('/events')
      .set(as(host))
      .send({ name: 'Venue test', location: 'Taj Lake Palace', place })
      .expect(201);
    const eventId = created.body.id as string;
    expect(created.body.location).toBe('Taj Lake Palace');
    expect(created.body.place).toEqual(place);
    // Guests see it before joining, on the preview.
    expect((await http().get(`/join/${created.body.joinCode}`).set(as(host)).expect(200)).body.place).toEqual(place);

    // A newly typed venue name without a pick drops the old map point.
    const typed = await http().patch(`/events/${eventId}`).set(as(host)).send({ location: 'Nani’s house' }).expect(200);
    expect(typed.body.location).toBe('Nani’s house');
    expect(typed.body.place).toBeNull();

    // Picking again sets both; clearing the venue clears the place with it.
    const picked = await http().patch(`/events/${eventId}`).set(as(host)).send({ location: 'Taj Lake Palace', place }).expect(200);
    expect(picked.body.place).toEqual(place);
    const cleared = await http().patch(`/events/${eventId}`).set(as(host)).send({ location: null, place }).expect(200);
    expect(cleared.body.location).toBeNull();
    expect(cleared.body.place).toBeNull();

    // A point off the globe is refused.
    await http().patch(`/events/${eventId}`).set(as(host)).send({ location: 'Nowhere', place: { ...place, latitude: 91 } }).expect(400);
  });

  it('finds my photos from faceprints the phones made, only with consent and the host switch on', async () => {
    const http = () => request(app.getHttpServer());
    const MODEL = 'sface-2021dec-int8';
    // Stand-ins for faceprints: one direction per person, a little noise per photo.
    const rand = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
    const person = (seed: number) => Array.from({ length: 128 }, rand(seed));
    const noisy = (v: number[], n: number) => {
      const r = rand(1000 + n);
      return v.map((x) => x + r() * 0.3);
    };
    const asha = person(1);
    const dev = person(2);

    const created = await http().post('/events').set(as(host)).send({ name: 'Faces test', location: 'Delhi' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    const g = `face${run}`;
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);

    const upload = async (who: string) => {
      const t = await http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(who))
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
        .expect(201);
      for (const [target, bytes] of [
        [t.body.original, original],
        [t.body.thumb, thumb],
      ] as const)
        await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      await http().post(`/photos/${t.body.photoId}/complete`).set(as(who)).expect(201);
      return t.body.photoId as string;
    };
    const both = await upload(host); // Asha and Dev
    const devOnly = await upload(host); // Dev
    const ashaOnly = await upload(g); // Asha, taken by the guest
    const older = await upload(host); // no faces sent yet
    const hiddenOlder = await upload(host); // no faces sent yet, and hidden from guests
    await http().patch(`/photos/${hiddenOlder}`).set(as(host)).send({ visibility: 'hidden' }).expect(200);

    const faces = (prints: number[][]) => ({ model: MODEL, faces: prints.map((embedding, i) => ({ box: [0.1 * i, 0.1, 0.2, 0.3], embedding })) });
    await http().put(`/photos/${both}/faces`).set(as(host)).send(faces([noisy(asha, 1), noisy(dev, 2)])).expect(200);
    await http().put(`/photos/${devOnly}/faces`).set(as(host)).send(faces([noisy(dev, 3)])).expect(200);
    await http().put(`/photos/${ashaOnly}/faces`).set(as(g)).send(faces([noisy(asha, 4)])).expect(200);
    // Only the uploader (or the host) can change what's in a photo once it's been read; prints must be the right size.
    await http().put(`/photos/${both}/faces`).set(as(g)).send(faces([asha])).expect(409);
    await http().put(`/photos/${both}/faces`).set(as(host)).send({ model: MODEL, faces: [{ box: [0, 0, 1, 1], embedding: [1, 2, 3] }] }).expect(400);

    // On by default; while the host has it off, nobody can opt in.
    expect((await http().get(`/events/${eventId}`).set(as(g)).expect(200)).body.findMyPhotos).toBe(true);
    await http().patch(`/events/${eventId}`).set(as(host)).send({ findMyPhotos: false }).expect(200);
    await http().put(`/events/${eventId}/face-profile`).set(as(g)).send({ model: MODEL, embedding: asha, consent: true }).expect(403);
    await http().patch(`/events/${eventId}`).set(as(host)).send({ findMyPhotos: true }).expect(200);
    // The host's phone is handed all the older photos to look at; a guest's phone only the ones they can see.
    const pending = await http().get(`/events/${eventId}/faces/pending`).set(as(host)).expect(200);
    expect(pending.body.map((p: { id: string }) => p.id)).toEqual([older, hiddenOlder]);
    const guestPending = await http().get(`/events/${eventId}/faces/pending`).set(as(g)).expect(200);
    expect(guestPending.body.map((p: { id: string }) => p.id)).toEqual([older]);
    // So a guest's phone can fill in an older photo, once, but not one they can't see.
    await http().put(`/photos/${hiddenOlder}/faces`).set(as(g)).send(faces([asha])).expect(403);
    await http().put(`/photos/${older}/faces`).set(as(g)).send(faces([noisy(asha, 5)])).expect(200);
    await http().put(`/photos/${older}/faces`).set(as(g)).send(faces([])).expect(409);
    expect((await http().get(`/events/${eventId}/faces/pending`).set(as(g)).expect(200)).body).toEqual([]);

    // Consent is required; then the guest's selfie finds the photos Asha is in, and not Dev's.
    await http().put(`/events/${eventId}/face-profile`).set(as(g)).send({ model: MODEL, embedding: asha }).expect(400);
    await http().put(`/events/${eventId}/face-profile`).set(as(g)).send({ model: MODEL, embedding: noisy(asha, 9), consent: true }).expect(204);
    expect((await http().get(`/events/${eventId}`).set(as(g)).expect(200)).body.hasFaceProfile).toBe(true);
    const mine = await http().get(`/events/${eventId}/photos?filter=me`).set(as(g)).expect(200);
    expect(mine.body.items.map((p: { id: string }) => p.id).sort()).toEqual([both, ashaOnly, older].sort());

    // Opting out, or the host switching it off, deletes the print.
    await http().delete(`/events/${eventId}/face-profile`).set(as(g)).expect(204);
    expect((await http().get(`/events/${eventId}/photos?filter=me`).set(as(g)).expect(200)).body.items).toEqual([]);
    await http().put(`/events/${eventId}/face-profile`).set(as(g)).send({ model: MODEL, embedding: asha, consent: true }).expect(204);
    await http().patch(`/events/${eventId}`).set(as(host)).send({ findMyPhotos: false }).expect(200);
    expect((await http().get(`/events/${eventId}`).set(as(g)).expect(200)).body.hasFaceProfile).toBe(false);
  });

  it('pushes live updates, serves just the newest photos, and takes down a fake thumbnail', async () => {
    const http = () => request(app.getHttpServer());
    const email = `live${run}@example.com`;
    const signup = await http().post('/auth/signup').send({ name: 'Live Host', email, password: 'correct-horse-battery' }).expect(201);
    const auth = { Authorization: `Bearer ${signup.body.token}` };
    const created = await http().post('/events').set(auth).send({ name: 'Live test', location: 'Delhi' }).expect(201);
    const eventId = created.body.id as string;
    const before = (await http().get(`/events/${eventId}/live`).set(auth).expect(200)).body as { new: number; rev: number };

    const port = ((app.getHttpServer() as unknown as Server).address() as AddressInfo).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/realtime`);
    const messages: { t: string; eventId: string; live: { new: number; rev: number } }[] = [];
    ws.on('message', (m) => messages.push(JSON.parse(m.toString())));
    await new Promise((resolve) => ws.once('open', resolve));
    ws.send(JSON.stringify({ t: 'auth', token: signup.body.token }));
    await new Promise((r) => setTimeout(r, 150));
    ws.send(JSON.stringify({ t: 'watch', eventId }));
    await vi.waitFor(() => expect(messages.length).toBe(1));
    expect(messages[0]).toMatchObject({ t: 'live', eventId, live: before });

    const upload = async (thumbBytes: Buffer) => {
      const t = await http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(auth)
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumbBytes.length })
        .expect(201);
      for (const [target, bytes] of [
        [t.body.original, original],
        [t.body.thumb, thumbBytes],
      ] as const)
        await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      await http().post(`/photos/${t.body.photoId}/complete`).set(auth).expect(201);
      return t.body.photoId as string;
    };

    // A burst of photos: one push, carrying the new total.
    const ids = [await upload(thumb), await upload(thumb), await upload(thumb)];
    await vi.waitFor(() => expect(messages.at(-1)?.live.new).toBe(before.new + 3), { timeout: 8000, interval: 100 });
    expect(messages.length).toBeLessThanOrEqual(3);

    // Just the newest, for a live refresh; and the same signed link each time, so phones can cache it.
    const head = await http().get(`/events/${eventId}/photos?limit=2`).set(auth).expect(200);
    expect(head.body.items).toHaveLength(2);
    expect(head.body.nextCursor).toBeTruthy();
    const again = await http().get(`/events/${eventId}/photos?limit=2`).set(auth).expect(200);
    expect(again.body.items[0].thumbUrl).toBe(head.body.items[0].thumbUrl);

    // Not an image: accepted at once, then taken down by the background check.
    const fake = await upload(Buffer.from('this is not an image'));
    await vi.waitFor(
      async () => {
        const list = await http().get(`/events/${eventId}/photos`).set(auth).expect(200);
        expect(list.body.items.map((p: { id: string }) => p.id).sort()).toEqual([...ids].sort());
      },
      { timeout: 8000, interval: 200 },
    );
    expect(fake).toBeTruthy();

    // Outsiders can't watch an event.
    const other = await http().post('/auth/signup').send({ name: 'Outsider', email: `out${run}@example.com`, password: 'correct-horse-battery' }).expect(201);
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/realtime`);
    await new Promise((resolve) => ws2.once('open', resolve));
    ws2.send(JSON.stringify({ t: 'auth', token: other.body.token }));
    await new Promise((r) => setTimeout(r, 150));
    const closed = new Promise<number>((resolve) => ws2.once('close', resolve));
    ws2.send(JSON.stringify({ t: 'watch', eventId }));
    expect(await closed).toBe(4403);
    ws.close();
  }, 30_000);

  it('lets a guest out of shots ask for more, and the hosts give them', async () => {
    const http = () => request(app.getHttpServer());
    const created = await http().post('/events').set(as(host)).send({ name: 'Refill test', location: 'Delhi' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    await http().patch(`/events/${eventId}`).set(as(host)).send({ guestPhotoLimit: 10 }).expect(200);
    const g = `refill${run}`;
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const detail = async () => (await http().get(`/events/${eventId}`).set(as(g)).expect(200)).body as { refillStatus: string | null; photoLimit: number };
    const ticket = () =>
      http().post(`/events/${eventId}/photos/uploads`).set(as(g)).send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length });

    for (let i = 0; i < 10; i++) await ticket().expect(201);
    await ticket().expect(403);

    // The host and other people can't use a guest's route or see the list.
    await http().post(`/events/${eventId}/refill-requests`).set(as(host)).expect(400);
    await http().get(`/events/${eventId}/refill-requests`).set(as(g)).expect(403);

    // Asking twice is one request; the host sees it.
    await http().post(`/events/${eventId}/refill-requests`).set(as(g)).expect(204);
    await http().post(`/events/${eventId}/refill-requests`).set(as(g)).expect(204);
    expect((await detail()).refillStatus).toBe('pending');
    expect((await http().get(`/events/${eventId}`).set(as(host)).expect(200)).body.pendingRefillCount).toBe(1);
    const list = await http().get(`/events/${eventId}/refill-requests`).set(as(host)).expect(200);
    expect(list.body).toHaveLength(1);
    // A top-up is half the event's 10 shots per guest.
    expect(list.body[0]).toMatchObject({ photosUsed: 10, photoLimit: 10, shots: 5 });
    const requestId = list.body[0].id as string;

    // Guests can't approve themselves, the phone can't pick the amount (old builds' `shots` is ignored), and answering twice gives once.
    await http().post(`/events/${eventId}/refill-requests/${requestId}/approve`).set(as(g)).expect(403);
    await http().post(`/events/${eventId}/refill-requests/${requestId}/approve`).set(as(host)).send({ shots: 24 }).expect(204);
    await http().post(`/events/${eventId}/refill-requests/${requestId}/approve`).set(as(host)).expect(404);
    expect(await detail()).toMatchObject({ refillStatus: null, photoLimit: 15 });
    for (let i = 0; i < 5; i++) await ticket().expect(201);
    await ticket().expect(403);

    // "Not now": they have to wait before asking again.
    await http().post(`/events/${eventId}/refill-requests`).set(as(g)).expect(204);
    const again = await http().get(`/events/${eventId}/refill-requests`).set(as(host)).expect(200);
    await http().post(`/events/${eventId}/refill-requests/${again.body[0].id}/decline`).set(as(host)).expect(204);
    expect(await detail()).toMatchObject({ refillStatus: 'declined', photoLimit: 15 });
    await http().post(`/events/${eventId}/refill-requests`).set(as(g)).expect(409);
  }, 30_000);

  it('only takes new shots from the event day until 48 hours after it', async () => {
    const http = () => request(app.getHttpServer());
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const created = await http().post('/events').set(as(host)).send({ name: 'Window test', location: 'Delhi', startsAt: hours(72) }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    const g = `window${run}`;
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const shoot = (user: string, extra: Record<string, unknown> = {}) =>
      http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(user))
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length, ...extra });
    // Straight in the database: hosts can't move an event into the past.
    const moveTo = (n: number) => app.get<Db>(DB).update(eventsTable).set({ startsAt: new Date(hours(n)) }).where(eq(eventsTable.id, eventId));

    // Before the event day: guests wait, the host can try it out.
    expect((await shoot(g).expect(403)).body.code).toBe('SHOOTING_NOT_OPEN');
    await shoot(host).expect(201);

    await moveTo(0);
    await shoot(g).expect(201);
    await moveTo(-59); // an hour before closing
    const stuck = { clientUploadId: randomUUID(), takenAt: hours(-2) };
    await shoot(g).expect(201);

    await moveTo(-61); // closed an hour ago, for the host too
    expect((await shoot(g).expect(403)).body.code).toBe('SHOOTING_CLOSED');
    expect((await shoot(host).expect(403)).body.code).toBe('SHOOTING_CLOSED');
    await shoot(g, { takenAt: hours(-0.5) }).expect(403); // taken after closing
    await shoot(g, stuck).expect(201); // taken in time, arrived late
    await shoot(g, stuck).expect(201); // and a retry of it is fine
    await http().post(`/events/${eventId}/refill-requests`).set(as(g)).expect(400);

    await moveTo(-86); // closed a day and more ago: even a stuck photo is too late
    await shoot(g, { takenAt: hours(-30) }).expect(403);
  });

  it('makes and moves events to today or later only', async () => {
    const http = () => request(app.getHttpServer());
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const h = `date${run}`;
    await http().post('/events').set(as(h)).send({ name: 'Yesterday', startsAt: hours(-13) }).expect(400);
    const created = await http().post('/events').set(as(h)).send({ name: 'Today', startsAt: hours(-11) }).expect(201);
    const eventId = created.body.id as string;
    const patch = (body: object) => http().patch(`/events/${eventId}`).set(as(h)).send(body);
    const moveTo = (n: number) => app.get<Db>(DB).update(eventsTable).set({ startsAt: new Date(hours(n)) }).where(eq(eventsTable.id, eventId));

    const later = hours(24 * 20);
    expect((await patch({ startsAt: later }).expect(200)).body.startsAt).toBe(later);
    await patch({ startsAt: hours(-13) }).expect(400);

    // Finished with nothing in it (made on the wrong day): it can still be moved.
    await moveTo(-80);
    const back = (await patch({ startsAt: hours(0) }).expect(200)).body.startsAt as string;
    await patch({ startsAt: back, tagline: 'Same day' }).expect(200);

    // Finished with photos: the date stays, everything else can still change.
    await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(h))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
      .expect(201);
    await moveTo(-80);
    await patch({ startsAt: hours(48) }).expect(400);
    await patch({ tagline: 'Thank you all' }).expect(200);
  });

  it('runs an event over several days: the camera stays open until 48 hours after the last', async () => {
    const http = () => request(app.getHttpServer());
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const h = `multi${run}`;
    const g = `multig${run}`;
    // The last day can't be before the first, or more than 14 days on.
    await http().post('/events').set(as(h)).send({ name: 'Backwards', startsAt: hours(0), endsAt: hours(-24) }).expect(400);
    await http().post('/events').set(as(h)).send({ name: 'Too long', startsAt: hours(0), endsAt: hours(24 * 14) }).expect(400);
    const created = await http().post('/events').set(as(h)).send({ name: 'Wedding week', startsAt: hours(0), endsAt: hours(48) }).expect(201);
    const near = (iso: string, n: number) => Math.abs(new Date(iso).getTime() - new Date(hours(n)).getTime()) < 60_000;
    expect(near(created.body.endsAt, 48)).toBe(true);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const patch = (body: object) => http().patch(`/events/${eventId}`).set(as(h)).send(body);
    const shoot = () =>
      http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(g))
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length });
    const setDays = (first: number, last: number) =>
      app.get<Db>(DB).update(eventsTable).set({ startsAt: new Date(hours(first)), endsAt: new Date(hours(last)) }).where(eq(eventsTable.id, eventId));

    // Three days, the first long gone: still open, as the last day ended under 48 hours ago.
    await setDays(-96, -48 - 11);
    await shoot().expect(201);
    await setDays(-96, -48 - 13); // the last day ended 49 hours ago
    expect((await shoot().expect(403)).body.code).toBe('SHOOTING_CLOSED');

    // A running event can get more days; a last day already over can't be picked.
    await setDays(-24, 0);
    const longer = hours(24);
    expect((await patch({ endsAt: longer }).expect(200)).body.endsAt).toBe(longer);
    await patch({ endsAt: hours(-24 - 13) }).expect(400);
    // The same day twice is one day; moving only the first day (older apps) keeps the length.
    const day = hours(24 * 5);
    expect((await patch({ startsAt: day, endsAt: day }).expect(200)).body.endsAt).toBeNull();
    await patch({ endsAt: hours(24 * 7) }).expect(200);
    const moved = (await patch({ startsAt: hours(24 * 9) }).expect(200)).body as { endsAt: string };
    expect(near(moved.endsAt, 24 * 11)).toBe(true);
  });

  it('lets a guest leave and come back, and the host delete the event for everyone', async () => {
    const http = () => request(app.getHttpServer());
    const h = `delhost${run}`;
    const g = `delg${run}`;
    const created = await http().post('/events').set(as(h)).send({ name: 'Short party' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const ticket = await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(g))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
      .expect(201);
    for (const [target, bytes] of [
      [ticket.body.original, original],
      [ticket.body.thumb, thumb],
    ] as const) {
      await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
    }
    await http().post(`/photos/${ticket.body.photoId}/complete`).set(as(g)).expect(201);
    const album = async () => (await http().get(`/events/${eventId}/photos`).set(as(h)).expect(200)).body.items as { id: string }[];

    // Hosts don't leave, guests don't delete, outsiders can do neither.
    await http().post(`/events/${eventId}/leave`).set(as(h)).expect(400);
    await http().delete(`/events/${eventId}`).set(as(g)).expect(403);
    await http().post(`/events/${eventId}/leave`).set(as(outsider)).expect(404);
    await http().delete(`/events/${eventId}`).set(as(outsider)).expect(404);

    await http().post(`/events/${eventId}/leave`).set(as(g)).expect(204);
    await http().get(`/events/${eventId}`).set(as(g)).expect(404);
    expect((await http().get('/events').set(as(g)).expect(200)).body).toEqual([]);
    expect(await album()).toHaveLength(1); // their photo stays
    expect((await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body.guestCount).toBe(0);
    // Back with the code, with the shots they'd already used still used.
    expect((await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201)).body.photosUsed).toBe(1);

    await http().delete(`/events/${eventId}`).set(as(h)).expect(204);
    for (const u of [h, g]) {
      await http().get(`/events/${eventId}`).set(as(u)).expect(404);
      expect((await http().get('/events').set(as(u)).expect(200)).body).toEqual([]);
    }
    await http().get(`/join/${joinCode}`).set(as(g)).expect(404);
    await http().get(`/photos/${ticket.body.photoId}/download`).set(as(g)).expect(404);
    await http().delete(`/events/${eventId}`).set(as(h)).expect(404);
    // The files go too.
    await expect.poll(async () => (await fetch(new URL(ticket.body.original.url).href.split('?')[0]!)).ok, { timeout: 10_000 }).toBe(false);
  }, 60_000);

  it('limits password guessing per account, not per Wi-Fi network', async () => {
    const http = () => request(app.getHttpServer());
    // A whole wedding on one IP: many different people can all sign in.
    for (let i = 0; i < 15; i++) {
      await http().post('/auth/login').send({ email: `door${i}-${run}@example.com`, password: 'wrong-password-here' }).expect(401);
    }
    // Guessing one person's password is stopped.
    const victim = `victim-${run}@example.com`;
    for (let i = 0; i < 10; i++) await http().post('/auth/login').send({ email: victim, password: 'wrong-password-here' }).expect(401);
    await http().post('/auth/login').send({ email: victim.toUpperCase(), password: 'wrong-password-here' }).expect(429);
  }, 30_000);

  it('serves a preview, finishes a sleeping phone\'s photo, and takes big files in pieces', async () => {
    const http = () => request(app.getHttpServer());
    const created = await http().post('/events').set(as(host)).send({ name: 'Pieces test', location: 'Delhi' }).expect(201);
    const eventId = created.body.id as string;
    const preview = await sharp(original).resize(1600).jpeg({ quality: 82 }).toBuffer();
    const put = (target: { url: string; headers: Record<string, string> }, bytes: Buffer) =>
      fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });

    // The phone sends its files, then goes to sleep without saying it's done.
    const ticket = await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(host))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length, previewByteSize: preview.length })
      .expect(201);
    expect(ticket.body.preview).toBeTruthy();
    await Promise.all([put(ticket.body.original, original), put(ticket.body.thumb, thumb), put(ticket.body.preview, preview)]);
    const svc = app.get(PhotosService) as unknown as { finishInBackground(id: string): Promise<void> };
    await svc.finishInBackground(ticket.body.photoId);
    const list = await http().get(`/events/${eventId}/photos`).set(as(host)).expect(200);
    expect(list.body.items).toHaveLength(1);
    const size = async (url: string) => (await (await fetch(url)).arrayBuffer()).byteLength;
    expect(await size(list.body.items[0].previewUrl)).toBe(preview.length);
    expect(await size(list.body.items[0].url)).toBe(original.length);
    // When it wakes up and says it's done, nothing changes.
    await http().post(`/photos/${ticket.body.photoId}/complete`).set(as(host)).expect(201);

    // Files still missing: the background check leaves the photo alone and tries again later.
    const early = await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(host))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
      .expect(201);
    await expect(svc.finishInBackground(early.body.photoId)).rejects.toThrow('still uploading');

    // A big file: in pieces, and a retry keeps the pieces already sent.
    const big = Buffer.alloc(25 * 1024 * 1024, 7);
    const video = { clientUploadId: randomUUID(), kind: 'video', contentType: 'video/mp4', byteSize: big.length, durationMs: 1000, thumbByteSize: thumb.length, multipart: true };
    const first = await http().post(`/events/${eventId}/photos/uploads`).set(as(host)).send(video).expect(201);
    expect(first.body.original).toBeNull();
    expect(first.body.multipart.parts).toHaveLength(3);
    const again = await http().post(`/events/${eventId}/photos/uploads`).set(as(host)).send(video).expect(201);
    expect(again.body.multipart.uploadId).toBe(first.body.multipart.uploadId);

    const { partBytes, parts: links } = again.body.multipart as { partBytes: number; parts: { number: number; url: string }[] };
    await put(again.body.thumb, thumb);
    const parts = [];
    for (const link of links) {
      const res = await fetch(link.url, { method: 'PUT', body: new Uint8Array(big.subarray((link.number - 1) * partBytes, link.number * partBytes)) });
      expect(res.status).toBe(200);
      parts.push({ number: link.number, etag: res.headers.get('etag')! });
    }
    // Missing a piece: refused, nothing lost.
    await http().post(`/photos/${first.body.photoId}/complete`).set(as(host)).send({ parts: parts.slice(1) }).expect(400);
    await http().post(`/photos/${first.body.photoId}/complete`).set(as(host)).send({ parts }).expect(201);
    const after = await http().get(`/events/${eventId}/photos`).set(as(host)).expect(200);
    const item = after.body.items.find((p: { id: string }) => p.id === first.body.photoId);
    expect(await size(item.url)).toBe(big.length);

    // A phone asleep with every piece delivered: the server joins them and puts the video live.
    const asleepTicket = await http().post(`/events/${eventId}/photos/uploads`).set(as(host)).send({ ...video, clientUploadId: randomUUID() }).expect(201);
    await put(asleepTicket.body.thumb, thumb);
    const pieces = asleepTicket.body.multipart.parts as { number: number; url: string }[];
    const send = (link: { number: number; url: string }) =>
      fetch(link.url, { method: 'PUT', body: new Uint8Array(big.subarray((link.number - 1) * partBytes, link.number * partBytes)) });
    await send(pieces[0]!);
    await expect(svc.finishInBackground(asleepTicket.body.photoId)).rejects.toThrow('still uploading');
    await Promise.all(pieces.slice(1).map(send));
    await svc.finishInBackground(asleepTicket.body.photoId);
    const live = await http().get(`/events/${eventId}/photos`).set(as(host)).expect(200);
    const asleep = live.body.items.find((p: { id: string }) => p.id === asleepTicket.body.photoId);
    expect(await size(asleep.url)).toBe(big.length);
    // Waking up afterwards changes nothing.
    await http().post(`/photos/${asleepTicket.body.photoId}/complete`).set(as(host)).send({ parts: [] }).expect(201);

    // Older app builds, which can't send pieces, still get one link.
    const old = await http().post(`/events/${eventId}/photos/uploads`).set(as(host)).send({ ...video, clientUploadId: randomUUID(), multipart: undefined }).expect(201);
    expect(old.body.original).toBeTruthy();
    expect(old.body.multipart).toBeNull();
  }, 60_000);

  it('reports a photo and blocks a person: hidden for them, back to the host, gone with the account', async () => {
    const http = () => request(app.getHttpServer());
    const h = `modhost${run}`;
    const a = `moda${run}`;
    const b = `modb${run}`;
    const created = await http().post('/events').set(as(h)).send({ name: 'Moderation party' }).expect(201);
    const eventId = created.body.id as string;
    for (const u of [a, b]) await http().post('/join').set(as(u)).send({ code: created.body.joinCode }).expect(201);
    const upload = async (user: string) => {
      const ticket = await http()
        .post(`/events/${eventId}/photos/uploads`)
        .set(as(user))
        .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
        .expect(201);
      for (const [target, bytes] of [
        [ticket.body.original, original],
        [ticket.body.thumb, thumb],
      ] as const) {
        await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
      }
      await http().post(`/photos/${ticket.body.photoId}/complete`).set(as(user)).expect(201);
      return ticket.body.photoId as string;
    };
    const album = async (user: string, filter = 'all') =>
      ((await http().get(`/events/${eventId}/photos?filter=${filter}`).set(as(user)).expect(200)).body.items as { id: string }[]).map((p) => p.id);
    const idOf = async (user: string) => (await http().get('/me').set(as(user)).expect(200)).body.id as string;

    const p1 = await upload(b);
    const p2 = await upload(b);
    expect(await album(a)).toEqual(expect.arrayContaining([p1, p2]));

    // Reporting: never your own; a reason is required.
    await http().post(`/photos/${p1}/report`).set(as(b)).send({ reason: 'spam' }).expect(400);
    await http().post(`/photos/${p1}/report`).set(as(a)).send({ reason: 'nope' }).expect(400);
    await http().post(`/photos/${p1}/report`).set(as(a)).send({ reason: 'harassment' }).expect(204);
    await http().post(`/photos/${p1}/report`).set(as(a)).send({ reason: 'harassment' }).expect(204); // again: no change
    // Gone for the reporter and (back in review) for other guests; the host sees it in the review queue; its owner still sees it.
    expect(await album(a)).not.toContain(p1);
    expect(await album(h, 'review')).toContain(p1);
    // The host is told why (never by whom); the photo's owner isn't told at all.
    const reasonsFor = async (user: string) =>
      ((await http().get(`/events/${eventId}/photos`).set(as(user)).expect(200)).body.items as { id: string; reportReasons?: string[] }[]).find((p) => p.id === p1)?.reportReasons;
    expect(await reasonsFor(h)).toEqual(['harassment']);
    expect(await reasonsFor(b)).toBeUndefined();
    expect(await album(b)).toContain(p1);
    // The host approves: back for everyone else, but never again for the person who reported it.
    await http().patch(`/photos/${p1}`).set(as(h)).send({ approved: true }).expect(200);
    expect(await album(a)).not.toContain(p1);

    // Blocking: everything that person adds disappears for you, including what they add later.
    const bId = await idOf(b);
    await http().put(`/me/blocks/${await idOf(a)}`).set(as(a)).expect(400); // not yourself
    await http().put(`/me/blocks/${bId}`).set(as(a)).expect(204);
    const p3 = await upload(b);
    expect(await album(a)).toEqual(expect.not.arrayContaining([p1, p2, p3]));
    expect(await album(h)).toEqual(expect.arrayContaining([p2, p3])); // only for the blocker
    const blocked = await http().get('/me/blocks').set(as(a)).expect(200);
    expect(blocked.body).toEqual([expect.objectContaining({ id: bId })]);
    await http().delete(`/me/blocks/${bId}`).set(as(a)).expect(204);
    expect(await album(a)).toEqual(expect.arrayContaining([p2, p3]));

    // Deleting an account takes its reports and blocks with it.
    await http().put(`/me/blocks/${bId}`).set(as(a)).expect(204);
    await http().delete('/me').set(as(a)).expect(204);
    await http().delete('/me').set(as(b)).expect(204);
  }, 60_000);

  it('joins by unguessable invite links, stops code guessing, and lets the host approve new guests', async () => {
    const http = () => request(app.getHttpServer());
    const h = `aphost${run}`;
    const created = await http().post('/events').set(as(h)).send({ name: 'Quiet dinner' }).expect(201);
    const { id: eventId, joinCode, inviteToken } = created.body as { id: string; joinCode: string; inviteToken: string };
    expect(inviteToken).toMatch(/^[0-9a-f]{32}$/);

    // The link's token opens the same event as the code; guests see it too, to pass the invite on.
    const viaLink = `apl${run}`;
    expect((await http().get(`/join/${inviteToken}`).set(as(viaLink)).expect(200)).body).toMatchObject({ approval: null, membership: null });
    await http().post('/join').set(as(viaLink)).send({ code: inviteToken.toUpperCase() }).expect(201);
    expect((await http().get(`/events/${eventId}`).set(as(viaLink)).expect(200)).body.inviteToken).toBe(inviteToken);

    // Approval on: someone typing the code waits, and the host sees them.
    await http().patch(`/events/${eventId}`).set(as(h)).send({ approveGuests: true }).expect(200);
    const typed = `apt${run}`;
    expect((await http().get(`/join/${joinCode}`).set(as(typed)).expect(200)).body.approval).toBe('ask');
    expect((await http().post('/join').set(as(typed)).send({ code: joinCode }).expect(403)).body.code).toBe('APPROVAL_PENDING');
    expect((await http().get(`/join/${joinCode}`).set(as(typed)).expect(200)).body.approval).toBe('waiting');
    await http().get(`/events/${eventId}`).set(as(typed)).expect(404);
    await http().get(`/events/${eventId}/join-requests`).set(as(viaLink)).expect(403);
    const waiting = (await http().get(`/events/${eventId}/join-requests`).set(as(h)).expect(200)).body as { userId: string; name: string }[];
    expect(waiting).toHaveLength(1);
    expect((await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body).toMatchObject({ joinRequestCount: 1, approveGuests: true });

    // Let in: they're a guest, and the request is gone.
    await http().post(`/events/${eventId}/join-requests/${waiting[0].userId}`).set(as(h)).send({ approve: true }).expect(204);
    expect((await http().get(`/events/${eventId}`).set(as(typed)).expect(200)).body.role).toBe('member');
    expect((await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body.joinRequestCount).toBe(0);

    // Turned down: they're told, and can't ask again with the code.
    const no = `apn${run}`;
    await http().post('/join').set(as(no)).send({ code: joinCode }).expect(403);
    const noId = (await http().get('/me').set(as(no)).expect(200)).body.id as string;
    await http().post(`/events/${eventId}/join-requests/${noId}`).set(as(h)).send({ approve: false }).expect(204);
    expect((await http().get(`/join/${joinCode}`).set(as(no)).expect(200)).body.approval).toBe('declined');
    expect((await http().post('/join').set(as(no)).send({ code: joinCode }).expect(403)).body.code).toBe('JOIN_DECLINED');
    await http().post(`/events/${eventId}/join-requests/${noId}`).set(as(h)).send({ approve: true }).expect(404);

    // Links skip approval; switching approval off lets whoever is waiting straight in.
    await http().post('/join').set(as(`apl2${run}`)).send({ code: inviteToken }).expect(201);
    const later = `apw${run}`;
    await http().post('/join').set(as(later)).send({ code: joinCode }).expect(403);
    await http().patch(`/events/${eventId}`).set(as(h)).send({ approveGuests: false }).expect(200);
    expect((await http().get(`/join/${joinCode}`).set(as(later)).expect(200)).body.approval).toBeNull();
    await http().post('/join').set(as(later)).send({ code: joinCode }).expect(201);

    // A new code also makes a new link; the old link stops working.
    await http().post(`/events/${eventId}/rotate-code`).set(as(h)).expect(201);
    await http().get(`/join/${inviteToken}`).set(as(`apz${run}`)).expect(404);

    // Ten typed codes that match nothing, and typing stops for an hour. Links still work.
    const guesser = `apg${run}`;
    let misses = 0;
    while (misses < 10) {
      const code = String(100000 + Math.floor(Math.random() * 900000));
      const res = await http().get(`/join/${code}`).set(as(guesser));
      if (res.status === 404) misses += 1;
    }
    const blocked = await http().get(`/join/${joinCode}`).set(as(guesser)).expect(429);
    expect(blocked.body.code).toBe('TOO_MANY_WRONG_CODES');
    const fresh = (await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body.inviteToken as string;
    await http().get(`/join/${fresh}`).set(as(guesser)).expect(200);
  }, 60_000);

  it('lets the host remove or ban someone, always with a reason', async () => {
    const http = () => request(app.getHttpServer());
    const h = `rmhost${run}`;
    const g = `rmg${run}`;
    const created = await http().post('/events').set(as(h)).send({ name: 'Removal party' }).expect(201);
    const { id: eventId, joinCode } = created.body as { id: string; joinCode: string };
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    const gId = (await http().get('/me').set(as(g)).expect(200)).body.id as string;
    const ticket = await http()
      .post(`/events/${eventId}/photos/uploads`)
      .set(as(g))
      .send({ clientUploadId: randomUUID(), contentType: 'image/jpeg', byteSize: original.length, thumbByteSize: thumb.length })
      .expect(201);
    for (const [target, bytes] of [
      [ticket.body.original, original],
      [ticket.body.thumb, thumb],
    ] as const) {
      await fetch(target.url, { method: 'PUT', headers: target.headers, body: new Uint8Array(bytes) });
    }
    await http().post(`/photos/${ticket.body.photoId}/complete`).set(as(g)).expect(201);
    const remove = (body: unknown) => http().post(`/events/${eventId}/members/${gId}/remove`).set(as(h)).send(body as object);
    const hostAlbum = async () => ((await http().get(`/events/${eventId}/photos`).set(as(h)).expect(200)).body.items as { id: string }[]).map((p) => p.id);

    // A reason is required, and "other" needs the host's own words. Guests can't remove anyone.
    await remove({}).expect(400);
    await remove({ reason: 'other' }).expect(400);
    await remove({ reason: 'other', note: '   ' }).expect(400);
    await http().post(`/events/${eventId}/members/${gId}/remove`).set(as(g)).send({ reason: 'spam' }).expect(403);

    // Removed (not banned): out of the event, but can come back with the code. Their photo stays.
    await remove({ reason: 'other', note: 'Left early, rejoining later' }).expect(204);
    await http().get(`/events/${eventId}`).set(as(g)).expect(404);
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(201);
    expect(await hostAlbum()).toContain(ticket.body.photoId);

    // Banned, with their photos deleted: never back in.
    await remove({ reason: 'objectionable', ban: true, deletePhotos: true }).expect(204);
    expect(await hostAlbum()).not.toContain(ticket.body.photoId);
    await http().post('/join').set(as(g)).send({ code: joinCode }).expect(403);

    // Older app builds (no reason) still remove and ban.
    const g2 = `rmg2${run}`;
    await http().post('/join').set(as(g2)).send({ code: joinCode }).expect(201);
    const g2Id = (await http().get('/me').set(as(g2)).expect(200)).body.id as string;
    await http().delete(`/events/${eventId}/members/${g2Id}`).set(as(h)).expect(204);
    await http().post('/join').set(as(g2)).send({ code: joinCode }).expect(403);
  }, 60_000);

  it('resets a forgotten password with an emailed code, and signs every other phone out', async () => {
    const http = () => request(app.getHttpServer());
    const sent: { to: string; code: string | null }[] = [];
    const mail = vi.spyOn(app.get(MailService), 'passwordReset').mockImplementation(async (m) => {
      sent.push({ to: m.to, code: m.code });
      return true;
    });
    const email = `reset${run}@example.org`;
    const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
    const first = (await http().post('/auth/signup').send({ name: 'Reset Me', email, password: 'old-password-1' }).expect(201)).body.token as string;
    await http().get('/me').set(bearer(first)).expect(200);

    // Unknown emails get the same answer and no email; a second ask within a minute sends nothing.
    await http().post('/auth/password/forgot').send({ email: `nobody${run}@example.org` }).expect(204);
    expect(sent).toHaveLength(0);
    await http().post('/auth/password/forgot').send({ email: email.toUpperCase() }).expect(204);
    await http().post('/auth/password/forgot').send({ email }).expect(204);
    expect(sent).toHaveLength(1);
    const code = sent[0].code!;
    expect(sent[0].to).toBe(email);
    expect(code).toMatch(/^\d{6}$/);

    // Tokens carry their issue time in whole seconds: let the first one be clearly older.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const wrong = code === '000000' ? '000001' : '000000';
    await http().post('/auth/password/reset').send({ email, code: wrong, password: 'new-password-1' }).expect(400);
    await http().post('/auth/password/reset').send({ email, code: '12', password: 'new-password-1' }).expect(400);
    await http().post('/auth/password/reset').send({ email, code, password: 'short' }).expect(400);
    const reset = await http().post('/auth/password/reset').send({ email, code, password: 'new-password-1' }).expect(200);

    // Signed in on this phone, signed out everywhere else, and only the new password works.
    await http().get('/me').set(bearer(reset.body.token as string)).expect(200);
    await http().get('/me').set(bearer(first)).expect(401);
    await http().post('/auth/login').send({ email, password: 'old-password-1' }).expect(401);
    await http().post('/auth/login').send({ email, password: 'new-password-1' }).expect(200);
    // A code works once.
    await http().post('/auth/password/reset').send({ email, code, password: 'another-password-1' }).expect(400);

    // Five wrong tries use a code up, even if the sixth is right.
    const email2 = `reset2${run}@example.org`;
    await http().post('/auth/signup').send({ name: 'Guess Me', email: email2, password: 'old-password-2' }).expect(201);
    await http().post('/auth/password/forgot').send({ email: email2 }).expect(204);
    const code2 = sent[1].code!;
    const wrong2 = code2 === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i++) {
      await http().post('/auth/password/reset').send({ email: email2, code: wrong2, password: 'new-password-2' }).expect(400);
    }
    await http().post('/auth/password/reset').send({ email: email2, code: code2, password: 'new-password-2' }).expect(400);
    await http().post('/auth/login').send({ email: email2, password: 'old-password-2' }).expect(200);
    mail.mockRestore();
  });

  it('sends a reset code to an Apple account\'s confirmed email, and the code sets its first password', async () => {
    const http = () => request(app.getHttpServer());
    const sent: { to: string; code: string; firstPassword?: boolean }[] = [];
    const mail = vi.spyOn(app.get(MailService), 'passwordReset').mockImplementation(async (m) => {
      sent.push(m);
      return true;
    });
    const me = (await http().get('/me').set(as(`apple${run}`)).expect(200)).body;
    const real = `apple.real.${run}@example.com`;
    const unconfirmed = `apple.unconfirmed.${run}@example.com`;
    // Signed in with Apple's "Hide my email", no password, and their real address confirmed in the app.
    await app.get<Db>(DB).update(usersTable).set({ email: `${run}a@privaterelay.appleid.com`, contactEmail: real, contactEmailVerifiedAt: new Date() }).where(eq(usersTable.id, me.id));

    await http().post('/auth/password/forgot').send({ email: real.toUpperCase() }).expect(204);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: real, firstPassword: true });
    await http().post('/auth/password/reset').send({ email: real, code: sent[0]!.code, password: 'first-password-1' }).expect(200);
    // Either address signs in with it now.
    expect((await http().post('/auth/login').send({ email: real, password: 'first-password-1' }).expect(200)).body.user.id).toBe(me.id);
    await http().post('/auth/login').send({ email: `${run}a@privaterelay.appleid.com`, password: 'first-password-1' }).expect(200);

    // An address they never confirmed finds nothing.
    await app.get<Db>(DB).update(usersTable).set({ contactEmail: unconfirmed, contactEmailVerifiedAt: null }).where(eq(usersTable.id, me.id));
    await new Promise((r) => setTimeout(r, 0));
    const before = sent.length;
    await http().post('/auth/password/forgot').send({ email: unconfirmed }).expect(204);
    expect(sent).toHaveLength(before);
    mail.mockRestore();
  });

  it('raises one event\'s limits with a custom package, and tells the host who was turned away', async () => {
    const http = () => request(app.getHttpServer());
    const h = `cp-host${run}`;
    const created = await http().post('/events').set(as(h)).send({ name: 'Annual offsite' }).expect(201);
    const eventId = created.body.id as string;
    const code = created.body.joinCode as string;
    expect(created.body).toMatchObject({ limits: { maxGuests: PLANS.free.maxGuests, maxGuestShots: 10 }, customPackage: false, turnedAway: 0 });

    // Free takes 10 guests; the 11th is turned away, and the host is told (once per person).
    for (let i = 0; i < PLANS.free.maxGuests; i++) await http().post('/join').set(as(`cp-g${i}-${run}`)).send({ code }).expect(201);
    const late = `cp-late${run}`;
    for (let i = 0; i < 2; i++) {
      const full = await http().post('/join').set(as(late)).send({ code }).expect(403);
      expect(full.body.code).toBe('EVENT_FULL');
    }
    expect((await http().get(`/events/${eventId}`).set(as(h))).body.turnedAway).toBe(1);
    expect((await http().get(`/events/${eventId}`).set(as('cp-g0-' + run))).body.turnedAway).toBe(0); // only the host sees it

    // Klickers sets a custom package (admin tool): 12 guests and up to 100 shots each.
    const db = app.get<Db>(DB);
    await db.update(eventsTable).set({ customLimits: { maxGuests: 12, maxGuestShots: 100 } }).where(eq(eventsTable.id, eventId));
    const custom = (await http().get(`/events/${eventId}`).set(as(h)).expect(200)).body;
    expect(custom).toMatchObject({ plan: 'free', customPackage: true, limits: { maxGuests: 12, maxGuestShots: 100, photographers: PLANS.free.photographers } });

    // The person turned away gets in now, and is no longer counted as waiting.
    await http().post('/join').set(as(late)).send({ code }).expect(201);
    expect((await http().get(`/events/${eventId}`).set(as(h))).body.turnedAway).toBe(0);

    // Bigger rolls are allowed up to the custom limit; past it, the host is pointed at a custom package.
    expect((await http().patch(`/events/${eventId}`).set(as(h)).send({ guestPhotoLimit: 100 }).expect(200)).body.guestPhotoLimit).toBe(100);
    const tooMany = await http().patch(`/events/${eventId}`).set(as(h)).send({ guestPhotoLimit: 150 }).expect(403);
    expect(tooMany.body).toMatchObject({ code: 'PLAN_REQUIRED' });
    expect(tooMany.body.message).toContain('custom package');
    await http().patch(`/events/${eventId}`).set(as(h)).send({ guestPhotoLimit: 120 }).expect(400); // not a choice
    expect((await http().get(`/events/${eventId}`).set(as(late))).body.photoLimit).toBe(100);

    // Full again at 12; an upgrade gives more room and clears the waiting list. The custom limits still count where bigger.
    await http().post('/join').set(as(`cp-g10-${run}`)).send({ code }).expect(201);
    await http().post('/join').set(as(`cp-late2${run}`)).send({ code }).expect(403);
    expect((await http().get(`/events/${eventId}`).set(as(h))).body.turnedAway).toBe(1);
    await upgrade(as(h), eventId, 'party');
    const upgraded = (await http().get(`/events/${eventId}`).set(as(h))).body;
    expect(upgraded).toMatchObject({ turnedAway: 0, customPackage: true, limits: { maxGuests: PLANS.party.maxGuests, maxGuestShots: 100 } });
  });

  it('rejects bad input and missing auth', async () => {
    await request(app.getHttpServer()).post('/events').set(as(host)).send({ name: 'x' }).expect(400);
    await request(app.getHttpServer()).get('/events').expect(401);
  });
});
