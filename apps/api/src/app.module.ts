import { Module } from '@nestjs/common';
import { DbModule } from './db/db.module';
import { QueueModule } from './queue/queue.module';
import { HealthController } from './health/health.controller';
import { TelegramWebhookController } from './webhooks/telegram.controller';

@Module({
  imports: [DbModule, QueueModule],
  controllers: [HealthController, TelegramWebhookController],
})
export class AppModule {}
