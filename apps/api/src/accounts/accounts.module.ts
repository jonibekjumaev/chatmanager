import { Module } from '@nestjs/common';
import { AccountsController } from './accounts.controller';
import { PhoneVerificationModule } from './phone-verification.module';
import { SignupService } from './signup.service';

@Module({ imports: [PhoneVerificationModule], controllers: [AccountsController], providers: [SignupService] })
export class AccountsModule {}
