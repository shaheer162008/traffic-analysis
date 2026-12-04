-- ============================================================================
-- Vehicle Tracking schema v2 (FRESH database). Idempotent: safe to re-run.
-- Owner: pipeline_1 (source of truth). pipeline_2 and the frontend only read it
-- (pipeline_2 also updates analysis columns of events).
-- Supervisor configuration limit: 50 cameras per instance; this is not a GPU capacity guarantee.
-- events is partitioned by month; size indexes for the deployed event rate.
-- ============================================================================

-- 1. CAMERAS (source of truth for what pipeline_1 runs)
CREATE TABLE IF NOT EXISTS cameras (
  camera_id     TEXT PRIMARY KEY,
  name          TEXT,
  location      TEXT,
  node_id       TEXT,
  pipeline_id   INTEGER     NOT NULL DEFAULT 1 CHECK (pipeline_id > 0),
  instance_id   INTEGER     NOT NULL DEFAULT 1 CHECK (instance_id > 0),
  source_type   TEXT        NOT NULL DEFAULT 'rtsp' CHECK (source_type IN ('rtsp', 'file')),
  rtsp_url      TEXT,                       -- may contain user:pass; never log/return unmasked
  file_name     TEXT,                       -- when source_type = 'file'
  loop_file     BOOLEAN     NOT NULL DEFAULT FALSE,
  plate_format  TEXT        NOT NULL DEFAULT 'GENERAL',
  target_fps    REAL,
  save_annotated_video BOOLEAN NOT NULL DEFAULT FALSE,
  enabled       BOOLEAN     NOT NULL DEFAULT FALSE,
  is_active     BOOLEAN     NOT NULL DEFAULT TRUE,   -- soft-delete flag (hide from UI, keep history)
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT cameras_source_ok CHECK (
    (source_type = 'rtsp' AND rtsp_url IS NOT NULL) OR
    (source_type = 'file' AND file_name IS NOT NULL) OR
    enabled = FALSE)
);

ALTER TABLE cameras ADD COLUMN IF NOT EXISTS pipeline_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS instance_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS save_annotated_video BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS idx_cameras_assignment
    ON cameras (pipeline_id, instance_id, enabled, is_active, camera_id);

-- Normalize legacy camera settings and restrict future values to GENERAL.
ALTER TABLE cameras DROP CONSTRAINT IF EXISTS cameras_plate_format_check;
UPDATE cameras SET plate_format = 'GENERAL' WHERE plate_format <> 'GENERAL';
ALTER TABLE cameras ADD CONSTRAINT cameras_plate_format_check CHECK (plate_format = 'GENERAL');

-- 2. CAMERA STATUS (heartbeat written by pipeline_1 every ~10 s; read by the frontend)
CREATE TABLE IF NOT EXISTS camera_status (
  camera_id     TEXT PRIMARY KEY REFERENCES cameras(camera_id) ON DELETE CASCADE,
  state         TEXT        NOT NULL DEFAULT 'stopped' CHECK (state IN ('starting', 'running', 'stopped', 'error', 'reconnecting')),
  fps           REAL,
  frames        BIGINT      NOT NULL DEFAULT 0,
  events        BIGINT      NOT NULL DEFAULT 0,
  dropped_frames BIGINT     NOT NULL DEFAULT 0,
  restarts      INTEGER     NOT NULL DEFAULT 0,
  last_frame_at TIMESTAMPTZ,
  last_error    TEXT,                       -- must already be masked (no passwords)
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. RUNS (one row per worker run: proof of completeness)
CREATE TABLE IF NOT EXISTS runs (
  run_id          TEXT PRIMARY KEY,
  camera_id       TEXT,
  source          TEXT,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ,
  frames          BIGINT,
  fps             REAL,
  tracks_seen     INTEGER,
  events_emitted  INTEGER,
  status          TEXT NOT NULL DEFAULT 'running'
);
CREATE INDEX IF NOT EXISTS idx_runs_camera_started ON runs (camera_id, started_at DESC);

-- 4. SETTINGS (runtime config shared by all components)
CREATE TABLE IF NOT EXISTS settings (
  key         TEXT PRIMARY KEY,
  value       JSONB       NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- defaults (never overwrite what the user changed)
INSERT INTO settings (key, value) VALUES
  ('storage',             '"local"'),
  ('snapshot_dir',        'null'),          -- absolute path; null = pipeline default
  ('ws_port',             '8765'),
  ('snapshot_retention_days', 'null'),      -- null = keep forever
  ('min_free_disk_gb',    '5')
ON CONFLICT (key) DO NOTHING;

-- 5. EVENTS (one row per vehicle), partitioned by month on event_time.
--    The partition key must be part of the primary key. event_id embeds the date
--    (YYYYMMDD_XXXXXXXX) so it is unique in practice; idx_events_event_id makes lookups by id fast.
CREATE TABLE IF NOT EXISTS events (
  event_id                    TEXT        NOT NULL CHECK (event_id ~ '^[0-9]{8}_[0-9A-Z]{8}$'),
  camera_id                   TEXT        NOT NULL,
  event_time                  TIMESTAMPTZ NOT NULL,
  event_date                  DATE        NOT NULL,
  vehicle_type                TEXT        NOT NULL CHECK (vehicle_type IN ('car', 'rickshaw', 'htv', 'van', 'pickup', 'bike', 'bus', 'truck')),
  number_plate                TEXT,
  number_plate_confidence     REAL,
  plate_detection_confidence  REAL,
  snapshot_vehicle            TEXT        NOT NULL,
  snapshot_number_plate       TEXT,
  snapshot_context            TEXT,
  plate_status                TEXT        NOT NULL DEFAULT 'not_assessable'
                                           CHECK (plate_status IN ('read', 'detected_unreadable', 'no_plate_found', 'not_assessable')),
  storage                     TEXT        NOT NULL DEFAULT 'local' CHECK (storage IN ('local', 's3')),
  s3_bucket                   TEXT,
  vehicle_key                 TEXT,
  plate_key                   TEXT,
  context_key                 TEXT,
  run_id                      TEXT REFERENCES runs(run_id) ON DELETE SET NULL,
  -- derived (cheap to index/search)
  has_plate                   BOOLEAN GENERATED ALWAYS AS (number_plate IS NOT NULL) STORED,
  plate_norm                  TEXT GENERATED ALWAYS AS (upper(regexp_replace(number_plate, '[^A-Za-z0-9]', '', 'g'))) STORED,
  -- pipeline_2 results
  analysis_status             TEXT        NOT NULL DEFAULT 'pending' CHECK (analysis_status IN ('pending', 'processing', 'done', 'failed')),
  analysis_stage              TEXT        NOT NULL DEFAULT 'pending',
  analysis                    JSONB,
  analysis_updated_at         TIMESTAMPTZ,
  analysis_error              TEXT,
  analysis_attempts           INTEGER     NOT NULL DEFAULT 0,
  make                        TEXT GENERATED ALWAYS AS (analysis ->> 'make') STORED,
  model                       TEXT GENERATED ALWAYS AS (analysis ->> 'model') STORED,
  colour                      TEXT GENERATED ALWAYS AS (COALESCE(analysis ->> 'colour', analysis ->> 'color')) STORED,
  damage                      TEXT GENERATED ALWAYS AS (analysis ->> 'damage') STORED,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_time, event_id)
) PARTITION BY RANGE (event_time);

ALTER TABLE events ADD COLUMN IF NOT EXISTS analysis_stage TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE events ADD COLUMN IF NOT EXISTS snapshot_context TEXT;
ALTER TABLE events ADD COLUMN IF NOT EXISTS plate_status TEXT NOT NULL DEFAULT 'not_assessable';
ALTER TABLE events ADD COLUMN IF NOT EXISTS context_key TEXT;
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_vehicle_type_check;
ALTER TABLE events ADD CONSTRAINT events_vehicle_type_check
  CHECK (vehicle_type IN ('car', 'rickshaw', 'htv', 'van', 'pickup', 'bike', 'bus', 'truck'));
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_plate_status_check;
ALTER TABLE events ADD CONSTRAINT events_plate_status_check
  CHECK (plate_status IN ('read', 'detected_unreadable', 'no_plate_found', 'not_assessable'));
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_analysis_stage_check;
ALTER TABLE events ADD CONSTRAINT events_analysis_stage_check
  CHECK (analysis_stage IN ('pending', 'color', 'make_model', 'damage'));

COMMENT ON COLUMN events.analysis_updated_at IS
  'Updated on claim, completion, and failure; stale processing rows may be reclaimed after the Pipeline 2 lease.';

CREATE INDEX IF NOT EXISTS idx_events_event_id   ON events (event_id);
CREATE INDEX IF NOT EXISTS idx_events_cam_time   ON events (camera_id, event_time DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_time  ON events (vehicle_type, event_time DESC);
CREATE INDEX IF NOT EXISTS idx_events_plate_norm ON events (plate_norm, event_time DESC) WHERE plate_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_pending    ON events (created_at) WHERE analysis_status IN ('pending', 'processing');
CREATE INDEX IF NOT EXISTS idx_events_colour     ON events (colour, event_time DESC) WHERE colour IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_make       ON events (make, event_time DESC) WHERE make IS NOT NULL;

-- Catch-all so an out-of-range event_time never breaks an insert.
CREATE TABLE IF NOT EXISTS events_default PARTITION OF events DEFAULT;

-- 6. Partition manager: call at startup and once a day. Creates month partitions
--    from (this month - back) to (this month + ahead).
CREATE OR REPLACE FUNCTION ensure_event_partitions(ahead INT DEFAULT 2, back INT DEFAULT 1)
RETURNS INT LANGUAGE plpgsql AS $$
DECLARE
  m DATE;
  made INT := 0;
  part TEXT;
BEGIN
  FOR i IN -back .. ahead LOOP
    m := (date_trunc('month', now() AT TIME ZONE 'UTC') + make_interval(months => i))::date;
    part := 'events_' || to_char(m, 'YYYY_MM');
    IF to_regclass('public.' || part) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE %I PARTITION OF events FOR VALUES FROM (%L) TO (%L)',
        part, m::timestamptz, (m + INTERVAL '1 month')::timestamptz);
      made := made + 1;
    END IF;
  END LOOP;
  RETURN made;
END $$;

SELECT ensure_event_partitions(2, 1);

-- 7. Live notifications (LISTEN events_changed / cameras_changed)
CREATE OR REPLACE FUNCTION notify_events_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('events_changed', json_build_object('event_id', NEW.event_id, 'op', TG_OP)::text);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_events_notify ON events;
CREATE TRIGGER trg_events_notify AFTER INSERT OR UPDATE ON events
  FOR EACH ROW EXECUTE FUNCTION notify_events_changed();

CREATE OR REPLACE FUNCTION notify_cameras_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_cameras_touch ON cameras;
CREATE TRIGGER trg_cameras_touch BEFORE UPDATE ON cameras
  FOR EACH ROW EXECUTE FUNCTION notify_cameras_changed();

CREATE OR REPLACE FUNCTION notify_cameras_after() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('cameras_changed', COALESCE(NEW.camera_id, OLD.camera_id));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_cameras_notify ON cameras;
CREATE TRIGGER trg_cameras_notify AFTER INSERT OR UPDATE OR DELETE ON cameras
  FOR EACH ROW EXECUTE FUNCTION notify_cameras_after();

-- 8. Dashboard view (frontend + pipeline_2 read this; keep column names stable)
CREATE OR REPLACE VIEW v_events_dashboard AS
SELECT
  e.event_id, e.event_time, e.camera_id, e.number_plate,
  e.number_plate_confidence, e.plate_detection_confidence, e.vehicle_type, e.has_plate,
  e.plate_key, e.vehicle_key, e.s3_bucket, e.run_id, e.analysis_status,
  e.make, e.model, e.colour, e.storage, e.damage, e.analysis_stage, e.plate_status
FROM events e;

-- 9. Optional trigram search on plates (needs pg_trgm; skipped silently if unavailable)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
  CREATE INDEX IF NOT EXISTS idx_events_plate_trgm ON events USING gin (plate_norm gin_trgm_ops) WHERE plate_norm IS NOT NULL;
EXCEPTION WHEN others THEN
  RAISE NOTICE 'pg_trgm not available, skipping trigram index';
END $$;