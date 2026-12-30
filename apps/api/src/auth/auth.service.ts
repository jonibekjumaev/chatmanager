import { HttpException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import IORedis from 'ioredis';
import { REDIS } from '../queue/queue.module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { and, eq, sql } from 'drizzle-orm';
import { DbService } from '../db/db.service';
import { Db } from '../db/db.service';
import { memberships, refreshTokens, users } from '../db/schema';
import { loadEnv } from '../config/env';
import { AuthContext, JwtClaims } from './auth.types';
import { DUMMY_HASH, verifyPassword } from './password';

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
/** A used token presented again within this window is a double submit, not theft. */
const REUSE_GRACE_MS = 10_000;
const MAX_LOGIN_FAILS = 10;
const LOGIN_FAIL_WINDOW_S = 15 * 60;
const SELECT_TTL_S = 5 * 60;

@Injectable()
export class AuthService {
  constructor(
    private readonly dbs: DbService,
    private readonly jwt: JwtService,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  /**
   * Phone + password. One shop -> a session right away. Several shops -> the person must choose,
   * with a short-lived token that proves the password was right (and can do nothing else).
   */
  async loginByPhone(phone: string, password: string) {
    const failKey = `cm:login-fail:${phone}`;
    // Per-phone limit on top of the per-IP one: slow guessing from many addresses.
    if (Number((await this.redis.get(failKey)) ?? 0) >= MAX_LOGIN_FAILS) {
      throw new HttpException('Juda ko‘p urinish. 15 daqiqadan keyin qayta urinib ko‘ring.', 429);
    }
    const found = await this.dbs.db.execute<{ id: string; name: string; password_hash: string }>(
      sql`select * from find_user_for_login(${phone})`,
    );
    const user = found.rows[0];
    // Always run one hash verification, so an unknown phone costs the same time.
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    const shops = ok && user ? await this.shopsOf(user.id) : [];
    if (!ok || !user || shops.length === 0) {
      const n = await this.redis.incr(failKey);
      if (n === 1) await this.redis.expire(failKey, LOGIN_FAIL_WINDOW_S);
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.redis.del(failKey);
    if (shops.length === 1) return this.startSession(shops[0].tenantId, shops[0].membershipId);
    const selectionToken = await this.jwt.signAsync({ purpose: 'select-shop' }, { subject: user.id, expiresIn: SELECT_TTL_S });
    return {
      status: 'choose_shop' as const,
      selectionToken,
      shops: shops.map((s) => ({ membershipId: s.membershipId, name: s.tenantName, role: s.role })),
    };
  }

  /** Second step for people in several shops. */
  async selectShop(selectionToken: string, membershipId: string) {
    let userId: string;
    try {
      const claims = await this.jwt.verifyAsync<{ sub?: string; purpose?: string }>(selectionToken);
      if (claims.purpose !== 'select-shop' || !claims.sub) throw new Error('wrong token');
      userId = claims.sub;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    // Re-read the memberships now: the choice must be one of THIS person's, still active.
    const mine = (await this.shopsOf(userId)).find((s) => s.membershipId === membershipId);
    if (!mine) throw new UnauthorizedException('Invalid shop');
    return this.startSession(mine.tenantId, mine.membershipId);
  }

  private async shopsOf(userId: string) {
    const r = await this.dbs.db.execute<{ membership_id: string; tenant_id: string; tenant_name: string; role: 'owner' | 'operator' }>(
      sql`select * from list_memberships(${userId})`,
    );
    return r.rows.map((x) => ({ membershipId: x.membership_id, tenantId: x.tenant_id, tenantName: x.tenant_name, role: x.role }));
  }

  async login(shop: string, login: string, password: string) {
    const res = await this.dbs.db.execute<{ id: string | null }>(
      sql`select resolve_tenant_by_slug(${shop}) as id`,
    );
    const tenantId = res.rows[0]?.id ?? null;

    const found = tenantId
      ? await this.dbs.withTenant(tenantId, async (tx) => {
          const [m] = await tx
            .select({ membership: memberships, user: users })
            .from(memberships)
            .innerJoin(users, eq(users.id, memberships.userId))
            .where(and(eq(memberships.tenantId, tenantId), eq(memberships.login, login), eq(memberships.status, 'active'), eq(users.status, 'active')));
          return m;
        })
      : undefined;
    const user = found?.user;

    // Always run one hash verification, so an unknown shop/login costs the same time.
    const ok = await verifyPassword(password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !tenantId || !ok) {
      // One message for every failure: do not reveal which part was wrong.
      throw new UnauthorizedException('Invalid credentials');
    }

    return this.dbs.withTenant(tenantId, (tx) => this.issue(tx, tenantId, { ...user, role: found!.membership.role, membershipId: found!.membership.id }, randomUUID()));
  }

  /** Start a session for someone who was just created (sign-up). */
  async startSession(tenantId: string, membershipId: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const [m] = await tx
        .select({ membership: memberships, user: users })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.id, membershipId));
      if (!m) throw new UnauthorizedException('Unknown membership');
      return this.issue(tx, tenantId, { ...m.user, role: m.membership.role, membershipId: m.membership.id }, randomUUID());
    });
  }

  /** Short-lived access token + a new refresh token in the given family. */
  private async issue(tx: Db, tenantId: string, user: { id: string; name: string; role: string; membershipId: string }, familyId: string) {
    const env = loadEnv();
    const refreshToken = randomBytes(32).toString('base64url');
    await tx.insert(refreshTokens).values({
      tenantId,
      userId: user.id,
      membershipId: user.membershipId,
      familyId,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(Date.now() + env.REFRESH_TTL_SECONDS * 1000),
    });
    const accessToken = await this.jwt.signAsync(
      { tid: tenantId, mid: user.membershipId, role: user.role },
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
      id: string; tenant_id: string; user_id: string; membership_id: string; family_id: string; expires_at: Date; revoked_at: Date | null;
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
      // The account must still be active, in this shop: removed people cannot renew a session.
      const [m] = await tx
        .select({ membership: memberships, user: users })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(and(eq(memberships.id, row.membership_id), eq(memberships.status, 'active'), eq(users.status, 'active')));
      if (!m) throw bad();
      const user = { ...m.user, role: m.membership.role, membershipId: m.membership.id };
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
      if (!claims.sub || !claims.tid || !claims.mid) throw new Error('bad claims');
      // A removed person's access token dies at once (it would otherwise live up to 15 more minutes).
      const revokedAt = await this.redis.get(`cm:revoked-mid:${claims.mid}`);
      if (revokedAt !== null && claims.iat <= Number(revokedAt)) throw new Error('revoked');
      return {
        ctx: { userId: claims.sub, tenantId: claims.tid, membershipId: claims.mid, role: claims.role },
        exp: claims.exp,
      };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }
}
