/**
 * Sets a custom package on one event: limits Klickers agreed with its host (large or company
 * events, paid outside the app). Only raises what the event's package already gives.
 *
 * On the server:
 *   cd /opt/eventshare/app
 *   docker compose -f infra/ec2/compose.yml exec api node dist/admin/custom-package.js <EVENT CODE> [options]
 *
 * Options (any of them; numbers are the new totals for the whole event):
 *   --guests N               guests who can join
 *   --shots N                most shots per guest the host can pick (75, 100, 150, 200 or 300)
 *   --photographers N        photographer slots
 *   --photographer-photos N  photos all the photographers share
 *   --photographer-videos N  videos all the photographers share
 *   --days N                 days the gallery stays open after the event day
 *   --video-seconds N        each guest's video time
 *   --voice-seconds N        each guest's voice-note time
 *   --clear                  remove the custom package (back to just the package)
 *   --yes                    save; without it, only shows what would change
 *
 * The host's app picks the change up the next time it refreshes the event.
 */
import { customLimitsSchema, hasCustomLimits, limitsFor, PLANS, type CustomLimits } from '@eventshare/shared';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';

import { loadEnv } from '../config/env.js';
import * as schema from '../db/schema.js';

const FLAGS: Record<string, [keyof CustomLimits, number]> = {
  '--guests': ['maxGuests', 1],
  '--shots': ['maxGuestShots', 1],
  '--photographers': ['photographers', 1],
  '--photographer-photos': ['photographerPhotos', 1],
  '--photographer-videos': ['photographerVideos', 1],
  '--days': ['accessDays', 1],
  '--video-seconds': ['guestVideoMs', 1000],
  '--voice-seconds': ['guestVoiceMs', 1000],
};

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const [code, ...args] = process.argv.slice(2);
if (!code || code.startsWith('--')) fail('usage: custom-package.js <EVENT CODE> [--guests N] [--shots N] ... [--clear] [--yes]');

const changes: CustomLimits = {};
let clear = false;
let save = false;
for (let i = 0; i < args.length; i++) {
  const flag = args[i]!;
  if (flag === '--clear') clear = true;
  else if (flag === '--yes') save = true;
  else if (FLAGS[flag]) {
    const [key, unit] = FLAGS[flag];
    const n = Number(args[++i]);
    if (!Number.isInteger(n) || n < 1) fail(`${flag} needs a whole number`);
    changes[key] = n * unit;
  } else fail(`Unknown option ${flag}`);
}

const pool = new pg.Pool({ connectionString: loadEnv().DATABASE_URL, max: 1 });
const db = drizzle(pool, { schema });
try {
  const event = await db.query.events.findFirst({ where: eq(schema.events.joinCode, code.toUpperCase()) });
  if (!event || event.deletedAt) fail(`No event with code ${code}`);

  const next = clear ? null : { ...event.customLimits, ...changes };
  const parsed = next ? customLimitsSchema.safeParse(next) : { success: true as const, data: null };
  if (!parsed.success) fail(`Not saved: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);

  const before = limitsFor(event.plan, event.customLimits);
  const after = limitsFor(event.plan, parsed.data);
  console.log(`${event.name} (${event.joinCode}), package ${PLANS[event.plan].name}`);
  for (const key of Object.keys(after) as (keyof typeof after)[]) {
    const mark = after[key] !== before[key] ? '  <- changes' : '';
    console.log(`  ${key.padEnd(20)} ${String(before[key]).padStart(8)} -> ${String(after[key]).padStart(8)}${mark}`);
  }
  for (const key of Object.keys(changes) as (keyof CustomLimits)[]) {
    if ((changes[key] ?? 0) <= PLANS[event.plan][key]) console.log(`  note: ${key} ${changes[key]} is not above the package's ${PLANS[event.plan][key]}, so it changes nothing`);
  }
  if (!save) {
    console.log('Nothing saved. Add --yes to save.');
  } else {
    const custom = parsed.data && hasCustomLimits(event.plan, parsed.data) ? parsed.data : null;
    await db.update(schema.events).set({ customLimits: custom }).where(eq(schema.events.id, event.id));
    // More room now: the people turned away so far can simply try again.
    await db.delete(schema.eventTurnedAway).where(eq(schema.eventTurnedAway.eventId, event.id));
    console.log(custom ? 'Saved: this event is on a custom package.' : 'Saved: this event is back on its package.');
  }
} finally {
  await pool.end();
}
