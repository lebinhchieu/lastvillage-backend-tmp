CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL
);

CREATE TABLE device_credentials (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at BIGINT NOT NULL,
  last_seen_at BIGINT NOT NULL
);
CREATE INDEX device_credentials_account ON device_credentials (account_id);

CREATE TABLE link_codes (
  code_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts (id),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  used_at BIGINT
);
CREATE INDEX link_codes_expires ON link_codes (expires_at);
CREATE INDEX link_codes_account ON link_codes (account_id);

CREATE TABLE saves (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id),
  revision INTEGER NOT NULL,
  blob TEXT NOT NULL,
  client_save_version INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  last_write_id TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);
