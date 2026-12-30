import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { PhoneVerificationModule } from './phone-verification.module';
import { InvitationService } from './invitation.service';
import { PasswordResetService } from './password-reset.service';
import { SignupService } from './signup.service';

@Module({ imports: [PhoneVerificationModule], controllers: [AccountsController], providers: [SignupService, PasswordResetService, InvitationService] })
export class AccountsModule {}
