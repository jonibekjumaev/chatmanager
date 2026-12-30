import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { PhoneVerificationModule } from './phone-verification.module';
import { PasswordResetService } from './password-reset.service';
import { SignupService } from './signup.service';

@Module({ imports: [PhoneVerificationModule], controllers: [AccountsController], providers: [SignupService, PasswordResetService] })
export class AccountsModule {}
