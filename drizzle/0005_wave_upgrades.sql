CREATE TABLE IF NOT EXISTS campus_notifications (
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
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS campus_notifications_lookup ON campus_notifications (audience, batch_id, user_id, created);
