-- Rebuilt tool database. Prototype, not for client use.
-- Every firm-owned table carries firm_id; nothing is shared across firms except the firms table itself.
CREATE TABLE IF NOT EXISTS firms (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',          -- provider wording, product name, disclosures, approval rules
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL REFERENCES firms(id),
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,                           -- admin | analyst | viewer
  pw_hash TEXT,                                 -- null when the firm signs in through its own SSO (later)
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  firm_id TEXT NOT NULL REFERENCES firms(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL REFERENCES firms(id),
  name TEXT NOT NULL,
  prefix TEXT NOT NULL UNIQUE,                  -- shown to people; the secret is only ever stored hashed
  key_hash TEXT NOT NULL,
  role TEXT NOT NULL,                           -- what the calling system may do: analyst | viewer
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

-- Client-side records: the organization (kind 'client') and its portfolio proposal and holdings (kind 'proposal').
CREATE TABLE IF NOT EXISTS records (
  firm_id TEXT NOT NULL REFERENCES firms(id),
  kind TEXT NOT NULL,
  rkey TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',        -- manual | upload:<connector> | feed:<connector>
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  deleted_at TEXT,
  PRIMARY KEY (firm_id, kind, rkey)
);

-- Every saved version, so a run can always be traced to the exact inputs it used.
CREATE TABLE IF NOT EXISTS record_versions (
  firm_id TEXT NOT NULL REFERENCES firms(id),
  kind TEXT NOT NULL,
  rkey TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  source TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  PRIMARY KEY (firm_id, kind, rkey, version)
);

-- Firm market and product data (capital market assumptions, blends, fallback portfolios, pension set, cash yield …).
-- Drafts are uploaded, checked and approved; runs use the newest approved version of each kind and record it.
CREATE TABLE IF NOT EXISTS firm_data (
  firm_id TEXT NOT NULL REFERENCES firms(id),
  kind TEXT NOT NULL,
  version INTEGER NOT NULL,
  status TEXT NOT NULL,                         -- draft | approved | rejected
  data TEXT NOT NULL,
  checks TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL DEFAULT 'manual',
  as_of TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  PRIMARY KEY (firm_id, kind, version)
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL REFERENCES firms(id),
  rkey TEXT NOT NULL,
  type TEXT NOT NULL,                           -- forecast | headline | montecarlo | pension | veba | insurance
  inputs TEXT NOT NULL,                         -- settings, overrides, and the record + firm-data versions used
  result TEXT NOT NULL,
  engine_version TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_client ON runs (firm_id, rkey, created_at);

CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  firm_id TEXT NOT NULL REFERENCES firms(id),
  connector TEXT NOT NULL,
  status TEXT NOT NULL,                         -- applied | rejected
  summary TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Who did what, when. Never updated or deleted by the application.
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  firm_id TEXT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_by_firm ON audit_log (firm_id, at);
