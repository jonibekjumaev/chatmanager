import {
  BadGatewayException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Post,
  Put,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import IORedis from 'ioredis';
import { REDIS } from '../queue/queue.module';
import { AgentService } from '../agent/agent.service';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { Roles, RolesGuard } from '../auth/roles';
import { AuthContext } from '../auth/auth.types';
import { monthlyUsage } from '../agent/usage';
import { ZodPipe } from '../common/zod.pipe';
import { DbService } from '../db/db.service';
import { agentConfigs } from '../db/schema';
import { MAX_SCRIPT_LENGTH } from '../agent/prompt';

const line = (max: number) => z.string().trim().min(1).max(max);
const ConfigBody = z.object({
  businessName: line(100),
  tone: z.string().trim().max(200).nullish(),
  languages: z.array(z.enum(['uz', 'ru'])).min(1).max(2).default(['uz', 'ru']),
  rules: z.array(line(300)).max(30).default([]),
  handoffConditions: z.array(line(300)).max(20).default([]),
  workingHours: z.string().trim().max(300).nullish(),
  script: z.string().trim().max(MAX_SCRIPT_LENGTH).nullish(),
  /** Things the AI must never say or promise. */
  forbidden: z.array(line(300)).max(30).default([]),
  /** Give a chat back to the AI after this many quiet minutes in human mode. null = never. */
  autoReturnMinutes: z.number().int().min(5).max(1440).nullish(),
});

const PlaygroundBody = z.object({
  /** Unsaved edits to try. Omit to use the saved settings. */
  config: ConfigBody.optional(),
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(1000) }))
    .min(1)
    .max(20),
}).refine((b) => b.messages.at(-1)?.role === 'user', { message: 'The last message must be from the customer', path: ['messages'] });
/** Every playground run costs real LLM tokens. */
const PLAYGROUND_DAILY_LIMIT = 200;

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner') // settings pages: owner only, reading included
@Controller('agent-config')
export class AgentConfigController {
  private readonly log = new Logger(AgentConfigController.name);

  constructor(
    private readonly dbs: DbService,
    @Inject(REDIS) private readonly redis: IORedis,
    // Only present when AI_ENABLED=true (the Anthropic client is not even loaded otherwise).
    @Optional() private readonly agent?: AgentService,
  ) {}

  /**
   * Try the assistant without a real customer: same prompt and tools, but nothing is saved,
   * sent or alerted. Returns the reply, the tools it used and whether it would hand off.
   */
  @Post('playground')
  @HttpCode(200)
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  async playground(@Auth() a: AuthContext, @Body(new ZodPipe(PlaygroundBody)) body: z.infer<typeof PlaygroundBody>) {
    if (a.role !== 'owner') throw new ForbiddenException('Only the owner can try the assistant');
    if (!this.agent) throw new ServiceUnavailableException('The AI assistant is not switched on on this server');

    const day = new Date().toISOString().slice(0, 10);
    const key = `cm:playground:${a.tenantId}:${day}`;
    const used = await this.redis.incr(key);
    if (used === 1) await this.redis.expire(key, 2 * 24 * 3600);
    if (used > PLAYGROUND_DAILY_LIMIT) throw new HttpException('Daily playground limit reached', 429);

    try {
      return await this.agent.playground(a.tenantId, body);
    } catch (e) {
      // The model or its network failed: not the owner's fault, and the details may hold internals.
      this.log.error(`playground failed: ${(e as Error).message}`);
      throw new BadGatewayException('The AI assistant is temporarily unavailable. Try again in a moment.');
    }
  }

  @Get()
  async get(@Auth() a: AuthContext) {
    const [c] = await this.dbs.withTenant(a.tenantId, (tx) =>
      tx.select().from(agentConfigs).where(eq(agentConfigs.tenantId, a.tenantId)),
    );
    if (!c) throw new NotFoundException('Agent is not configured yet');
    return view(c);
  }

  /** This month's AI token use against the shop's limit (shown in the AI settings). */
  @Get('usage')
  usage(@Auth() a: AuthContext) {
    return this.dbs.withTenant(a.tenantId, (tx) => monthlyUsage(tx, a.tenantId));
  }

  /** Replace the shop's rules. Every change bumps `version`; AI replies record the version they used. */
  @Put()
  async put(@Auth() a: AuthContext, @Body(new ZodPipe(ConfigBody)) body: z.infer<typeof ConfigBody>) {
    if (a.role !== 'owner') throw new ForbiddenException('Only the owner can change the agent');
    const values = {
      businessName: body.businessName,
      tone: body.tone ?? null,
      languages: body.languages,
      rules: body.rules,
      handoffConditions: body.handoffConditions,
      workingHours: body.workingHours ?? null,
      script: body.script ?? null,
      forbidden: body.forbidden,
      autoReturnMinutes: body.autoReturnMinutes ?? null,
    };
    const [c] = await this.dbs.withTenant(a.tenantId, (tx) =>
      tx
        .insert(agentConfigs)
        .values({ tenantId: a.tenantId, ...values })
        .onConflictDoUpdate({ target: agentConfigs.tenantId, set: { ...values, version: sql`${agentConfigs.version} + 1` } })
        .returning(),
    );
    return view(c);
  }
}

function view(c: typeof agentConfigs.$inferSelect) {
  return {
    businessName: c.businessName,
    tone: c.tone,
    languages: c.languages,
    rules: c.rules ?? [],
    handoffConditions: c.handoffConditions ?? [],
    workingHours: c.workingHours,
    script: c.script,
    forbidden: c.forbidden ?? [],
    autoReturnMinutes: c.autoReturnMinutes,
    version: c.version,
  };
}
