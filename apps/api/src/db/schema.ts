import { randomBytes } from 'node:crypto';

import { ARCHIVE_SCOPES, EVENT_TYPES, MEDIA_KINDS, NAME_JOINERS, PHOTO_FILTERS, PLAN_IDS, REMOVAL_REASONS, REPORT_REASONS, REVEAL_MODES, type CustomLimits, type EventTheme, type FrameTemplate, type NotificationAction, type SavedColors } from '@eventshare/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
};

export const memberRole = pgEnum('member_role', ['host', 'photographer', 'member']);
export const memberStatus = pgEnum('member_status', ['active', 'removed']);
export const removalReason = pgEnum('removal_reason', REMOVAL_REASONS);
export const photoStatus = pgEnum('photo_status', ['pending', 'processing', 'ready', 'failed']);
export const photoVisibility = pgEnum('photo_visibility', ['visible', 'hidden']);
export const eventType = pgEnum('event_type', EVENT_TYPES);
export const revealMode = pgEnum('reveal_mode', REVEAL_MODES);
export const photoFilter = pgEnum('photo_filter', PHOTO_FILTERS);
export const mediaKind = pgEnum('media_kind', MEDIA_KINDS);
export const archiveScope = pgEnum('archive_scope', ARCHIVE_SCOPES);
export const eventPlan = pgEnum('event_plan', PLAN_IDS);
export const archiveStatus = pgEnum('archive_status', ['building', 'ready', 'failed']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  /**
   * Who signs this user in: `local_<uuid>` for our own email + password accounts, `apple_<sub>` /
   * `google_<sub>` for Sign in with Apple / Google. Our own `id` is what every other table references.
   */
  authId: text('auth_id').notNull().unique(),
  name: text('name').notNull(),
  /** Stored lowercased; one account per email. */
  email: text('email').unique(),
  /**
   * The email the person typed on their profile, for when the sign-in email is hidden (Apple's
   * "Hide my email") or missing. Unverified: shown and used to reach them, never to sign anyone in
   * or match accounts. Sign-in only ever uses `email` above.
   */
  contactEmail: text('contact_email'),
  /** They typed back the code we emailed to contactEmail: only then do invites to it find them. */
  contactEmailVerifiedAt: timestamp('contact_email_verified_at', { withTimezone: true }),
  /** An email being added: the code we sent to it (hashed), until it's typed back or runs out. */
  pendingEmail: text('pending_email'),
  pendingEmailCodeHash: text('pending_email_code_hash'),
  pendingEmailSentAt: timestamp('pending_email_sent_at', { withTimezone: true }),
  pendingEmailAttempts: integer('pending_email_attempts').notNull().default(0),
  /** argon2id hash. Null for accounts that sign in elsewhere (dev users). */
  passwordHash: text('password_hash'),
  /** Login tokens issued before this moment are refused (set when the password is reset). */
  sessionsValidAfter: timestamp('sessions_valid_after', { withTimezone: true }),
  avatarUrl: text('avatar_url'),
  /** Colours of their own they've used on events, newest first, offered on their other events. */
  savedColors: jsonb('saved_colors').$type<SavedColors[]>().notNull().default([]),
  ...timestamps,
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const events = pgTable(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    /** Display name: the title, or the couple's names for a wedding (kept in step by the service). */
    name: text('name').notNull(),
    type: eventType('type').notNull().default('other'),
    /** A wedding's couple, shown as "partner1 joiner partner2". */
    partner1: text('partner1'),
    partner2: text('partner2'),
    joiner: text('joiner').$type<(typeof NAME_JOINERS)[number]>().notNull().default('&'),
    /** "Hosted by", or the company for corporate events. */
    organizer: text('organizer'),
    /** The host's welcome line on the event's home. */
    tagline: text('tagline'),
    location: text('location'),
    /**
     * The venue picked from a map search (Apple Maps on iPhone; any map provider later): its full
     * address and map point, so guests get exact directions. Null when the venue was only typed.
     * `location` stays the name shown everywhere.
     */
    locationAddress: text('location_address'),
    locationLat: doublePrecision('location_lat'),
    locationLng: doublePrecision('location_lng'),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    /** The last day (midday, like startsAt) of an event over several days; null for one day. */
    endsAt: timestamp('ends_at', { withTimezone: true }),
    /** The 6-digit code people type. Host can rotate it (with the invite token). */
    joinCode: text('join_code').notNull().unique(),
    /** The secret in invite links and QR codes: can't be guessed, unlike the 6 digits. */
    inviteToken: text('invite_token')
      .notNull()
      .unique()
      .$defaultFn(() => randomBytes(16).toString('hex')),
    coverPhotoId: uuid('cover_photo_id'),
    /**
     * How many photos each guest may upload: 10, 24, 36 or 50 (75 to 300 on a custom package); null
     * is no limit. Older events may have 20/40/60.
     */
    guestPhotoLimit: integer('guest_photo_limit').default(36),
    /** The package the host bought (see PLANS). Events from before packages were made Branded. */
    plan: eventPlan('plan').notNull().default('free'),
    /**
     * A custom package Klickers agreed with the host (scripts: dist/admin/custom-package.js): limits
     * that raise the package's. Null: just the package. Validated by customLimitsSchema.
     */
    customLimits: jsonb('custom_limits').$type<CustomLimits>(),
    revealMode: revealMode('reveal_mode').notNull().default('live'),
    /** Until then guests see only their own photos. Null: open now. */
    albumOpensAt: timestamp('album_opens_at', { withTimezone: true }),
    requireReview: boolean('require_review').notNull().default(false),
    /** People who type the code wait for the host's OK; invite links, QR codes and invited photographers don't. */
    approveGuests: boolean('approve_guests').notNull().default(false),
    allowDownloads: boolean('allow_downloads').notNull().default(true),
    allowLibraryUploads: boolean('allow_library_uploads').notNull().default(true),
    dateStamp: boolean('date_stamp').notNull().default(true),
    /** "Find my photos": guests can opt in with a selfie to see the photos they're in. Off by default. */
    findMyPhotos: boolean('find_my_photos').notNull().default(true),
    filter: photoFilter('filter').notNull().default('natural'),
    /** The host's shot list. */
    prompts: jsonb('prompts').$type<string[]>().notNull().default([]),
    /** The host's theme (validated by eventThemeSchema). Null is eventShare's own look. */
    theme: jsonb('theme').$type<EventTheme>(),
    /** Storage keys of the host's logo and poster (events/<id>/logo|poster/...). */
    logoKey: text('logo_key'),
    posterKey: text('poster_key'),
    /** The host's frame for saved photos: a PNG with a see-through middle. */
    frameKey: text('frame_key'),
    /** Or a ready-made frame (validated by frameTemplateSchema). Only one of the two is set. */
    frameTemplate: jsonb('frame_template').$type<FrameTemplate>(),
    ...timestamps,
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    check('events_guest_photo_limit_check', sql`${t.guestPhotoLimit} IS NULL OR ${t.guestPhotoLimit} IN (10, 24, 36, 50, 75, 100, 150, 200, 300, 20, 40, 60)`),
    check('events_joiner_check', sql`${t.joiner} IN ('&', 'and', '+')`),
  ],
);

export const eventMembers = pgTable(
  'event_members',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: memberRole('role').notNull().default('member'),
    status: memberStatus('status').notNull().default('active'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
    removedAt: timestamp('removed_at', { withTimezone: true }),
    /** Removed by the host and never allowed back (a plain removal can rejoin with the code). */
    banned: boolean('banned').notNull().default(false),
    /** Why the host removed them, and their own words (required for "other"). */
    removedReason: removalReason('removed_reason'),
    removedNote: text('removed_note'),
    /**
     * Photos this person has started uploading here. Raised atomically, only while under their
     * limit, so concurrent uploads can't overshoot. Deleting a photo doesn't give the slot back.
     */
    photosUsed: integer('photos_used').notNull().default(0),
    /** Extra shots the hosts gave this guest on top of the event's allowance. */
    bonusShots: integer('bonus_shots').notNull().default(0),
    /** Video and voice time this person has used here, raised the same way (never past the limit). */
    videoMsUsed: integer('video_ms_used').notNull().default(0),
    voiceMsUsed: integer('voice_ms_used').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] }), index('event_members_user_idx').on(t.userId)],
);

/**
 * The host's email invites to be a designated photographer. An open invite (neither accepted nor
 * cancelled) holds one of the event's photographer slots; joining with that email accepts it.
 */
export const photographerInvites = pgTable(
  'photographer_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    name: text('name').notNull(),
    /** Stored lowercased, like users.email. */
    email: text('email').notNull(),
    /** 'photographer' (holds a photographer slot) or 'member' (a guest invite). */
    role: text('role').$type<'photographer' | 'member'>().notNull().default('photographer'),
    invitedBy: uuid('invited_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedBy: uuid('accepted_by').references(() => users.id),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    /** When the invite email went out (null: not sent, e.g. no mail service set up). */
    emailedAt: timestamp('emailed_at', { withTimezone: true }),
  },
  (t) => [
    // One open invite per email per event.
    uniqueIndex('photographer_invites_open_uidx')
      .on(t.eventId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.cancelledAt} is null`),
  ],
);

export const photos = pgTable(
  'photos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    uploaderId: uuid('uploader_id')
      .notNull()
      .references(() => users.id),
    clientUploadId: uuid('client_upload_id').notNull(),
    storageKey: text('storage_key').notNull(),
    /** Photos and videos have a preview; voice notes don't. */
    thumbKey: text('thumb_key'),
    /** Photos: the mid-size image shown when one is opened. Older photos don't have it. */
    previewKey: text('preview_key'),
    /** Set while a big file is going up in pieces. */
    multipartUploadId: text('multipart_upload_id'),
    /** A photo, a video or a voice note: all live in the album together. */
    kind: mediaKind('kind').notNull().default('photo'),
    /** Videos and voice notes, as read from the file itself. */
    /** When the photo's faces were looked for (null: not yet). */
    facesScannedAt: timestamp('faces_scanned_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    contentType: text('content_type').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    width: integer('width'),
    height: integer('height'),
    takenAt: timestamp('taken_at', { withTimezone: true }),
    status: photoStatus('status').notNull().default('pending'),
    visibility: photoVisibility('visibility').notNull().default('visible'),
    /** A guest photo waiting for the host's OK (when the event requires review). */
    pendingReview: boolean('pending_review').notNull().default(false),
    /** The shot-list prompt it was taken for. */
    prompt: text('prompt'),
    ...timestamps,
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    // Idempotent uploads: a retried upload from the same phone maps to the same row.
    uniqueIndex('photos_uploader_client_upload_uidx').on(t.uploaderId, t.clientUploadId),
    // Gallery pagination (newest first), skipping deleted rows.
    index('photos_event_gallery_idx')
      .on(t.eventId, t.createdAt.desc(), t.id.desc())
      .where(sql`${t.deletedAt} IS NULL`),
  ],
);

export const refillStatus = pgEnum('refill_status', ['pending', 'approved', 'declined']);

/** A guest out of shots asking the hosts for more. One open request per guest per event. */
export const shotRefillRequests = pgTable(
  'shot_refill_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    status: refillStatus('status').notNull().default('pending'),
    shots: integer('shots'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('refill_open_uidx').on(t.eventId, t.userId).where(sql`${t.status} = 'pending'`),
    index('refill_event_status_idx').on(t.eventId, t.status),
  ],
);

/**
 * Someone who tried to join while the event's guest list was full, so the host can be told.
 * One row per person; cleared when they get in, and for the whole event when its limits change.
 */
/** People who typed the code of an event that approves new guests, waiting (or turned down). */
export const eventJoinRequests = pgTable(
  'event_join_requests',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /** The host said no: asking again doesn't reach them. */
    declinedAt: timestamp('declined_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

export const eventTurnedAway = pgTable(
  'event_turned_away',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

/**
 * Faces found in a photo, as faceprints (128 numbers from the SFace model), made on the phone
 * that uploaded it, or later by the host's phone for older photos. No picture of the face is kept.
 */
export const photoFaces = pgTable(
  'photo_faces',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    /** Which model made it: only faceprints from the same model can be compared. */
    model: text('model').notNull(),
    embedding: vector('embedding', { dimensions: 128 }).notNull(),
    /** Where the face is, as fractions of the picture: [x, y, width, height]. */
    box: real('box').array().notNull(),
  },
  (t) => [index('photo_faces_event_idx').on(t.eventId, t.model), index('photo_faces_photo_idx').on(t.photoId)],
);

/**
 * A guest's opted-in selfie faceprint for one event (the selfie itself never leaves the phone).
 * Deleted when they switch it off, or when the host turns Find my photos off.
 */
export const faceProfiles = pgTable(
  'face_profiles',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    model: text('model').notNull(),
    embedding: vector('embedding', { dimensions: 128 }).notNull(),
    consentedAt: timestamp('consented_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })],
);

/** One like per person per photo. */
export const photoLikes = pgTable(
  'photo_likes',
  {
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.photoId, t.userId] })],
);

export const reportReason = pgEnum('report_reason', REPORT_REASONS);

/** A member reporting a photo as objectionable. One report per person per photo. */
export const photoReports = pgTable(
  'photo_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    photoId: uuid('photo_id')
      .notNull()
      .references(() => photos.id),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id),
    reason: reportReason('reason').notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('photo_reports_photo_reporter_uidx').on(t.photoId, t.reporterId), index('photo_reports_reporter_idx').on(t.reporterId)],
);

/** Blocking: the blocker never sees what the blocked person adds, in any event. */
export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id),
    ...timestamps,
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] }), check('user_blocks_not_self', sql`${t.blockerId} <> ${t.blockedId}`)],
);

/**
 * "Download all" ZIPs. One per event and choice is reused while its photos haven't changed
 * (same fingerprint); each is deleted after a few days.
 */
export const eventArchives = pgTable(
  'event_archives',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    scope: archiveScope('scope').notNull(),
    status: archiveStatus('status').notNull().default('building'),
    /** Storage key of the ZIP (archives/<eventId>/<id>.zip). */
    key: text('key').notNull(),
    /** Which photos went in: their count, total size and newest upload. Any change means a new ZIP. */
    fingerprint: text('fingerprint').notNull(),
    photoCount: integer('photo_count').notNull(),
    byteSize: bigint('byte_size', { mode: 'number' }).notNull(),
    ...timestamps,
  },
  (t) => [index('event_archives_event_scope_idx').on(t.eventId, t.scope)],
);

/**
 * Store payments that upgraded an event. A transaction can only ever be used once, so one
 * payment never upgrades two events. Checked with RevenueCat before it is saved.
 */
export const eventPurchases = pgTable(
  'event_purchases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    plan: eventPlan('plan').notNull(),
    productId: text('product_id').notNull(),
    /** RevenueCat's id for the payment (unique across stores). */
    transactionId: text('transaction_id').notNull(),
    store: text('store').notNull(),
    sandbox: boolean('sandbox').notNull(),
    purchasedAt: timestamp('purchased_at', { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (t) => [uniqueIndex('event_purchases_transaction_idx').on(t.transactionId), index('event_purchases_event_idx').on(t.eventId)],
);

/**
 * Forgot password: a 6-digit code emailed to the account's address. Only a keyed hash is kept, it
 * lasts 15 minutes, allows 5 tries, and works once. A newer code replaces older ones.
 */
export const passwordResets = pgTable(
  'password_resets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    codeHash: text('code_hash').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    usedAt: timestamp('used_at', { withTimezone: true }),
    ...timestamps,
  },
  (t) => [index('password_resets_user_idx').on(t.userId)],
);

/**
 * The in-app notifications list (and what push sends). Words are written here, on the server, so
 * they can change without an app update. `dedupeKey` keeps one of each per person
 * (e.g. "starts_today:<event>"), so reminders and repeats never double up.
 */
export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    kind: text('kind').notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    eventId: uuid('event_id').references(() => events.id),
    action: jsonb('action').$type<NotificationAction>().notNull(),
    dedupeKey: text('dedupe_key').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('notifications_user_dedupe_uidx').on(t.userId, t.dedupeKey), index('notifications_user_created_idx').on(t.userId, t.createdAt)],
);

/** Phones to push to: one row per device token, moved to whoever signed in on it last. */
export const pushTokens = pgTable('push_tokens', {
  token: text('token').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  platform: text('platform').notNull(),
  sandbox: boolean('sandbox').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
