import { connect, type ClientHttp2Session } from 'node:http2';

import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { NotificationAction } from '@eventshare/shared';
import { eq } from 'drizzle-orm';
import { importPKCS8, SignJWT } from 'jose';

import { ENV, type Env } from '../config/env.js';
import { DB, type Db } from '../db/db.module.js';
import { pushTokens } from '../db/schema.js';

export type PushMessage = { title: string; body: string; action: NotificationAction; id: string; badge?: number };

/** Apple's push tokens last an hour; a fresh one every 50 minutes. */
const TOKEN_TTL_MS = 50 * 60 * 1000;

/**
 * Sends iPhone push notifications straight to Apple (APNs, over HTTP/2, with a signed token).
 * Without an APNs key in the config it does nothing, and says so once.
 * https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
 */
@Injectable()
export class PushService implements OnModuleDestroy {
  private readonly log = new Logger(PushService.name);
  private sessions = new Map<string, ClientHttp2Session>();
  private jwt: { value: string; at: number } | null = null;
  private warned = false;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
  ) {}

  get enabled() {
    return Boolean(this.env.APNS_KEY && this.env.APNS_KEY_ID && this.env.APNS_TEAM_ID);
  }

  onModuleDestroy() {
    for (const s of this.sessions.values()) s.close();
  }

  /** Sends to every phone this person is signed in on. Never throws. */
  async toUser(userId: string, message: PushMessage) {
    if (!this.enabled) {
      if (!this.warned && this.env.NODE_ENV === 'production') this.log.warn('No APNs key set: push notifications are off.');
      this.warned = true;
      return;
    }
    const phones = await this.db.select().from(pushTokens).where(eq(pushTokens.userId, userId));
    await Promise.all(phones.filter((p) => p.platform === 'ios').map((p) => this.send(p.token, p.sandbox, message)));
  }

  private async send(token: string, sandbox: boolean, m: PushMessage) {
    // Expo's notification library reads our own fields from "body".
    const payload = JSON.stringify({
      aps: { alert: { title: m.title, body: m.body }, sound: 'default', ...(m.badge !== undefined && { badge: m.badge }) },
      body: { action: m.action, notificationId: m.id },
    });
    try {
      const { status, reason } = await this.post(sandbox, `/3/device/${token}`, payload);
      if (status === 410 || reason === 'BadDeviceToken' || reason === 'Unregistered' || reason === 'DeviceTokenNotForTopic') {
        await this.db.delete(pushTokens).where(eq(pushTokens.token, token));
      } else if (status !== 200) {
        this.log.warn(`APNs refused a push: ${status} ${reason ?? ''}`);
      }
    } catch (err) {
      this.log.warn(`Couldn't reach APNs: ${String(err)}`);
    }
  }

  private async authToken() {
    if (this.jwt && Date.now() - this.jwt.at < TOKEN_TTL_MS) return this.jwt.value;
    const key = await importPKCS8(this.env.APNS_KEY!, 'ES256');
    const value = await new SignJWT({}).setProtectedHeader({ alg: 'ES256', kid: this.env.APNS_KEY_ID! }).setIssuer(this.env.APNS_TEAM_ID!).setIssuedAt().sign(key);
    this.jwt = { value, at: Date.now() };
    return value;
  }

  private session(sandbox: boolean) {
    const host = sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
    const open = this.sessions.get(host);
    if (open && !open.closed && !open.destroyed) return open;
    const s = connect(host);
    s.on('error', () => this.sessions.delete(host));
    s.on('close', () => this.sessions.delete(host));
    s.unref();
    this.sessions.set(host, s);
    return s;
  }

  private async post(sandbox: boolean, path: string, payload: string): Promise<{ status: number; reason?: string }> {
    const auth = await this.authToken();
    return new Promise((resolve, reject) => {
      const req = this.session(sandbox).request({
        ':method': 'POST',
        ':path': path,
        authorization: `bearer ${auth}`,
        'apns-topic': this.env.APPLE_BUNDLE_ID,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json',
      });
      let status = 0;
      let data = '';
      req.setTimeout(10_000, () => req.close());
      req.on('response', (h) => (status = Number(h[':status'])));
      req.on('data', (c: Buffer) => (data += c.toString()));
      req.on('end', () => {
        let reason: string | undefined;
        try {
          reason = data ? (JSON.parse(data) as { reason?: string }).reason : undefined;
        } catch {
          reason = undefined;
        }
        resolve({ status, reason });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }
}
