import { Module } from '@nestjs/common';
import { PhoneVerificationService } from './phone-verification.service';

/** Worker-safe (no controllers, no auth): the bot side of phone verification. */
@Module({ providers: [PhoneVerificationService], exports: [PhoneVerificationService] })
export class PhoneVerificationModule {}
