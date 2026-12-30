import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import IORedis from 'ioredis';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { loadEnv } from '../config/env';
import { DbService } from '../db/db.service';
import { invitations, memberships, refreshTokens, users } from '../db/schema';
import { EventsService } from '../events/events.service';
import { REDIS } from '../queue/queue.module';
import { AuthContext } from '../auth/auth.types';

export const INVITE_TTL_MS = 48 * 60 * 60 * 1000;
const MAX_PENDING_INVITES = 20;
export const hashInviteToken = (t: string) => createHash('sha256').update(t).digest('hex');
/** Redis key: access tokens issued for this membership at or before this time are dead. */
export const REVOKED_KEY = (membershipId: string) => `cm:revoked-mid:${membershipId}`;

@Injectable()
export class TeamService {
  constructor(
    private readonly dbs: DbService,
    private readonly events: EventsService,
    @Inject(REDIS) private readonly redis: IORedis,
  ) {}

  async listMembers(tenantId: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const rows = await tx
        .select({
          id: memberships.id,
          userId: users.id,
          name: users.name,
          phone: users.phone,
          role: memberships.role,
          status: memberships.status,
          createdAt: memberships.createdAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.tenantId, tenantId))
        .orderBy(memberships.createdAt);
      return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
    });
  }

  /** The raw token is returned once, here; only its hash is stored. */
  async createInvitation(a: AuthContext, role: 'owner' | 'operator') {
    return this.dbs.withTenant(a.tenantId, async (tx) => {
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(invitations)
        .where(and(isNull(invitations.usedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())));
      if (n >= MAX_PENDING_INVITES) throw new ConflictException('Juda ko‘p kutilayotgan taklif bor. Keraksizlarini bekor qiling.');
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(Date.now() + INVITE_TTL_MS);
      const [row] = await tx
        .insert(invitations)
        .values({ tenantId: a.tenantId, role, tokenHash: hashInviteToken(token), createdByUserId: a.userId, expiresAt })
        .returning({ id: invitations.id });
      return {
        id: row.id,
        role,
        token,
        url: `${loadEnv().DASHBOARD_ORIGIN.replace(/\/$/, '')}/invite/${token}`,
        expiresAt: expiresAt.toISOString(),
      };
    });
  }

  async listInvitations(tenantId: string) {
    return this.dbs.withTenant(tenantId, async (tx) => {
      const rows = await tx
        .select({ id: invitations.id, role: invitations.role, expiresAt: invitations.expiresAt, createdAt: invitations.createdAt })
        .from(invitations)
        .where(and(isNull(invitations.usedAt), isNull(invitations.revokedAt), gt(invitations.expiresAt, new Date())))
        .orderBy(desc(invitations.createdAt));
      return rows.map((r) => ({ ...r, expiresAt: r.expiresAt.toISOString(), createdAt: r.createdAt.toISOString() }));
    });
  }

  async revokeInvitation(tenantId: string, id: string) {
    const r = await this.dbs.withTenant(tenantId, (tx) =>
      tx
        .update(invitations)
        .set({ revokedAt: new Date() })
        .where(and(eq(invitations.id, id), isNull(invitations.usedAt), isNull(invitations.revokedAt)))
        .returning({ id: invitations.id }),
    );
    if (r.length === 0) throw new NotFoundException('Taklif topilmadi');
  }

  /**
   * Remove someone from the shop. Their refresh tokens die now, their access token (up to 15 min
   * left) is refused from now on, and their open dashboard sockets are closed.
   * The last owner cannot be removed (the shop would be locked out of its own settings).
   */
  async removeMember(tenantId: string, membershipId: string) {
    const now = new Date();
    await this.dbs.withTenant(tenantId, async (tx) => {
      // Lock every active owner first: two owners removing each other at the same moment queue up
      // here instead of both seeing "another owner exists".
      const owners = await tx
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.role, 'owner'), eq(memberships.status, 'active')))
        .for('update');
      const [m] = await tx
        .select({ id: memberships.id, role: memberships.role, status: memberships.status })
        .from(memberships)
        .where(eq(memberships.id, membershipId));
      if (!m || m.status !== 'active') throw new NotFoundException('Xodim topilmadi');
      if (m.role === 'owner' && owners.length <= 1) throw new ConflictException('Oxirgi egani o‘chirib bo‘lmaydi');
      await tx.update(memberships).set({ status: 'removed', removedAt: now }).where(eq(memberships.id, membershipId));
      await tx
        .update(refreshTokens)
        .set({ revokedAt: now })
        .where(and(eq(refreshTokens.membershipId, membershipId), isNull(refreshTokens.revokedAt)));
    });
    // Tokens carry whole-second `iat`: anything issued up to and including this second is dead.
    const ttl = loadEnv().JWT_TTL_SECONDS + 60;
    await this.redis.set(REVOKED_KEY(membershipId), String(Math.floor(now.getTime() / 1000)), 'EX', ttl);
    await this.events.publish(tenantId, { name: 'membership:removed', data: { membershipId } });
  }
}
