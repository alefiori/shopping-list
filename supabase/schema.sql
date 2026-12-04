-- Shopping List isolated schema & RPC functions for Supabase Postgres
-- All tables live in the private `shopping_list` schema (inaccessible via direct PostgREST table endpoints).
-- Public web access is strictly mediated by SECURITY DEFINER RPC functions that verify the shared passcode via pgcrypto bcrypt.
-- Telegram bot access is mediated by service_role-only RPC functions called from the `shopping-list-telegram` Edge Function.

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

CREATE SCHEMA IF NOT EXISTS shopping_list;
REVOKE ALL ON SCHEMA shopping_list FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS shopping_list.config (
  id integer PRIMARY KEY CHECK (id = 1),
  passcode_hash text NOT NULL,
  initialized boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shopping_list.items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) > 0 AND char_length(name) <= 500),
  purchased boolean NOT NULL DEFAULT false,
  position bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shopping_list.telegram_sessions (
  telegram_user_id bigint PRIMARY KEY,
  chat_id bigint NOT NULL,
  username text,
  first_name text,
  authorized_at timestamptz NOT NULL DEFAULT now(),
  passcode_updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shopping_list.processed_updates (
  update_id bigint PRIMARY KEY,
  processed_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON ALL TABLES IN SCHEMA shopping_list FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA shopping_list FROM PUBLIC, anon, authenticated;

-- Internal passcode verification helper (not exposed to anon/authenticated)
CREATE OR REPLACE FUNCTION shopping_list.assert_passcode(p_passcode text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_passcode IS NULL OR char_length(p_passcode) = 0 THEN
    RAISE EXCEPTION 'Invalid passcode' USING ERRCODE = '28000';
  END IF;

  SELECT passcode_hash INTO v_hash
  FROM shopping_list.config
  WHERE id = 1;

  IF v_hash IS NULL OR extensions.crypt(p_passcode, v_hash) <> v_hash THEN
    RAISE EXCEPTION 'Invalid passcode' USING ERRCODE = '28000';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION shopping_list.assert_passcode(text) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- Web App Public RPCs (passcode-verified on every call)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.shopping_list_get_items(p_passcode text)
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
BEGIN
  PERFORM shopping_list.assert_passcode(p_passcode);

  RETURN QUERY
  SELECT i.id, i.name, i.purchased, i.created_at
  FROM shopping_list.items AS i
  ORDER BY i.position ASC;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_add_item(p_passcode text, p_name text)
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_trimmed text;
BEGIN
  PERFORM shopping_list.assert_passcode(p_passcode);

  v_trimmed := btrim(COALESCE(p_name, ''));
  IF char_length(v_trimmed) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO shopping_list.items (name, purchased)
  VALUES (v_trimmed, false)
  RETURNING shopping_list.items.id, shopping_list.items.name, shopping_list.items.purchased, shopping_list.items.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_set_purchased(
  p_passcode text,
  p_id uuid,
  p_purchased boolean
)
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
BEGIN
  PERFORM shopping_list.assert_passcode(p_passcode);

  RETURN QUERY
  UPDATE shopping_list.items AS i
  SET purchased = COALESCE(p_purchased, false),
      updated_at = now()
  WHERE i.id = p_id
  RETURNING i.id, i.name, i.purchased, i.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_delete_item(
  p_passcode text,
  p_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  PERFORM shopping_list.assert_passcode(p_passcode);

  DELETE FROM shopping_list.items AS i
  WHERE i.id = p_id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_change_passcode(
  p_current_passcode text,
  p_new_passcode text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_cleaned text;
BEGIN
  PERFORM shopping_list.assert_passcode(p_current_passcode);

  v_cleaned := btrim(COALESCE(p_new_passcode, ''));
  IF char_length(v_cleaned) < 4 THEN
    RAISE EXCEPTION 'New passcode must be at least 4 characters' USING ERRCODE = '22023';
  END IF;

  UPDATE shopping_list.config
  SET passcode_hash = extensions.crypt(v_cleaned, extensions.gen_salt('bf', 10)),
      updated_at = now()
  WHERE id = 1;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.shopping_list_get_items(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shopping_list_add_item(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shopping_list_set_purchased(text, uuid, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shopping_list_delete_item(text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.shopping_list_change_passcode(text, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.shopping_list_get_items(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shopping_list_add_item(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shopping_list_set_purchased(text, uuid, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shopping_list_delete_item(text, uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shopping_list_change_passcode(text, text) TO anon, authenticated;

-- ============================================================================
-- Telegram Bot Edge Function RPCs (restricted strictly to service_role)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.shopping_list_tg_claim_update(p_update_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_inserted integer;
BEGIN
  DELETE FROM shopping_list.processed_updates
  WHERE processed_at < now() - interval '7 days';

  INSERT INTO shopping_list.processed_updates (update_id)
  VALUES (p_update_id)
  ON CONFLICT (update_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  RETURN v_inserted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_is_authorized(p_telegram_user_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_valid boolean;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM shopping_list.telegram_sessions AS s
    JOIN shopping_list.config AS c ON c.id = 1
    WHERE s.telegram_user_id = p_telegram_user_id
      AND s.passcode_updated_at >= c.updated_at
  ) INTO v_valid;

  RETURN COALESCE(v_valid, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_authorize(
  p_telegram_user_id bigint,
  p_chat_id bigint,
  p_username text,
  p_first_name text,
  p_passcode text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_hash text;
  v_updated_at timestamptz;
BEGIN
  IF p_passcode IS NULL OR char_length(btrim(p_passcode)) = 0 THEN
    RETURN false;
  END IF;

  SELECT passcode_hash, updated_at
  INTO v_hash, v_updated_at
  FROM shopping_list.config
  WHERE id = 1;

  IF v_hash IS NULL OR extensions.crypt(btrim(p_passcode), v_hash) <> v_hash THEN
    RETURN false;
  END IF;

  INSERT INTO shopping_list.telegram_sessions (
    telegram_user_id,
    chat_id,
    username,
    first_name,
    authorized_at,
    passcode_updated_at
  )
  VALUES (
    p_telegram_user_id,
    p_chat_id,
    p_username,
    p_first_name,
    now(),
    v_updated_at
  )
  ON CONFLICT (telegram_user_id) DO UPDATE
  SET chat_id = EXCLUDED.chat_id,
      username = EXCLUDED.username,
      first_name = EXCLUDED.first_name,
      authorized_at = now(),
      passcode_updated_at = EXCLUDED.passcode_updated_at;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_logout(p_telegram_user_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM shopping_list.telegram_sessions
  WHERE telegram_user_id = p_telegram_user_id;

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_list_items()
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
  SELECT i.id, i.name, i.purchased, i.created_at
  FROM shopping_list.items AS i
  ORDER BY i.position ASC;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_add_items(p_names text[])
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_raw text;
  v_trimmed text;
BEGIN
  IF p_names IS NULL THEN
    RETURN;
  END IF;

  FOREACH v_raw IN ARRAY p_names LOOP
    v_trimmed := btrim(COALESCE(v_raw, ''));
    IF char_length(v_trimmed) > 0 AND char_length(v_trimmed) <= 500 THEN
      RETURN QUERY
      INSERT INTO shopping_list.items (name, purchased)
      VALUES (v_trimmed, false)
      RETURNING shopping_list.items.id, shopping_list.items.name, shopping_list.items.purchased, shopping_list.items.created_at;
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_set_purchased_bulk(
  p_ids uuid[],
  p_purchased boolean
)
RETURNS TABLE (
  id uuid,
  name text,
  purchased boolean,
  created_at timestamptz
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
  UPDATE shopping_list.items AS i
  SET purchased = COALESCE(p_purchased, false),
      updated_at = now()
  WHERE i.id = ANY(COALESCE(p_ids, ARRAY[]::uuid[]))
  RETURNING i.id, i.name, i.purchased, i.created_at;
$$;

CREATE OR REPLACE FUNCTION public.shopping_list_tg_delete_items_bulk(p_ids uuid[])
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = shopping_list, extensions, pg_temp
AS $$
DECLARE
  v_deleted integer;
BEGIN
  DELETE FROM shopping_list.items AS i
  WHERE i.id = ANY(COALESCE(p_ids, ARRAY[]::uuid[]));

  GET DIAGNOSTICS v_deleted = ROW_COUNT;
  RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.shopping_list_tg_claim_update(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_is_authorized(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_authorize(bigint, bigint, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_logout(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_list_items() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_add_items(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_set_purchased_bulk(uuid[], boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.shopping_list_tg_delete_items_bulk(uuid[]) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.shopping_list_tg_claim_update(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_is_authorized(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_authorize(bigint, bigint, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_logout(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_list_items() TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_add_items(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_set_purchased_bulk(uuid[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.shopping_list_tg_delete_items_bulk(uuid[]) TO service_role;
