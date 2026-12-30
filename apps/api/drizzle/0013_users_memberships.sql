-- Pilot plan item 1a: users become global people (phone is their identity); the shop they work
-- in and their role live in `memberships`. No real accounts exist yet, so old users are carried
-- over as-is (same ids) and every old session is ended.

CREATE TABLE "memberships" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "role" text NOT NULL DEFAULT 'operator',
  "status" text NOT NULL DEFAULT 'active',
  -- Temporary: slug + login keeps working until phone login arrives (item 1c drops this column).
  "login" text,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "removed_at" timestamptz,
  CONSTRAINT "memberships_role_check" CHECK ("role" IN ('owner', 'operator')),
  CONSTRAINT "memberships_status_check" CHECK ("status" IN ('active', 'removed')),
  CONSTRAINT "memberships_tenant_user_uq" UNIQUE ("tenant_id", "user_id"),
  CONSTRAINT "memberships_tenant_login_uq" UNIQUE ("tenant_id", "login")
);--> statement-breakpoint
CREATE INDEX "memberships_user_idx" ON "memberships" ("user_id");--> statement-breakpoint

-- Move the old per-shop data across; user ids stay the same so existing FKs keep working.
INSERT INTO "memberships" ("tenant_id", "user_id", "role", "login")
  SELECT "tenant_id", "id", CASE WHEN "role" = 'owner' THEN 'owner' ELSE 'operator' END, "login" FROM "users";--> statement-breakpoint

-- Old sessions know no membership: end them all (everyone logs in again once).
DELETE FROM "refresh_tokens";--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD COLUMN "membership_id" uuid NOT NULL REFERENCES "memberships"("id") ON DELETE CASCADE;--> statement-breakpoint

-- The refresh lookup now also returns the membership (the return type changes, so recreate it).
DROP FUNCTION find_refresh_token(text);--> statement-breakpoint
CREATE FUNCTION find_refresh_token(p_hash text)
RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid, membership_id uuid, family_id uuid, expires_at timestamptz, revoked_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.id, t.tenant_id, t.user_id, t.membership_id, t.family_id, t.expires_at, t.revoked_at
  FROM refresh_tokens t WHERE t.token_hash = p_hash
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION find_refresh_token(text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION find_refresh_token(text) TO chatmanager_app;--> statement-breakpoint

DROP POLICY tenant_isolation ON "users";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_tenant_id_login_unique";--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_tenant_id_tenants_id_fk";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "tenant_id", DROP COLUMN "login", DROP COLUMN "role";--> statement-breakpoint
-- phone: +998XXXXXXXXX. Nullable only for accounts carried over from before this migration.
ALTER TABLE "users" ADD COLUMN "phone" text, ADD COLUMN "phone_verified_at" timestamptz,
  ADD COLUMN "status" text NOT NULL DEFAULT 'active';--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_format" CHECK ("phone" IS NULL OR "phone" ~ '^\+998[0-9]{9}$');--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_status_check" CHECK ("status" IN ('active', 'disabled'));--> statement-breakpoint
CREATE UNIQUE INDEX "users_phone_idx" ON "users" ("phone");--> statement-breakpoint

ALTER TABLE memberships ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON memberships
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint
-- users has no tenant_id any more: a shop sees only the people who have a membership in it.
CREATE POLICY member_of_tenant ON users
  USING (EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = users.id AND m.tenant_id = app_tenant_id()));--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON memberships TO chatmanager_app;
    -- No INSERT/DELETE on users for the app: people are created by the sign-up service (item 1b).
    REVOKE INSERT, DELETE ON users FROM chatmanager_app;
  END IF;
END $$;
