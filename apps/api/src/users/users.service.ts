import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

import { BadRequestException, HttpException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { EmailCodeInput, UpdateProfileInput, User, VerifyEmailInput } from '@eventshare/shared';
import { eq } from 'drizzle-orm';

import { ENV, type Env } from '../config/env.js';
import { DB, type Db } from '../db/db.module.js';
import { users } from '../db/schema.js';
import { MailService } from '../mail/mail.service.js';

/** A confirmation code works this long, for this many wrong tries; a new one at most once a minute. */
const CODE_TTL_MS = 15 * 60 * 1000;
const CODE_MAX_ATTEMPTS = 5;
const CODE_RESEND_MS = 60 * 1000;
const BAD_CODE = 'That code isn’t right, or it has run out. Check the email, or ask for a new code.';

export type AuthProfile = { name: string; email: string | null; avatarUrl: string | null };

/** The name we give an account until its owner tells us theirs (Apple only shares it on the first sign-in). */
export const UNNAMED = 'Guest';

/** Apple's "Hide my email" relay: real enough to sign in with, but not one to show or write to by hand. */
export function isHiddenEmail(email: string | null) {
  return !email || email.endsWith('@privaterelay.appleid.com');
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    private readonly mail: MailService,
  ) {}

  private codeHash(userId: string, email: string, code: string) {
    return createHmac('sha256', this.env.JWT_SECRET).update(`email:${userId}:${email}:${code}`).digest('hex');
  }

  /** Adding an email: sends a 6-digit code to it. Saved once the code is typed back (verifyEmail). */
  async sendEmailCode(userId: string, input: EmailCodeInput): Promise<void> {
    const me = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!me) throw new BadRequestException('Account not found');
    if (me.pendingEmail === input.email && me.pendingEmailSentAt && Date.now() - me.pendingEmailSentAt.getTime() < CODE_RESEND_MS) {
      throw new HttpException('We just sent a code to that email. Give it a minute to arrive.', 429);
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.db
      .update(users)
      .set({ pendingEmail: input.email, pendingEmailCodeHash: this.codeHash(userId, input.email, code), pendingEmailSentAt: new Date(), pendingEmailAttempts: 0 })
      .where(eq(users.id, userId));
    const sent = await this.mail.emailCode({ to: input.email, name: me.name, code });
    if (!sent && this.mail.enabled) throw new ServiceUnavailableException(`We couldn’t send an email to ${input.email} just now. Check it’s right, and try again.`);
  }

  /** The code from the email: the address becomes theirs, and invites sent to it find them. */
  async verifyEmail(userId: string, input: VerifyEmailInput): Promise<User> {
    const me = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!me?.pendingEmail || me.pendingEmail !== input.email || !me.pendingEmailCodeHash || !me.pendingEmailSentAt) throw new BadRequestException(BAD_CODE);
    if (Date.now() - me.pendingEmailSentAt.getTime() > CODE_TTL_MS || me.pendingEmailAttempts >= CODE_MAX_ATTEMPTS) throw new BadRequestException(BAD_CODE);
    const expected = Buffer.from(me.pendingEmailCodeHash, 'hex');
    const given = Buffer.from(this.codeHash(userId, input.email, input.code), 'hex');
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
      await this.db.update(users).set({ pendingEmailAttempts: me.pendingEmailAttempts + 1 }).where(eq(users.id, userId));
      throw new BadRequestException(BAD_CODE);
    }
    const [updated] = await this.db
      .update(users)
      .set({ contactEmail: input.email, contactEmailVerifiedAt: new Date(), pendingEmail: null, pendingEmailCodeHash: null, pendingEmailSentAt: null, pendingEmailAttempts: 0 })
      .where(eq(users.id, userId))
      .returning();
    return this.toDto(updated);
  }

  /** Returns our user for an auth-provider id, creating it on first sight. `loadProfile` only runs for new users. */
  async findOrCreate(authId: string, loadProfile: () => Promise<AuthProfile>) {
    const existing = await this.db.query.users.findFirst({ where: eq(users.authId, authId) });
    if (existing) return existing;

    const profile = await loadProfile();
    const [created] = await this.db
      .insert(users)
      .values({ authId, ...profile })
      // Two first requests racing: the second one just reads the row the first created.
      .onConflictDoUpdate({ target: users.authId, set: { authId } })
      .returning();
    return created;
  }

  /**
   * Saves the name, and the contact email when the sign-in email is hidden. A visible sign-in email
   * stays the one shown (changing it would change how they sign in), so `email` is ignored then.
   */
  async updateProfile(userId: string, input: UpdateProfileInput): Promise<User> {
    const current = await this.db.query.users.findFirst({ where: eq(users.id, userId) });
    const hidden = isHiddenEmail(current?.email ?? null);
    const [updated] = await this.db
      .update(users)
      // An email sent here (older app versions) is kept to show, but only a confirmed one finds invites.
      .set({ name: input.name, ...(hidden && input.email && input.email !== current?.contactEmail ? { contactEmail: input.email, contactEmailVerifiedAt: null } : {}) })
      .where(eq(users.id, userId))
      .returning();
    return this.toDto(updated);
  }

  toDto(u: typeof users.$inferSelect): User {
    const emailHidden = isHiddenEmail(u.email);
    const email = u.contactEmail ?? (emailHidden ? null : u.email);
    return {
      id: u.id,
      name: u.name,
      email,
      avatarUrl: u.avatarUrl,
      emailHidden,
      needsProfile: !email || u.name === UNNAMED || !u.name.trim(),
      needsEmail: emailHidden && !u.contactEmailVerifiedAt,
      savedColors: u.savedColors ?? [],
    };
  }
}
