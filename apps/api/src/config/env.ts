import { z } from 'zod';

/** The OAuth clients in the Klickers Google Cloud project: web (what the apps ask tokens for), iOS, Android. */
const KLICKERS_GOOGLE_CLIENT_IDS = [
  '1013281717078-etedjrqklfid6tv9qdt83md34gqu3a45.apps.googleusercontent.com',
  '1013281717078-4vo32npedk2cd9nuovbqj49nrevli021.apps.googleusercontent.com',
  '1013281717078-1vh2qserbavuhhkd55mjp27f5moa2110.apps.googleusercontent.com',
].join(',');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().default(4000),
    /** Set when the API sits behind our reverse proxy (Caddy on EC2), so rate limits see each phone's real IP. */
    TRUST_PROXY: z.stringbool().default(false),
    DATABASE_URL: z.url(),
    /** Connections to Postgres from each API process. */
    DB_POOL_MAX: z.coerce.number().int().positive().default(20),
    /** Cache, background jobs and live updates. Without it everything still works, just slower. */
    REDIS_URL: z.url().optional(),
    /** Run background jobs in this process. Turn off on web servers once jobs run on their own machine. */
    RUN_WORKERS: z.stringbool().default(true),

    /** Signs our login tokens (HS256). Generate with `openssl rand -base64 48`; never commit it. */
    JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
    /** How long a login lasts, e.g. `30d`. */
    JWT_TTL: z.string().default('30d'),
    /** The iOS app's bundle id: Sign in with Apple tokens must be issued to it. */
    APPLE_BUNDLE_ID: z.string().default('in.co.klyra.eventshare'),
    /**
     * Sign in with Google: the OAuth client IDs a Google ID token may be issued to (the web client,
     * which the apps ask for tokens on behalf of, plus the iOS and Android ones), comma separated.
     * Not secret. Unset or empty: the Klickers project's clients. `none`: Google sign-in is refused.
     */
    GOOGLE_CLIENT_IDS: z
      .preprocess((v) => (v === '' ? undefined : v), z.string().default(KLICKERS_GOOGLE_CLIENT_IDS))
      .transform((v) => v.split(',').map((s) => s.trim()).filter((s) => s && s !== 'none')),

    /** Local development / tests only: trust an `x-dev-user` header instead of a login token. */
    AUTH_DEV_BYPASS: z.stringbool().default(false),
    /** Testing only: hosts can switch packages without paying. Paid upgrades are checked with RevenueCat either way. */
    PLAN_SELF_UPGRADE: z.stringbool().default(false),
    /** RevenueCat secret API key (Project settings → API keys, starts with `sk_`). Without it, paid upgrades are refused. */
    REVENUECAT_SECRET_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().startsWith('sk_').optional()),

    S3_REGION: z.string().default('ap-south-1'),
    S3_BUCKET: z.string(),
    /** Set for MinIO locally; leave empty on AWS. */
    S3_ENDPOINT: z.url().optional(),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: z.stringbool().default(false),
    /** How long signed photo URLs stay valid. */
    SIGNED_URL_TTL_SECONDS: z.coerce.number().default(3600),

    /**
     * CloudFront in front of the photos bucket (docs/CLOUDFRONT.md). When set, view and download
     * links go through CloudFront (first 1 TB a month free, then about the same as S3) instead of
     * straight to S3. Uploads always go straight to S3. Leave all three empty locally.
     */
    CLOUDFRONT_URL: z.preprocess((v) => (v === '' ? undefined : v), z.url().optional()),
    /** The public key's ID in CloudFront (Key management → Public keys), e.g. K2JCJMDEHXQW5F. */
    CLOUDFRONT_KEY_PAIR_ID: z.string().optional(),
    /** The matching private key: PEM, or the PEM base64-encoded on one line (easier in .env). */
    CLOUDFRONT_PRIVATE_KEY: z
      .string()
      .optional()
      .transform((v) => (v && !v.includes('BEGIN') ? Buffer.from(v, 'base64').toString('utf8') : v?.replace(/\\n/g, '\n'))),

    /** Where RevenueCat's REST API is. Only changed to point a local test server at a stand-in. */
    REVENUECAT_API_URL: z.url().default('https://api.revenuecat.com'),
    /** Resend (resend.com) sends the photographer invite emails. Without a key, invites still work but no email goes out. */
    RESEND_API_KEY: z.string().optional(),
    /**
     * Push notifications on iPhone (Apple Push Notification service). An APNs key from
     * developer.apple.com → Keys (with "Apple Push Notifications service" ticked): the .p8 file's
     * contents (PEM, or base64 on one line), its Key ID, and the team ID. Unset: no push; the
     * in-app notifications list still fills up.
     */
    APNS_KEY: z
      .string()
      .optional()
      .transform((v) => (v && !v.includes('BEGIN') ? Buffer.from(v, 'base64').toString('utf8') : v?.replace(/\\n/g, '\n'))),
    APNS_KEY_ID: z.string().optional(),
    APNS_TEAM_ID: z.string().optional(),
    /** Who the emails come from: an address on a domain verified in Resend, e.g. `Klickers <invites@klyra.in>`. */
    MAIL_FROM: z.string().default('Klickers <onboarding@resend.dev>'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.AUTH_DEV_BYPASS) {
      ctx.addIssue({ code: 'custom', path: ['AUTH_DEV_BYPASS'], message: 'must never be enabled in production' });
    }
    const cloudfront = [env.CLOUDFRONT_URL, env.CLOUDFRONT_KEY_PAIR_ID, env.CLOUDFRONT_PRIVATE_KEY].filter(Boolean).length;
    if (cloudfront > 0 && cloudfront < 3) {
      ctx.addIssue({ code: 'custom', path: ['CLOUDFRONT_URL'], message: 'set CLOUDFRONT_URL, CLOUDFRONT_KEY_PAIR_ID and CLOUDFRONT_PRIVATE_KEY together, or none of them' });
    }
    if (env.CLOUDFRONT_PRIVATE_KEY && !env.CLOUDFRONT_PRIVATE_KEY.includes('PRIVATE KEY')) {
      ctx.addIssue({ code: 'custom', path: ['CLOUDFRONT_PRIVATE_KEY'], message: 'is not a PEM private key (or its base64)' });
    }
  });

export type Env = z.infer<typeof envSchema>;

/** Validates process.env once at startup; the app refuses to boot with bad config. */
export function loadEnv(): Env {
  try {
    process.loadEnvFile('.env');
  } catch {
    // No .env file: rely on the real environment (production).
  }
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
