import { Injectable, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { and, eq, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { Db } from '../db/db.service';
import { refreshTokens, users } from '../db/schema';
import { loadEnv } from '../config/env';
import { AuthContext, JwtClaims } from './auth.types';
import { DUMMY_HASH, verifyPassword } from './password';

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
/** A used token presented again within this window is a double submit, not theft. */
const REUSE_GRACE_MS = 10_000;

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

    return this.dbs.withTenant(tenantId, (tx) => this.issue(tx, tenantId, user, randomUUID()));
  }

  /** Short-lived access token + a new refresh token in the given family. */
  private async issue(tx: Db, tenantId: string, user: { id: string; name: string; role: string }, familyId: string) {
    const env = loadEnv();
    const refreshToken = randomBytes(32).toString('base64url');
    await tx.insert(refreshTokens).values({
      tenantId,
      userId: user.id,
      familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TTL_SECONDS * 1000),
    });
    const accessToken = await this.jwt.signAsync(
      { tid: tenantId, role: user.role },
      { subject: user.id, expiresIn: env.JWT_TTL_SECONDS },
    );
    return {
      accessToken,
      expiresIn: env.JWT_TTL_SECONDS,
      refreshToken,
      refreshExpiresIn: env.REFRESH_TTL_SECONDS,
      user: { id: user.id, name: user.name, role: user.role },
    };
  }

  /**
   * Trade a refresh token for a new pair. Every token works once (rotation). A token that was
   * already used and is presented again was copied by someone: its whole family is revoked,
   * so both the thief and the owner must log in again. One exception: a second use within a few
   * seconds is a double submit (two tabs), which is refused but does not end the session.
   */
  async refresh(token: string) {
    const bad = () => new UnauthorizedException('Invalid or expired refresh token');
    const found = await this.dbs.db.execute<{
      id: string; tenant_id: string; user_id: string; family_id: string; expires_at: Date; revoked_at: Date | null;
    }>(sql`select * from find_refresh_token(${hashToken(token)})`);
    const row = found.rows[0];
    if (!row) throw bad();

    if (row.revoked_at) {
      if (Date.now() - new Date(row.revoked_at).getTime() > REUSE_GRACE_MS) {
        await this.dbs.withTenant(row.tenant_id, (tx) =>
          tx.update(refreshTokens).set({ revokedAt: new Date() }).where(and(eq(refreshTokens.familyId, row.family_id), sql`${refreshTokens.revokedAt} is null`)),
        );
      }
      throw bad();
    }
    if (new Date(row.expires_at).getTime() <= Date.now()) throw bad();

    return this.dbs.withTenant(row.tenant_id, async (tx) => {
      // Claim it: only one concurrent request can flip revoked_at from null.
      const claimed = await tx
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(refreshTokens.id, row.id), sql`${refreshTokens.revokedAt} is null`))
        .returning({ id: refreshTokens.id });
      if (claimed.length === 0) throw bad();
      const [user] = await tx.select().from(users).where(eq(users.id, row.user_id));
      if (!user) throw bad(); // the account was removed
      return this.issue(tx, row.tenant_id, user, row.family_id);
    });
  }

  /** Log out: revoke the whole family. Unknown tokens are ignored (logging out twice is fine). */
  async logout(token: string): Promise<void> {
    const found = await this.dbs.db.execute<{ tenant_id: string; family_id: string }>(
      sql`select * from find_refresh_token(${hashToken(token)})`,
    );
    const row = found.rows[0];
    if (!row) return;
    await this.dbs.withTenant(row.tenant_id, (tx) =>
      tx.update(refreshTokens).set({ revokedAt: new Date() }).where(and(eq(refreshTokens.familyId, row.family_id), sql`${refreshTokens.revokedAt} is null`)),
    );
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
