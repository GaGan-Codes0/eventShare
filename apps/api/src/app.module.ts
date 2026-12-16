import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';

import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthService } from './auth/auth.service.js';
import { ConfigModule } from './config/config.module.js';
import { DbModule } from './db/db.module.js';
import { EventsController } from './events/events.controller.js';
import { EventsService } from './events/events.service.js';
import { RefillsController } from './events/refills.controller.js';
import { RefillsService } from './events/refills.service.js';
import { FacesController } from './faces/faces.controller.js';
import { FacesService } from './faces/faces.service.js';
import { HealthController } from './health.controller.js';
import { LegalController } from './legal/legal.controller.js';
import { SiteController } from './site/site.controller.js';
import { MailService } from './mail/mail.service.js';
import { NotificationsController } from './notifications/notifications.controller.js';
import { NotificationsService } from './notifications/notifications.service.js';
import { PushService } from './notifications/push.service.js';
import { RemindersService } from './notifications/reminders.service.js';
import { PhotosController } from './photos/photos.controller.js';
import { ArchiveService } from './photos/archive.service.js';
import { PhotosService } from './photos/photos.service.js';
import { RealtimeGateway } from './realtime/realtime.gateway.js';
import { RealtimeService } from './realtime/realtime.service.js';
import { QueueService } from './redis/queue.service.js';
import { RedisService } from './redis/redis.service.js';
import { StorageService } from './storage/storage.service.js';
import { RevenueCatService } from './purchases/revenuecat.service.js';
import { AccountService } from './users/account.service.js';
import { BlocksService } from './users/blocks.service.js';
import { UsersController } from './users/users.controller.js';
import { UsersService } from './users/users.service.js';

/** The account being tried; falls back to the IP for a request without an email. */
function accountTracker(req: Record<string, any>): string {
  const email: unknown = req.body?.email;
  return typeof email === 'string' && email ? email.trim().toLowerCase().slice(0, 320) : String(req.ip);
}

@Module({
  imports: [
    ConfigModule,
    DbModule,
    // Applied only where ThrottlerGuard is used (the auth routes). Password guessing is limited
    // per account. The per-IP limit is deliberately high: a whole wedding shares the venue's Wi-Fi
    // (and often one mobile-carrier address), so a tight one would lock guests out at the door.
    ThrottlerModule.forRoot({
      throttlers: [
        { name: 'account', ttl: 60_000, limit: 10, getTracker: accountTracker },
        { name: 'ip', ttl: 60_000, limit: 600 },
      ],
      // The app shows this as is.
      errorMessage: 'Too many tries. Please wait a few minutes and try again.',
    }),
  ],
  controllers: [HealthController, LegalController, SiteController, AuthController, UsersController, EventsController, PhotosController, FacesController, RefillsController, NotificationsController],
  providers: [
    AuthService,
    AuthGuard,
    UsersService,
    AccountService,
    BlocksService,
    EventsService,
    RevenueCatService,
    RefillsService,
    PhotosService,
    ArchiveService,
    StorageService,
    MailService,
    NotificationsService,
    PushService,
    RemindersService,
    FacesService,
    RedisService,
    QueueService,
    RealtimeService,
    RealtimeGateway,
  ],
})
export class AppModule {}
