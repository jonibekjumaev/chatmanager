import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { Roles, RolesGuard } from '../auth/roles';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { KNOWLEDGE_LIMITS, KnowledgeService } from './knowledge.service';

const Body_ = z.object({
  title: z.string().trim().min(1).max(KNOWLEDGE_LIMITS.title),
  content: z.string().trim().min(1).max(KNOWLEDGE_LIMITS.content),
});
const owner = (a: AuthContext) => {
  if (a.role !== 'owner') throw new ForbiddenException('Only the owner can change the knowledge base');
};

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner') // settings pages: owner only, reading included
@Controller('knowledge')
export class KnowledgeController {
  constructor(private readonly svc: KnowledgeService) {}

  @Get()
  async list(@Auth() a: AuthContext) {
    return { items: await this.svc.list(a.tenantId), limits: KNOWLEDGE_LIMITS };
  }

  @Post()
  create(@Auth() a: AuthContext, @Body(new ZodPipe(Body_)) body: z.infer<typeof Body_>) {
    owner(a);
    return this.svc.create(a.tenantId, body);
  }

  @Put(':id')
  update(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(Body_)) body: z.infer<typeof Body_>) {
    owner(a);
    return this.svc.update(a.tenantId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    await this.svc.remove(a.tenantId, id);
  }
}
