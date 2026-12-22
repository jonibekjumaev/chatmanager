import { Body, Controller, ForbiddenException, Get, NotFoundException, Put, UseGuards } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { DbService } from '../db/db.service';
import { agentConfigs } from '../db/schema';
import { MAX_CUSTOM_INSTRUCTIONS } from '../agent/prompt';

const line = (max: number) => z.string().trim().min(1).max(max);
const ConfigBody = z.object({
  businessName: line(100),
  tone: z.string().trim().max(200).nullish(),
  languages: z.array(z.enum(['uz', 'ru'])).min(1).max(2).default(['uz', 'ru']),
  rules: z.array(line(300)).max(30).default([]),
  handoffConditions: z.array(line(300)).max(20).default([]),
  workingHours: z.string().trim().max(300).nullish(),
  customInstructions: z.string().trim().max(MAX_CUSTOM_INSTRUCTIONS).nullish(),
});

@UseGuards(AuthGuard)
@Controller('agent-config')
export class AgentConfigController {
  constructor(private readonly dbs: DbService) {}

  @Get()
  async get(@Auth() a: AuthContext) {
    const [c] = await this.dbs.withTenant(a.tenantId, (tx) =>
      tx.select().from(agentConfigs).where(eq(agentConfigs.tenantId, a.tenantId)),
    );
    if (!c) throw new NotFoundException('Agent is not configured yet');
    return view(c);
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
      customInstructions: body.customInstructions ?? null,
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
    rules: c.rules,
    handoffConditions: c.handoffConditions,
    workingHours: c.workingHours,
    customInstructions: c.customInstructions,
    version: c.version,
  };
}
