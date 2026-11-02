-- Holds no account reference: a player number is never freed when an account is deleted.
CREATE TABLE counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE profiles (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id),
  player_number INTEGER NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

-- One identity per account (account_id is the key) and one account per identity (sub_hash is unique).
CREATE TABLE apple_identities (
  account_id TEXT PRIMARY KEY REFERENCES accounts (id),
  sub_hash TEXT NOT NULL UNIQUE,
  linked_at BIGINT NOT NULL
);

-- Backfill: every existing account gets a profile, numbered by (created_at, id).
INSERT INTO profiles (account_id, player_number, display_name, updated_at)
  SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id), '', created_at FROM accounts;
INSERT INTO counters (name, value) VALUES ('player_number', (SELECT COUNT(*) FROM profiles));
