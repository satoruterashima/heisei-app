-- HEISEI-WEB-004-B-R1 candidate migration: authentication evidence and provider-side revocation.
-- Apply only to an isolated local PostgreSQL database after 0009. Never apply to
-- production, staging, Neon or a shared database from this file. 0009 is left untouched.
--
-- Expand-only: one nullable column and one table are added, two functions of 0009 are
-- replaced in a compatible way (heisei_claim_phone now also recomputes the level) and
-- every existing row keeps its meaning. Applying the file twice is safe.
--
-- Rules this file enforces in the database, so that no caller has to be trusted:
--   * An authentication level is never set directly. It is recomputed from the verified
--     evidence rows, with the same table as REQUIRED_EVIDENCE_BY_LEVEL in @heisei/auth.
--   * Email evidence carries the time of the signed token it came from (evidence_at).
--     An older token never overwrites newer evidence, and a revocation of the evidence
--     lowers the level again.
--   * A credential whose authentication time is not newer than a recorded provider
--     revocation boundary is refused, whatever the session objects remember.
--
-- Rollback (loses evidence timestamps and the revocation ledger):
--   DROP FUNCTION heisei_sync_identity_evidence(text, text, boolean, timestamptz, timestamptz);
--   DROP FUNCTION heisei_declare_age(uuid);
--   DROP FUNCTION heisei_verification_kinds(uuid);
--   DROP FUNCTION heisei_supported_level(uuid);
--   DROP FUNCTION heisei_request_provider_revocation(uuid, timestamptz);
--   DROP FUNCTION heisei_claim_provider_revocations(integer);
--   DROP FUNCTION heisei_complete_provider_revocation(text, text, timestamptz);
--   DROP FUNCTION heisei_fail_provider_revocation(text, text);
--   DROP TABLE provider_revocations;
--   ALTER TABLE user_verifications DROP COLUMN evidence_at;
--   (then re-apply 0009 to restore the original heisei_claim_phone)

ALTER TABLE user_verifications ADD COLUMN IF NOT EXISTS evidence_at timestamptz;

-- The highest level the verified evidence supports. Same chain as REQUIRED_EVIDENCE_BY_LEVEL.
-- Internal helper: nothing is granted, so only the other SECURITY DEFINER functions call it.
CREATE OR REPLACE FUNCTION heisei_supported_level(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  held text[];
BEGIN
  SELECT coalesce(array_agg(DISTINCT v.kind), ARRAY[]::text[]) INTO held
  FROM user_verifications v WHERE v.user_id = p_user_id AND v.status = 'verified';
  IF NOT (held @> ARRAY['email_verified']) THEN RETURN 0; END IF;
  IF NOT (held @> ARRAY['email_verified', 'phone_verified', 'age_self_declared']) THEN RETURN 1; END IF;
  IF NOT (held @> ARRAY['age_verified']) THEN RETURN 2; END IF;
  IF NOT (held @> ARRAY['identity_verified']) THEN RETURN 3; END IF;
  RETURN 4;
END $$;
REVOKE ALL ON FUNCTION heisei_supported_level(uuid) FROM PUBLIC;

-- Provider-side revocation ledger. One row per provider identity. It stores no token and no
-- refresh secret. A row is pending while completed_boundary is older than requested_boundary.
CREATE TABLE IF NOT EXISTS provider_revocations (
  issuer varchar(255) NOT NULL,
  subject varchar(255) NOT NULL,
  user_id uuid NOT NULL REFERENCES profiles(id),
  requested_boundary timestamptz NOT NULL,
  completed_boundary timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  last_attempt_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject),
  FOREIGN KEY (issuer, subject) REFERENCES auth_identities (issuer, subject)
);
CREATE INDEX IF NOT EXISTS provider_revocations_pending_idx ON provider_revocations (next_attempt_at)
  WHERE completed_boundary IS NULL OR completed_boundary < requested_boundary;
CREATE INDEX IF NOT EXISTS provider_revocations_user_idx ON provider_revocations (user_id);
ALTER TABLE provider_revocations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON provider_revocations FROM PUBLIC;

-- Evidence from a verified provider token. issuer/subject/email state/times come only from
-- the claims of a token the API verified itself. Returns applied = false when the evidence is
-- not newer than what is already recorded (a repeat or an out-of-order token): nothing changes.
CREATE OR REPLACE FUNCTION heisei_sync_identity_evidence(
  p_issuer text, p_subject text, p_email_verified boolean, p_evidence_at timestamptz, p_auth_time timestamptz)
RETURNS TABLE (account_id uuid, auth_level integer, applied boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  uid uuid;
  status_now varchar;
  level_now integer;
  level_new integer;
  last_at timestamptz;
BEGIN
  IF p_issuer IS NULL OR p_subject IS NULL OR p_email_verified IS NULL OR p_evidence_at IS NULL OR p_auth_time IS NULL
     OR length(p_issuer) NOT BETWEEN 1 AND 255 OR length(p_subject) NOT BETWEEN 1 AND 255
     OR p_evidence_at > now() + interval '5 minutes' OR p_auth_time > now() + interval '5 minutes' THEN
    RAISE EXCEPTION 'invalid_evidence' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Same lock key as registration, so evidence for one identity is applied one at a time.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_issuer || chr(10) || p_subject, 0));

  SELECT i.user_id INTO uid FROM auth_identities i WHERE i.issuer = p_issuer AND i.subject = p_subject;
  IF uid IS NULL THEN
    RAISE EXCEPTION 'identity_not_found' USING ERRCODE = 'no_data_found';
  END IF;

  SELECT p.account_status, p.auth_level INTO status_now, level_now FROM profiles p WHERE p.id = uid FOR UPDATE;
  IF status_now IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'account_not_active' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- A credential obtained before the recorded revocation cannot be used, even if the session
  -- objects were lost. auth_time has one-second resolution, so a credential from the same second as
  -- the boundary cannot be told apart from one obtained before it: it is refused too (fail closed),
  -- exactly as the web side does.
  IF EXISTS (SELECT 1 FROM provider_revocations r
             WHERE r.issuer = p_issuer AND r.subject = p_subject
               AND p_auth_time < date_trunc('second', r.requested_boundary) + interval '1 second') THEN
    RAISE EXCEPTION 'credential_revoked' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT max(v.evidence_at) INTO last_at FROM user_verifications v WHERE v.user_id = uid AND v.kind = 'email_verified';
  IF last_at IS NOT NULL AND p_evidence_at <= last_at THEN
    RETURN QUERY SELECT uid, level_now, false;
    RETURN;
  END IF;

  IF p_email_verified THEN
    UPDATE user_verifications v SET evidence_at = p_evidence_at, updated_at = now()
    WHERE v.user_id = uid AND v.kind = 'email_verified' AND v.status = 'verified';
    IF NOT FOUND THEN
      INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version, evidence_at)
      VALUES (uid, 'email_verified', 'verified', now(), '004b-r1', p_evidence_at);
      INSERT INTO audit_logs (actor_user_id, target_user_id, action, rule_version)
      VALUES (NULL, uid, 'account.email_verified', '004b-r1');
    END IF;
    level_new := greatest(level_now, heisei_supported_level(uid));
  ELSE
    UPDATE user_verifications v SET status = 'revoked', evidence_at = p_evidence_at, updated_at = now()
    WHERE v.user_id = uid AND v.kind = 'email_verified' AND v.status = 'verified';
    IF FOUND THEN
      INSERT INTO audit_logs (actor_user_id, target_user_id, action, rule_version)
      VALUES (NULL, uid, 'account.email_unverified', '004b-r1');
    ELSE
      -- Keeps the time of "not verified" so that an older "verified" token cannot win later.
      UPDATE user_verifications v SET evidence_at = p_evidence_at, updated_at = now()
      WHERE v.user_id = uid AND v.kind = 'email_verified' AND v.status = 'revoked';
      IF NOT FOUND THEN
        INSERT INTO user_verifications (user_id, kind, status, verification_version, evidence_at)
        VALUES (uid, 'email_verified', 'revoked', '004b-r1', p_evidence_at);
      END IF;
    END IF;
    level_new := least(level_now, heisei_supported_level(uid));
  END IF;

  IF level_new IS DISTINCT FROM level_now THEN
    UPDATE profiles SET auth_level = level_new, updated_at = now() WHERE id = uid;
  END IF;
  RETURN QUERY SELECT uid, level_new, true;
END $$;

-- Records the declaration "I am 18 or older" for the account. It is NOT an age verification and
-- never writes age_verified. Needs verified email evidence first. Idempotent.
CREATE OR REPLACE FUNCTION heisei_declare_age(p_user_id uuid)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  level_now integer;
  level_new integer;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_declaration' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT p.auth_level INTO level_now FROM profiles p WHERE p.id = p_user_id AND p.account_status = 'active' FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'account_not_active' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF heisei_supported_level(p_user_id) < 1 THEN
    RAISE EXCEPTION 'email_not_verified' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM user_verifications v WHERE v.user_id = p_user_id AND v.kind = 'age_self_declared' AND v.status = 'verified') THEN
    INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version, evidence_at)
    VALUES (p_user_id, 'age_self_declared', 'verified', now(), '004b-r1', now());
    INSERT INTO audit_logs (actor_user_id, target_user_id, action, rule_version)
    VALUES (p_user_id, p_user_id, 'account.age_self_declared', '004b-r1');
  END IF;
  level_new := greatest(level_now, heisei_supported_level(p_user_id));
  IF level_new IS DISTINCT FROM level_now THEN
    UPDATE profiles SET auth_level = level_new, updated_at = now() WHERE id = p_user_id;
  END IF;
  RETURN level_new;
END $$;

-- 0009's heisei_claim_phone, plus the level recomputation. Same arguments and same errors.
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
      INSERT INTO phone_claims (user_id, key_version, digest)
      VALUES (p_user_id, item->>'version', item->>'digest');
    END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM user_verifications v
    WHERE v.user_id = p_user_id AND v.kind = 'phone_verified' AND v.status = 'verified'
  ) THEN
    INSERT INTO user_verifications (user_id, kind, status, verified_at, verification_version, evidence_at)
    VALUES (p_user_id, 'phone_verified', 'verified', now(), '004b-r1', now());
  END IF;

  -- Only raises the level when every required kind of evidence is present.
  UPDATE profiles SET auth_level = heisei_supported_level(p_user_id), updated_at = now()
  WHERE id = p_user_id AND auth_level < heisei_supported_level(p_user_id);
END $$;

-- Asks for the provider-side revocation of every identity linked to the account. A newer
-- boundary replaces an older one; an older boundary never lowers a newer one. Returns the
-- identities so the caller can start the work. The caller never names an issuer or subject.
CREATE OR REPLACE FUNCTION heisei_request_provider_revocation(p_user_id uuid, p_boundary timestamptz)
RETURNS TABLE (issuer text, subject text, requested_boundary timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF p_user_id IS NULL OR p_boundary IS NULL OR p_boundary > now() + interval '1 minute' THEN
    RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH written AS (
    INSERT INTO provider_revocations AS r (issuer, subject, user_id, requested_boundary)
    SELECT i.issuer, i.subject, i.user_id, p_boundary FROM auth_identities i WHERE i.user_id = p_user_id
    ON CONFLICT (issuer, subject) DO UPDATE SET
      requested_boundary = greatest(r.requested_boundary, excluded.requested_boundary),
      attempts = CASE WHEN excluded.requested_boundary > r.requested_boundary THEN 0 ELSE r.attempts END,
      next_attempt_at = CASE WHEN excluded.requested_boundary > r.requested_boundary THEN now() ELSE r.next_attempt_at END,
      lease_until = CASE WHEN excluded.requested_boundary > r.requested_boundary THEN NULL ELSE r.lease_until END,
      updated_at = now()
    RETURNING r.issuer AS w_issuer, r.subject AS w_subject, r.requested_boundary AS w_boundary
  )
  SELECT w.w_issuer::text, w.w_subject::text, w.w_boundary FROM written w;
END $$;

-- Takes pending work for a worker. A lease keeps two workers from taking the same row; an
-- abandoned lease (a worker that stopped) expires and the row is offered again.
CREATE OR REPLACE FUNCTION heisei_claim_provider_revocations(p_limit integer)
RETURNS TABLE (issuer text, subject text, requested_boundary timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'invalid_limit' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN QUERY
  WITH picked AS (
    SELECT r.issuer AS i, r.subject AS s FROM provider_revocations r
    WHERE (r.completed_boundary IS NULL OR r.completed_boundary < r.requested_boundary)
      AND r.next_attempt_at <= now() AND (r.lease_until IS NULL OR r.lease_until <= now())
    ORDER BY r.next_attempt_at
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ), taken AS (
    UPDATE provider_revocations r SET lease_until = now() + interval '60 seconds', attempts = r.attempts + 1,
           last_attempt_at = now(), updated_at = now()
    FROM picked WHERE r.issuer = picked.i AND r.subject = picked.s
    RETURNING r.issuer AS t_issuer, r.subject AS t_subject, r.requested_boundary AS t_boundary
  )
  SELECT t.t_issuer::text, t.t_subject::text, t.t_boundary FROM taken t;
END $$;

-- Marks work done up to the boundary that was processed. A late completion of an older request
-- cannot close a newer one. True when nothing is pending any more.
CREATE OR REPLACE FUNCTION heisei_complete_provider_revocation(p_issuer text, p_subject text, p_boundary timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  settled boolean;
BEGIN
  IF p_issuer IS NULL OR p_subject IS NULL OR p_boundary IS NULL THEN
    RAISE EXCEPTION 'invalid_revocation' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  UPDATE provider_revocations r SET
    completed_boundary = greatest(coalesce(r.completed_boundary, p_boundary), p_boundary),
    lease_until = NULL, updated_at = now()
  WHERE r.issuer = p_issuer AND r.subject = p_subject
  RETURNING greatest(coalesce(r.completed_boundary, p_boundary), p_boundary) >= r.requested_boundary INTO settled;
  RETURN coalesce(settled, false);
END $$;

-- A failed attempt waits (10 s, 20 s, ... at most one hour) before the row is offered again.
CREATE OR REPLACE FUNCTION heisei_fail_provider_revocation(p_issuer text, p_subject text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE provider_revocations r SET lease_until = NULL, updated_at = now(),
    next_attempt_at = now() + least(interval '1 hour', interval '10 seconds' * power(2, least(greatest(r.attempts, 1), 10) - 1))
  WHERE r.issuer = p_issuer AND r.subject = p_subject;
END $$;

REVOKE ALL ON FUNCTION heisei_sync_identity_evidence(text, text, boolean, timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_declare_age(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_claim_phone(uuid, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_request_provider_revocation(uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_claim_provider_revocations(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_complete_provider_revocation(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION heisei_fail_provider_revocation(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION heisei_sync_identity_evidence(text, text, boolean, timestamptz, timestamptz) TO heisei_registrar;
GRANT EXECUTE ON FUNCTION heisei_declare_age(uuid) TO heisei_registrar;
GRANT EXECUTE ON FUNCTION heisei_claim_phone(uuid, jsonb) TO heisei_registrar;
GRANT EXECUTE ON FUNCTION heisei_request_provider_revocation(uuid, timestamptz) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_claim_provider_revocations(integer) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_complete_provider_revocation(text, text, timestamptz) TO heisei_account_admin;
GRANT EXECUTE ON FUNCTION heisei_fail_provider_revocation(text, text) TO heisei_account_admin;

-- The kinds of evidence currently held by the account (status 'verified' only), for display.
-- Reads nothing but the caller's own account id, which the API takes from a verified identity.
CREATE OR REPLACE FUNCTION heisei_verification_kinds(p_user_id uuid)
RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT coalesce(array_agg(DISTINCT v.kind ORDER BY v.kind), ARRAY[]::text[])
  FROM user_verifications v WHERE v.user_id = p_user_id AND v.status = 'verified';
$$;
REVOKE ALL ON FUNCTION heisei_verification_kinds(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION heisei_verification_kinds(uuid) TO heisei_registrar;
