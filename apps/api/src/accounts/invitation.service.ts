import { BadRequestException, ConflictException, GoneException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AuthService } from '../auth/auth.service';
import { hashPassword } from '../auth/password';
import { DbService } from '../db/db.service';
import { hashInviteToken } from '../team/team.service';
import { PhoneVerificationService } from './phone-verification.service';

export interface AcceptInput {
  token: string;
  sessionId: string;
  code: string;
  name?: string;
  password?: string;
}

const gone = () => new GoneException('Taklif eskirgan, ishlatilgan yoki bekor qilingan. Egadan yangisini so‘rang.');

/** The person who got an invite link: not logged in, no shop context yet. */
@Injectable()
export class InvitationService {
  constructor(
    private readonly dbs: DbService,
    private readonly phones: PhoneVerificationService,
    private readonly auth: AuthService,
  ) {}

  /** What the invite page shows: which shop and role. 410 when the link is no good. */
  async peek(token: string) {
    const r = await this.dbs.db.execute<{ tenant_name: string; role: string; expires_at: Date }>(
      sql`select * from peek_invitation(${hashInviteToken(token)})`,
    );
    const row = r.rows[0];
    if (!row) throw gone();
    return { shopName: row.tenant_name, role: row.role, expiresAt: new Date(row.expires_at).toISOString() };
  }

  /** Step 1: same Telegram phone check as sign-up, but only for a link that still works. */
  async start(token: string, phone: string) {
    await this.peek(token);
    return this.phones.start(phone, 'invite');
  }

  /** Step 2: code + details. A person who already has an account keeps their own name and password. */
  async accept(input: AcceptInput) {
    const phone = await this.phones.check(input.sessionId, 'invite', input.code);
    const registered = (await this.dbs.db.execute<{ r: boolean }>(sql`select phone_registered(${phone}) as r`)).rows[0]?.r;
    if (!registered && (!input.name || !input.password)) {
      throw new BadRequestException('Ism va parol kerak');
    }
    const hash = input.password ? await hashPassword(input.password) : '';
    let row: { tenant_id: string; membership_id: string } | undefined;
    try {
      const r = await this.dbs.db.execute<{ tenant_id: string; user_id: string; membership_id: string }>(
        sql`select * from accept_invitation(${hashInviteToken(input.token)}, ${phone}, ${input.name ?? ''}, ${hash})`,
      );
      row = r.rows[0];
    } catch (e) {
      const msg = String((e as Error).message ?? '') + String(((e as { cause?: Error }).cause?.message) ?? '');
      if (msg.includes('already_member')) throw new ConflictException('Siz bu do‘konda allaqachon xodimsiz. Kiring.');
      if (msg.includes('invitation_invalid')) throw gone();
      throw e;
    }
    if (!row) throw gone();
    await this.phones.consume(input.sessionId);
    return this.auth.startSession(row.tenant_id, row.membership_id);
  }
}
