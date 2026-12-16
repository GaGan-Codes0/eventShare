/**
 * API contract shared by apps/mobile and apps/api.
 * Request bodies are zod schemas (validated on the server, reused for forms in the app);
 * responses are plain types.
 */
import { z } from 'zod';

// ---------- limits ----------

/** Max size of a single original photo upload. Originals are never recompressed. */
export const MAX_PHOTO_BYTES = 50 * 1024 * 1024;
export const ALLOWED_PHOTO_TYPES = ['image/jpeg', 'image/heic', 'image/heif', 'image/png', 'image/webp'] as const;

/** What a guest can add: photos, videos and voice notes. Videos and voice keep their own time limits. */
export const MEDIA_KINDS = ['photo', 'video', 'voice'] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];
export const ALLOWED_VIDEO_TYPES = ['video/mp4', 'video/quicktime'] as const;
export const ALLOWED_AUDIO_TYPES = ['audio/mp4', 'audio/x-m4a', 'audio/aac'] as const;
/** Videos are kept exactly as recorded (no quality cap); a single upload can be up to 5 GB. */
export const MAX_VIDEO_BYTES = 5 * 1024 * 1024 * 1024;
export const MAX_VOICE_BYTES = 50 * 1024 * 1024;
/** Video time per person per event, in total. Photographers get the same for now. */
export const VIDEO_LIMIT_MS = 5 * 60_000;
/** Voice-note time per person per event, in total. */
export const VOICE_LIMIT_MS = 60_000;
export const PHOTO_PAGE_SIZE = 60;
export const MAX_THUMB_BYTES = 2 * 1024 * 1024;
/** Long edge of the gallery preview the phone generates. */
export const THUMB_MAX_EDGE = 720;
/** The image shown when a photo is opened: sharp on any phone, a fraction of the original's size. */
export const PREVIEW_MAX_EDGE = 1600;
export const MAX_PREVIEW_BYTES = 5 * 1024 * 1024;
/** Files this big go up in pieces, so a dropped connection only costs the current piece. */
export const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024;
export const MULTIPART_PART_BYTES = 10 * 1024 * 1024;

// ---------- users ----------

export type User = {
  id: string;
  name: string;
  /** The email to show and reach them at: the one they typed on their profile, else their sign-in email (never Apple's hidden relay). */
  email: string | null;
  avatarUrl: string | null;
  /** Their sign-in email is hidden (Apple's "Hide my email") or missing, so the profile asks for one. */
  emailHidden: boolean;
  /** No name or reachable email yet: the app offers the profile screen once after sign-in (skippable). */
  needsProfile: boolean;
  /**
   * No confirmed email we can reach them at (Apple's "Hide my email", or none): invites sent to
   * their real address can't find them. The app keeps asking (never forces it: Apple's rule).
   */
  needsEmail: boolean;
  /** Colours of their own they've used on their events, newest first (for their other events). */
  savedColors: SavedColors[];
};

/** Edit profile: the name everyone sees, and (when the sign-in email is hidden) an email to reach them at. */
export const updateProfileSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(80),
  email: z.string().trim().toLowerCase().pipe(z.email('Enter a valid email')).optional(),
});
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;

// ── Auth ──────────────────────────────────────────────────────────────────────

export const PASSWORD_MIN_LENGTH = 8;

const email = z.string().trim().toLowerCase().pipe(z.email('Enter a valid email'));

/** Adding an email to a profile: we send a 6-digit code to it, and it's saved once the code comes back. */
export const emailCodeSchema = z.object({ email });
export type EmailCodeInput = z.infer<typeof emailCodeSchema>;
export const verifyEmailSchema = z.object({ email, code: z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code') });
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;

export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(80),
  email,
  password: z.string().min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`).max(128),
});
export type SignupInput = z.infer<typeof signupSchema>;

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password').max(128),
});
export type LoginInput = z.infer<typeof loginSchema>;

/**
 * Sign in with Apple: the identity token Apple gave the phone, the random nonce the phone made
 * (Apple signs its hash into the token), and the name, which Apple only shares the first time.
 */
export const appleSignInSchema = z.object({
  identityToken: z.string().min(20).max(4096),
  nonce: z.string().min(16).max(128),
  name: z.string().trim().max(80).optional(),
});
export type AppleSignInInput = z.infer<typeof appleSignInSchema>;

/** Sign in with Google: the ID token Google's sign-in sheet gave the app. Google sends the name and photo inside it. */
export const googleSignInSchema = z.object({ idToken: z.string().min(20).max(4096) });
export type GoogleSignInInput = z.infer<typeof googleSignInSchema>;

/** Forgot password, step 1: email a 6-digit code to this address (always answers the same way). */
export const forgotPasswordSchema = z.object({ email });
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const RESET_CODE_LENGTH = 6;

/** Forgot password, step 2: the emailed code and a new password. Answers with a session. */
export const resetPasswordSchema = z.object({
  email,
  code: z
    .string()
    .trim()
    .regex(new RegExp(`^\\d{${RESET_CODE_LENGTH}}$`), `Enter the ${RESET_CODE_LENGTH}-digit code from the email`),
  password: z.string().min(PASSWORD_MIN_LENGTH, `Use at least ${PASSWORD_MIN_LENGTH} characters`).max(128),
});
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

/** Returned by sign up and log in. Send `token` as `Authorization: Bearer <token>`. */
export type AuthSession = { token: string; user: User };

// ---------- events ----------

/** `member` is a guest. A photographer is a guest the host trusts with a much bigger allowance. */
export const EVENT_ROLES = ['host', 'photographer', 'member'] as const;
export type EventRole = (typeof EVENT_ROLES)[number];

/** What's being celebrated. Sets the starting theme, fonts and shot list. */
export const EVENT_TYPES = ['wedding', 'corporate', 'birthday', 'other'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** A wedding is named after the couple, joined by one of these: "Bride & Groom". */
export const NAME_JOINERS = ['&', 'and', '+'] as const;
export type NameJoiner = (typeof NAME_JOINERS)[number];

/** Shots per guest the host can pick, or null for no limit. 36 (a roll of film) by default. */
export const GUEST_PHOTO_LIMITS = [10, 24, 36, 50] as const;
/** Bigger rolls, only for events on a custom package that allows them. */
export const CUSTOM_GUEST_PHOTO_LIMITS = [75, 100, 150, 200, 300] as const;
export const ALL_GUEST_PHOTO_LIMITS = [...GUEST_PHOTO_LIMITS, ...CUSTOM_GUEST_PHOTO_LIMITS] as const;
export type GuestPhotoLimit = (typeof ALL_GUEST_PHOTO_LIMITS)[number];
export const DEFAULT_GUEST_PHOTO_LIMIT: GuestPhotoLimit = 36;
export const PHOTOGRAPHER_PHOTO_LIMIT = 1000;
/** The host's own shots per event: the same as a designated photographer. */
export const HOST_PHOTO_LIMIT = 1000;
export const MAX_PHOTOGRAPHERS = 3;

/**
 * How many photos someone in this role may upload to one event; null means no limit.
 * Events made before the 10/24/36/50 choices may still have 20, 40 or 60 for guests.
 */
export function photoLimitFor(role: EventRole, guestPhotoLimit: number | null, bonusShots = 0): number | null {
  // The host's pass: 1,000 shots and no review.
  if (role === 'host') return HOST_PHOTO_LIMIT;
  if (role === 'photographer') return PHOTOGRAPHER_PHOTO_LIMIT;
  return guestPhotoLimit === null ? null : guestPhotoLimit + bonusShots;
}

// ---------- packages ----------

/**
 * What a host buys for one event, once. Guests and photographers always join free. Free is a
 * taster; the host upgrades the same event (never down). Prices are in rupees, tax included.
 */
export const PLAN_IDS = ['free', 'party', 'celebration', 'branded'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export type Plan = {
  id: PlanId;
  name: string;
  /** Rupees, tax included; 0 for free. */
  priceInr: number;
  /** Guests who can join (the host and photographers don't count). */
  maxGuests: number;
  /** The most shots per guest the host can pick. */
  maxGuestShots: number;
  /** Each guest's video and voice time in total, in milliseconds. */
  guestVideoMs: number;
  guestVoiceMs: number;
  /** Photographer slots, and the photos and videos all of them share. */
  photographers: number;
  photographerPhotos: number;
  photographerVideos: number;
  /** How long the gallery stays open, counted from the event day. */
  accessDays: number;
  /** Own name font (ready-made themes are in every package). */
  customLook: boolean;
  /** Own accent, background and text colours, saved to the host's profile for their other events. */
  customColors: boolean;
  /** Download everything as a ZIP of originals. */
  downloadAll: boolean;
  /** Logo, photo frames and approving photos before they show. */
  branding: boolean;
};

const SECOND = 1000;
export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: 'free',
    name: 'Try Klickers',
    priceInr: 0,
    maxGuests: 10,
    maxGuestShots: 10,
    guestVideoMs: 30 * SECOND,
    guestVoiceMs: 60 * SECOND,
    photographers: 1,
    photographerPhotos: 50,
    photographerVideos: 1,
    accessDays: 7,
    customLook: false,
    customColors: false,
    downloadAll: false,
    branding: false,
  },
  party: {
    id: 'party',
    name: 'Party',
    priceInr: 999,
    maxGuests: 75,
    maxGuestShots: 24,
    guestVideoMs: 30 * SECOND,
    guestVoiceMs: 60 * SECOND,
    photographers: 1,
    photographerPhotos: 500,
    photographerVideos: 5,
    accessDays: 90,
    customLook: false,
    customColors: true,
    downloadAll: false,
    branding: false,
  },
  celebration: {
    id: 'celebration',
    name: 'Celebration',
    priceInr: 2499,
    maxGuests: 200,
    maxGuestShots: 50,
    guestVideoMs: 30 * SECOND,
    guestVoiceMs: 60 * SECOND,
    photographers: 2,
    photographerPhotos: 3000,
    photographerVideos: 30,
    accessDays: 365,
    customLook: true,
    customColors: true,
    downloadAll: true,
    branding: false,
  },
  branded: {
    id: 'branded',
    name: 'Branded Event',
    priceInr: 4999,
    maxGuests: 300,
    maxGuestShots: 50,
    guestVideoMs: 30 * SECOND,
    guestVoiceMs: 60 * SECOND,
    photographers: 3,
    photographerPhotos: 5000,
    photographerVideos: 50,
    accessDays: 365,
    customLook: true,
    customColors: true,
    downloadAll: true,
    branding: true,
  },
};

/** Packages a host can move to from this one (upgrades only). */
export function upgradesFrom(plan: PlanId): Plan[] {
  return PLAN_IDS.slice(PLAN_IDS.indexOf(plan) + 1).map((id) => PLANS[id]);
}

/** The cheapest package that has this feature. */
export function planWith(feature: 'customLook' | 'customColors' | 'downloadAll' | 'branding'): Plan {
  return PLAN_IDS.map((id) => PLANS[id]).find((p) => p[feature])!;
}

/** Shot choices up to an event's most shots per guest (see EventLimits.maxGuestShots). */
export function guestShotChoices(maxGuestShots: number): GuestPhotoLimit[] {
  return ALL_GUEST_PHOTO_LIMITS.filter((n) => n <= maxGuestShots);
}

// ---------- an event's own limits ----------

/** What an event allows: its package's numbers, raised where Klickers agreed a custom package. */
export type EventLimits = Pick<
  Plan,
  'maxGuests' | 'maxGuestShots' | 'guestVideoMs' | 'guestVoiceMs' | 'photographers' | 'photographerPhotos' | 'photographerVideos' | 'accessDays'
>;
export const LIMIT_KEYS = [
  'maxGuests',
  'maxGuestShots',
  'guestVideoMs',
  'guestVoiceMs',
  'photographers',
  'photographerPhotos',
  'photographerVideos',
  'accessDays',
] as const satisfies readonly (keyof EventLimits)[];

const count = (max: number) => z.number().int().min(1).max(max);
/**
 * A custom package: limits Klickers set for one event after talking to its host (large or company
 * events). Only raises what the package gives; set by Klickers' admin tool, never by the app.
 */
export const customLimitsSchema = z
  .object({
    maxGuests: count(100_000),
    maxGuestShots: count(Math.max(...ALL_GUEST_PHOTO_LIMITS)),
    guestVideoMs: count(10 * 60_000),
    guestVoiceMs: count(10 * 60_000),
    photographers: count(50),
    photographerPhotos: count(1_000_000),
    photographerVideos: count(10_000),
    accessDays: count(3650),
  })
  .partial()
  .strict();
export type CustomLimits = z.infer<typeof customLimitsSchema>;

/** The event's limits: for each, the package's number or the custom one, whichever is bigger. */
export function limitsFor(plan: PlanId, custom?: CustomLimits | null): EventLimits {
  const base = PLANS[plan];
  const out = {} as EventLimits;
  for (const k of LIMIT_KEYS) out[k] = Math.max(base[k], custom?.[k] ?? 0);
  return out;
}

/** True when a custom package raises anything above the event's package. */
export function hasCustomLimits(plan: PlanId, custom?: CustomLimits | null): boolean {
  return LIMIT_KEYS.some((k) => (custom?.[k] ?? 0) > PLANS[plan][k]);
}

/**
 * The store product a host buys to move an event from one package to a bigger one (same id on the
 * App Store and Google Play). From Free it's the full package; from a paid package only the
 * difference is charged, e.g. Party to Branded costs ₹4,999 − ₹999.
 */
export function upgradeProductId(from: PlanId, to: PlanId): string {
  return from === 'free' ? `in.co.klyra.eventshare.${to}` : `in.co.klyra.eventshare.${from}_to_${to}`;
}

/** Which move a store product pays for (the reverse of upgradeProductId), or null for anything else. */
export function upgradeFromProductId(productId: string): { from: PlanId; to: PlanId } | null {
  for (const from of PLAN_IDS) for (const to of PLAN_IDS) if (from !== to && upgradeProductId(from, to) === productId) return { from, to };
  return null;
}

/** One package upgrade you paid for, and the event it went to. */
export type PurchaseRecord = {
  transactionId: string;
  from: PlanId;
  plan: PlanId;
  /** What the move costs in rupees at today's prices (the receipt from Apple or Google has the exact amount). */
  priceInr: number;
  /** Null once the event has been deleted. */
  eventId: string | null;
  eventName: string | null;
  purchasedAt: string;
  store: string;
  /** A test payment (TestFlight or a sandbox account): nobody was charged. */
  sandbox: boolean;
};

/** A store payment that never reached an event (app closed mid-upgrade, no signal), with the events it can still upgrade. */
export type UnusedPurchase = Omit<PurchaseRecord, 'eventId' | 'eventName'> & { events: { id: string; name: string }[] };

/** Account → Purchases. `storeChecked` is false when the payment service couldn't be reached (applied ones still show). */
export type PurchasesOverview = { applied: PurchaseRecord[]; unused: UnusedPurchase[]; storeChecked: boolean };

/**
 * Purchases → one payment. Its wording comes from the server (so it can change without an app
 * update): a status line and label/value rows. `unused` is set when it never reached an event.
 */
export type PurchaseDetail = {
  transactionId: string;
  title: string;
  priceInr: number;
  sandbox: boolean;
  status: { tone: 'ok' | 'notice' | 'danger'; text: string };
  rows: { label: string; value: string }[];
  eventId: string | null;
  unused: UnusedPurchase | null;
  /** Under Restore: what restoring this payment does. */
  restoreHint: string;
};
/** Restoring one payment: what happened, in words, and the payment now. */
export type RestorePurchaseResult = { message: string; detail: PurchaseDetail };

export const applyPurchaseSchema = z.object({ transactionId: z.string().trim().min(1).max(200), eventId: z.uuid() });
export type ApplyPurchaseInput = z.infer<typeof applyPurchaseSchema>;

/** What moving from one package to a bigger one costs, in rupees. */
export function upgradePriceInr(from: PlanId, to: PlanId): number {
  return PLANS[to].priceInr - PLANS[from].priceInr;
}

/** `transactionId` is the store payment (from RevenueCat) that paid for it; only test servers upgrade without one. */
export const changePlanSchema = z.object({ plan: z.enum(PLAN_IDS), transactionId: z.string().min(1).max(200).optional() });

/** Restore purchases: the package a forgotten payment moved the event to (null: nothing to restore), and the event now. */
export type RestorePlanResult = { restored: PlanId | null; event: EventDetail };
export type ChangePlanInput = z.infer<typeof changePlanSchema>;

const HOUR_MS = 60 * 60_000;
/** How long the camera stays open after the event day ends. */
export const SHOOTING_HOURS_AFTER_EVENT_DAY = 48;
/** A shot taken in time but stuck on a phone with no signal can still arrive this long after closing. */
export const LATE_UPLOAD_GRACE_MS = 24 * HOUR_MS;

/** The longest an event can run, first day to last. */
export const MAX_EVENT_DAYS = 14;
const DAY_MS = 24 * HOUR_MS;

/**
 * An event's days. Each is stored as midday on that day in the host's own time zone, so midnight
 * is 12 hours either side. No `endsAt` (or the same day) is a one-day event.
 */
export type EventDays = { startsAt: string | Date | null; endsAt?: string | Date | null };

/** How many days the event runs, first and last included. */
export function eventDayCount({ startsAt, endsAt }: EventDays): number {
  if (!startsAt || !endsAt) return 1;
  return Math.max(1, Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / DAY_MS) + 1);
}

/** The event's last day (its only day for a one-day event). */
export const lastDayOf = ({ startsAt, endsAt }: EventDays) => endsAt ?? startsAt;

/**
 * When shooting is possible: from the start of the first day to 48 hours after the last ends.
 * An event with no date has no window.
 */
export function shootingWindow(days: EventDays): { opensAt: number; closesAt: number } | null {
  if (!days.startsAt) return null;
  const first = new Date(days.startsAt).getTime();
  const last = new Date(lastDayOf(days)!).getTime();
  return { opensAt: first - 12 * HOUR_MS, closesAt: last + (12 + SHOOTING_HOURS_AFTER_EVENT_DAY) * HOUR_MS };
}

/** This day (stored as its midday) is over where the host is. Events are made for, and moved to, today or later. */
export function dayOver(day: string | Date, now = Date.now()): boolean {
  return now >= new Date(day).getTime() + 12 * HOUR_MS;
}

/** The event's last day is over. */
export function eventDayOver(days: EventDays & { startsAt: string | Date }, now = Date.now()): boolean {
  return dayOver(lastDayOf(days)!, now);
}

/** What's wrong with these days, if anything: the last before the first, or too many. */
export function eventDaysProblem({ startsAt, endsAt }: EventDays): string | null {
  if (!endsAt) return null;
  if (!startsAt) return 'Pick the first day too';
  if (new Date(endsAt).getTime() < new Date(startsAt).getTime()) return 'The last day can’t be before the first';
  if (eventDayCount({ startsAt, endsAt }) > MAX_EVENT_DAYS) return `An event can run up to ${MAX_EVENT_DAYS} days`;
  return null;
}

export type ShootingPhase = 'early' | 'open' | 'closed';

/** Guests wait for the first day; hosts and photographers can shoot before it. Nobody can after. */
export function shootingPhase(role: EventRole, days: EventDays, now = Date.now()): ShootingPhase {
  const window = shootingWindow(days);
  if (!window) return 'open';
  if (now >= window.closesAt) return 'closed';
  return role === 'member' && now < window.opensAt ? 'early' : 'open';
}

const guestPhotoLimit = z.union([
  z.literal(ALL_GUEST_PHOTO_LIMITS, { error: `Choose ${ALL_GUEST_PHOTO_LIMITS.join(', ')} or no limit` }),
  z.null(),
]);

/** When guests see each other's photos. Until then everyone sees only their own; the host sees all. */
export const REVEAL_MODES = ['live', 'after', 'morning'] as const;
export type RevealMode = (typeof REVEAL_MODES)[number];

/** A look shown on every photo in the event. Originals are always stored untouched. */
export const PHOTO_FILTERS = ['natural', 'golden', 'mono', 'faded'] as const;
export type PhotoFilter = (typeof PHOTO_FILTERS)[number];

/** The host's shot list: prompts guests can shoot for, e.g. "The first look". */
export const MAX_PROMPTS = 12;
const prompt = z.string().trim().min(1).max(60);
const prompts = z.array(prompt).max(MAX_PROMPTS, `Up to ${MAX_PROMPTS} prompts`);

// ---------- event themes ----------

/** Ready-made looks the host can pick. `sage` is eventShare's own; midnight and graphite are dark. */
export const THEME_PRESETS = ['sage', 'blush', 'marigold', 'midnight', 'navy', 'graphite'] as const;
export type ThemePreset = (typeof THEME_PRESETS)[number];

/** Accent colours offered with every theme; the host can also type their own. */
export const THEME_ACCENTS = ['#385447', '#A3455A', '#C4521A', '#B8862F', '#1F4FD1', '#5B4A9E', '#0E7A70', '#2A2A2A'] as const;
/** Page colours offered for your own colours: light ones first, then dark. */
export const THEME_BACKGROUNDS = ['#FFFFFF', '#FAF9F5', '#FBF5F3', '#FFF8EC', '#F4F6F9', '#11151E', '#101210', '#000000'] as const;
/** Text colours offered for your own colours. Text too light or dark for the page is adjusted until it reads. */
export const THEME_TEXTS = ['#141414', '#273C32', '#3D2428', '#3B2413', '#0E1A2C', '#F2EDDE', '#EDF0E8', '#FFFFFF'] as const;

/** Heading fonts. Body text is always DM Sans. */
export const FONT_PAIRINGS = ['classic', 'romantic', 'script', 'editorial', 'modern', 'bold'] as const;
export type FontPairing = (typeof FONT_PAIRINGS)[number];

/** What goes around the event poster. */
export const POSTER_FRAMES = ['none', 'line', 'double', 'polaroid'] as const;
export type PosterFrame = (typeof POSTER_FRAMES)[number];

const hexColor = z
  .string()
  .regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour like #385447')
  .transform((c) => c.toUpperCase());

/**
 * An event's look, chosen by the host: a preset, optionally their own colours (accent for buttons
 * and highlights, page background, text), a heading font and a poster frame. The app builds the
 * full palette. Null colours are the preset's own.
 */
export const eventThemeSchema = z.object({
  preset: z.enum(THEME_PRESETS),
  accent: hexColor.nullable(),
  background: hexColor.nullable().optional(),
  text: hexColor.nullable().optional(),
  fonts: z.enum(FONT_PAIRINGS),
  frame: z.enum(POSTER_FRAMES),
});
export type EventTheme = z.infer<typeof eventThemeSchema>;

/** A host's own colours. Null is the preset's own. */
export type OwnColors = { accent: string | null; background: string | null; text: string | null };
/** Own colours saved to the host's profile: the latest of each event they used some on. */
export type SavedColors = OwnColors & { eventId: string | null };
/** How many sets of their own colours a host keeps; the oldest goes first. */
export const MAX_SAVED_COLORS = 6;

/** The theme's own colours of the host's, if it has any. */
export function ownColorsOf(theme: EventTheme | null | undefined): OwnColors | null {
  if (!theme) return null;
  const c = { accent: theme.accent ?? null, background: theme.background ?? null, text: theme.text ?? null };
  return c.accent || c.background || c.text ? c : null;
}

export const sameColors = (a: OwnColors, b: OwnColors) => a.accent === b.accent && a.background === b.background && a.text === b.text;

/**
 * Ready-made frames for saved photos, so a host without a designer can have one: a style, a
 * colour, a short message and (optionally) the event's logo. Drawn on the phone when a guest saves.
 * polaroid: wide bottom border. classic: gold double line. band: a strip with logo and message.
 * confetti: dots around the border, message on top.
 */
export const FRAME_STYLES = ['polaroid', 'classic', 'band', 'confetti'] as const;
export type FrameStyle = (typeof FRAME_STYLES)[number];
/** Frame colours offered to the host: white, cream, black, forest, navy, wine, blush, gold. */
export const FRAME_COLORS = ['#FFFFFF', '#F3EBDD', '#111111', '#1F3329', '#0E1A2C', '#7A1F2B', '#F6E3DF', '#B8862F'] as const;
export const FRAME_MESSAGE_MAX = 60;
export const frameTemplateSchema = z.object({
  style: z.enum(FRAME_STYLES),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/, 'Use a colour like #1F3329')
    .transform((c) => c.toUpperCase()),
  message: z.string().trim().max(FRAME_MESSAGE_MAX),
  logo: z.boolean(),
});
export type FrameTemplate = z.infer<typeof frameTemplateSchema>;

/**
 * The host's own pictures: a logo, a poster that replaces the newest photo as the cover, and a
 * frame: a PNG with a see-through middle that guests can put around a photo when they save it.
 */
export const EVENT_IMAGE_KINDS = ['logo', 'poster', 'frame'] as const;
export type EventImageKind = (typeof EVENT_IMAGE_KINDS)[number];
export const EVENT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const MAX_EVENT_IMAGE_BYTES = 15 * 1024 * 1024;
/** The phone shrinks them before upload: long edge in pixels. */
export const EVENT_IMAGE_MAX_EDGE: Record<EventImageKind, number> = { logo: 512, poster: 1600, frame: 2400 };

export const createEventImageUploadSchema = z.object({
  kind: z.enum(EVENT_IMAGE_KINDS),
  contentType: z.enum(EVENT_IMAGE_TYPES),
  byteSize: z.number().int().positive().max(MAX_EVENT_IMAGE_BYTES, 'Pick an image under 15 MB'),
});
export type CreateEventImageUploadInput = z.infer<typeof createEventImageUploadSchema>;

/** Upload to `upload`, then save `key` as the event's logoKey / posterKey / frameKey. */
export type EventImageUpload = { key: string; upload: UploadTarget };

const imageKey = z.string().max(200).nullable();

const text = (max: number) => z.string().trim().max(max);

/**
 * A venue picked from a map search: what any map provider (Apple Maps, Google Places) can give.
 * The venue's name is the event's `location`; this adds where exactly it is.
 */
export const eventPlaceSchema = z.object({
  address: z.string().trim().max(300),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type EventPlace = z.infer<typeof eventPlaceSchema>;
/** Blank means not set. */
const optionalText = (max: number) =>
  text(max)
    .nullable()
    .transform((s) => s || null);

export const createEventSchema = z
  .object({
    type: z.enum(EVENT_TYPES).default('other'),
    /** The event's title. For weddings it's made from the couple's names instead. */
    name: text(80).optional(),
    partner1: text(40).optional(),
    partner2: text(40).optional(),
    joiner: z.enum(NAME_JOINERS).default('&'),
    /** "Hosted by", or the company for corporate events. */
    organizer: optionalText(80).optional(),
    tagline: optionalText(200).optional(),
    location: text(120).optional(),
    /** The venue's map point, when it was picked from a map search. */
    place: eventPlaceSchema.nullable().optional(),
    startsAt: z.iso.datetime().optional(),
    /** The last day of an event that runs over several days. */
    endsAt: z.iso.datetime().nullable().optional(),
    guestPhotoLimit: guestPhotoLimit.optional(),
    revealMode: z.enum(REVEAL_MODES).optional(),
    /** When the album opens for guests; the phone works it out from the reveal mode in local time. */
    albumOpensAt: z.iso.datetime().nullable().optional(),
    theme: eventThemeSchema.nullable().optional(),
    prompts: prompts.optional(),
  })
  .superRefine((v, ctx) => {
    if (v.type === 'wedding') {
      if (!v.partner1) ctx.addIssue({ code: 'custom', path: ['partner1'], message: 'Add both names' });
      if (!v.partner2) ctx.addIssue({ code: 'custom', path: ['partner2'], message: 'Add both names' });
    } else if (!v.name || v.name.length < 2) {
      ctx.addIssue({ code: 'custom', path: ['name'], message: 'Give your event a name' });
    }
    const days = eventDaysProblem({ startsAt: v.startsAt ?? null, endsAt: v.endsAt });
    if (days) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: days });
  });
/** What the app sends. */
export type CreateEventInput = z.input<typeof createEventSchema>;
/** What the server works with after validation. */
export type CreateEventData = z.output<typeof createEventSchema>;

export const updateEventSchema = z
  .object({
    type: z.enum(EVENT_TYPES),
    name: text(80).min(2, 'Give your event a name'),
    partner1: text(40).min(1, 'Add both names'),
    partner2: text(40).min(1, 'Add both names'),
    joiner: z.enum(NAME_JOINERS),
    organizer: optionalText(80),
    tagline: optionalText(200),
    location: optionalText(120),
    /**
     * The venue's map point. Changing `location` without sending `place` clears it: the typed name
     * no longer matches the picked place.
     */
    place: eventPlaceSchema.nullable(),
    startsAt: z.iso.datetime().nullable(),
    /** The last day; null makes it a one-day event. */
    endsAt: z.iso.datetime().nullable(),
    guestPhotoLimit,
    revealMode: z.enum(REVEAL_MODES),
    albumOpensAt: z.iso.datetime().nullable(),
    /** Guest photos wait for the host's OK before others see them. Photographers skip the queue. */
    requireReview: z.boolean(),
    /** People who type the code wait for the host's OK. The invite link and QR code still let people straight in. */
    approveGuests: z.boolean(),
    /** Guests can save photos to their phone. The host always can, and everyone can save their own. */
    allowDownloads: z.boolean(),
    /** Guests can add photos from their camera roll (photographers always can). */
    allowLibraryUploads: z.boolean(),
    /** A small date stamp on photos, like a disposable camera. Display only. */
    dateStamp: z.boolean(),
    /** Guests can opt in with a selfie to find the photos they're in. */
    findMyPhotos: z.boolean(),
    filter: z.enum(PHOTO_FILTERS),
    prompts,
    theme: eventThemeSchema.nullable(),
    logoKey: imageKey,
    posterKey: imageKey,
    frameKey: imageKey,
    /** A ready-made frame instead of an uploaded one. Setting either clears the other. */
    frameTemplate: frameTemplateSchema.nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdateEventInput = z.input<typeof updateEventSchema>;
export type UpdateEventData = z.output<typeof updateEventSchema>;

/** The host can make a guest a photographer (up to MAX_PHOTOGRAPHERS), and back. Nobody can be made host. */
export const updateMemberSchema = z.object({ role: z.enum(['photographer', 'member']) });
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

/**
 * Host removing someone from their event, always with a reason ("other" needs a few words).
 * Removed people can come back with the code; banned people never can. Abuse reasons are also
 * sent to Klickers to review.
 */
export const REMOVAL_REASONS = ['objectionable', 'harassment', 'spam', 'uninvited', 'other'] as const;
export type RemovalReason = (typeof REMOVAL_REASONS)[number];
export const REMOVAL_REASON_LABEL: Record<RemovalReason, string> = {
  objectionable: 'Posted objectionable content',
  harassment: 'Harassing or abusive to others',
  spam: 'Spam or a fake account',
  uninvited: "Wasn't invited to this event",
  other: 'Something else',
};
export const REMOVAL_NOTE_MAX = 300;
export const removeMemberSchema = z
  .object({
    reason: z.enum(REMOVAL_REASONS),
    /** The host's own words: required for "other", optional otherwise. */
    note: z.string().trim().max(REMOVAL_NOTE_MAX).optional(),
    /** Banned: can never rejoin this event. Otherwise they can come back with the code. */
    ban: z.boolean().default(false),
    /** Also delete everything they added to this event. */
    deletePhotos: z.boolean().default(false),
  })
  .refine((v) => v.reason !== 'other' || (v.note?.length ?? 0) > 0, { path: ['note'], message: 'Tell us why you’re removing them' });
export type RemoveMemberInput = z.input<typeof removeMemberSchema>;
export type RemoveMemberData = z.output<typeof removeMemberSchema>;

/**
 * Host invites someone by email to be a designated photographer. The invite takes a slot at
 * once; when that email joins the event, they become the photographer.
 */
export const INVITE_ROLES = ['photographer', 'member'] as const;
/** What an email invite makes them: the photographer, or a guest ('member'). */
export type InviteRole = (typeof INVITE_ROLES)[number];

export const invitePhotographerSchema = z.object({
  name: text(80).min(1, 'Add their name'),
  email: z.string().trim().toLowerCase().pipe(z.email('Add a valid email')),
  role: z.enum(INVITE_ROLES).default('photographer'),
});
export type InvitePhotographerInput = z.input<typeof invitePhotographerSchema>;
export type InvitePhotographerData = z.output<typeof invitePhotographerSchema>;

/** An invite that hasn't been taken up yet ("Invite sent"). */
export type PhotographerInvite = {
  id: string;
  name: string;
  email: string;
  role: InviteRole;
  invitedAt: string;
  /** The invite email went out ("Invite sent"); false when it couldn't (the host shares the code instead). */
  emailed: boolean;
};

/** An invite to photograph someone's event, waiting on your home screen to accept. */
export type MyPhotographerInvite = {
  id: string;
  role: InviteRole;
  eventId: string;
  hostName: string;
  invitedAt: string;
  event: EventIdentity;
};

/** What inviting did: an open invite, or (when that email is already in the event) straight to photographer. */
export type InvitePhotographerResult = { status: 'invited'; invite: PhotographerInvite } | { status: 'joined'; member: Member };

/** Join codes are 8 chars from an unambiguous alphabet (no 0/O, 1/I/L). */
export const JOIN_CODE_ALPHABET = '0123456789';
export const JOIN_CODE_LENGTH = 6;

/** An event's secret invite token, in its links and QR codes: 32 hex characters, so it can't be guessed. */
export const INVITE_TOKEN = /^[0-9a-f]{32}$/;

/** What opens an invite: the 6-digit code people type, or the invite token from a link or QR code. */
export const joinEventSchema = z.object({
  code: z
    .string()
    .trim()
    .transform((s) => s.replace(/[\s-]/g, '').toLowerCase())
    .pipe(z.string().refine((c) => /^\d{6}$/.test(c) || INVITE_TOKEN.test(c), 'Codes are 6 digits')),
});

/** Typing codes that match no event stops for a while after this many in an hour (scanning still works). */
export const WRONG_CODES_PER_HOUR = 10;
export type JoinEventInput = z.infer<typeof joinEventSchema>;

/** Who and what an event is: shown on posters, the invite and the join preview. */
export type EventIdentity = {
  /** Display name: the title, or the couple's names for a wedding. */
  name: string;
  type: EventType;
  partner1: string | null;
  partner2: string | null;
  joiner: NameJoiner;
  organizer: string | null;
  tagline: string | null;
  location: string | null;
  /** Where the venue is exactly, when the host picked it from a map search. */
  place: EventPlace | null;
  startsAt: string | null;
  /** The last day, for an event over several days; null for one day. */
  endsAt: string | null;
  theme: EventTheme | null;
  posterUrl: string | null;
  logoUrl: string | null;
  /** The host's own frame (PNG with a see-through middle), offered when saving a photo. */
  frameUrl: string | null;
  /** Or a ready-made frame the host styled. At most one of frameUrl / frameTemplate is set. */
  frameTemplate: FrameTemplate | null;
};

/** An event's change counters: a phone compares them to know when to refresh. */
export type EventLive = {
  /** Moves when new photos go live. */
  new: number;
  /** Moves on anything else: a hide, delete, approval or rule change. */
  rev: number;
  /** Moves when a guest asks for more shots, or the hosts answer. */
  refill: number;
};

/** The host's rules for the event. */
export type EventRules = {
  /** Every guest's allowance; null is no limit. Photographers and the host get more. */
  guestPhotoLimit: number | null;
  revealMode: RevealMode;
  albumOpensAt: string | null;
  /** False while guests can only see their own photos. Always true for the host. */
  albumOpen: boolean;
  requireReview: boolean;
  allowDownloads: boolean;
  allowLibraryUploads: boolean;
  dateStamp: boolean;
  /** "Find my photos" is on for this event. */
  findMyPhotos: boolean;
  /** People who type the code wait for the host to let them in (links, QR codes and invited photographers don't). */
  approveGuests: boolean;
  /** You've opted in with a selfie (always false while findMyPhotos is off). */
  hasFaceProfile: boolean;
  filter: PhotoFilter;
  prompts: string[];
};

/**
 * A top-up is always half of the event's shots per guest (rounded up): with 10 shots each, a top-up adds 5.
 * The hosts only allow or reject it; they don't pick the amount.
 */
export function refillShotsFor(guestPhotoLimit: number): number {
  return Math.max(1, Math.ceil(guestPhotoLimit / 2));
}
export const REFILL_RETRY_AFTER_MS = 10 * 60_000;

/** Host: a guest who has asked for more shots. */
export type RefillRequest = {
  id: string;
  userId: string;
  name: string;
  avatarUrl: string | null;
  photosUsed: number;
  photoLimit: number | null;
  /** What allowing it adds: half the event's shots per guest. */
  shots: number;
  requestedAt: string;
};

export type EventSummary = EventIdentity &
  EventRules & {
    id: string;
    /** Guests: where your request for more shots stands (null: you can ask). */
    refillStatus: 'pending' | 'declined' | null;
    /** Host: guests waiting for more shots (0 for others). */
    pendingRefillCount: number;
    /** The host's poster if there is one, else the newest photo you can see. */
    coverUrl: string | null;
    role: EventRole;
    /** The package the host bought for this event, and when its gallery closes. */
    plan: PlanId;
    accessEndsAt: string;
    /** What this event allows: its package's limits, raised by a custom package if it has one. */
    limits: EventLimits;
    /** Klickers set a custom package for this event (limits above its package's). */
    customPackage: boolean;
    /**
     * Host: people who tried to join while the guest list was full and haven't got in since
     * (0 for others). Starts again from 0 when the limits change.
     */
    turnedAway: number;
    /** Host: people waiting for the host to let them in (0 for others). */
    joinRequestCount: number;
    /** Guests in the event (not the host or photographers), counted against the package. */
    guestCount: number;
    memberCount: number;
    photographerCount: number;
    photoCount: number;
    /** Guest photos waiting for the host's OK. Only counted for the host (0 for others). */
    pendingReviewCount: number;
    /** Your own allowance (null: no limit) and how much of it you've used. Discarded shots never count. */
    photoLimit: number | null;
    photosUsed: number;
    /** Video and voice time: your limits and what you've used, in milliseconds. */
    videoLimitMs: number;
    videoMsUsed: number;
    voiceLimitMs: number;
    voiceMsUsed: number;
  };

export type EventDetail = EventSummary & {
  /** Present for every member: anyone in the event can invite others. */
  joinCode: string;
  /** The secret in invite links and QR codes (see INVITE_TOKEN). Missing from servers older than it. */
  inviteToken?: string;
  ownerId: string;
  createdAt: string;
};

/** What a person sees before joining (from a link / QR). */
export type EventPreview = EventIdentity & {
  hostName: string;
  memberCount: number;
  guestPhotoLimit: number | null;
  /** First names of the designated photographers. */
  photographers: string[];
  revealMode: RevealMode;
  albumOpensAt: string | null;
  requireReview: boolean;
  /**
   * The person asking is already in this event: open it instead of joining again (their photos and
   * shots are kept either way). Null when they aren't; missing from servers older than this field.
   */
  membership?: { eventId: string; role: EventRole } | null;
  /**
   * Joining this way needs the host's OK (they turned on approving new guests and this was a typed
   * code), and where the ask stands: not yet asked, waiting, or turned down.
   */
  approval?: 'ask' | 'waiting' | 'declined' | null;
};

/** Host: someone who typed the code and is waiting to be let in. */
export type JoinRequest = { userId: string; name: string; avatarUrl: string | null; requestedAt: string };
export const answerJoinRequestSchema = z.object({ approve: z.boolean() });
export type AnswerJoinRequestInput = z.infer<typeof answerJoinRequestSchema>;

export type Member = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: EventRole;
  joinedAt: string;
  photosUsed: number;
  /** Extra shots the hosts have given this guest. */
  bonusShots: number;
  /** Only the host sees members' emails. */
  email?: string | null;
};

// ---------- photos ----------

export type PhotoStatus = 'pending' | 'processing' | 'ready' | 'failed';
export type PhotoVisibility = 'visible' | 'hidden';

export const createUploadSchema = z
  .object({
    /** Generated on the phone when the photo is taken; makes retries idempotent. */
    clientUploadId: z.uuid(),
    kind: z.enum(MEDIA_KINDS).default('photo'),
    contentType: z.enum([...ALLOWED_PHOTO_TYPES, ...ALLOWED_VIDEO_TYPES, ...ALLOWED_AUDIO_TYPES]),
    byteSize: z.number().int().positive().max(MAX_VIDEO_BYTES),
    /** Small JPEG preview made on the phone (a video's first frame); voice notes have none. */
    thumbByteSize: z.number().int().positive().max(MAX_THUMB_BYTES).optional(),
    /** Photos: a mid-size JPEG made on the phone, shown when the photo is opened. */
    previewByteSize: z.number().int().positive().max(MAX_PREVIEW_BYTES).optional(),
    /** This app can send big files in pieces (older builds can't). */
    multipart: z.boolean().optional(),
    /** Videos and voice notes: their length as the phone measured it (the server checks the file). */
    durationMs: z.number().int().positive().max(VIDEO_LIMIT_MS).optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    takenAt: z.iso.datetime().optional(),
    /** Camera-roll uploads can be turned off by the host (photographers are never blocked). */
    source: z.enum(['camera', 'library']).default('camera'),
    /** The shot-list prompt this photo answers, if any. */
    prompt: z.string().trim().min(1).max(60).optional(),
  })
  .superRefine((v, ctx) => {
    const types: Record<MediaKind, readonly string[]> = { photo: ALLOWED_PHOTO_TYPES, video: ALLOWED_VIDEO_TYPES, voice: ALLOWED_AUDIO_TYPES };
    if (!types[v.kind].includes(v.contentType)) ctx.addIssue({ code: 'custom', path: ['contentType'], message: `Not a ${v.kind} file type` });
    const max = v.kind === 'photo' ? MAX_PHOTO_BYTES : v.kind === 'video' ? MAX_VIDEO_BYTES : MAX_VOICE_BYTES;
    if (v.byteSize > max) ctx.addIssue({ code: 'custom', path: ['byteSize'], message: 'File is too big' });
    if (v.kind !== 'voice' && !v.thumbByteSize) ctx.addIssue({ code: 'custom', path: ['thumbByteSize'], message: 'Add a preview' });
    if (v.kind !== 'photo' && !v.durationMs) ctx.addIssue({ code: 'custom', path: ['durationMs'], message: 'Add the length' });
    if (v.kind === 'voice' && (v.durationMs ?? 0) > VOICE_LIMIT_MS) ctx.addIssue({ code: 'custom', path: ['durationMs'], message: 'Too long' });
  });
export type CreateUploadInput = z.input<typeof createUploadSchema>;

export type UploadTarget = { url: string; headers: Record<string, string> };

export type UploadTicket = {
  photoId: string;
  status: PhotoStatus;
  /** Both null when this clientUploadId was already completed — nothing left to send. */
  original: UploadTarget | null;
  thumb: UploadTarget | null;
  preview: UploadTarget | null;
  /** Set instead of `original` for big files. Send `parts` back when finishing. */
  multipart: { uploadId: string; partBytes: number; parts: { number: number; url: string }[] } | null;
};

/** Finishing an upload: the pieces of a big file, with the tag storage returned for each. */
export const completeUploadSchema = z
  .object({ parts: z.array(z.object({ number: z.number().int().positive().max(10_000), etag: z.string().min(1).max(200) })).max(10_000).optional() })
  .optional();
export type CompleteUploadInput = z.infer<typeof completeUploadSchema>;

/** Host only: hide/unhide, or approve a guest photo waiting for review (declining deletes it). */
export const updatePhotoSchema = z
  .object({
    visibility: z.enum(['visible', 'hidden']),
    approved: z.literal(true),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');
export type UpdatePhotoInput = z.infer<typeof updatePhotoSchema>;

/**
 * Reporting a photo you find objectionable (App Store rule 1.2). It goes back to the host's review
 * queue, disappears for you at once, and Klickers is emailed to act on it within 24 hours.
 */
export const REPORT_REASONS = ['sexual', 'violent', 'harassment', 'hateful', 'spam', 'other'] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_REASON_LABEL: Record<ReportReason, string> = {
  sexual: 'Nudity or sexual content',
  violent: 'Violence or something dangerous',
  harassment: 'Bullying or harassment',
  hateful: 'Hate speech or symbols',
  spam: 'Spam or misleading',
  other: 'Something else',
};
export const reportPhotoSchema = z.object({ reason: z.enum(REPORT_REASONS) });
export type ReportPhotoInput = z.infer<typeof reportPhotoSchema>;

/** Someone you blocked: you no longer see anything they add, in any event. */
export type BlockedUser = { id: string; name: string; blockedAt: string };

/** Album filters. `review` and `hidden` are for the host. */
/** `me`: photos you're in (Find my photos); `mine`: photos you took. */
export const PHOTO_LIST_FILTERS = ['all', 'photographers', 'guests', 'mine', 'me', 'review', 'hidden'] as const;
export type PhotoListFilter = (typeof PHOTO_LIST_FILTERS)[number];

export type PhotoLikes = { likeCount: number; likedByMe: boolean };

/** Host's "Download all": originals in a ZIP, in folders by who took them. */
export const ARCHIVE_SCOPES = ['all', 'photographers', 'guests'] as const;
export type ArchiveScope = (typeof ARCHIVE_SCOPES)[number];
export type ArchiveSummary = Record<ArchiveScope, { count: number; bytes: number }>;
export const createArchiveSchema = z.object({ scope: z.enum(ARCHIVE_SCOPES) });
export type CreateArchiveInput = z.infer<typeof createArchiveSchema>;
/**
 * Where a ZIP stands. Building happens on the server in the background, so the phone can close
 * the sheet and come back; a ready ZIP comes with a short-lived link and is kept for a few days.
 */
export type ArchiveStatus =
  | { status: 'building'; count: number; bytes: number }
  | { status: 'ready'; url: string; count: number; bytes: number }
  | { status: 'failed'; count: number; bytes: number };
/** How long a finished ZIP is kept and reused before it's deleted. */
export const ARCHIVE_KEEP_DAYS = 3;

export type Photo = {
  id: string;
  eventId: string;
  /** Their role in the event now (a photographer's photos carry a badge). */
  uploader: { id: string; name: string; role: EventRole };
  status: PhotoStatus;
  visibility: PhotoVisibility;
  /** A guest photo the host hasn't approved yet: only the host and its uploader see it. */
  pendingReview: boolean;
  /**
   * Why guests reported it, while it waits for the host's review. Only the host gets this, and never
   * who reported it. Missing from servers older than this field.
   */
  reportReasons?: ReportReason[];
  prompt: string | null;
  likeCount: number;
  likedByMe: boolean;
  width: number | null;
  height: number | null;
  takenAt: string | null;
  createdAt: string;
  kind: MediaKind;
  /** Videos and voice notes. */
  durationMs: number | null;
  /** Short-lived signed URLs. Voice notes have no thumbnail. */
  thumbUrl: string | null;
  /** What to show when it's opened; null for older photos (use `url`). */
  previewUrl: string | null;
  url: string | null;
};

export type Page<T> = { items: T[]; nextCursor: string | null };

// ---------- errors ----------

export type ApiError = { statusCode: number; message: string; code?: ApiErrorCode };

/** Machine-readable reasons the app reacts to (instead of matching on message text). */
export type ApiErrorCode =
  | 'APPROVAL_PENDING'
  | 'JOIN_DECLINED'
  | 'TOO_MANY_WRONG_CODES'
  | 'PHOTO_LIMIT_REACHED'
  | 'VIDEO_LIMIT_REACHED'
  | 'VOICE_LIMIT_REACHED'
  | 'PHOTOGRAPHER_SLOTS_FULL'
  | 'LIBRARY_UPLOADS_OFF'
  | 'SHOOTING_NOT_OPEN'
  | 'SHOOTING_CLOSED'
  | 'DOWNLOADS_OFF'
  /** The event's package doesn't include it: the host can upgrade. */
  | 'PLAN_REQUIRED'
  /** The event has as many guests as its package allows. */
  | 'EVENT_FULL';

// ---------- find my photos ----------

/**
 * Faceprints are made on the phone: YuNet (OpenCV Zoo, MIT) finds each face and its 5 points,
 * SFace (OpenCV Zoo, Apache-2.0) turns the aligned 112×112 face into 128 numbers. Only prints
 * from the same model can be compared, so the model is named on every one.
 */
export const FACE_MODEL = 'sface-2021dec-int8';
export const FACE_EMBEDDING_SIZE = 128;
/** Cosine similarity at or above this counts as the same person (OpenCV's value for SFace). */
export const FACE_MATCH_THRESHOLD = 0.363;
/** More faces than this in one photo are left out (crowd shots). */
export const MAX_FACES_PER_PHOTO = 40;

const embedding = z.array(z.number().finite()).length(FACE_EMBEDDING_SIZE);

/** The faces a phone found in a photo (an empty list is fine: "no faces"). */
export const saveFacesSchema = z.object({
  model: z.literal(FACE_MODEL),
  faces: z
    .array(z.object({ box: z.array(z.number().min(0).max(1)).length(4), embedding }))
    .max(MAX_FACES_PER_PHOTO),
});
export type SaveFacesInput = z.infer<typeof saveFacesSchema>;

/** A guest opts in with the faceprint of their selfie (the selfie stays on the phone). */
export const faceProfileSchema = z.object({
  model: z.literal(FACE_MODEL),
  embedding,
  /** They agreed to the Find my photos terms. */
  consent: z.literal(true),
});
export type FaceProfileInput = z.infer<typeof faceProfileSchema>;

/** A photo still waiting for its faces to be looked for (the host's or an opted-in guest's phone does older ones). */
export type PendingFaceScan = { id: string; url: string };

// ---------- notifications ----------

/**
 * Where tapping a notification goes. Kept to a few kinds the app knows; the words are the server's,
 * so new reminders and messages need only a server update.
 */
export type NotificationAction =
  | { type: 'event'; eventId: string; as: 'host' | 'member' }
  | { type: 'people'; eventId: string }
  | { type: 'invites' }
  | { type: 'purchases' }
  | { type: 'profile' }
  | { type: 'none' };

export type AppNotification = {
  id: string;
  /** e.g. joined, join_request, invite, invite_answered, starts_tomorrow, starts_today, closing, ended. */
  kind: string;
  title: string;
  body: string;
  createdAt: string;
  read: boolean;
  eventId: string | null;
  action: NotificationAction;
};
export type NotificationsPage = { items: AppNotification[]; unread: number };

export const markNotificationsReadSchema = z.object({ ids: z.array(z.uuid()).max(200).optional() });
export type MarkNotificationsReadInput = z.infer<typeof markNotificationsReadSchema>;

/** This phone's push address. `sandbox`: a development build (Apple's test push service). */
export const pushTokenSchema = z.object({
  token: z.string().trim().min(10).max(400),
  platform: z.enum(['ios', 'android']),
  sandbox: z.boolean(),
});
export type PushTokenInput = z.infer<typeof pushTokenSchema>;
