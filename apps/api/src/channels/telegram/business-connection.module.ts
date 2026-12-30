import { Module } from '@nestjs/common';
import { BusinessConnectionService } from './business-connection.service';

/** Worker-safe: no controllers. */
@Module({ providers: [BusinessConnectionService], exports: [BusinessConnectionService] })
export class BusinessConnectionModule {}
