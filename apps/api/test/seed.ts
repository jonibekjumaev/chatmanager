/** Test helper: a person plus their membership in one shop (what sign-up creates in one go). */
export async function seedUser(
  q: { query: (sql: string, params?: unknown[]) => Promise<{ rows: { id: string }[] }> },
  tenantId: string,
  login: string,
  name: string,
  role: 'owner' | 'operator',
  passwordHash: string,
): Promise<string> {
  const u = await q.query(`insert into users(name, password_hash) values ($1,$2) returning id`, [name, passwordHash]);
  await q.query(`insert into memberships(tenant_id, user_id, role, login) values ($1,$2,$3,$4)`, [tenantId, u.rows[0].id, role, login]);
  return u.rows[0].id;
}
