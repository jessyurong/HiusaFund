-- Hiusa Fund — meeting attendance + configurable loan eligibility rules

-- Settings are append-only versions. The attendance rule fields live on each
-- version so historical snapshots stay intact and treasurers can tune rules.
ALTER TABLE settings
  ADD COLUMN attendance_required_count integer NOT NULL DEFAULT 4,
  ADD COLUMN attendance_window_size    integer NOT NULL DEFAULT 5,
  ADD COLUMN count_late_as_present     boolean NOT NULL DEFAULT false,
  ADD COLUMN count_excused_as_present  boolean NOT NULL DEFAULT false;

ALTER TABLE settings
  ADD CONSTRAINT settings_attendance_window_check
    CHECK (attendance_window_size BETWEEN 1 AND 24),
  ADD CONSTRAINT settings_attendance_required_check
    CHECK (attendance_required_count >= 1 AND attendance_required_count <= attendance_window_size);

-- Multiple saved versions may share an effective date; the latest saved row
-- wins. Keep an index for effective-date lookups.
DROP INDEX IF EXISTS settings_effective_from_key;
CREATE INDEX settings_effective_from_idx ON settings (effective_from, created_at DESC);

-- Monthly meetings (or any meeting date the treasurer records).
CREATE TABLE meetings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_date date NOT NULL UNIQUE,
  title        text NOT NULL DEFAULT 'Monthly meeting',
  notes        text,
  created_by   uuid REFERENCES users(id),
  updated_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meetings_date_idx ON meetings (meeting_date DESC);

-- One attendance row per member per meeting. Missing rows are treated as absent
-- when computing eligibility; clearing a row removes the record.
CREATE TABLE attendance_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  meeting_id  uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  member_id   uuid NOT NULL REFERENCES members(id),
  status      text NOT NULL CHECK (status IN ('present', 'late', 'absent', 'excused')),
  note        text,
  recorded_by uuid REFERENCES users(id),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (meeting_id, member_id)
);
CREATE INDEX attendance_records_member_idx ON attendance_records (member_id);
CREATE INDEX attendance_records_meeting_idx ON attendance_records (meeting_id);
