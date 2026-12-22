CREATE TABLE "knowledge_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agent_configs" ADD COLUMN "auto_return_minutes" integer;--> statement-breakpoint
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "knowledge_items_tenant_idx" ON "knowledge_items" USING btree ("tenant_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE knowledge_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON knowledge_items
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint

-- The worker sweeper has no tenant context: it asks which human-mode chats have been quiet long
-- enough to go back to the AI. Only chats of shops that set a quiet period are returned.
CREATE OR REPLACE FUNCTION list_auto_return_candidates(p_limit int)
RETURNS TABLE (tenant_id uuid, conversation_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT c.tenant_id, c.id
  FROM conversations c
  JOIN agent_configs a ON a.tenant_id = c.tenant_id
  JOIN tenants t ON t.id = c.tenant_id
  WHERE a.auto_return_minutes IS NOT NULL
    AND t.status = 'active'
    AND c.mode = 'human'
    AND c.last_message_at IS NOT NULL
    AND c.last_message_at < now() - make_interval(mins => a.auto_return_minutes)
  ORDER BY c.last_message_at
  LIMIT p_limit
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION list_auto_return_candidates(int) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_items TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION list_auto_return_candidates(int) TO chatmanager_app;
  END IF;
END $$;
