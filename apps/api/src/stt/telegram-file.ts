import { callTelegram, TelegramApiError } from '../channels/telegram-api';
import { SttError } from './stt.client';

export interface DownloadedFile {
  data: Buffer;
  filename: string;
  mimeType: string;
}
export type FileDownloader = (fileId: string, maxBytes: number) => Promise<DownloadedFile>;
export const VOICE_DOWNLOADER = Symbol('VOICE_DOWNLOADER');

/**
 * Download a file the bot received (getFile, then the file URL). The URL contains the bot token:
 * it is never logged or put in an error message.
 */
export function telegramDownloader(botToken: string, fetchImpl: typeof fetch = fetch): FileDownloader {
  return async (fileId, maxBytes) => {
    const file = await callTelegram<{ file_path?: string; file_size?: number }>(botToken, 'getFile', { file_id: fileId }, fetchImpl);
    if (!file.file_path) throw new SttError('Telegram returned no file path', true);
    if (file.file_size !== undefined && file.file_size > maxBytes) throw new SttError('Voice message is too large', true);

    const res = await fetchImpl(`https://api.telegram.org/file/bot${botToken}/${file.file_path}`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new TelegramApiError('downloadFile', res.status, 'download failed');
    // file_size can be missing: enforce the limit on what we actually received too.
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > maxBytes) throw new SttError('Voice message is too large', true);
    if (data.length === 0) throw new SttError('Voice message is empty', true);
    const ext = file.file_path.split('.').pop()?.toLowerCase() || 'ogg';
    // Telegram voice notes are Opus in an Ogg container.
    return { data, filename: `voice.${ext}`, mimeType: ext === 'ogg' || ext === 'oga' ? 'audio/ogg' : `audio/${ext}` };
  };
}
