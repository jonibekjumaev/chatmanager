CREATE EXTENSION IF NOT EXISTS vector;--> statement-breakpoint
CREATE TABLE "import_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid,
	"filename" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"headers" jsonb NOT NULL,
	"rows" jsonb NOT NULL,
	"mapping" jsonb NOT NULL,
	"result" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "sku" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "import_key" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "content_hash" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "embedding" vector(1024);--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "embedding_hash" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "embedding_model" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "embedded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "import_batches_tenant_idx" ON "import_batches" USING btree ("tenant_id","created_at" DESC NULLS LAST);--> statement-breakpoint
-- Existing rows (created before imports existed) get a key from their name; a second
-- product with the same name gets its id appended so the unique index can be built.
UPDATE "products" p SET
  "import_key" = lower(btrim(p."name")) || CASE WHEN r.rn > 1 THEN '#' || p."id"::text ELSE '' END,
  "content_hash" = md5(p."name")
FROM (
  SELECT id, row_number() OVER (PARTITION BY tenant_id, lower(btrim(name)) ORDER BY created_at, id) AS rn
  FROM "products"
) r
WHERE r.id = p.id;--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "import_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ALTER COLUMN "content_hash" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "products_tenant_import_key_idx" ON "products" USING btree ("tenant_id","import_key");--> statement-breakpoint
CREATE INDEX "products_embedding_idx" ON "products" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
-- Row-level security for the new table (same policy as every tenant table).
ALTER TABLE import_batches ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY tenant_isolation ON import_batches
  USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id());--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON import_batches TO chatmanager_app;
  END IF;
END $$;
