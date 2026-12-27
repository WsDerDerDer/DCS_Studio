-- DCS v2.1 Production Hardening Migration
-- Note: db.rs checks PRAGMA table_info(beats) before executing each ALTER TABLE below
-- so upgrading existing databases and repeated opens are 100% idempotent.

ALTER TABLE beats ADD COLUMN pov_entity_id TEXT;
ALTER TABLE beats ADD COLUMN location_entity_id TEXT;
