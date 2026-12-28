CREATE TABLE "owner_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" text NOT NULL,
	"channel" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "seq" bigint NOT NULL GENERATED ALWAYS AS IDENTITY (sequence name "leads_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1);--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "owner_phone" text;--> statement-breakpoint
ALTER TABLE "owner_notifications" ADD CONSTRAINT "owner_notifications_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_notifications_ref_idx" ON "owner_notifications" USING btree ("tenant_id","kind","ref_id");--> statement-breakpoint
CREATE INDEX "owner_notifications_tenant_idx" ON "owner_notifications" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "owner_notifications_pending_idx" ON "owner_notifications" USING btree ("status","created_at");--> statement-breakpoint
-- Row-level security and privileges for the new table.
ALTER TABLE owner_notifications ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON owner_notifications
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint

-- The sweeper has no tenant context: it must find stuck notifications of every shop.
-- This SECURITY DEFINER function exposes only ids, never any content.
CREATE OR REPLACE FUNCTION list_stale_notifications(p_older_than interval, p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT n.id, n.tenant_id FROM owner_notifications n
  WHERE n.status = 'pending' AND n.updated_at < now() - p_older_than
  ORDER BY n.created_at
  LIMIT p_limit
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION list_stale_notifications(interval, integer) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON owner_notifications TO chatmanager_app;
    GRANT EXECUTE ON FUNCTION list_stale_notifications(interval, integer) TO chatmanager_app;
  END IF;
END $$;
