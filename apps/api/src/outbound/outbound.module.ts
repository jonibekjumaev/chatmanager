import { Module } from '@nestjs/common';
import { CHANNEL_SENDERS, ChannelSenders } from '../channels/sender/channel-sender';
import { TelegramSender } from '../channels/sender/telegram.sender';
import { InstagramSender } from '../channels/sender/instagram.sender';
import { InstagramTokenStore } from '../channels/instagram/instagram-token.store';
import { loadEnv } from '../config/env';
import { OutboundService } from './outbound.service';

@Module({
  providers: [
    {
      provide: CHANNEL_SENDERS,
      inject: [InstagramTokenStore],
      useFactory: (tokens: InstagramTokenStore): ChannelSenders => {
        const env = loadEnv();
        const senders: ChannelSenders = {};
        if (env.TELEGRAM_BOT_TOKEN) senders.telegram = new TelegramSender(env.TELEGRAM_BOT_TOKEN, fetch, env.TELEGRAM_DEV_PLAIN_CONNECTION);
        // Instagram needs the key that decrypts the stored account tokens.
        if (env.SECRETS_KEY) senders.instagram = new InstagramSender(env.INSTAGRAM_GRAPH_BASE, (t, a) => tokens.get(t, a));
        return senders;
      },
    },
    InstagramTokenStore,
    OutboundService,
  ],
  exports: [OutboundService],
})
export class OutboundModule {}
