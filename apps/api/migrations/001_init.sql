-- ShowingStory initial schema. All personal data lives in this database, in ca-central.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS citext;

-- Every synced row carries seq from one global sequence; pull = "rows with seq > cursor".
CREATE SEQUENCE change_seq;
CREATE FUNCTION bump_seq() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.seq := nextval('change_seq'); RETURN NEW; END $$;

CREATE TABLE app_user (
  id uuid PRIMARY KEY,
  email citext UNIQUE,
  display_name text,
  locale text NOT NULL DEFAULT 'en-CA',
  created_at timestamptz NOT NULL DEFAULT now(),
  erased_at timestamptz
);

CREATE TABLE auth_code (
  email citext PRIMARY KEY,
  code_sha256 text NOT NULL,
  attempts int NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL
);

CREATE TABLE refresh_token (
  token_sha256 text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  rotated_at timestamptz
);

CREATE TABLE realtor (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL UNIQUE REFERENCES app_user(id),
  brokerage_name text NOT NULL,
  reco_registration_no text,
  stripe_customer_id text UNIQUE,
  subscription_status text NOT NULL DEFAULT 'trialing'
    CHECK (subscription_status IN ('trialing','active','past_due','canceled')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE story (
  id uuid PRIMARY KEY,
  realtor_id uuid NOT NULL REFERENCES realtor(id),
  title text NOT NULL,
  jurisdiction_code text NOT NULL DEFAULT 'CA-ON',
  max_price_cents bigint,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  version int NOT NULL DEFAULT 1,
  seq bigint NOT NULL DEFAULT nextval('change_seq')
);
CREATE TRIGGER story_seq BEFORE UPDATE ON story FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE story_member (
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  role text NOT NULL CHECK (role IN ('realtor','buyer')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (story_id, user_id)
);

CREATE TABLE invitation (
  id uuid PRIMARY KEY,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  email citext NOT NULL,
  token_sha256 text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_by uuid REFERENCES app_user(id),
  UNIQUE (story_id, email)
);

-- TRESA Code of Ethics s.12 written consent + PIPEDA consent, versioned.
CREATE TABLE consent (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES app_user(id),
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  purpose text NOT NULL,
  text_version text NOT NULL,
  text_sha256 text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE TABLE criterion (
  id uuid PRIMARY KEY,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('must','nice')),
  label text NOT NULL,
  preset_key text,
  rule jsonb,
  sort_order int NOT NULL DEFAULT 0,
  created_by uuid NOT NULL REFERENCES app_user(id),
  deleted_at timestamptz,
  version int NOT NULL DEFAULT 1,
  seq bigint NOT NULL DEFAULT nextval('change_seq')
);
CREATE TRIGGER criterion_seq BEFORE UPDATE ON criterion FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE criterion_weight (
  criterion_id uuid NOT NULL REFERENCES criterion(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  weight int NOT NULL CHECK (weight BETWEEN 0 AND 5),
  seq bigint NOT NULL DEFAULT nextval('change_seq'),
  PRIMARY KEY (criterion_id, user_id)
);
CREATE TRIGGER criterion_weight_seq BEFORE UPDATE ON criterion_weight FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE listing (
  id uuid PRIMARY KEY,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('paste','url','manual','ddf','vow')),
  source_ref text,
  source_url text,
  mls_number text,
  address_line text NOT NULL,
  municipality text,
  postal_code text,
  address_key text NOT NULL,
  location geography(Point, 4326),
  price_cents bigint,
  property_type text,
  beds int,
  beds_plus int,
  baths numeric(3,1),
  sqft_range text,
  lot_frontage_ft numeric,
  lot_depth_ft numeric,
  taxes_annual_cents bigint,
  taxes_year int,
  condo_fee_monthly_cents bigint,
  parking_spaces int,
  garage boolean,
  basement text,
  basement_second_unit text,
  facts jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'shared' CHECK (status IN ('shared','withdrawn')),
  shared_by uuid NOT NULL REFERENCES app_user(id),
  shared_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1,
  seq bigint NOT NULL DEFAULT nextval('change_seq')
);
CREATE UNIQUE INDEX listing_story_mls ON listing (story_id, mls_number) WHERE mls_number IS NOT NULL;
CREATE UNIQUE INDEX listing_story_address ON listing (story_id, address_key);
CREATE TRIGGER listing_seq BEFORE UPDATE ON listing FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE listing_insight (
  listing_id uuid NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
  kind text NOT NULL,
  input_hash text NOT NULL,
  payload jsonb NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]',
  computed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (listing_id, kind)
);

CREATE TABLE shortlist_vote (
  listing_id uuid NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  state text NOT NULL CHECK (state IN ('want','maybe','pass')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  seq bigint NOT NULL DEFAULT nextval('change_seq'),
  PRIMARY KEY (listing_id, user_id)
);
CREATE TRIGGER shortlist_vote_seq BEFORE UPDATE ON shortlist_vote FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE showing (
  id uuid PRIMARY KEY,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  listing_id uuid NOT NULL REFERENCES listing(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL CHECK (ends_at > starts_at),
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','done','cancelled')),
  version int NOT NULL DEFAULT 1,
  seq bigint NOT NULL DEFAULT nextval('change_seq')
);
CREATE TRIGGER showing_seq BEFORE UPDATE ON showing FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE capture (
  id uuid PRIMARY KEY,
  showing_id uuid NOT NULL REFERENCES showing(id) ON DELETE CASCADE,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  overall_rating text CHECK (overall_rating IN ('bad','good','better','best')),
  summary_comment text,
  started_at timestamptz,
  completed_at timestamptz,
  version int NOT NULL DEFAULT 1,
  seq bigint NOT NULL DEFAULT nextval('change_seq'),
  UNIQUE (showing_id, user_id)
);
CREATE TRIGGER capture_seq BEFORE UPDATE ON capture FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE capture_item (
  capture_id uuid NOT NULL REFERENCES capture(id) ON DELETE CASCADE,
  criterion_id uuid NOT NULL REFERENCES criterion(id) ON DELETE CASCADE,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  met boolean,
  rating text CHECK (rating IN ('bad','good','better','best')),
  comment text,
  seq bigint NOT NULL DEFAULT nextval('change_seq'),
  PRIMARY KEY (capture_id, criterion_id)
);
CREATE TRIGGER capture_item_seq BEFORE UPDATE ON capture_item FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE media (
  id uuid PRIMARY KEY,
  capture_id uuid NOT NULL REFERENCES capture(id) ON DELETE CASCADE,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES app_user(id),
  kind text NOT NULL CHECK (kind IN ('photo','audio')),
  room_tag text,
  object_key text NOT NULL,
  sha256 text NOT NULL,
  bytes bigint NOT NULL CHECK (bytes > 0),
  upload_state text NOT NULL DEFAULT 'pending' CHECK (upload_state IN ('pending','stored')),
  created_at timestamptz NOT NULL DEFAULT now(),
  seq bigint NOT NULL DEFAULT nextval('change_seq')
);
CREATE TRIGGER media_seq BEFORE UPDATE ON media FOR EACH ROW EXECUTE FUNCTION bump_seq();

CREATE TABLE transcript (
  media_id uuid NOT NULL REFERENCES media(id) ON DELETE CASCADE,
  model_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('done','failed')),
  text text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (media_id, model_id)
);

CREATE TABLE ranking_snapshot (
  id uuid PRIMARY KEY,
  story_id uuid NOT NULL REFERENCES story(id) ON DELETE CASCADE,
  as_of timestamptz NOT NULL DEFAULT now(),
  input_hash text NOT NULL,
  payload jsonb NOT NULL,
  UNIQUE (story_id, input_hash)
);

-- ---------- reliability plumbing ----------
-- #1 REST idempotency (IETF Idempotency-Key). TTL 24 h, swept by a job.
CREATE TABLE idempotency_record (
  scope text NOT NULL,
  key text NOT NULL,
  request_sha256 text NOT NULL,
  state text NOT NULL CHECK (state IN ('in_flight','done')),
  status_code int,
  response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  PRIMARY KEY (scope, key)
);
CREATE INDEX idempotency_expiry ON idempotency_record (expires_at);

-- #2 offline sync mutations. TTL 180 days.
CREATE TABLE applied_mutation (
  user_id uuid NOT NULL,
  mutation_id uuid NOT NULL,
  entity text NOT NULL,
  entity_id text NOT NULL,
  result jsonb NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, mutation_id)
);
CREATE INDEX applied_mutation_age ON applied_mutation (applied_at);

-- #12 inbound webhook events. TTL 30 days.
CREATE TABLE processed_event (
  source text NOT NULL,
  event_id text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, event_id)
);

-- #10 notifications. TTL 30 days.
CREATE TABLE sent_notification (
  dedupe_key text PRIMARY KEY,
  channel text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);

-- #14 erasure. Permanent minimal record.
CREATE TABLE erasure_request (
  user_id uuid PRIMARY KEY,
  requested_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  report jsonb
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_user_id uuid,
  story_id uuid,
  action text NOT NULL,
  entity text,
  entity_id text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE schema_migration (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
