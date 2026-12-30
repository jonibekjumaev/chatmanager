import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe';
import { PhoneVerificationService } from './phone-verification.service';
import { SignupService } from './signup.service';

const StartSchema = z.object({ phone: z.string().min(9).max(30) });
const SignupSchema = z.object({
  sessionId: z.string().min(16).max(64),
  code: z.string().regex(/^\d{6}$/, 'Kod 6 ta raqamdan iborat'),
  shopName: z.string().trim().min(2).max(80),
  name: z.string().trim().min(2).max(80),
  password: z.string().min(8).max(128),
});

@Controller('auth')
export class AccountsController {
  constructor(
    private readonly phones: PhoneVerificationService,
    private readonly signup: SignupService,
  ) {}

  /** Step 1 of sign-up: get the Telegram link that sends the person a code. */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('signup/start')
  @HttpCode(200)
  start(@Body(new ZodPipe(StartSchema)) body: z.infer<typeof StartSchema>) {
    return this.phones.start(body.phone, 'signup');
  }

  /** Step 2: the code plus the shop and owner details. Creates everything and logs the owner in. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('signup')
  @HttpCode(201)
  create(@Body(new ZodPipe(SignupSchema)) body: z.infer<typeof SignupSchema>) {
    return this.signup.signup(body);
  }
}
