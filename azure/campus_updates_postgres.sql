\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE :"schema".attempts
  ADD COLUMN IF NOT EXISTS exam_session text,
  ADD COLUMN IF NOT EXISTS exam_seen text,
  ADD COLUMN IF NOT EXISTS interruption text,
  ADD COLUMN IF NOT EXISTS retry_explanation text,
  ADD COLUMN IF NOT EXISTS retry_status text;

ALTER TABLE :"schema".content ADD COLUMN IF NOT EXISTS preview_file_id text;

CREATE UNIQUE INDEX IF NOT EXISTS attempts_exam_session
  ON :"schema".attempts(user_id, test_id, batch_id) WHERE exam_session IS NOT NULL;

CREATE TABLE IF NOT EXISTS :"schema".push_subscriptions (
  endpoint text PRIMARY KEY,
  user_id text NOT NULL REFERENCES :"schema".users(id) ON DELETE CASCADE,
  subscription text NOT NULL
);
CREATE INDEX IF NOT EXISTS push_subscriptions_user
  ON :"schema".push_subscriptions(user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON :"schema".push_subscriptions TO :"app_role";

CREATE TABLE IF NOT EXISTS :"schema".campus_notifications (
  id text PRIMARY KEY NOT NULL,
  audience text NOT NULL,
  user_id text,
  batch_id text,
  course_id text,
  kind text NOT NULL,
  title text NOT NULL,
  body text DEFAULT '' NOT NULL,
  link_tab text DEFAULT '' NOT NULL,
  entity_id text DEFAULT '' NOT NULL,
  created text NOT NULL
);
CREATE INDEX IF NOT EXISTS campus_notifications_lookup
  ON :"schema".campus_notifications(audience, batch_id, user_id, created);

GRANT SELECT, INSERT, UPDATE, DELETE ON :"schema".campus_notifications TO :"app_role";

COMMIT;
