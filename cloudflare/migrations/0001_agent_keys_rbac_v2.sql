-- SARN Memory — Migration 0001: Add RBAC v2 columns to existing agent_keys table.
-- Preserves all existing rows, digests, scopes, expirations, revocations, and replacement chains.
-- Existing legacy keys keep role_preset = NULL and policy_version = 1 (no silent privilege elevation).

ALTER TABLE agent_keys ADD COLUMN role_preset TEXT CHECK(role_preset IS NULL OR role_preset IN ('L1','L2','L3','L4'));
ALTER TABLE agent_keys ADD COLUMN capabilities_json TEXT;
ALTER TABLE agent_keys ADD COLUMN allowed_prefixes_json TEXT;
ALTER TABLE agent_keys ADD COLUMN policy_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agent_keys ADD COLUMN label TEXT;
ALTER TABLE agent_keys ADD COLUMN owner_label TEXT;
