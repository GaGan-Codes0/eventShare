import { Inject, Injectable } from '@nestjs/common';
import type { AppNotification, NotificationAction, NotificationsPage, PushTokenInput } from '@eventshare/shared';
import { and, count, desc, eq, inArray, isNull } from 'drizzle-orm';

import { DB, type Db } from '../db/db.module.js';
import { notifications, pushTokens } from '../db/schema.js';
import { PushService } from './push.service.js';

export type NewNotification = {
  kind: string;
  title: string;
  body: string;
  eventId?: string | null;
  action: NotificationAction;
  /** One of each per person: the same key again is ignored (no repeats, no double reminders). */
  dedupeKey: string;
};

const PAGE = 100;

/**
 * The notifications list in the app, and the push that goes with each one. All the wording is
 * made here, so it can change with a server update alone.
 */
@Injectable()
export class NotificationsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly push: PushService,
  ) {}

  /** Adds this notification for each person (once per dedupe key) and pushes it to their phones. Never throws. */
  async notify(userIds: string[], n: NewNotification) {
    const ids = [...new Set(userIds)];
    if (!ids.length) return;
    try {
      const created = await this.db
        .insert(notifications)
        .values(ids.map((userId) => ({ userId, kind: n.kind, title: n.title, body: n.body, eventId: n.eventId ?? null, action: n.action, dedupeKey: n.dedupeKey })))
        .onConflictDoNothing()
        .returning({ id: notifications.id, userId: notifications.userId });
      for (const row of created) {
        const badge = await this.unread(row.userId);
        void this.push.toUser(row.userId, { id: row.id, title: n.title, body: n.body, action: n.action, badge });
      }
    } catch {
      // A notification must never undo what caused it (a join, an invite).
    }
  }

  async list(userId: string): Promise<NotificationsPage> {
    const rows = await this.db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, userId))
      .orderBy(desc(notifications.createdAt))
      .limit(PAGE);
    return { items: rows.map(toDto), unread: await this.unread(userId) };
  }

  async unread(userId: string) {
    const [row] = await this.db
      .select({ n: count() })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return row?.n ?? 0;
  }

  /** Marks these (or all) as read. */
  async markRead(userId: string, ids?: string[]) {
    await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), ...(ids?.length ? [inArray(notifications.id, ids)] : [])));
  }

  /** This phone now pushes to this person (whoever signed in on it before stops getting them). */
  async registerToken(userId: string, input: PushTokenInput) {
    await this.db
      .insert(pushTokens)
      .values({ token: input.token, userId, platform: input.platform, sandbox: input.sandbox })
      .onConflictDoUpdate({ target: pushTokens.token, set: { userId, platform: input.platform, sandbox: input.sandbox, updatedAt: new Date() } });
  }

  /** Signing out: this phone stops getting their notifications. */
  async removeToken(userId: string, token: string) {
    await this.db.delete(pushTokens).where(and(eq(pushTokens.token, token), eq(pushTokens.userId, userId)));
  }
}

function toDto(r: typeof notifications.$inferSelect): AppNotification {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    read: Boolean(r.readAt),
    eventId: r.eventId,
    action: r.action,
  };
}
