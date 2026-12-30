import { Controller, Delete, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Auth, AuthGuard } from '../auth/auth.guard';
import { AuthContext } from '../auth/auth.types';
import { Roles, RolesGuard } from '../auth/roles';
import { OnboardingService } from './onboarding.service';

@UseGuards(AuthGuard, RolesGuard)
@Roles('owner')
@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly svc: OnboardingService) {}

  @Get()
  get(@Auth() a: AuthContext) {
    return this.svc.get(a.tenantId);
  }

  /** "Not now": hides the checklist card. */
  @Post('dismiss')
  @HttpCode(200)
  dismiss(@Auth() a: AuthContext) {
    return this.svc.dismiss(a.tenantId, true);
  }

  @Delete('dismiss')
  @HttpCode(200)
  reopen(@Auth() a: AuthContext) {
    return this.svc.dismiss(a.tenantId, false);
  }
}
