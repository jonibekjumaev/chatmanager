import { Body, Controller, Get, HttpCode, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe';
import { Auth, AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { AuthContext } from './auth.types';

const LoginSchema = z.object({
  shop: z.string().min(1).max(64),
  login: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
});

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  // Brute-force protection: 10 attempts per minute per IP.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body(new ZodPipe(LoginSchema)) body: z.infer<typeof LoginSchema>) {
    return this.auth.login(body.shop, body.login, body.password);
  }

  @UseGuards(AuthGuard)
  @Get('me')
  me(@Auth() auth: AuthContext) {
    return auth;
  }
}
