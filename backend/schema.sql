-- Loro document storage and authenticated cloud ownership.
CREATE SCHEMA IF NOT EXISTS mindgrab_loro;
CREATE TABLE IF NOT EXISTS mindgrab_loro.users (
    id BIGSERIAL PRIMARY KEY,
    external_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    email TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mindgrab_loro.login_attempts (
    state_hash TEXT PRIMARY KEY,
    verifier TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '10 minutes'
);
-- Sessions from before WorkOS tokens were sealed, which held them in plain
-- text. Nothing reads this table now. It stays, always empty, while a deployment
-- that still uses it may be serving: it is emptied on every startup and every
-- hour (`Backend::cleanup`), and the people it held sign in again.
CREATE TABLE IF NOT EXISTS mindgrab_loro.sessions (
    browser_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES mindgrab_loro.users(id),
    provider_session TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days'
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON mindgrab_loro.sessions(expires_at);
ALTER TABLE mindgrab_loro.sessions ADD COLUMN IF NOT EXISTS refreshing_until TIMESTAMPTZ;
DELETE FROM mindgrab_loro.sessions;
CREATE TABLE IF NOT EXISTS mindgrab_loro.sealed_sessions (
    browser_hash TEXT PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES mindgrab_loro.users(id),
    provider_session TEXT NOT NULL,
    -- The WorkOS tokens, sealed with AES-256-GCM (backend/src/sealing.rs) under
    -- a key kept outside the database.
    sealed_access_token TEXT NOT NULL,
    sealed_refresh_token TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 days',
    -- While set and in the future, one request is refreshing this session's tokens.
    refreshing_until TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sealed_sessions_expiry ON mindgrab_loro.sealed_sessions(expires_at);
CREATE TABLE IF NOT EXISTS mindgrab_loro.projects (
    id UUID PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES mindgrab_loro.users(id),
    name TEXT,
    snapshot BYTEA,
    revision BIGINT NOT NULL DEFAULT 0,
    deleted BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projects_owner ON mindgrab_loro.projects(owner_id,id) WHERE NOT deleted;
-- When the map was made, as the device that registered it says, never later
-- than its registration. NULL for maps registered before this was kept.
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
-- Why a deleted map's cloud copy went: true when its cloud saving was turned
-- off, which turning it on again undoes; false when the map itself was
-- deleted, which nothing brings back under its ID. NULL for copies deleted
-- before this was kept, which come back as before.
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS kept_out BOOLEAN;
-- A project's "anyone with the link can view" token. NULL keeps it private.
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS share_token TEXT UNIQUE;
-- What share link viewers load: the map at `shared_revision` without its edit
-- history, which keeps deleted ideas and notes. Built when first viewed.
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS shared_snapshot BYTEA;
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS shared_revision BIGINT;
-- The length of `snapshot`, kept beside it so an account's quota check sums a
-- column instead of reading every snapshot. The database measures it on every
-- write, so it stays right whichever backend version writes the snapshot,
-- including one from before the column existed that is still serving during a
-- deploy or after a rollback. Rows such a version left behind are measured here.
ALTER TABLE mindgrab_loro.projects ADD COLUMN IF NOT EXISTS snapshot_bytes BIGINT NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION mindgrab_loro.measure_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    NEW.snapshot_bytes := COALESCE(octet_length(NEW.snapshot), 0);
    RETURN NEW;
END
$$;
CREATE OR REPLACE TRIGGER measure_snapshot BEFORE INSERT OR UPDATE OF snapshot, snapshot_bytes
    ON mindgrab_loro.projects FOR EACH ROW EXECUTE FUNCTION mindgrab_loro.measure_snapshot();
UPDATE mindgrab_loro.projects SET snapshot_bytes=COALESCE(octet_length(snapshot),0) WHERE snapshot_bytes<>COALESCE(octet_length(snapshot),0);
-- Everything an account's quota counts: its maps, every ID it holds, and the
-- bytes they store.
CREATE INDEX IF NOT EXISTS projects_usage ON mindgrab_loro.projects(owner_id) INCLUDE (deleted, snapshot_bytes);
-- How each account wants Mindgrab to work: how its maps look, where they are
-- saved, its theme, and its answer about analytics. A preference is set for all of the
-- account's maps (global) or for one map, whose own value wins. Scopes and
-- names are plain text: Rust knows every one, checks each value against its
-- name and the scopes it allows before it is stored, and skips a row it
-- cannot read, so a new preference or scope needs no change here.
CREATE TABLE IF NOT EXISTS mindgrab_loro.preferences (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES mindgrab_loro.users(id),
    scope TEXT NOT NULL,
    -- The map a map preference is for. Not a reference to projects: a map
    -- saved only in the browser has no row there, and its preferences still
    -- follow the account.
    project_id UUID,
    name TEXT NOT NULL,
    value JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK ((scope = 'map') = (project_id IS NOT NULL)),
    UNIQUE NULLS NOT DISTINCT (user_id, scope, project_id, name)
);
