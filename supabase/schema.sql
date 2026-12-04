-- Shopping List isolated schema & RPC functions for Supabase Postgres
-- All tables live in the private `shopping_list` schema (inaccessible via direct PostgREST table endpoints).
-- Public access is strictly mediated by SECURITY DEFINER RPC functions that verify the shared passcode via pgcrypto bcrypt.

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

-- Public RPC: Verify passcode and fetch all items in creation order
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

-- Public RPC: Add a new item (trims leading/trailing whitespace, ignores blank)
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

-- Public RPC: Mark an item as purchased or move it back to to-buy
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

-- Public RPC: Delete an item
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

-- Public RPC: Change the shared passcode (requires knowing the current passcode)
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
