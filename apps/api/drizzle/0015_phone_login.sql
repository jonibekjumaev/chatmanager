-- Pilot plan item 1c. Login by phone happens before we know the shop, and RLS hides people
-- from outside a shop, so these tiny SECURITY DEFINER lookups expose only what login needs.

CREATE OR REPLACE FUNCTION find_user_for_login(p_phone text)
RETURNS TABLE (id uuid, name text, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.name, u.password_hash FROM users u WHERE u.phone = p_phone AND u.status = 'active'
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION list_memberships(p_user uuid)
RETURNS TABLE (membership_id uuid, tenant_id uuid, tenant_name text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT m.id, t.id, t.name, m.role
  FROM memberships m JOIN tenants t ON t.id = m.tenant_id
  WHERE m.user_id = p_user AND m.status = 'active' AND t.status = 'active'
  ORDER BY m.created_at
$$;--> statement-breakpoint

-- Password reset: set the new password and end every session of that person, in every shop.
CREATE OR REPLACE FUNCTION reset_password_by_phone(p_phone text, p_hash text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid;
BEGIN
  UPDATE users SET password_hash = p_hash WHERE phone = p_phone AND status = 'active' RETURNING id INTO v_user;
  IF v_user IS NOT NULL THEN
    UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = v_user AND revoked_at IS NULL;
  END IF;
  RETURN v_user;
END
$$;--> statement-breakpoint

REVOKE ALL ON FUNCTION find_user_for_login(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION list_memberships(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION reset_password_by_phone(text, text) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT EXECUTE ON FUNCTION find_user_for_login(text) TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION list_memberships(uuid) TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION reset_password_by_phone(text, text) TO chatmanager_app;
  END IF;
END $$;
