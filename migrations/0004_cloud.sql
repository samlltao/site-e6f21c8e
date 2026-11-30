-- Cloud separation jobs: a draft is a multipart upload, submit reserves the
-- account's monthly allowance before the provider call, status polls the
-- provider, and the finished stems are delivered from R2 through the Worker.
CREATE TABLE IF NOT EXISTS cloud_jobs (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  state TEXT NOT NULL,
  format TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  duration_seconds INTEGER,
  notice_version TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  upload_id TEXT,
  part_bytes INTEGER NOT NULL DEFAULT 8388608,
  input_token TEXT,
  input_token_expires INTEGER,
  prediction_id TEXT,
  output_voice TEXT,
  output_backing TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS cloud_jobs_active
  ON cloud_jobs(account_id) WHERE state IN ('draft','validating','queued','running');
CREATE TABLE IF NOT EXISTS cloud_parts (
  job_id TEXT NOT NULL,
  part_no INTEGER NOT NULL,
  etag TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (job_id, part_no)
);
CREATE TABLE IF NOT EXISTS cloud_usage (
  account_id TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  used_seconds INTEGER NOT NULL DEFAULT 0,
  reserved_seconds INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, window_start)
);
CREATE TABLE IF NOT EXISTS billing_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
