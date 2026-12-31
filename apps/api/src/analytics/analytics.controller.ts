import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { Roles, RolesGuard } from '../auth/roles';
import { ZodPipe } from '../common/zod.pipe';
import { AnalyticsService } from './analytics.service';

const DemandQuery = z.object({ days: z.coerce.number().int().refine((d) => [1, 7, 30, 90].includes(d), 'days must be 1, 7, 30 or 90').default(30) });

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner')
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly svc: AnalyticsService) {}

  @Get('demand')
  demand(@Auth() a: AuthContext, @Query(new ZodPipe(DemandQuery)) q: z.infer<typeof DemandQuery>) {
    return this.svc.demand(a.tenantId, q.days);
  }
}
