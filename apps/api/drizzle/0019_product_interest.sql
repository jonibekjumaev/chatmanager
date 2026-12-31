-- Pilot plan item 5a: what customers ask for. One row per product the AI found for a customer's
-- search (or one row with product_id NULL when nothing matched). Reports count distinct conversations.
CREATE TABLE "product_interest_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id"),
  "conversation_id" uuid REFERENCES "conversations"("id") ON DELETE SET NULL,
  "contact_id" uuid REFERENCES "contacts"("id") ON DELETE SET NULL,
  "query" text NOT NULL,
  "product_id" uuid REFERENCES "products"("id") ON DELETE SET NULL,
  "matched" boolean NOT NULL,
  -- Stock state at the moment of the question (the product may change later).
  "was_available" boolean,
  "source" text NOT NULL DEFAULT 'ai_search',
  "created_at" timestamptz NOT NULL DEFAULT now()
);--> statement-breakpoint
CREATE INDEX "pie_tenant_created_idx" ON "product_interest_events" ("tenant_id", "created_at" DESC);--> statement-breakpoint
CREATE INDEX "pie_tenant_product_idx" ON "product_interest_events" ("tenant_id", "product_id");--> statement-breakpoint
ALTER TABLE product_interest_events ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON product_interest_events
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON product_interest_events TO chatmanager_app;
  END IF;
END $$;
