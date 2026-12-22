import { Module } from '@nestjs/common';
import { CHANNEL_SENDERS, ChannelSenders } from '../channels/sender/channel-sender';
import { TelegramSender } from '../channels/sender/telegram.sender';
import { loadEnv } from '../config/env';
import { OutboundService } from './outbound.service';

@Module({
  providers: [
    {
      provide: CHANNEL_SENDERS,
      useFactory: (): ChannelSenders => {
        const { TELEGRAM_BOT_TOKEN } = loadEnv();
        return TELEGRAM_BOT_TOKEN ? { telegram: new TelegramSender(TELEGRAM_BOT_TOKEN) } : {};
      },
    },
    OutboundService,
  ],
  exports: [OutboundService],
})
export class OutboundModule {}
