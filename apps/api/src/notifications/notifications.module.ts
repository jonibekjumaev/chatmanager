import { Module } from '@nestjs/common';
import { loadEnv } from '../config/env';
import { NOTIFY_STRATEGIES, NotifyStrategies, OwnerNotifier } from './owner-notifier.service';
import { OwnerLinkService } from './owner-link.service';
import { CallStubStrategy, TelegramOwnerStrategy } from './strategies';

/**
 * Everything that talks to the shop owner. No controllers on purpose: the worker loads this
 * module too and has no HTTP layer (or AuthModule). The settings endpoints live in
 * NotifySettingsModule.
 */
@Module({
  providers: [
    {
      provide: NOTIFY_STRATEGIES,
      useFactory: (): NotifyStrategies => ({
        telegram: new TelegramOwnerStrategy(loadEnv().TELEGRAM_BOT_TOKEN),
        call: new CallStubStrategy(),
      }),
    },
    OwnerNotifier,
    OwnerLinkService,
  ],
  exports: [OwnerNotifier, OwnerLinkService],
})
export class NotificationsModule {}
