import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { hashPassword } from '../auth/password';
import { DbService } from '../db/db.service';
import { PhoneVerificationService } from './phone-verification.service';

@Injectable()
export class PasswordResetService {
  constructor(
    private readonly dbs: DbService,
    private readonly phones: PhoneVerificationService,
  ) {}

  /**
   * The Telegram code proves the person holds the phone. The new password replaces the old one and
   * every refresh token of that person (all shops) is revoked, so a stolen session dies too.
   * (An access token already issued lives until it expires, at most 15 minutes.)
   */
  async reset(sessionId: string, code: string, password: string): Promise<void> {
    const phone = await this.phones.check(sessionId, 'reset', code);
    const hash = await hashPassword(password);
    const r = await this.dbs.db.execute<{ id: string | null }>(sql`select reset_password_by_phone(${phone}, ${hash}) as id`);
    if (!r.rows[0]?.id) throw new NotFoundException('Bu raqam ro‘yxatdan o‘tmagan');
    await this.phones.consume(sessionId);
  }
}
