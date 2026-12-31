import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { Roles, RolesGuard } from '../auth/roles';
import { monthlyUsage } from '../agent/usage';
import { DbService } from '../db/db.service';
import { tenants } from '../db/schema';
import { subscriptionOf } from './subscription';

/** The plan, days left and this month's AI budget. Owner only (the operator has no business with billing). */
@UseGuards(AuthGuard, RolesGuard)
@Roles('owner')
@Controller('subscription')
export class SubscriptionController {
  constructor(private readonly dbs: DbService) {}

  @Get()
  async get(@Auth() a: AuthContext) {
    return this.dbs.withTenant(a.tenantId, async (tx) => {
      const [t] = await tx
        .select({ plan: tenants.plan, trialEndsAt: tenants.trialEndsAt, paidUntil: tenants.paidUntil })
        .from(tenants)
        .where(eq(tenants.id, a.tenantId));
      const s = subscriptionOf(t);
      const usage = await monthlyUsage(tx, a.tenantId);
      return {
        plan: s.plan,
        state: s.state,
        active: s.active,
        endsAt: s.endsAt.toISOString(),
        daysLeft: s.daysLeft,
        tokens: { month: usage.month, used: usage.used, limit: usage.limit },
      };
    });
  }
}

@Module({ controllers: [SubscriptionController] })
export class SubscriptionModule {}
