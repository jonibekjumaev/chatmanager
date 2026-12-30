-- Pilot plan item 2a: self-serve Telegram Business connection + onboarding state.

ALTER TABLE "tenants" ADD COLUMN "onboarding_dismissed_at" timestamptz;--> statement-breakpoint

-- Telegram sends a `business_connection` update when someone connects our bot in Settings > Business >
-- Chatbots. It names that person's chat (`user_chat_id`); we know the owner's chat from the
-- "connect my Telegram" step, so the connection can be tied to the right shop without anyone typing ids.
-- Runs before any shop context exists, hence SECURITY DEFINER.
CREATE OR REPLACE FUNCTION connect_business(p_owner_chat text, p_connection_id text, p_enabled boolean)
RETURNS TABLE (tenant_name text, result text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count int;
  v_tenant uuid;
  v_name text;
BEGIN
  SELECT count(*) INTO v_count FROM tenants WHERE owner_telegram_chat_id = p_owner_chat AND status = 'active';
  IF v_count = 0 THEN RETURN QUERY SELECT NULL::text, 'no_shop'::text; RETURN; END IF;
  -- The same Telegram account owns several shops: we cannot tell which one this is. Refuse rather than guess.
  IF v_count > 1 THEN RETURN QUERY SELECT NULL::text, 'ambiguous'::text; RETURN; END IF;
  SELECT id, name INTO v_tenant, v_name FROM tenants WHERE owner_telegram_chat_id = p_owner_chat AND status = 'active';

  INSERT INTO channel_connections (tenant_id, channel, connection_id, status)
    VALUES (v_tenant, 'telegram', p_connection_id, CASE WHEN p_enabled THEN 'active' ELSE 'inactive' END)
  ON CONFLICT (channel, connection_id) DO UPDATE SET status = EXCLUDED.status
    WHERE channel_connections.tenant_id = v_tenant;
  -- A connection id that already belongs to another shop is never taken over.
  IF NOT EXISTS (SELECT 1 FROM channel_connections WHERE channel = 'telegram' AND connection_id = p_connection_id AND tenant_id = v_tenant) THEN
    RETURN QUERY SELECT v_name, 'taken'::text; RETURN;
  END IF;
  RETURN QUERY SELECT v_name, CASE WHEN p_enabled THEN 'connected' ELSE 'disabled' END;
END
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION connect_business(text, text, boolean) FROM PUBLIC;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'chatmanager_app') THEN
    GRANT EXECUTE ON FUNCTION connect_business(text, text, boolean) TO chatmanager_app;
  END IF;
END $$;
