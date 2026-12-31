import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AgentConfigController } from './agent-config/agent-config.controller';
import { CatalogModule } from './catalog/catalog.module';
import { AgentModule } from './agent/agent.module';
import { loadEnv } from './config/env';
import { AccountsModule } from './accounts/accounts.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { TeamModule } from './team/team.module';
import { AuthModule } from './auth/auth.module';
import { ConversationsModule } from './conversations/conversations.module';
import { DbModule } from './db/db.module';
import { EventsModule } from './events/events.module';
import { LeadsModule } from './leads/leads.module';
import { CrmApiModule } from './crm/crm.module';
import { AnalyticsModule } from './analytics/analytics.module';
import { SubscriptionModule } from './subscription/subscription.module';
import { KnowledgeApiModule } from './knowledge/knowledge.module';
import { NotifySettingsModule } from './notifications/notify-settings.module';
import { HealthController } from './health/health.controller';
import { QueueModule } from './queue/queue.module';
import { RealtimeModule } from './realtime/realtime.module';
import { InstagramWebhookController } from './webhooks/instagram.controller';
import { TelegramWebhookController } from './webhooks/telegram.controller';

@Module({
  imports: [
    // Generous global limit; login has its own stricter one. Webhooks are exempt (see controller).
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: 60_000, limit: 300 }],
      // Only for tests that fire many requests from one address. Never set in production.
      skipIf: () => process.env.THROTTLE_DISABLED === 'true',
    }),
    DbModule,
    QueueModule,
    EventsModule,
    AuthModule,
    AccountsModule,
    TeamModule,
    OnboardingModule,
    ConversationsModule,
    CatalogModule,
    LeadsModule,
    NotifySettingsModule,
    KnowledgeApiModule,
    CrmApiModule,
    AnalyticsModule,
    SubscriptionModule,
    RealtimeModule,
    // The playground needs the agent; the Anthropic client is only created when AI is switched on.
    ...(loadEnv().AI_ENABLED ? [AgentModule] : []),
  ],
  controllers: [HealthController, TelegramWebhookController, InstagramWebhookController, AgentConfigController],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class AppModule {}
