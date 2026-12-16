import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { eventDayCount, shootingWindow } from '@eventshare/shared';
import { and, eq, gt, isNotNull, isNull, lt } from 'drizzle-orm';

import { ENV, type Env } from '../config/env.js';
import { DB, type Db } from '../db/db.module.js';
import { eventMembers, events, users } from '../db/schema.js';
import { NotificationsService } from './notifications.service.js';

const HOUR = 60 * 60 * 1000;
/** How often the reminders are checked. */
const EVERY_MS = 10 * 60 * 1000;

type Reminder = { kind: string; title: string; body: string };

/**
 * Date reminders for everyone in an event: the day before, the first morning, the last hours before
 * uploads close, and once they have. Each goes to each person once (the dedupe key), so checking
 * every few minutes never repeats one. The wording lives here: changing it is a server update.
 */
@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(RemindersService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    if (this.env.NODE_ENV === 'test' || !this.env.RUN_WORKERS) return;
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref();
    setTimeout(() => void this.run(), 20_000).unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Sends whatever reminders are due now. Public so tests can run it at a chosen moment. */
  async run(now = Date.now()) {
    if (this.running) return;
    this.running = true;
    try {
      // Events whose window is near: from two days before they open to two days after they close.
      const rows = await this.db
        .select()
        .from(events)
        .where(and(isNull(events.deletedAt), isNotNull(events.startsAt), lt(events.startsAt, new Date(now + 3 * 24 * HOUR)), gt(events.startsAt, new Date(now - 20 * 24 * HOUR))));
      for (const event of rows) {
        const due = this.dueFor(event, now);
        if (!due) continue;
        const people = await this.db
          .select({ userId: eventMembers.userId, role: eventMembers.role })
          .from(eventMembers)
          .innerJoin(users, eq(users.id, eventMembers.userId))
          .where(and(eq(eventMembers.eventId, event.id), eq(eventMembers.status, 'active'), isNull(users.deletedAt)));
        const hosts = people.filter((p) => p.role === 'host').map((p) => p.userId);
        const others = people.filter((p) => p.role !== 'host').map((p) => p.userId);
        const base = { kind: due.kind, title: due.title, body: due.body, eventId: event.id, dedupeKey: `${due.kind}:${event.id}` };
        await this.notifications.notify(hosts, { ...base, action: { type: 'event', eventId: event.id, as: 'host' } });
        await this.notifications.notify(others, { ...base, action: { type: 'event', eventId: event.id, as: 'member' } });
      }
    } catch (err) {
      this.log.warn(`Reminders failed: ${String(err)}`);
    } finally {
      this.running = false;
    }
  }

  /** The one reminder due for this event now, if any. Windows don't overlap, so it's never two at once. */
  dueFor(event: typeof events.$inferSelect, now: number): Reminder | null {
    const window = shootingWindow(event);
    if (!window) return null;
    const { opensAt, closesAt } = window;
    const days = eventDayCount(event);
    const name = event.name;
    // From 9am the day before until it opens at midnight.
    if (now >= opensAt - 15 * HOUR && now < opensAt) {
      return {
        kind: 'starts_tomorrow',
        title: `Tomorrow: ${name}`,
        body: days > 1 ? `${days} days of photos start tomorrow. Every shot goes into the shared album.` : 'The camera opens at midnight. Every shot goes into the shared album.',
      };
    }
    // The first day, from 8am.
    if (now >= opensAt + 8 * HOUR && now < opensAt + 24 * HOUR) {
      return {
        kind: 'starts_today',
        title: `${name} is today`,
        body: days > 1 ? `Day 1 of ${days}. The camera’s open: take photos and they go straight into the shared album.` : 'The camera’s open: take photos and they go straight into the shared album.',
      };
    }
    // The last 10 hours before uploads close.
    if (now >= closesAt - 10 * HOUR && now < closesAt) {
      return { kind: 'closing', title: 'Last hours to add photos', body: `Uploads to ${name} close at midnight tonight. Add anything still on your phone.` };
    }
    // For two days after.
    if (now >= closesAt && now < closesAt + 48 * HOUR) {
      return { kind: 'ended', title: `${name}: uploads are closed`, body: 'The album has everything now. Open it to see and save your favourites.' };
    }
    return null;
  }
}
