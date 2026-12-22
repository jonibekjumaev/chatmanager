import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { and, eq, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { users } from '../db/schema';
import { loadEnv } from '../config/env';
import { AuthContext, JwtClaims } from './auth.types';
import { DUMMY_HASH, verifyPassword } from './password';

@Injectable()
export class AuthService {
  constructor(
    private readonly dbs: DbService,
    private readonly jwt: JwtService,
  ) {}

  async login(shop: string, login: string, password: string) {
    const res = await this.dbs.db.execute<{ id: string | null }>(
      sql`select resolve_tenant_by_slug(${shop}) as id`,
    );
    const tenantId = res.rows[0]?.id ?? null;

    const user = tenantId
      ? await this.dbs.withTenant(tenantId, async (tx) => {
          const [u] = await tx
            .select()
            .from(users)
            .where(and(eq(users.tenantId, tenantId), eq(users.login, login)));
          return u;
        })
      : undefined;

    // Always run one hash verification, so an unknown shop/login costs the same time.
    const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !tenantId || !ok) {
      // One message for every failure: do not reveal which part was wrong.
      throw new UnauthorizedException('Invalid credentials');
    }

    const ttl = loadEnv().JWT_TTL_SECONDS;
    const accessToken = await this.jwt.signAsync(
      { tid: tenantId, role: user.role },
      { subject: user.id, expiresIn: ttl },
    );
    return { accessToken, expiresIn: ttl, user: { id: user.id, name: user.name, role: user.role } };
  }

  /** Verify a token and return who it belongs to. Throws UnauthorizedException. */
  async verify(token: string): Promise<{ ctx: AuthContext; exp: number }> {
    try {
      const claims = await this.jwt.verifyAsync<JwtClaims>(token);
      if (!claims.sub || !claims.tid) throw new Error('bad claims');
      return {
        ctx: { userId: claims.sub, tenantId: claims.tid, role: claims.role },
        exp: claims.exp,
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
