-- Pulse256 Cloudflare D1 Schema (Read-Only Monetary Telemetry & Miner Epoch Indexer)

CREATE TABLE IF NOT EXISTS indexer_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  captured_at INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  circulating_supply TEXT NOT NULL,
  total_burned TEXT NOT NULL,
  effective_cap TEXT NOT NULL,
  remaining_reserve TEXT NOT NULL,
  miner_supply TEXT NOT NULL,
  miner_count INTEGER NOT NULL,
  active_nodes INTEGER NOT NULL,
  dormant_nodes INTEGER NOT NULL,
  avg_streak_bps INTEGER NOT NULL,
  exit_tax_bps INTEGER NOT NULL,
  min_miner_hold TEXT NOT NULL,
  daily_emission TEXT NOT NULL,
  daily_fee_reward TEXT NOT NULL,
  burned_today TEXT NOT NULL,
  net_miner_inflow_today TEXT NOT NULL,
  pending_next_fee_pool TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_telemetry_captured ON telemetry_snapshots(captured_at DESC);

CREATE TABLE IF NOT EXISTS epoch_history (
  epoch INTEGER PRIMARY KEY,
  recorded_at INTEGER NOT NULL,
  circulating_supply TEXT NOT NULL,
  miner_supply TEXT NOT NULL,
  liquid_supply TEXT NOT NULL,
  total_burned TEXT NOT NULL,
  daily_emission TEXT NOT NULL,
  daily_burned TEXT NOT NULL,
  fee_reward TEXT NOT NULL,
  active_nodes INTEGER NOT NULL,
  dormant_nodes INTEGER NOT NULL,
  avg_streak_bps INTEGER NOT NULL,
  exit_tax_bps INTEGER NOT NULL,
  net_miner_inflow TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS miner_epochs (
  miner_id INTEGER NOT NULL,
  epoch INTEGER NOT NULL,
  miner_address TEXT NOT NULL,
  weight TEXT NOT NULL,
  streak INTEGER NOT NULL,
  claimed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (miner_id, epoch)
);

CREATE INDEX IF NOT EXISTS idx_miner_epochs_unclaimed ON miner_epochs(miner_id, claimed);
