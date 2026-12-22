-- HEISEI-WEB-004-A candidate migration: external identity mapping and phone claims.
-- Apply only to an isolated local PostgreSQL database after 0000, roles.sql and
-- 0001. Never apply to production, staging, Supabase or a shared database from
-- this file. Expand-only: no existing table or row is changed.
--
-- Existing profiles keep auth_subject and get no auth_identities row, because
-- their issuer is not recorded. Backfill them in a separately approved step with
-- the issuer supplied by an operator. Accounts are never linked by email.
--
-- Rollback (loses the mappings and claims created after this migration):
--   DROP FUNCTION heisei_assert_account_active(uuid);
--   DROP FUNCTION heisei_set_account_status(uuid, text, text);
--   DROP FUNCTION heisei_backfill_legacy_identities(text);
--   DROP FUNCTION heisei_claim_phone(uuid, jsonb);
--   DROP FUNCTION heisei_register_account(text, text, boolean);
--   DROP TABLE phone_claims, auth_identities;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'heisei_registrar') THEN
    CREATE ROLE heisei_registrar NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS auth_identities (
  issuer varchar(255) NOT NULL,
  subject varchar(255) NOT NULL,
  user_id uuid NOT NULL REFERENCES profiles(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject),
  CONSTRAINT auth_identities_user_issuer_unique UNIQUE (user_id, issuer)
);

-- Only keyed HMAC digests are stored, never phone numbers. A released claim is
-- kept so that reassignment of a number stays traceable.
CREATE TABLE IF NOT EXISTS phone_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES profiles(id),
  key_version varchar(16) NOT NULL,
  digest char(64) NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  CONSTRAINT phone_claims_digest_format CHECK (digest ~ '^[0-9a-f]{64}$')
);
CREATE UNIQUE INDEX IF NOT EXISTS phone_claims_active_digest
  ON phone_claims (key_version, digest) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS phone_claims_user_id_idx ON phone_claims (user_id);

-- No policies: only the SECURITY DEFINER functions below reach these tables.
ALTER TABLE auth_identities ENABLE ROW LEVEL SECURITY;
ALTER TABLE phone_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON auth_identities, phone_claims FROM PUBLIC;

-- Idempotent for the same (issuer, subject), including concurrent calls.
-- The caller passes values only from a verified provider credential.
CREATE OR REPLACE FUNCTION heisei_register_account(p_issuer text, p_subject text, p_email_verified boolean)
RETURNS TABLE (account_id uuid, status varchar, created boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  new_id uuid;
BEGIN
  IF p_issuer IS NULL OR p_subject IS NULL OR p_email_verified IS NULL
     OR length(p_issuer) NOT BETWEEN 1 AND 255 OR length(p_subject) NOT BETWEEN 1 AND 255 THEN
    RAISE EXCEPTION 'invalid_identity' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_issuer || chr(10) || p_subject, 0));

  RETURN QUERY
    SELECT p.id, p.account_status, false
    FROM auth_identities i JOIN profiles p ON p.id = i.user_id
    WHERE i.issuer = p_issuer AND i.subject = p_subject;
  IF FOUND THEN
    RETURN;
  END IF;

  -- The current API still looks accounts up by subject alone, so a subject that
  -- is already in use (legacy row or another issuer) is refused, not linked.
  IF EXISTS (SELECT 1 FROM profiles p WHERE p.auth_subject = p_subject) THEN
    RAISE EXCEPTION 'identity_conflict' USING ERRCODE = 'unique_violation';
  END IF;

  new_id := gen_random_uuid();
  INSERT INTO profiles (id, username, display_name, auth_subject, auth_level)
  VALUES (new_id, 'user_' || replace(new_id::text, '-', ''), '新規ユーザー', p_subject,
          CASE WHEN p_email_verified THEN 1 ELSE 0 END);
  INSERT INTO auth_identities (issuer, subject, user_id) VALUES (p_issuer, p_subject, new_id);
  IF p_email_verified THEN
    INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version)
    VALUES (new_id, 'email_verified', 'verified', now(), '004a');
  END IF;
  INSERT INTO audit_logs (actor_user_id, target_user_id, action, rule_version)
  VALUES (new_id, new_id, 'account.register', '004a');

  RETURN QUERY SELECT p.id, p.account_status, true FROM profiles p WHERE p.id = new_id;
END $$;

-- p_digests: [{"version": "...", "digest": "..."}], one entry per active HMAC key.
-- A number held by another account raises unique_violation and stores nothing.
-- Phone verification is recorded as evidence only: the auth level is not raised,
-- because level 2 also needs the separate age declaration.
CREATE OR REPLACE FUNCTION heisei_claim_phone(p_user_id uuid, p_digests jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  item jsonb;
BEGIN
  IF p_user_id IS NULL OR jsonb_typeof(p_digests) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_digests) NOT BETWEEN 1 AND 4 THEN
    RAISE EXCEPTION 'invalid_phone_claim' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Serialises claims by the same account.
  PERFORM 1 FROM profiles p WHERE p.id = p_user_id AND p.account_status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_active' USING ERRCODE = 'insufficient_privilege';
  END IF;

  FOR item IN SELECT value FROM jsonb_array_elements(p_digests) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM phone_claims c
      WHERE c.user_id = p_user_id AND c.released_at IS NULL
        AND c.key_version = item->>'version' AND c.digest = item->>'digest'
    ) THEN
      -- The partial unique index settles concurrent claims of one number.
      INSERT INTO phone_claims (user_id, key_version, digest)
      VALUES (p_user_id, item->>'version', item->>'digest');
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM user_verifications v
    WHERE v.user_id = p_user_id AND v.kind = 'phone_verified' AND v.status = 'verified'
  ) THEN
    INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version)
    VALUES (p_user_id, 'phone_verified', 'verified', now(), '004a');
  END IF;
END $$;

REVOKE ALL ON FUNCTION heisei_register_account(text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_claim_phone(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION heisei_register_account(text, text, boolean) TO heisei_registrar;
GRANT EXECUTE ON FUNCTION heisei_claim_phone(uuid, jsonb) TO heisei_registrar;

-- Identity lookup by verified (issuer, subject). The profile itself stays visible
-- through the existing auth_subject policies, which registration keeps in step.
GRANT SELECT ON auth_identities TO heisei_identity_writer;
DROP POLICY IF EXISTS auth_identities_identity_select ON auth_identities;
CREATE POLICY auth_identities_identity_select ON auth_identities FOR SELECT
  USING (current_user = 'heisei_identity_writer'
      AND issuer = current_setting('app.auth_issuer', true)
      AND subject = current_setting('app.auth_subject', true));

-- Operator-only: maps profiles that already have an auth_subject to an issuer the
-- operator names. Nothing is granted, so only the table owner can run it. The
-- issuer is never guessed.
CREATE OR REPLACE FUNCTION heisei_backfill_legacy_identities(p_issuer text)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  inserted integer;
BEGIN
  IF p_issuer IS NULL OR length(p_issuer) NOT BETWEEN 1 AND 255 OR p_issuer <> trim(p_issuer) THEN
    RAISE EXCEPTION 'invalid_issuer' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO auth_identities (issuer, subject, user_id)
  SELECT p_issuer, p.auth_subject, p.id FROM profiles p
  WHERE p.auth_subject IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM auth_identities i WHERE i.user_id = p.id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS inserted = ROW_COUNT;
  RETURN inserted;
END $$;
REVOKE ALL ON FUNCTION heisei_backfill_legacy_identities(text) FROM PUBLIC;

-- The database is the source of truth for the account status. The session
-- objects only carry the web side of a suspension.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'heisei_account_admin') THEN
    CREATE ROLE heisei_account_admin NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
END $$;

-- Changing the status takes the row lock that heisei_assert_account_active waits
-- on, so a guarded write either commits before the change or sees it.
CREATE OR REPLACE FUNCTION heisei_set_account_status(p_user_id uuid, p_status text, p_request_id text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_status NOT IN ('active', 'ai_suspended', 'suspended', 'banned') OR p_request_id IS NULL
     OR length(p_request_id) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'invalid_status_change' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE profiles SET account_status = p_status, updated_at = now() WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO audit_logs (actor_user_id, target_user_id, action, reason, request_id, rule_version)
  VALUES (NULL, p_user_id, 'account.status_change', p_status, p_request_id, '004a-r1');
  RETURN true;
END $$;

-- Call inside the transaction of an important write. Fails unless the account is
-- active, and keeps a status change waiting until this transaction ends.
CREATE OR REPLACE FUNCTION heisei_assert_account_active(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM 1 FROM profiles p WHERE p.id = p_user_id AND p.account_status = 'active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_active' USING ERRCODE = 'insufficient_privilege';
  END IF;
END $$;

REVOKE ALL ON FUNCTION heisei_set_account_status(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_assert_account_active(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION heisei_set_account_status(uuid, text, text) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_assert_account_active(uuid) TO heisei_profile_writer, heisei_app, heisei_block_writer;
