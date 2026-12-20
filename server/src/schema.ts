export const SCHEMA = `
CREATE TABLE IF NOT EXISTS org_units (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type TEXT NOT NULL CHECK (type IN ('global','country','state','business_unit','department','unit','facility','site')),
  name TEXT NOT NULL, code TEXT NOT NULL,
  parent_id UUID REFERENCES org_units(id),
  country_id UUID,
  status TEXT NOT NULL DEFAULT 'active',
  timezone TEXT NOT NULL DEFAULT 'Africa/Lagos'
);
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','suspended','deactivated')),
  token_version INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS role_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL, scope_unit_id UUID NOT NULL REFERENCES org_units(id),
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE, effective_to DATE
);
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, fields JSONB NOT NULL,
  requires_expiry BOOLEAN NOT NULL DEFAULT false, obligations JSONB NOT NULL DEFAULT '[]'
);
CREATE SEQUENCE IF NOT EXISTS asset_seq START 1000;
CREATE TABLE IF NOT EXISTS assets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_no TEXT UNIQUE NOT NULL,
  category TEXT NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  org_unit_id UUID NOT NULL REFERENCES org_units(id),
  country_id UUID,
  owner_id UUID REFERENCES users(id), custodian_id UUID REFERENCES users(id),
  location TEXT, risk TEXT NOT NULL DEFAULT 'medium' CHECK (risk IN ('low','medium','high','critical')),
  lifecycle TEXT NOT NULL DEFAULT 'draft' CHECK (lifecycle IN ('draft','pending_review','approved','active','suspended','transferred','retired','archived')),
  condition TEXT NOT NULL DEFAULT 'unknown',
  compliance TEXT NOT NULL DEFAULT 'not_assessed',
  evidence_state TEXT NOT NULL DEFAULT 'missing',
  expiry_date DATE, attrs JSONB NOT NULL DEFAULT '{}',
  version INT NOT NULL DEFAULT 1,
  submitted_by UUID, created_by UUID, 
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assets_unit ON assets(org_unit_id);
CREATE INDEX IF NOT EXISTS assets_expiry ON assets(expiry_date);
CREATE TABLE IF NOT EXISTS custody_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  owner_id UUID, custodian_id UUID, location TEXT, org_unit_id UUID,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(), effective_to TIMESTAMPTZ, reason TEXT
);
CREATE TABLE IF NOT EXISTS transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  from_unit_id UUID NOT NULL, to_unit_id UUID NOT NULL,
  to_custodian_id UUID, to_location TEXT, reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','dispatched','received','rejected','cancelled')),
  requested_by UUID NOT NULL, approved_by UUID, dispatched_by UUID, received_by UUID,
  condition_on_receipt TEXT, decision_comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS approval_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK (kind IN ('retire','suspend')),
  reason TEXT NOT NULL, requested_by UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by UUID, comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), decided_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS obligations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  name TEXT NOT NULL, mandatory BOOLEAN NOT NULL DEFAULT true, drives_expiry BOOLEAN NOT NULL DEFAULT false,
  grace_days INT NOT NULL DEFAULT 14,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS evidence (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  obligation_id UUID REFERENCES obligations(id),
  type TEXT NOT NULL, reference TEXT, issue_date DATE, expiry_date DATE,
  version INT NOT NULL DEFAULT 1, file_name TEXT, file_ref TEXT,
  verification_state TEXT NOT NULL DEFAULT 'pending_verification' CHECK (verification_state IN ('pending_verification','verified','rejected')),
  verified_by UUID, verified_at TIMESTAMPTZ, reject_reason TEXT, superseded BOOLEAN NOT NULL DEFAULT false,
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS compliance_exceptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id), obligation_id UUID REFERENCES obligations(id),
  severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  rationale TEXT NOT NULL, action_plan TEXT, owner_id UUID, due_date DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
  created_by UUID NOT NULL, closed_by UUID, closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS work_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL CHECK (kind IN ('inspection','maintenance')),
  outcome TEXT NOT NULL, condition TEXT, notes TEXT,
  performed_by UUID NOT NULL, performed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  next_due DATE, client_tx_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS chemical_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  type TEXT NOT NULL CHECK (type IN ('receipt','usage','transfer','disposal','adjustment')),
  quantity NUMERIC NOT NULL, unit TEXT NOT NULL, reason TEXT,
  user_id UUID NOT NULL, at TIMESTAMPTZ NOT NULL DEFAULT now(), client_tx_id TEXT UNIQUE
);
CREATE TABLE IF NOT EXISTS alerts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  asset_id UUID NOT NULL REFERENCES assets(id),
  kind TEXT NOT NULL, severity TEXT NOT NULL, message TEXT NOT NULL,
  recipient_id UUID NOT NULL, dedupe_key TEXT UNIQUE NOT NULL,
  level INT NOT NULL DEFAULT 0, due_date DATE,
  state TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new','acknowledged','resolved')),
  email_state TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), acknowledged_at TIMESTAMPTZ, resolved_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS audit_events (
  id BIGSERIAL PRIMARY KEY, at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id UUID, actor_email TEXT, source TEXT NOT NULL DEFAULT 'web',
  object_type TEXT NOT NULL, object_id TEXT, unit_id UUID,
  action TEXT NOT NULL, reason TEXT, before JSONB, after JSONB
);
CREATE OR REPLACE FUNCTION audit_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_events is append-only'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS audit_no_update ON audit_events;
CREATE TRIGGER audit_no_update BEFORE UPDATE OR DELETE ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_immutable();
CREATE TABLE IF NOT EXISTS sync_transactions (
  client_tx_id TEXT PRIMARY KEY, user_id UUID NOT NULL, device_id TEXT,
  action TEXT NOT NULL, entity_id TEXT, payload JSONB NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('synced','failed','conflict','resolved','discarded','quarantined')),
  result JSONB, error TEXT, received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT NOT NULL, user_id UUID NOT NULL, status INT NOT NULL, body JSONB NOT NULL,
  PRIMARY KEY (key, user_id)
);
ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose TEXT NOT NULL CHECK (purpose IN ('evidence','asset','logo','favicon','import','report')),
  name TEXT NOT NULL, ext TEXT NOT NULL, mime TEXT NOT NULL, size INT NOT NULL, sha256 TEXT NOT NULL, data BYTEA NOT NULL,
  asset_id UUID, org_unit_id UUID, created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS files_asset_idx ON files(asset_id);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value JSONB NOT NULL, updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS import_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind TEXT NOT NULL CHECK (kind IN ('users','assets','org')), file_name TEXT NOT NULL, file_id UUID,
  mode TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('validated','imported','partial','rejected')),
  total INT NOT NULL, ok INT NOT NULL, failed INT NOT NULL, results JSONB NOT NULL DEFAULT '[]',
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS notification_prefs (user_id UUID PRIMARY KEY, email_enabled BOOLEAN NOT NULL DEFAULT true, sms_enabled BOOLEAN NOT NULL DEFAULT false, phone TEXT);
CREATE TABLE IF NOT EXISTS notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID, channel TEXT NOT NULL CHECK (channel IN ('email','sms')),
  to_addr TEXT NOT NULL, subject TEXT, body TEXT NOT NULL, alert_id UUID,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','failed','logged')),
  attempts INT NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(), error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ, sensitive BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS maintenance_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id), title TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('inspection','maintenance','calibration')), interval_days INT NOT NULL CHECK (interval_days > 0),
  next_due DATE NOT NULL, assignee_id UUID, active BOOLEAN NOT NULL DEFAULT true, created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS work_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id), plan_id UUID REFERENCES maintenance_plans(id),
  title TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('inspection','maintenance','calibration')),
  priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high','critical')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','completed','cancelled')),
  assignee_id UUID, due_date DATE, created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, completed_by UUID, outcome TEXT, notes TEXT, cancel_reason TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_wo_per_plan ON work_orders(plan_id) WHERE plan_id IS NOT NULL AND status IN ('open','in_progress');
CREATE TABLE IF NOT EXISTS disposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id), quantity NUMERIC NOT NULL CHECK (quantity > 0), unit TEXT NOT NULL,
  method TEXT NOT NULL, contractor TEXT, reason TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','approved','completed','rejected')),
  requested_by UUID NOT NULL, approved_by UUID, completed_by UUID, manifest_ref TEXT, decision_comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS saved_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, report_id TEXT NOT NULL, name TEXT NOT NULL, params JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS report_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, report_id TEXT NOT NULL, params JSONB NOT NULL DEFAULT '{}',
  format TEXT NOT NULL CHECK (format IN ('csv','xlsx','pdf')), frequency TEXT NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  next_run DATE NOT NULL, last_run TIMESTAMPTZ, active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS report_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), schedule_id UUID, user_id UUID NOT NULL, report_id TEXT NOT NULL, file_id UUID, row_count INT NOT NULL DEFAULT 0, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS decommission_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL UNIQUE REFERENCES assets(id), method TEXT NOT NULL, decommissioned_on DATE NOT NULL,
  reference TEXT, residual_value TEXT, notes TEXT, recorded_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- migration (batch 4): existing databases need the wider purpose list
ALTER TABLE files DROP CONSTRAINT IF EXISTS files_purpose_check;
ALTER TABLE files ADD CONSTRAINT files_purpose_check CHECK (purpose IN ('evidence','asset','logo','favicon','import','report'));
ALTER TABLE files ADD COLUMN IF NOT EXISTS storage TEXT NOT NULL DEFAULT 'db';
-- batch 5: MFA, links, SSO, API keys, webhooks, remote wipe
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_recovery JSONB NOT NULL DEFAULT '[]';
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_step BIGINT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS wipe_requested BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_service BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS auth_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id), kind TEXT NOT NULL CHECK (kind IN ('invite','reset')),
  token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE, service_user_id UUID NOT NULL REFERENCES users(id),
  scope_unit_id UUID NOT NULL REFERENCES org_units(id), expires_at DATE, active BOOLEAN NOT NULL DEFAULT true, last_used_at TIMESTAMPTZ, created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhooks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, events TEXT[] NOT NULL, active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), webhook_id UUID NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE, event TEXT NOT NULL, payload JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','sent','failed')), attempts INT NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status_code INT, error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen TIMESTAMPTZ NOT NULL DEFAULT now(), revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS sessions_user_active ON user_sessions(user_id) WHERE revoked_at IS NULL;
ALTER TABLE sync_transactions DROP CONSTRAINT IF EXISTS sync_transactions_state_check;
ALTER TABLE sync_transactions ADD CONSTRAINT sync_transactions_state_check CHECK (state IN ('synced','failed','conflict','resolved','discarded','quarantined'));

CREATE TABLE IF NOT EXISTS compliance_exemptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id), obligation_id UUID NOT NULL REFERENCES obligations(id),
  rationale TEXT NOT NULL, requested_by UUID NOT NULL, approved_by UUID, decision_comment TEXT, decided_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','ended')),
  effective_from DATE NOT NULL, review_date DATE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE compliance_exceptions DROP CONSTRAINT IF EXISTS compliance_exceptions_status_check;
ALTER TABLE compliance_exceptions ADD CONSTRAINT compliance_exceptions_status_check CHECK (status IN ('open','in_progress','submitted','closed'));
ALTER TABLE compliance_exceptions ADD COLUMN IF NOT EXISTS submitted_note TEXT;
ALTER TABLE compliance_exceptions ADD COLUMN IF NOT EXISTS submitted_by UUID;
ALTER TABLE compliance_exceptions ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
ALTER TABLE compliance_exceptions ADD COLUMN IF NOT EXISTS review_note TEXT;
CREATE TABLE IF NOT EXISTS asset_renewals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id), previous_expiry DATE, new_expiry DATE NOT NULL,
  reference TEXT, notes TEXT, renewed_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE assets ADD COLUMN IF NOT EXISTS legal_hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS legal_hold_reason TEXT;
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS classification TEXT NOT NULL DEFAULT 'internal';
ALTER TABLE evidence ADD COLUMN IF NOT EXISTS external_url TEXT;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS snooze_reason TEXT;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS assignee_id UUID;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS assigned_note TEXT;
ALTER TABLE alerts ADD COLUMN IF NOT EXISTS digested_at TIMESTAMPTZ;
ALTER TABLE notification_prefs ADD COLUMN IF NOT EXISTS digest BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS spare_parts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), sku TEXT NOT NULL, name TEXT NOT NULL, org_unit_id UUID NOT NULL REFERENCES org_units(id),
  quantity NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (quantity >= 0), unit TEXT NOT NULL DEFAULT 'each', reorder_level NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (reorder_level >= 0),
  location TEXT, low_since TIMESTAMPTZ, active BOOLEAN NOT NULL DEFAULT true, created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (org_unit_id, sku)
);
CREATE TABLE IF NOT EXISTS spare_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), part_id UUID NOT NULL REFERENCES spare_parts(id), kind TEXT NOT NULL CHECK (kind IN ('receive','issue','adjust')),
  quantity NUMERIC(12,2) NOT NULL, balance NUMERIC(12,2) NOT NULL, reason TEXT, asset_id UUID REFERENCES assets(id), work_order_id UUID REFERENCES work_orders(id),
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS asset_spares (asset_id UUID NOT NULL REFERENCES assets(id), part_id UUID NOT NULL REFERENCES spare_parts(id), qty_per NUMERIC(8,2) NOT NULL DEFAULT 1, PRIMARY KEY (asset_id, part_id));
ALTER TABLE assets ADD COLUMN IF NOT EXISTS warranty_end DATE;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS warranty_provider TEXT;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS warranty_ref TEXT;
CREATE TABLE IF NOT EXISTS storage_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_unit_id UUID NOT NULL REFERENCES org_units(id), hazard_tag TEXT NOT NULL, max_quantity NUMERIC(14,3) NOT NULL CHECK (max_quantity > 0), unit TEXT NOT NULL,
  enforce BOOLEAN NOT NULL DEFAULT false, note TEXT, updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (org_unit_id, hazard_tag)
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, client_id TEXT NOT NULL UNIQUE, secret_hash TEXT NOT NULL, service_user_id UUID NOT NULL REFERENCES users(id),
  scope_unit_id UUID NOT NULL REFERENCES org_units(id), expires_at DATE, active BOOLEAN NOT NULL DEFAULT true, last_used_at TIMESTAMPTZ, created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE import_batches DROP CONSTRAINT IF EXISTS import_batches_kind_check;
ALTER TABLE import_batches ADD CONSTRAINT import_batches_kind_check CHECK (kind IN ('users','assets','org'));
CREATE TABLE IF NOT EXISTS country_settings (
  country_id UUID PRIMARY KEY REFERENCES org_units(id),
  date_format TEXT NOT NULL DEFAULT 'DD MMM YYYY', currency TEXT NOT NULL DEFAULT 'USD', language TEXT NOT NULL DEFAULT 'en',
  updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS category_overlays (
  country_id UUID NOT NULL REFERENCES org_units(id), category_id TEXT NOT NULL REFERENCES categories(id),
  extra_fields JSONB NOT NULL DEFAULT '[]', extra_obligations JSONB NOT NULL DEFAULT '[]',
  updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY (country_id, category_id)
);
CREATE TABLE IF NOT EXISTS saved_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id), name TEXT NOT NULL, screen TEXT NOT NULL DEFAULT 'assets',
  config JSONB NOT NULL, shared BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (user_id, screen, name)
);
CREATE TABLE IF NOT EXISTS upload_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id), asset_id UUID, purpose TEXT NOT NULL DEFAULT 'asset',
  name TEXT NOT NULL, total_size INT NOT NULL, chunk_size INT NOT NULL, sha256 TEXT, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','aborted','expired')),
  file_id UUID, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS upload_chunks (
  session_id UUID NOT NULL REFERENCES upload_sessions(id) ON DELETE CASCADE, idx INT NOT NULL, size INT NOT NULL, data BYTEA NOT NULL, PRIMARY KEY (session_id, idx)
);
CREATE TABLE IF NOT EXISTS export_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id), kind TEXT NOT NULL DEFAULT 'report', report_id TEXT NOT NULL,
  params JSONB NOT NULL DEFAULT '{}', format TEXT NOT NULL DEFAULT 'csv', state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','failed')),
  file_id UUID, row_count INT, error TEXT, token_hash TEXT, link_expires_at TIMESTAMPTZ, downloads INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS feature_flags (
  key TEXT PRIMARY KEY, description TEXT NOT NULL DEFAULT '', enabled BOOLEAN NOT NULL DEFAULT false,
  country_ids JSONB NOT NULL DEFAULT '[]', roles JSONB NOT NULL DEFAULT '[]', updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE sync_transactions ADD COLUMN IF NOT EXISTS user_agent TEXT;
ALTER TABLE role_assignments ADD COLUMN IF NOT EXISTS delegation_id UUID;
CREATE TABLE IF NOT EXISTS delegations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), from_user UUID NOT NULL REFERENCES users(id), to_user UUID NOT NULL REFERENCES users(id),
  role TEXT NOT NULL, scope_unit_id UUID NOT NULL REFERENCES org_units(id), starts_on DATE NOT NULL, ends_on DATE NOT NULL, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','ended')), revoked_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS saml_assertions (id TEXT PRIMARY KEY, expires_at TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS login_throttle (key TEXT PRIMARY KEY, failures INT NOT NULL DEFAULT 0, until TIMESTAMPTZ NOT NULL);
CREATE TABLE IF NOT EXISTS audit_seals (
  id BIGSERIAL PRIMARY KEY, from_id BIGINT NOT NULL, to_id BIGINT NOT NULL, event_count INT NOT NULL,
  range_hash TEXT NOT NULL, prev_hash TEXT NOT NULL, hash TEXT NOT NULL, sealed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION seal_immutable() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION 'audit_seals is append-only'; END; $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS seal_no_update ON audit_seals;
CREATE TRIGGER seal_no_update BEFORE UPDATE OR DELETE ON audit_seals FOR EACH ROW EXECUTE FUNCTION seal_immutable();
CREATE TABLE IF NOT EXISTS access_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, scope_unit_id UUID NOT NULL REFERENCES org_units(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')), due_date DATE NOT NULL,
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), closed_at TIMESTAMPTZ, closed_by UUID
);
CREATE TABLE IF NOT EXISTS access_review_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), review_id UUID NOT NULL REFERENCES access_reviews(id) ON DELETE CASCADE,
  assignment_id UUID NOT NULL, user_id UUID NOT NULL REFERENCES users(id), role TEXT NOT NULL, scope_unit_id UUID NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending','keep','revoke')), decided_by UUID, decided_at TIMESTAMPTZ, note TEXT,
  applied BOOLEAN NOT NULL DEFAULT false
);
-- Indexes for large data volumes (hundreds of thousands of assets, millions of audit events)
CREATE INDEX IF NOT EXISTS assets_category ON assets(category);
CREATE INDEX IF NOT EXISTS assets_lifecycle ON assets(lifecycle, org_unit_id);
CREATE INDEX IF NOT EXISTS assets_custodian ON assets(custodian_id);
CREATE INDEX IF NOT EXISTS assets_owner ON assets(owner_id);
CREATE INDEX IF NOT EXISTS assets_compliance ON assets(compliance, org_unit_id);
CREATE INDEX IF NOT EXISTS assets_created ON assets(created_at DESC);
CREATE INDEX IF NOT EXISTS alerts_recipient ON alerts(recipient_id, state);
CREATE INDEX IF NOT EXISTS alerts_asset ON alerts(asset_id);
CREATE INDEX IF NOT EXISTS audit_at ON audit_events(at DESC);
CREATE INDEX IF NOT EXISTS audit_object ON audit_events(object_type, object_id);
CREATE INDEX IF NOT EXISTS audit_actor ON audit_events(actor_id);
CREATE INDEX IF NOT EXISTS audit_unit ON audit_events(unit_id);
CREATE INDEX IF NOT EXISTS notifications_due ON notifications(state, next_attempt_at);
CREATE INDEX IF NOT EXISTS wo_status_due ON work_orders(status, due_date);
CREATE INDEX IF NOT EXISTS wo_asset ON work_orders(asset_id);
CREATE INDEX IF NOT EXISTS plans_due ON maintenance_plans(active, next_due);
CREATE INDEX IF NOT EXISTS roles_user ON role_assignments(user_id);
CREATE INDEX IF NOT EXISTS roles_scope ON role_assignments(scope_unit_id);
CREATE INDEX IF NOT EXISTS custody_asset ON custody_records(asset_id);
CREATE INDEX IF NOT EXISTS evidence_asset ON evidence(asset_id);
CREATE INDEX IF NOT EXISTS work_records_asset ON work_records(asset_id);
CREATE INDEX IF NOT EXISTS chem_tx_asset ON chemical_transactions(asset_id, at DESC);
CREATE INDEX IF NOT EXISTS sync_user_state ON sync_transactions(user_id, state);
CREATE INDEX IF NOT EXISTS org_parent ON org_units(parent_id);
CREATE INDEX IF NOT EXISTS obligations_asset ON obligations(asset_id);
CREATE INDEX IF NOT EXISTS webhook_due ON webhook_deliveries(state, next_attempt_at);
CREATE INDEX IF NOT EXISTS review_items_review ON access_review_items(review_id);

-- Multi-client: each client (portal) is an Oil and gas or FMCG company with its own organisation tree. Nothing is shared between clients.
CREATE TABLE IF NOT EXISTS clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
  sector TEXT NOT NULL CHECK (sector IN ('oil_gas','fmcg','manufacturing')), root_unit_id UUID,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')), created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE org_units ADD COLUMN IF NOT EXISTS client_id UUID;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS client_id UUID;
ALTER TABLE categories ADD COLUMN IF NOT EXISTS sector TEXT;
ALTER TABLE webhooks ADD COLUMN IF NOT EXISTS client_id UUID;
CREATE INDEX IF NOT EXISTS org_units_client ON org_units(client_id);
ALTER TABLE org_units DROP CONSTRAINT IF EXISTS org_units_type_check;
ALTER TABLE chemical_transactions DROP CONSTRAINT IF EXISTS chemical_transactions_type_check;
ALTER TABLE disposals ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'disposal';
ALTER TABLE disposals ADD COLUMN IF NOT EXISTS medium TEXT;
ALTER TABLE disposals ADD COLUMN IF NOT EXISTS destination TEXT;
ALTER TABLE disposals ADD COLUMN IF NOT EXISTS carrier TEXT;
CREATE TABLE IF NOT EXISTS org_types (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), client_id UUID NOT NULL, code TEXT NOT NULL, label TEXT NOT NULL, level NUMERIC NOT NULL,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE (client_id, code)
);
CREATE TABLE IF NOT EXISTS licence_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_unit_id UUID NOT NULL REFERENCES org_units(id), asset_id UUID REFERENCES assets(id),
  category TEXT NOT NULL DEFAULT 'licence', licence_class TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'new', title TEXT NOT NULL, authority TEXT, licence_number TEXT,
  related_asset_id UUID, amount NUMERIC(14,2) NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'NGN', stage TEXT NOT NULL DEFAULT 'requested'
    CHECK (stage IN ('requested','approved','rejected','uploaded','completed','cancelled')),
  evaluation_date DATE, evaluation_status TEXT NOT NULL DEFAULT 'not_scheduled' CHECK (evaluation_status IN ('passed','failed','scheduled','not_scheduled')),
  licence_status TEXT NOT NULL DEFAULT 'pending', requested_by UUID NOT NULL, reason TEXT, decided_by UUID, decided_at TIMESTAMPTZ, decision_comment TEXT,
  uploaded_by UUID, uploaded_at TIMESTAMPTZ, file_id UUID, issue_date DATE, expiry_date DATE,
  review_state TEXT CHECK (review_state IN ('pending','accepted','auto_accepted','rereview','reupload')), review_due DATE, reviewed_by UUID, reviewed_at TIMESTAMPTZ, review_note TEXT,
  last_reminder_on DATE, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS licence_requests_unit ON licence_requests(org_unit_id, stage);
CREATE TABLE IF NOT EXISTS licence_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), request_id UUID NOT NULL REFERENCES licence_requests(id) ON DELETE CASCADE, at TIMESTAMPTZ NOT NULL DEFAULT now(),
  actor_id UUID, event TEXT NOT NULL, note TEXT
);
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'read';
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS default_role TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS external_source TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS users_external ON users(external_source, external_id) WHERE external_id IS NOT NULL;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS external_ref TEXT;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS external_source TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS assets_external ON assets(external_source, external_ref) WHERE external_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS asset_readings (
  id BIGSERIAL PRIMARY KEY, asset_id UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE, metric TEXT NOT NULL, value NUMERIC NOT NULL, unit TEXT, at TIMESTAMPTZ NOT NULL DEFAULT now(), source TEXT
);
CREATE INDEX IF NOT EXISTS asset_readings_lookup ON asset_readings(asset_id, metric, at DESC);
CREATE TABLE IF NOT EXISTS ingest_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), key_id UUID, kind TEXT NOT NULL, received INT NOT NULL DEFAULT 0, created INT NOT NULL DEFAULT 0, updated INT NOT NULL DEFAULT 0, failed INT NOT NULL DEFAULT 0,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb, at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE assets ADD COLUMN IF NOT EXISTS cost NUMERIC;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS acquired_on DATE;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS dep_method TEXT;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS dep_years NUMERIC;
ALTER TABLE assets ADD COLUMN IF NOT EXISTS dep_rate NUMERIC;
CREATE TABLE IF NOT EXISTS asset_fines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_id UUID NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  amount NUMERIC NOT NULL CHECK (amount >= 0), authority TEXT, reason TEXT NOT NULL, issued_on DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid','paid','waived','disputed')), paid_on DATE, reference TEXT,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS asset_fines_asset ON asset_fines(asset_id);

ALTER TABLE clients DROP CONSTRAINT IF EXISTS clients_sector_check;
ALTER TABLE clients ADD CONSTRAINT clients_sector_check CHECK (sector IN ('oil_gas','fmcg','manufacturing'));
`;
