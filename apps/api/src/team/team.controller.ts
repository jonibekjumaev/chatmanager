import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { Roles, RolesGuard } from '../auth/roles';
import { ZodPipe } from '../common/zod.pipe';
import { TeamService } from './team.service';

const InviteBody = z.object({ role: z.enum(['owner', 'operator']) }).strict();

/** The team page: owner only. */
@UseGuards(AuthGuard, RolesGuard)
@Roles('owner')
@Controller('team')
export class TeamController {
  constructor(private readonly svc: TeamService) {}

  @Get('members')
  members(@Auth() a: AuthContext) {
    return this.svc.listMembers(a.tenantId);
  }

  @Delete('members/:id')
  @HttpCode(204)
  async remove(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.removeMember(a.tenantId, id);
  }

  @Get('invitations')
  invitations(@Auth() a: AuthContext) {
    return this.svc.listInvitations(a.tenantId);
  }

  @Post('invitations')
  invite(@Auth() a: AuthContext, @Body(new ZodPipe(InviteBody)) body: z.infer<typeof InviteBody>) {
    return this.svc.createInvitation(a, body.role);
  }

  @Delete('invitations/:id')
  @HttpCode(204)
  async revoke(@Auth() a: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    await this.svc.revokeInvitation(a.tenantId, id);
  }
}
