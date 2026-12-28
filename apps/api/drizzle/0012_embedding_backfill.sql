-- The worker has no tenant context. At start-up it asks which shops have products that still
-- need a vector for the CURRENT embeddings model (never embedded, text changed, or another model),
-- so turning embeddings on later embeds the whole existing catalog. Returns only shop ids.
CREATE OR REPLACE FUNCTION list_tenants_needing_embeddings(p_model text)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT DISTINCT p.tenant_id
  FROM products p
  WHERE p.embedding_hash IS NULL
     OR p.embedding_hash <> p.content_hash
     OR p.embedding_model IS DISTINCT FROM p_model
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION list_tenants_needing_embeddings(text) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT EXECUTE ON FUNCTION list_tenants_needing_embeddings(text) TO chatmanager_app;
  END IF;
END $$;
