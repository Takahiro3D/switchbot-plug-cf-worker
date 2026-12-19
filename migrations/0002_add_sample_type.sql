-- Add sample_type to distinguish state-change readings from periodic heartbeats.
ALTER TABLE plug_readings ADD COLUMN sample_type TEXT NOT NULL DEFAULT 'change';
