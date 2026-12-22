import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { LeadsService } from './leads.service';

const Status = z.enum(['new', 'contacted', 'won', 'lost']);
const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  cursor: z.coerce.number().int().positive().optional(),
  status: Status.optional(),
});
const PatchBody = z
  .object({ status: Status.optional(), note: z.string().trim().max(1000).nullable().optional() })
  .strict()
  .refine((b) => b.status !== undefined || b.note !== undefined, { message: 'Nothing to change' });

@UseGuards(AuthGuard)
@Controller('leads')
export class LeadsController {
  constructor(private readonly svc: LeadsService) {}

  @Get()
  list(@Auth() a: AuthContext, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.svc.list(a.tenantId, q);
  }

  @Get(':id')
  get(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(a.tenantId, id);
  }

  @Patch(':id')
  update(
    @Auth() a: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodPipe(PatchBody)) body: z.infer<typeof PatchBody>,
  ) {
    return this.svc.update(a.tenantId, id, body);
  }
}
