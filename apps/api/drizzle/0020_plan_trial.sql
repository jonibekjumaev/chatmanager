-- Pilot plan item 7a: plan and trial. No payment provider: the owner of the platform marks a shop "paid" by script.
UPDATE "tenants" SET "plan" = 'trial' WHERE "plan" NOT IN ('trial', 'basic', 'pro');--> statement-breakpoint
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_plan_check" CHECK ("plan" IN ('trial', 'basic', 'pro'));--> statement-breakpoint
-- New shops get 14 days from creation (create_shop does not need to know). Existing shops get 14 days from now.
ALTER TABLE "tenants" ADD COLUMN "trial_ends_at" timestamptz NOT NULL DEFAULT (now() + interval '14 days');--> statement-breakpoint
ALTER TABLE "tenants" ADD COLUMN "paid_until" timestamptz;
