-- Login happens before we know the tenant. Resolve a shop slug to its id with a
-- SECURITY DEFINER function that exposes nothing else (same pattern as resolve_tenant).
CREATE OR REPLACE FUNCTION resolve_tenant_by_slug(p_slug text)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT id FROM tenants WHERE slug = p_slug AND status = 'active'
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION resolve_tenant_by_slug(text) FROM PUBLIC;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT EXECUTE ON FUNCTION resolve_tenant_by_slug(text) TO chatmanager_app;
  END IF;
END $$;
