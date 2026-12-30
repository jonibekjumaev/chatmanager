-- Pilot plan item 1b. Sign-up creates a shop, its owner and the default settings in ONE
-- statement (so one transaction). The app role may not insert tenants or users itself (RLS),
-- so this is a SECURITY DEFINER function; `provision` calls the very same function.

CREATE OR REPLACE FUNCTION create_shop(
  p_shop_name text, p_slug text, p_user_name text, p_phone text, p_password_hash text, p_login text
) RETURNS TABLE (tenant_id uuid, user_id uuid, membership_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_tenant uuid;
  v_user uuid;
  v_membership uuid;
BEGIN
  INSERT INTO tenants (name, slug) VALUES (p_shop_name, p_slug) RETURNING id INTO v_tenant;
  -- A phone given here has been verified by the caller (Telegram code) before this runs.
  INSERT INTO users (name, password_hash, phone, phone_verified_at)
    VALUES (p_user_name, p_password_hash, p_phone, CASE WHEN p_phone IS NULL THEN NULL ELSE now() END)
    RETURNING id INTO v_user;
  INSERT INTO memberships (tenant_id, user_id, role, login)
    VALUES (v_tenant, v_user, 'owner', p_login) RETURNING id INTO v_membership;
  -- Start with a working agent config so the AI can answer from day one.
  INSERT INTO agent_configs (tenant_id, business_name) VALUES (v_tenant, p_shop_name);
  RETURN QUERY SELECT v_tenant, v_user, v_membership;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION create_shop(text, text, text, text, text, text) FROM PUBLIC;--> statement-breakpoint

-- Sign-up asks this before using up the person's code. Reveals nothing but yes/no.
CREATE OR REPLACE FUNCTION phone_registered(p_phone text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM users WHERE phone = p_phone)
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION phone_registered(text) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT EXECUTE ON FUNCTION create_shop(text, text, text, text, text, text) TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION phone_registered(text) TO chatmanager_app;
  END IF;
END $$;
