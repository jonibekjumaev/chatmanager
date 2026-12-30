import { ConflictException, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { AuthService } from '../auth/auth.service';
import { hashPassword } from '../auth/password';
import { DbService } from '../db/db.service';
import { PhoneVerificationService } from './phone-verification.service';

export interface SignupInput {
  sessionId: string;
  code: string;
  shopName: string;
  name: string;
  password: string;
}

/** Latin letters and digits only; shop names are often Cyrillic or Uzbek, so this can be empty. */
export function slugBase(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || 'shop';
}

const pgCode = (e: unknown): { code?: string; constraint?: string } => {
  const x = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
  return { code: x?.code ?? x?.cause?.code, constraint: x?.constraint ?? x?.cause?.constraint };
};

@Injectable()
export class SignupService {
  constructor(
    private readonly dbs: DbService,
    private readonly phones: PhoneVerificationService,
    private readonly auth: AuthService,
  ) {}

  /**
   * Shop + owner + membership + default settings are created by one SQL function call, so they
   * exist together or not at all. The Telegram code is only used up after that succeeded.
   */
  async signup(input: SignupInput) {
    const phone = await this.phones.check(input.sessionId, 'signup', input.code);
    const registered = await this.dbs.db.execute<{ r: boolean }>(sql`select phone_registered(${phone}) as r`);
    if (registered.rows[0]?.r) throw new ConflictException('Bu raqam allaqachon ro‘yxatdan o‘tgan. Kiring.');

    const passwordHash = await hashPassword(input.password);
    let created: { tenant_id: string; user_id: string; membership_id: string } | undefined;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      const slug = `${slugBase(input.shopName)}-${randomBytes(3).toString('hex')}`;
      try {
        // login = phone keeps "shop + login" sign-in working until phone login (item 1c).
        const r = await this.dbs.db.execute<{ tenant_id: string; user_id: string; membership_id: string }>(
          sql`select * from create_shop(${input.shopName}, ${slug}, ${input.name}, ${phone}, ${passwordHash}, ${phone})`,
        );
        created = r.rows[0];
      } catch (e) {
        const { code, constraint } = pgCode(e);
        if (code !== '23505') throw e;
        if (constraint?.includes('phone')) throw new ConflictException('Bu raqam allaqachon ro‘yxatdan o‘tgan. Kiring.');
        // slug collision: try another random suffix
      }
    }
    if (!created) throw new ConflictException('Do‘kon yaratib bo‘lmadi, qayta urinib ko‘ring');
    await this.phones.consume(input.sessionId);

    const session = await this.auth.startSession(created.tenant_id, created.membership_id);
    return { ...session, shop: { id: created.tenant_id, name: input.shopName } };
  }
}
