-- Pilot plan item 1d: staff invitations and "who answered" on messages.

CREATE TABLE "invitations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "role" text NOT NULL,
  -- Only the SHA-256 of the link token is stored: a database leak cannot be used to join a shop.
  "token_hash" text NOT NULL,
  "created_by_user_id" uuid REFERENCES "users"("id"),
  "expires_at" timestamptz NOT NULL,
  "used_at" timestamptz,
  "used_by_user_id" uuid REFERENCES "users"("id"),
  "revoked_at" timestamptz,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "invitations_role_check" CHECK ("role" IN ('owner', 'operator'))
);--> statement-breakpoint
CREATE UNIQUE INDEX "invitations_token_hash_idx" ON "invitations" ("token_hash");--> statement-breakpoint
CREATE INDEX "invitations_tenant_idx" ON "invitations" ("tenant_id", "created_at" DESC);--> statement-breakpoint
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON invitations
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint

-- Which person wrote a human reply. The name is copied: it stays right if they are renamed or removed.
ALTER TABLE "messages" ADD COLUMN "sent_by_user_id" uuid REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sent_by_name" text;--> statement-breakpoint

-- The person opening an invite link is not logged in and has no shop context: two narrow lookups.
CREATE OR REPLACE FUNCTION peek_invitation(p_hash text)
RETURNS TABLE (tenant_name text, role text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT t.name, i.role, i.expires_at
  FROM invitations i JOIN tenants t ON t.id = i.tenant_id
  WHERE i.token_hash = p_hash AND i.used_at IS NULL AND i.revoked_at IS NULL
    AND i.expires_at > now() AND t.status = 'active'
$$;--> statement-breakpoint

-- Use the invitation up and add the person, in one transaction. The row is locked first, so two
-- people opening the same link at once cannot both get in.
CREATE OR REPLACE FUNCTION accept_invitation(p_hash text, p_phone text, p_name text, p_password_hash text)
RETURNS TABLE (tenant_id uuid, user_id uuid, membership_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  inv invitations%ROWTYPE;
  v_user uuid;
  v_status text;
  v_membership uuid;
  v_mstatus text;
BEGIN
  SELECT * INTO inv FROM invitations WHERE token_hash = p_hash FOR UPDATE;
  IF NOT FOUND OR inv.used_at IS NOT NULL OR inv.revoked_at IS NOT NULL OR inv.expires_at <= now()
     OR NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = inv.tenant_id AND t.status = 'active') THEN
    RAISE EXCEPTION 'invitation_invalid';
  END IF;

  SELECT id, status INTO v_user, v_status FROM users WHERE phone = p_phone;
  IF v_user IS NULL THEN
    INSERT INTO users (name, password_hash, phone, phone_verified_at)
      VALUES (p_name, p_password_hash, p_phone, now()) RETURNING id INTO v_user;
  ELSIF v_status <> 'active' THEN
    RAISE EXCEPTION 'invitation_invalid';
  END IF;
  -- (An existing person keeps their own name and password: only the phone code proved who they are.)

  SELECT id, status INTO v_membership, v_mstatus FROM memberships WHERE memberships.tenant_id = inv.tenant_id AND memberships.user_id = v_user;
  IF v_membership IS NULL THEN
    INSERT INTO memberships (tenant_id, user_id, role) VALUES (inv.tenant_id, v_user, inv.role) RETURNING id INTO v_membership;
  ELSIF v_mstatus = 'active' THEN
    RAISE EXCEPTION 'already_member';
  ELSE
    UPDATE memberships SET status = 'active', role = inv.role, removed_at = NULL WHERE id = v_membership;
  END IF;

  UPDATE invitations SET used_at = now(), used_by_user_id = v_user WHERE id = inv.id;
  RETURN QUERY SELECT inv.tenant_id, v_user, v_membership;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION peek_invitation(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION accept_invitation(text, text, text, text) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON invitations TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION peek_invitation(text) TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION accept_invitation(text, text, text, text) TO chatmanager_app;
  END IF;
END $$;
