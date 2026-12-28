import { Module } from '@nestjs/common';
import { loadEnv } from '../config/env';
import { OpenAiCompatibleStt } from './openai-stt.client';
import { STT_CLIENT } from './stt.client';
import { SttService } from './stt.service';
import { telegramDownloader, VOICE_DOWNLOADER } from './telegram-file';

@Module({
  providers: [
    {
      provide: STT_CLIENT,
      useFactory: () => {
        const env = loadEnv();
        return new OpenAiCompatibleStt({
          baseUrl: env.STT_BASE_URL,
          model: env.STT_MODEL,
          apiKey: env.STT_API_KEY,
          language: env.STT_LANGUAGE,
        });
      },
    },
    {
      provide: VOICE_DOWNLOADER,
      useFactory: () => {
        const token = loadEnv().TELEGRAM_BOT_TOKEN;
        if (!token) {
          // Without the bot token nothing can be downloaded: fail clearly, jobs fall through to the AI.
          return async () => {
            throw new (await import('./stt.client')).SttError('TELEGRAM_BOT_TOKEN is not set', true);
          };
        }
        return telegramDownloader(token);
      },
    },
    SttService,
  ],
  exports: [SttService],
})
export class SttModule {}
