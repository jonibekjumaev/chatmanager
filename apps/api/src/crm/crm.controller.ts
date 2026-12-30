import {
  Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { Roles, RolesGuard } from '../auth/roles';
import { AuthContext } from '../auth/auth.types';
import { ZodPipe } from '../common/zod.pipe';
import { AUDIENCES, CAMPAIGN_LIMITS, CampaignsService } from './campaigns.service';
import { CrmService } from './crm.service';
import { CustomerOptInService } from './optin.service';
import { NO_ORDERS, SEGMENTS } from './rfm';

const owner = (a: AuthContext) => {
  if (a.role !== 'owner') throw new ForbiddenException('Only the owner can do this');
};

const ListQuery = z.object({
  search: z.string().trim().max(100).optional(),
  segment: z.enum([...SEGMENTS, NO_ORDERS]).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
const CustomerPatch = z.object({
  name: z.string().trim().max(100).nullish(),
  phone: z.string().trim().max(40).nullish(),
  notes: z.string().trim().max(2000).nullish(),
});
const Amount = z.number().int().min(0).max(1_000_000_000_000);
const OrderBody = z.object({
  amount: Amount,
  status: z.enum(['new', 'done', 'cancelled']).optional(),
  orderedAt: z.coerce.date().max(new Date(Date.now() + 24 * 3600_000)).optional(),
  note: z.string().trim().max(500).nullish(),
});
const OrderPatch = OrderBody.partial();
const ConvertBody = z.object({ amount: Amount, note: z.string().trim().max(500).nullish() });

@UseGuards(AuthGuard)
@Controller('crm')
export class CrmController {
  constructor(
    private readonly crm: CrmService,
    private readonly optin: CustomerOptInService,
  ) {}

  @Get('segments')
  segments(@Auth() a: AuthContext) {
    return this.crm.segmentSummary(a.tenantId);
  }

  @Get('customers')
  customers(@Auth() a: AuthContext, @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.crm.listCustomers(a.tenantId, q);
  }

  @Get('customers/:id')
  customer(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.crm.getCustomer(a.tenantId, id);
  }

  @Patch('customers/:id')
  update(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(CustomerPatch)) body: z.infer<typeof CustomerPatch>) {
    owner(a);
    return this.crm.updateCustomer(a.tenantId, id, body);
  }

  /** A link the owner sends to the customer; tapping it opts them in to messages from the bot. */
  @Post('customers/:id/optin-link')
  @HttpCode(200)
  optinLink(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    return this.optin.issue(a.tenantId, id);
  }

  @Post('customers/:id/orders')
  addOrder(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(OrderBody)) body: z.infer<typeof OrderBody>) {
    owner(a);
    return this.crm.addOrder(a.tenantId, id, body);
  }

  @Patch('orders/:id')
  updateOrder(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(OrderPatch)) body: z.infer<typeof OrderPatch>) {
    owner(a);
    return this.crm.updateOrder(a.tenantId, id, body);
  }

  @Delete('orders/:id')
  @HttpCode(204)
  async deleteOrder(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    await this.crm.deleteOrder(a.tenantId, id);
  }

  /** A lead became a sale. Safe to repeat: the same order comes back. */
  @Post('leads/:id/convert')
  @HttpCode(200)
  convert(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(ConvertBody)) body: z.infer<typeof ConvertBody>) {
    owner(a);
    return this.crm.convertLead(a.tenantId, id, body);
  }
}

const AudienceEnum = z.enum(AUDIENCES);
const CampaignBody = z.object({
  name: z.string().trim().min(1).max(CAMPAIGN_LIMITS.name),
  text: z.string().trim().min(1).max(CAMPAIGN_LIMITS.text),
  audience: AudienceEnum,
});
const PreviewQuery = z.object({ audience: AudienceEnum });

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner') // campaigns are not part of the operator's job
@Controller('campaigns')
export class CampaignsController {
  constructor(private readonly svc: CampaignsService) {}

  @Get()
  async list(@Auth() a: AuthContext) {
    return { ...(await this.svc.list(a.tenantId)), limits: CAMPAIGN_LIMITS };
  }

  // Before ':id' so "preview" is not read as an id.
  @Get('preview')
  preview(@Auth() a: AuthContext, @Query(new ZodPipe(PreviewQuery)) q: z.infer<typeof PreviewQuery>) {
    owner(a);
    return this.svc.preview(a.tenantId, q.audience);
  }

  @Get(':id')
  get(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.get(a.tenantId, id);
  }

  @Post()
  create(@Auth() a: AuthContext, @Body(new ZodPipe(CampaignBody)) body: z.infer<typeof CampaignBody>) {
    owner(a);
    return this.svc.create(a.tenantId, a.userId, body);
  }

  @Post(':id/send')
  @HttpCode(200)
  send(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    return this.svc.start(a.tenantId, id);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    return this.svc.cancel(a.tenantId, id);
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    owner(a);
    await this.svc.remove(a.tenantId, id);
  }
}
