-- Waiver signature idempotency per request link.
--
-- A standalone waiver link must produce at most one immutable signature. Idempotency on an append-only
-- table is enforced by the database: a partial unique index on (club_id, request_id), and
-- onzio_private.sign_waiver locks the request row, returns the existing signature for a repeat (before the
-- revoked/expired/not-published checks, so a signed link keeps its receipt), and treats a lost race on the
-- index as the same repeat. Signatures without a request are unchanged. The result keeps its shape and adds
-- 'already_signed'. Function signature, return type and grants are unchanged (create or replace keeps them);
-- the onzio.sign_waiver wrapper is not touched.
--
-- ROLLBACK NOTES (run in this order):
--   1. Restore the previous onzio_private.sign_waiver exactly as in
--      20261219120000_signups_rpcs_and_views.sql (the "Public signing (server only)" function), i.e. run:
--
--      create or replace function onzio_private.sign_waiver(
--        p_club_id uuid, p_waiver_id uuid, p_waiver_version_id uuid, p_signer_email text,
--        p_typed_name text, p_signed_for_name text, p_signup_id uuid, p_request_token_hash text
--      ) returns jsonb
--      language plpgsql security definer set search_path = ''
--      as $$
--      declare
--        v_request onzio.waiver_requests;
--        v_request_id uuid;
--        v_signup_id uuid := p_signup_id;
--        v_digest text;
--        v_signature onzio.waiver_signatures;
--      begin
--        if p_request_token_hash is not null then
--          select r.* into v_request from onzio.waiver_requests r where r.token_hash = p_request_token_hash;
--          if not found or v_request.club_id <> p_club_id or v_request.waiver_id <> p_waiver_id then
--            raise exception 'WAIVER_REQUEST_NOT_FOUND' using errcode = 'P0002';
--          end if;
--          if v_request.revoked_at is not null then
--            raise exception 'WAIVER_REQUEST_REVOKED' using errcode = '55000';
--          end if;
--          if v_request.expires_at <= pg_catalog.now() then
--            raise exception 'WAIVER_REQUEST_EXPIRED' using errcode = '55000';
--          end if;
--          if v_signup_id is not null and v_request.signup_id is not null and v_signup_id <> v_request.signup_id then
--            raise exception 'WAIVER_REQUEST_MISMATCH' using errcode = '22023';
--          end if;
--          v_request_id := v_request.id;
--          v_signup_id := coalesce(v_signup_id, v_request.signup_id);
--        end if;
--        if not exists (
--          select 1 from onzio.waivers w
--          where w.club_id = p_club_id and w.id = p_waiver_id and w.archived_at is null
--        ) then
--          raise exception 'WAIVER_NOT_PUBLISHED' using errcode = '55000';
--        end if;
--        select v.content_sha256 into v_digest
--        from onzio.waiver_versions v
--        where v.club_id = p_club_id and v.id = p_waiver_version_id and v.waiver_id = p_waiver_id;
--        if not found then
--          raise exception 'WAIVER_VERSION_NOT_FOUND' using errcode = 'P0002';
--        end if;
--        if v_signup_id is not null and not exists (
--          select 1 from onzio.signups s where s.club_id = p_club_id and s.id = v_signup_id
--        ) then
--          raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
--        end if;
--        insert into onzio.waiver_signatures (
--          club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signed_for_name,
--          signup_id, request_id
--        ) values (
--          p_club_id, p_waiver_id, p_waiver_version_id, v_digest, p_signer_email, p_typed_name,
--          nullif(pg_catalog.btrim(p_signed_for_name), ''), v_signup_id, v_request_id
--        )
--        returning * into v_signature;
--        return pg_catalog.jsonb_build_object(
--          'signature_id', v_signature.id, 'waiver_id', v_signature.waiver_id,
--          'waiver_version_id', v_signature.waiver_version_id, 'content_sha256', v_signature.content_sha256,
--          'signup_id', v_signature.signup_id, 'request_id', v_signature.request_id,
--          'signed_at', v_signature.signed_at
--        );
--      end;
--      $$;
--
--   2. drop index onzio.waiver_signatures_club_request_key;

create unique index waiver_signatures_club_request_key
  on onzio.waiver_signatures (club_id, request_id)
  where request_id is not null;

create or replace function onzio_private.sign_waiver(
  p_club_id uuid,
  p_waiver_id uuid,
  p_waiver_version_id uuid,
  p_signer_email text,
  p_typed_name text,
  p_signed_for_name text,
  p_signup_id uuid,
  p_request_token_hash text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request onzio.waiver_requests;
  v_request_id uuid;
  v_signup_id uuid := p_signup_id;
  v_digest text;
  v_signature onzio.waiver_signatures;
  v_constraint text;
begin
  if p_request_token_hash is not null then
    -- Lock the request so concurrent signings of one link are serialized.
    select r.* into v_request from onzio.waiver_requests r where r.token_hash = p_request_token_hash for update;
    if not found or v_request.club_id <> p_club_id or v_request.waiver_id <> p_waiver_id then
      raise exception 'WAIVER_REQUEST_NOT_FOUND' using errcode = 'P0002';
    end if;
    v_request_id := v_request.id;

    -- A repeat of an already-signed link returns its receipt, even after revocation, expiry or archive.
    select s.* into v_signature
    from onzio.waiver_signatures s
    where s.club_id = p_club_id and s.request_id = v_request_id
    order by s.signed_at, s.id
    limit 1;
    if found then
      return pg_catalog.jsonb_build_object(
        'signature_id', v_signature.id,
        'waiver_id', v_signature.waiver_id,
        'waiver_version_id', v_signature.waiver_version_id,
        'content_sha256', v_signature.content_sha256,
        'signup_id', v_signature.signup_id,
        'request_id', v_signature.request_id,
        'signed_at', v_signature.signed_at,
        'already_signed', true
      );
    end if;

    if v_request.revoked_at is not null then
      raise exception 'WAIVER_REQUEST_REVOKED' using errcode = '55000';
    end if;
    if v_request.expires_at <= pg_catalog.now() then
      raise exception 'WAIVER_REQUEST_EXPIRED' using errcode = '55000';
    end if;
    if v_signup_id is not null and v_request.signup_id is not null and v_signup_id <> v_request.signup_id then
      raise exception 'WAIVER_REQUEST_MISMATCH' using errcode = '22023';
    end if;
    v_signup_id := coalesce(v_signup_id, v_request.signup_id);
  end if;

  if not exists (
    select 1 from onzio.waivers w
    where w.club_id = p_club_id and w.id = p_waiver_id and w.archived_at is null
  ) then
    raise exception 'WAIVER_NOT_PUBLISHED' using errcode = '55000';
  end if;
  select v.content_sha256 into v_digest
  from onzio.waiver_versions v
  where v.club_id = p_club_id and v.id = p_waiver_version_id and v.waiver_id = p_waiver_id;
  if not found then
    raise exception 'WAIVER_VERSION_NOT_FOUND' using errcode = 'P0002';
  end if;
  if v_signup_id is not null and not exists (
    select 1 from onzio.signups s where s.club_id = p_club_id and s.id = v_signup_id
  ) then
    raise exception 'SIGNUP_NOT_FOUND' using errcode = 'P0002';
  end if;

  begin
    insert into onzio.waiver_signatures (
      club_id, waiver_id, waiver_version_id, content_sha256, signer_email, typed_name, signed_for_name,
      signup_id, request_id
    ) values (
      p_club_id, p_waiver_id, p_waiver_version_id, v_digest, p_signer_email, p_typed_name,
      nullif(pg_catalog.btrim(p_signed_for_name), ''), v_signup_id, v_request_id
    )
    returning * into v_signature;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'waiver_signatures_club_request_key' or v_request_id is null then
      raise;
    end if;
    select s.* into v_signature
    from onzio.waiver_signatures s
    where s.club_id = p_club_id and s.request_id = v_request_id
    order by s.signed_at, s.id
    limit 1;
    return pg_catalog.jsonb_build_object(
      'signature_id', v_signature.id,
      'waiver_id', v_signature.waiver_id,
      'waiver_version_id', v_signature.waiver_version_id,
      'content_sha256', v_signature.content_sha256,
      'signup_id', v_signature.signup_id,
      'request_id', v_signature.request_id,
      'signed_at', v_signature.signed_at,
      'already_signed', true
    );
  end;

  return pg_catalog.jsonb_build_object(
    'signature_id', v_signature.id,
    'waiver_id', v_signature.waiver_id,
    'waiver_version_id', v_signature.waiver_version_id,
    'content_sha256', v_signature.content_sha256,
    'signup_id', v_signature.signup_id,
    'request_id', v_signature.request_id,
    'signed_at', v_signature.signed_at,
    'already_signed', false
  );
end;
$$;
