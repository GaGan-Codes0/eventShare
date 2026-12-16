import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { markNotificationsReadSchema, pushTokenSchema, type MarkNotificationsReadInput, type PushTokenInput } from '@eventshare/shared';
import { z } from 'zod';

import { AuthGuard, CurrentUser, type AuthUser } from '../auth/auth.guard.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { EventsService } from '../events/events.service.js';
import { NotificationsService } from './notifications.service.js';

const removeTokenSchema = z.object({ token: z.string().trim().min(10).max(400) });

@UseGuards(AuthGuard)
@Controller('me')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly events: EventsService,
  ) {}

  /** Newest first, with how many are unread. Open invites are added first, so none is ever missed. */
  @Get('notifications')
  async list(@CurrentUser() user: AuthUser) {
    await this.events.notifyOpenInvites(user.id);
    return this.notifications.list(user.id);
  }

  /** Marks these as read, or all of them when no ids are given. */
  @Post('notifications/read')
  @HttpCode(204)
  async read(@CurrentUser() user: AuthUser, @Body(new ZodPipe(markNotificationsReadSchema)) body: MarkNotificationsReadInput) {
    await this.notifications.markRead(user.id, body.ids);
  }

  /** This phone's push address, after the person allows notifications. */
  @Post('push-token')
  @HttpCode(204)
  async register(@CurrentUser() user: AuthUser, @Body(new ZodPipe(pushTokenSchema)) body: PushTokenInput) {
    await this.notifications.registerToken(user.id, body);
  }

  /** Signing out on this phone. */
  @Post('push-token/remove')
  @HttpCode(204)
  async unregister(@CurrentUser() user: AuthUser, @Body(new ZodPipe(removeTokenSchema)) body: { token: string }) {
    await this.notifications.removeToken(user.id, body.token);
  }
}
