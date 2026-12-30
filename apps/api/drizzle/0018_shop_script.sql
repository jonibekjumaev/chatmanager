-- Pilot plan item 3a: the shop's own AI script. `custom_instructions` (short notes) becomes `script`
-- (the main text the owner writes: how the shop talks, what to say), and "what never to say" gets a list.
ALTER TABLE "agent_configs" RENAME COLUMN "custom_instructions" TO "script";--> statement-breakpoint
ALTER TABLE "agent_configs" ADD COLUMN "forbidden" jsonb NOT NULL DEFAULT '[]'::jsonb;
