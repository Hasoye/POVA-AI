-- P.O.V.A core schema (PRD §41). Every table has RLS enabled in the next migration.
-- Conventions: uuid PKs, timestamptz, no hard deletes for evidence (archive instead).

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------- enums
create type public.app_role as enum ('admin', 'reviewer', 'manufacturer');
create type public.source_type as enum (
  'manufacturer', 'manufacturer_security', 'internal_verified', 'official_brand',
  'authorized_distributor', 'product_database', 'social_media', 'user_submission', 'other');
create type public.reference_status as enum ('pending', 'reviewed', 'verified', 'rejected', 'archived');
create type public.packaging_version_state as enum ('current', 'previous_in_circulation', 'retired', 'pending_unknown');
create type public.pattern_status as enum ('reported', 'under_review', 'corroborated', 'confirmed', 'rejected');
create type public.verdict as enum ('verified_by_manufacturer', 'strong_match', 'review_recommended', 'major_mismatch', 'unable_to_verify');
create type public.confidence as enum ('high', 'moderate', 'low');
create type public.product_category as enum ('packaged_food', 'cosmetics', 'personal_care', 'consumer_goods', 'medicine', 'other');
create type public.packaging_type as enum ('sachet_pouch', 'box_carton', 'bottle', 'jar', 'can', 'tube', 'blister_flat', 'other_unknown');
create type public.scan_status as enum ('capturing', 'analyzing', 'awaiting_auth', 'completed', 'failed');
create type public.membership_status as enum ('pending', 'approved', 'rejected', 'revoked');
create type public.review_status as enum ('open', 'in_progress', 'closed');
create type public.intake_status as enum ('unverified', 'under_review', 'actioned', 'dismissed');

-- ---------------------------------------------------------------- users / auth
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null check (username ~ '^[A-Za-z0-9_.]{3,30}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- PRD §6: username unique, case-insensitive.
create unique index profiles_username_ci on public.profiles (lower(username));

create table public.manufacturers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  country text,
  website text,
  is_verified boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.app_role not null,
  granted_by uuid not null references auth.users (id),
  granted_at timestamptz not null default now(),
  unique (user_id, role)
);

-- Manufacturer accounts must be verified/approved (PRD §48).
create table public.manufacturer_members (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  manufacturer_id uuid not null references public.manufacturers (id),
  status public.membership_status not null default 'pending',
  approved_by uuid references auth.users (id),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, manufacturer_id)
);

-- ---------------------------------------------------------------- catalogue
create table public.products (
  id uuid primary key default gen_random_uuid(),
  manufacturer_id uuid not null references public.manufacturers (id),
  brand text not null,
  name text not null,
  category public.product_category not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id),
  name text not null,
  net_content text not null,           -- e.g. "250 ml"; 250 ml never compared to 500 ml
  packaging_type public.packaging_type not null default 'other_unknown',
  region text,
  is_supported boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.packaging_versions (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id),
  label text not null,
  state public.packaging_version_state not null default 'pending_unknown',
  region text,
  valid_from date,
  valid_to date,
  verified_at timestamptz,
  last_reviewed_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create table public.product_identifiers (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id),
  kind text not null check (kind in ('gtin', 'ean13', 'ean8', 'upc', 'other')),
  value text not null check (value ~ '^[0-9A-Za-z-]{4,64}$'),
  created_at timestamptz not null default now(),
  unique (kind, value)
);

-- Structured expected features per variant / packaging version (PRD §17).
create table public.expected_features (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id),
  packaging_version_id uuid references public.packaging_versions (id),
  feature_key text not null check (feature_key ~ '^[a-z_]{2,48}$'),
  value jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- source trust
create table public.source_trust_levels (
  source_type public.source_type primary key,
  tier smallint not null check (tier between 1 and 9),
  counts_as_trusted boolean not null
);
insert into public.source_trust_levels values
  ('manufacturer', 1, true), ('manufacturer_security', 2, true), ('internal_verified', 3, true),
  ('official_brand', 4, true), ('authorized_distributor', 5, true), ('product_database', 6, true),
  ('social_media', 7, false), ('user_submission', 8, false), ('other', 9, false);

-- ---------------------------------------------------------------- genuine references (separate layer)
create table public.reference_sources (
  id uuid primary key default gen_random_uuid(),
  source_type public.source_type not null,
  name text not null,
  url text,
  country_region text,
  notes text,
  created_at timestamptz not null default now()
);

create table public.genuine_references (
  id uuid primary key default gen_random_uuid(),
  packaging_version_id uuid not null references public.packaging_versions (id),
  source_id uuid not null references public.reference_sources (id),
  status public.reference_status not null default 'pending',
  acquisition_method text,             -- e.g. "purchased from authorised distributor, Lagos"
  acquired_at date,
  country_region text,
  uploaded_by uuid references auth.users (id),
  verification_method text,
  verified_by uuid references auth.users (id),
  verified_at timestamptz,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.reference_assets (
  id uuid primary key default gen_random_uuid(),
  reference_id uuid not null references public.genuine_references (id),
  storage_path text not null unique,
  view text,                           -- front / back / barcode / detail
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer not null check (bytes > 0 and bytes <= 10485760),
  created_at timestamptz not null default now()
);

create table public.reference_reviews (
  id uuid primary key default gen_random_uuid(),
  reference_id uuid not null references public.genuine_references (id),
  reviewer_id uuid not null references auth.users (id),
  from_status public.reference_status not null,
  to_status public.reference_status not null,
  notes text,
  created_at timestamptz not null default now()
);

create table public.reference_feature_values (
  id uuid primary key default gen_random_uuid(),
  reference_id uuid not null references public.genuine_references (id),
  feature_key text not null check (feature_key ~ '^[a-z_]{2,48}$'),
  value jsonb not null,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- counterfeit intelligence (separate layer)
create table public.public_intelligence_sources (
  id uuid primary key default gen_random_uuid(),
  platform text not null,
  url text not null,
  original_source_id uuid references public.public_intelligence_sources (id), -- repost tracking (PRD §20)
  author_handle text,
  published_at timestamptz,
  captured_at timestamptz not null default now(),
  notes text
);

create table public.counterfeit_patterns (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id),
  observed_against_version_id uuid references public.packaging_versions (id),
  title text not null,
  description text not null,
  status public.pattern_status not null default 'reported',
  status_changed_at timestamptz not null default now(),
  status_changed_by uuid references auth.users (id),
  created_by uuid references auth.users (id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.counterfeit_pattern_assets (
  id uuid primary key default gen_random_uuid(),
  pattern_id uuid not null references public.counterfeit_patterns (id),
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  created_at timestamptz not null default now()
);

create table public.counterfeit_pattern_features (
  id uuid primary key default gen_random_uuid(),
  pattern_id uuid not null references public.counterfeit_patterns (id),
  feature_key text not null check (feature_key ~ '^[a-z_]{2,48}$'),
  value jsonb not null,
  created_at timestamptz not null default now()
);

create table public.emerging_anomaly_clusters (
  id uuid primary key default gen_random_uuid(),
  variant_id uuid not null references public.product_variants (id),
  signature text not null,             -- normalised description of the repeated anomaly
  scan_count integer not null default 1,
  status text not null default 'pending_review' check (status in ('pending_review', 'promoted', 'dismissed')),
  promoted_pattern_id uuid references public.counterfeit_patterns (id),
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (variant_id, signature)
);

-- ---------------------------------------------------------------- scans
create table public.scans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete cascade, -- null only during the pre-auth scan session
  pre_auth_token_hash text,           -- sha256 of a server-issued token; cleared on claim
  pre_auth_expires_at timestamptz,
  status public.scan_status not null default 'capturing',
  packaging_type public.packaging_type,
  variant_id uuid references public.product_variants (id),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  claimed_at timestamptz,
  check (user_id is not null or pre_auth_token_hash is not null)
);
create index scans_user_created on public.scans (user_id, created_at desc);

create table public.scan_images (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans (id) on delete cascade,
  storage_path text not null unique,
  source text not null check (source in ('guided', 'camera', 'gallery')),
  role text check (role in ('front', 'back', 'barcode_details', 'suspicious_area', 'frame')),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  bytes integer not null check (bytes > 0 and bytes <= 10485760),
  usable boolean,
  quality_issues text[] not null default '{}',
  created_at timestamptz not null default now()
);

create table public.scan_evidence (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans (id) on delete cascade,
  image_id uuid references public.scan_images (id) on delete cascade,
  item text not null check (item in ('product_identity', 'packaging', 'barcode', 'manufacturer', 'batch_expiry')),
  created_at timestamptz not null default now()
);

create table public.extracted_features (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans (id) on delete cascade,
  image_id uuid references public.scan_images (id) on delete cascade,
  feature_key text not null check (feature_key ~ '^[a-z_]{2,48}$'),
  value jsonb not null,
  created_at timestamptz not null default now()
);

create table public.barcode_results (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans (id) on delete cascade,
  value text not null check (value ~ '^[0-9A-Za-z-]{4,64}$'),
  entry text not null check (entry in ('detected', 'manual')),
  status text not null check (status in ('matches_expected', 'belongs_to_other_product', 'unknown_barcode', 'lookup_failed')),
  matched_variant_id uuid references public.product_variants (id),
  created_at timestamptz not null default now()
);

create table public.ai_analysis_runs (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null references public.scans (id) on delete cascade,
  stage text not null check (stage in ('quality', 'identify', 'compare')),
  model_version text not null,
  prompt_version text not null,
  attempt smallint not null default 1,
  output jsonb,
  output_valid boolean not null,
  error text,
  created_at timestamptz not null default now()
);

create table public.verification_results (
  id uuid primary key default gen_random_uuid(),
  scan_id uuid not null unique references public.scans (id) on delete cascade,
  verdict public.verdict not null,
  confidence public.confidence not null,
  user_message text not null,
  next_action text not null,
  safety_notice text,
  rule_version text not null,
  model_version text,
  initial_assessment public.verdict not null,
  final_assessment public.verdict not null,
  review_required boolean not null default false,
  audit jsonb not null,                -- full PRD §54 audit trail
  created_at timestamptz not null default now()
);

create table public.verification_checks (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references public.verification_results (id) on delete cascade,
  position smallint not null,
  check_group text not null,
  status text not null check (status in ('pass', 'warn', 'fail', 'not_checked')),
  summary text not null,
  details jsonb not null default '[]'
);

create table public.evidence_conflicts (
  id uuid primary key default gen_random_uuid(),
  result_id uuid not null references public.verification_results (id) on delete cascade,
  kind text not null,
  description text not null,
  resolution text not null check (resolution in ('resolved', 'unresolved')),
  resolved_by text
);

-- ---------------------------------------------------------------- human review
create table public.admin_reviews (
  id uuid primary key default gen_random_uuid(),
  subject_type text not null check (subject_type in ('scan', 'genuine_reference', 'counterfeit_pattern', 'anomaly_cluster', 'user_report', 'public_source')),
  subject_id uuid not null,
  reasons text[] not null default '{}',
  status public.review_status not null default 'open',
  assigned_to uuid references auth.users (id),
  created_at timestamptz not null default now(),
  closed_at timestamptz
);
create index admin_reviews_open on public.admin_reviews (status, created_at) where status <> 'closed';

create table public.review_decisions (
  id uuid primary key default gen_random_uuid(),
  review_id uuid not null references public.admin_reviews (id),
  decided_by uuid not null references auth.users (id),
  decision text not null,
  notes text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- user requests / reports
create table public.product_verification_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  scan_id uuid references public.scans (id) on delete set null,
  variant_id uuid references public.product_variants (id),
  description text check (char_length(description) <= 1000),
  status public.intake_status not null default 'unverified',
  created_at timestamptz not null default now()
);

create table public.user_product_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  scan_id uuid references public.scans (id) on delete set null,
  where_bought text check (char_length(where_bought) <= 200),
  general_location text check (char_length(general_location) <= 120),  -- user-chosen, never precise GPS
  purchase_date date,
  notes text check (char_length(notes) <= 2000),
  status public.intake_status not null default 'unverified',   -- PRD §38: enters as unverified intelligence
  created_at timestamptz not null default now()
);

create table public.user_report_images (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.user_product_reports (id) on delete cascade,
  storage_path text not null unique,
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  created_at timestamptz not null default now()
);

create table public.counterfeit_reports (
  id uuid primary key default gen_random_uuid(),
  pattern_id uuid references public.counterfeit_patterns (id),
  user_report_id uuid references public.user_product_reports (id),
  public_source_id uuid references public.public_intelligence_sources (id),
  cluster_id uuid references public.emerging_anomaly_clusters (id),
  summary text not null,
  created_at timestamptz not null default now(),
  check (num_nonnulls(user_report_id, public_source_id, cluster_id) = 1)
);

-- ---------------------------------------------------------------- rules / config
create table public.verification_rule_versions (
  id uuid primary key default gen_random_uuid(),
  version text not null unique,
  rules jsonb not null,
  is_active boolean not null default false,
  created_by uuid not null references auth.users (id),
  notes text,
  created_at timestamptz not null default now()
);
create unique index one_active_rule_version on public.verification_rule_versions (is_active) where is_active;

create table public.system_config (
  key text primary key check (key ~ '^[a-z_.]{2,64}$'),
  value jsonb not null,
  updated_by uuid references auth.users (id),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- security / audit
create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  actor_role text not null default current_setting('role'),
  action text not null,
  object_type text not null,
  object_id text,
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);

create table public.security_events (
  id bigint generated always as identity primary key,
  kind text not null,
  user_id uuid,
  subject_hash text,                   -- hashed IP/phone, never raw
  details jsonb,
  created_at timestamptz not null default now()
);

create table public.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
