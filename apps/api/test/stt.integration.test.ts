import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Pool } from 'pg';

// Needs a migrated database. Fake queues, events, downloader and STT: this runs the real
// SttService and IngestService against Postgres with RLS.
const ownerUrl = process.env.TEST_OWNER_URL;
const appUrl = process.env.TEST_APP_URL;
const run = ownerUrl && appUrl ? describe : describe.skip;

run('voice messages', () => {
  let owner: Pool;
  let dbs: import('../src/db/db.service').DbService;
  let A: string;
  let B: string;
  let conv: string;
  let ai: { name: string; data: any; opts: any }[];
  let stt: { name: string; data: any; opts: any }[];
  let published: { name: string; data: any }[];
  let SttService: typeof import('../src/stt/stt.service').SttService;
  let IngestService: typeof import('../src/ingest/ingest.service').IngestService;
  let SttError: typeof import('../src/stt/stt.client').SttError;

  const q = async <T = any>(sql: string, p: unknown[] = []) => (await owner.query(sql, p)).rows as T[];
  const events = { publish: async (_t: string, e: { name: string; data: unknown }) => void published.push(e as never) } as never;
  const aiQueue = { add: async (name: string, data: unknown, opts: unknown) => void ai.push({ name, data, opts } as never) } as never;
  const sttQueue = { add: async (name: string, data: unknown, opts: unknown) => void stt.push({ name, data, opts } as never) } as never;

  let transcribe: (a: { audio: Buffer }) => Promise<string>;
  let download: (id: string, max: number) => Promise<{ data: Buffer; filename: string; mimeType: string }>;
  let downloads: string[];
  const service = () =>
    new SttService(
      dbs,
      events,
      aiQueue,
      { transcribe: (a: never) => transcribe(a) } as never,
      (async (id: string, max: number) => (downloads.push(id), download(id, max))) as never,
    );

  const voiceMsg = async (over: { duration?: number; text?: string | null; tenant?: string } = {}) => {
    const t = over.tenant ?? A;
    const c = over.tenant === B ? convB : conv;
    return (
      await q(
        `insert into messages(tenant_id, conversation_id, channel, external_message_id, direction, sent_by, status, text, attachments)
         values ($1,$2,'telegram',$3,'in','customer','received',$4,$5::jsonb) returning id, seq`,
        [t, c, `v${Math.random()}`, over.text ?? null, JSON.stringify([{ type: 'voice', ref: 'FILE1', durationSec: over.duration ?? 5 }])],
      )
    )[0] as { id: string; seq: string };
  };
  let convB: string;

  beforeAll(async () => {
    Object.assign(process.env, {
      DATABASE_URL: appUrl,
      TELEGRAM_WEBHOOK_SECRET: 'test-secret-1',
      JWT_SECRET: 'x'.repeat(40),
      AI_ENABLED: 'true',
      AI_DEBOUNCE_MS: '0',
      STT_ENABLED: 'true',
      STT_MAX_SECONDS: '60',
    });
    ({ SttService } = await import('../src/stt/stt.service'));
    ({ IngestService } = await import('../src/ingest/ingest.service'));
    ({ SttError } = await import('../src/stt/stt.client'));
    const { DbService } = await import('../src/db/db.service');
    dbs = new DbService();
    owner = new Pool({ connectionString: ownerUrl });
    await owner.query('truncate tenants cascade');
    A = (await q(`insert into tenants(name, slug) values ('A','a') returning id`))[0].id;
    B = (await q(`insert into tenants(name, slug) values ('B','b') returning id`))[0].id;
    await owner.query(`insert into channel_connections(tenant_id, channel, connection_id) values ($1,'telegram','bcA')`, [A]);
  });
  afterAll(async () => {
    await owner.end();
    await dbs.onModuleDestroy();
  });

  beforeEach(async () => {
    ai = [];
    stt = [];
    published = [];
    downloads = [];
    transcribe = async () => 'Salom, Praga tort bormi?';
    download = async () => ({ data: Buffer.from('audio'), filename: 'voice.ogg', mimeType: 'audio/ogg' });
    await owner.query('truncate messages, conversations, contacts cascade');
    const mk = async (t: string, chat: string) => {
      const c = (await q(`insert into contacts(tenant_id, channel, external_user_id, name) values ($1,'telegram',$2,'Ali') returning id`, [t, chat]))[0].id;
      return (await q(
        `insert into conversations(tenant_id, channel, external_chat_id, connection_id, contact_id, last_message_at, last_message_text)
         values ($1,'telegram',$2,'bc',$3, now(), '[voice]') returning id`, [t, chat, c]))[0].id as string;
    };
    conv = await mk(A, '1');
    convB = await mk(B, '2');
  });

  describe('SttService', () => {
    it('transcribes, saves the transcript, updates the list preview, tells the dashboard and hands over to the AI', async () => {
      const m = await voiceMsg();
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'transcribed' });
      const [row] = await q(`select transcript, text from messages where id = $1`, [m.id]);
      expect(row).toMatchObject({ transcript: 'Salom, Praga tort bormi?', text: null });
      expect((await q(`select last_message_text from conversations where id = $1`, [conv]))[0].last_message_text).toBe('🎤 Salom, Praga tort bormi?');
      expect(published.map((e) => e.name)).toEqual(['message:updated', 'conversation:updated']);
      expect(published[0].data.message.transcript).toBe('Salom, Praga tort bormi?');
      expect(downloads).toEqual(['FILE1']);
      expect(ai).toHaveLength(1);
      expect(ai[0]).toMatchObject({ name: 'reply', data: { tenantId: A, conversationId: conv, triggerSeq: Number(m.seq) }, opts: { jobId: `ai-${m.id}` } });
    });

    it('is safe to run twice: the second run does not transcribe again but still hands over (retry after a lost AI enqueue)', async () => {
      const m = await voiceMsg();
      await service().process({ tenantId: A, messageId: m.id });
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'already_done' });
      expect(downloads).toHaveLength(1);
      expect(ai.map((j) => j.opts.jobId)).toEqual([`ai-${m.id}`, `ai-${m.id}`]); // same id: the queue dedupes
    });

    it('a retryable failure throws (the queue retries) and answers nobody yet', async () => {
      transcribe = async () => { throw new SttError('rate limited', false); };
      const m = await voiceMsg();
      await expect(service().process({ tenantId: A, messageId: m.id })).rejects.toThrow('rate limited');
      expect(ai).toHaveLength(0);
      expect((await q(`select transcript from messages where id = $1`, [m.id]))[0].transcript).toBeNull();
    });

    it('a permanent failure does not retry: the AI answers without a transcript', async () => {
      transcribe = async () => { throw new SttError('bad audio', true); };
      const m = await voiceMsg();
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'skipped' });
      expect(ai).toHaveLength(1);
    });

    it('a voice note over the duration limit is not even downloaded', async () => {
      const m = await voiceMsg({ duration: 61 });
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'skipped' });
      expect(downloads).toHaveLength(0);
      expect(ai).toHaveLength(1);
    });

    it('silence (empty transcript) saves nothing and the AI asks for text', async () => {
      transcribe = async () => '   \n ';
      const m = await voiceMsg();
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'skipped' });
      expect((await q(`select transcript from messages where id = $1`, [m.id]))[0].transcript).toBeNull();
      expect(ai).toHaveLength(1);
    });

    it('cleans whitespace and caps a huge transcript', async () => {
      transcribe = async () => `  a\n\n b  ${'x'.repeat(10_000)}`;
      const m = await voiceMsg();
      await service().process({ tenantId: A, messageId: m.id });
      const t = (await q(`select transcript from messages where id = $1`, [m.id]))[0].transcript as string;
      expect(t.startsWith('a b xxx')).toBe(true);
      expect(t).toHaveLength(4000);
    });

    it('does not wake the AI when a person took over the chat meanwhile', async () => {
      await owner.query(`update conversations set mode = 'human' where id = $1`, [conv]);
      const m = await voiceMsg();
      await service().process({ tenantId: A, messageId: m.id });
      expect((await q(`select transcript from messages where id = $1`, [m.id]))[0].transcript).toBeTruthy(); // the owner still reads it
      expect(ai).toHaveLength(0);
    });

    it('giveUp (queue out of retries) answers without a transcript', async () => {
      const m = await voiceMsg();
      await service().giveUp({ tenantId: A, messageId: m.id });
      expect(ai).toHaveLength(1);
    });

    it('cannot reach another shop\'s message (RLS)', async () => {
      const m = await voiceMsg({ tenant: B });
      expect(await service().process({ tenantId: A, messageId: m.id })).toEqual({ status: 'gone' });
      expect(downloads).toHaveLength(0);
    });
  });

  describe('ingest routing', () => {
    const inbound = (over: Record<string, unknown> = {}) => ({
      channel: 'telegram' as const,
      connectionId: 'bcA',
      externalChatId: '77',
      externalMessageId: `m${Math.random()}`,
      from: { externalUserId: '77', name: 'Vali' },
      sentAt: new Date(),
      ...over,
    });
    const ingest = () => new IngestService(dbs, events, aiQueue, sttQueue);

    it('a voice message is stored with its voice attachment and goes to STT, not straight to the AI', async () => {
      const r = await ingest().ingest(inbound({ voice: { fileRef: 'F9', durationSec: 7 } }) as never);
      expect(r.status).toBe('saved');
      const [m] = await q(`select attachments, text from messages where external_message_id like 'm%' order by seq desc limit 1`);
      expect(m.attachments).toEqual([{ type: 'voice', ref: 'F9', durationSec: 7 }]);
      expect(stt).toHaveLength(1);
      expect(stt[0].opts.jobId).toMatch(/^stt-/);
      expect(ai).toHaveLength(0);
      expect((await q(`select last_message_text from conversations where external_chat_id='77'`))[0].last_message_text).toBe('[voice]');
    });

    it('a retried webhook uses the same STT job id (no double transcription)', async () => {
      const msg = inbound({ voice: { fileRef: 'F9' }, externalMessageId: 'same' });
      await ingest().ingest(msg as never);
      await ingest().ingest(msg as never);
      expect(stt).toHaveLength(2);
      expect(new Set(stt.map((j) => j.opts.jobId)).size).toBe(1);
    });

    it('a plain text message still goes straight to the AI; a voice note with a caption too', async () => {
      await ingest().ingest(inbound({ text: 'Salom' }) as never);
      await ingest().ingest(inbound({ text: 'Mana shu', voice: { fileRef: 'F1' } }) as never);
      expect(stt).toHaveLength(0);
      expect(ai).toHaveLength(2);
    });
  });
});
