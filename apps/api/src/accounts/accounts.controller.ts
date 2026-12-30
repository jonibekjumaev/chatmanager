import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe';
import { PhoneVerificationService } from './phone-verification.service';
import { PasswordResetService } from './password-reset.service';
import { SignupService } from './signup.service';

const StartSchema = z.object({ phone: z.string().min(9).max(30) });
const ResetSchema = z.object({
  sessionId: z.string().min(16).max(64),
  code: z.string().regex(/^\d{6}$/, 'Kod 6 ta raqamdan iborat'),
  password: z.string().min(8).max(128),
});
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
    private readonly reset: PasswordResetService,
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

  /** Forgot password, step 1: same Telegram link as sign-up. */
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('password-reset/start')
  @HttpCode(200)
  startReset(@Body(new ZodPipe(StartSchema)) body: z.infer<typeof StartSchema>) {
    return this.phones.start(body.phone, 'reset');
  }

  /** Step 2: the Telegram code and the new password. Ends every session of that person. */
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('password-reset')
  @HttpCode(204)
  async resetPassword(@Body(new ZodPipe(ResetSchema)) body: z.infer<typeof ResetSchema>) {
    await this.reset.reset(body.sessionId, body.code, body.password);
  }
}
