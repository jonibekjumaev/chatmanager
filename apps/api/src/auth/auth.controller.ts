import { Body, Controller, Get, HttpCode, Post, UnauthorizedException, UseGuards } from '@nestjs/common';
import { normalizePhone } from '../accounts/phone';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe';
import { Auth, AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { AuthContext } from './auth.types';

// Normal sign-in is phone + password. Shop + login remains only for accounts made by `provision`
// without a phone.
const LoginSchema = z.union([
  z.object({ phone: z.string().min(9).max(30), password: z.string().min(1).max(256) }),
  z.object({
    shop: z.string().min(1).max(64),
    login: z.string().min(1).max(128),
    password: z.string().min(1).max(256),
  }),
]);
const SelectShopSchema = z.object({ selectionToken: z.string().min(20).max(2000), membershipId: z.string().uuid() });

const RefreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // Brute-force protection: 10 attempts per minute per IP.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body(new ZodPipe(LoginSchema)) body: z.infer<typeof LoginSchema>) {
    if ('phone' in body) {
      const phone = normalizePhone(body.phone);
      // A malformed number is just a failed login: same answer as a wrong password.
      if (!phone) throw new UnauthorizedException('Invalid credentials');
      return this.auth.loginByPhone(phone, body.password);
    }
    return this.auth.login(body.shop, body.login, body.password);
  }

  /** Second step when the phone belongs to several shops. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('select-shop')
  @HttpCode(200)
  selectShop(@Body(new ZodPipe(SelectShopSchema)) body: z.infer<typeof SelectShopSchema>) {
    return this.auth.selectShop(body.selectionToken, body.membershipId);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body(new ZodPipe(RefreshSchema)) body: z.infer<typeof RefreshSchema>) {
    return this.auth.refresh(body.refreshToken);
  }

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('logout')
  @HttpCode(204)
  async logout(@Body(new ZodPipe(RefreshSchema)) body: z.infer<typeof RefreshSchema>) {
    await this.auth.logout(body.refreshToken);
  }

  @UseGuards(AuthGuard)
  @Get('me')
  me(@Auth() auth: AuthContext) {
    return auth;
  }
}
