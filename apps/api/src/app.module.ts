import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AgentConfigController } from './agent-config/agent-config.controller';
import { CatalogModule } from './catalog/catalog.module';
import { AuthModule } from './auth/auth.module';
import { ConversationsModule } from './conversations/conversations.module';
import { DbModule } from './db/db.module';
import { EventsModule } from './events/events.module';
import { LeadsModule } from './leads/leads.module';
import { NotifySettingsModule } from './notifications/notify-settings.module';
import { HealthController } from './health/health.controller';
import { QueueModule } from './queue/queue.module';
import { RealtimeModule } from './realtime/realtime.module';
import { TelegramWebhookController } from './webhooks/telegram.controller';

@Module({
  imports: [
    // Generous global limit; login has its own stricter one. Webhooks are exempt (see controller).
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    DbModule,
    QueueModule,
    EventsModule,
    AuthModule,
    ConversationsModule,
    CatalogModule,
    LeadsModule,
    NotifySettingsModule,
    RealtimeModule,
  ],
  controllers: [HealthController, TelegramWebhookController, AgentConfigController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
