ALTER TABLE attempts ADD COLUMN exam_session text;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN exam_seen text;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN interruption text;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN retry_explanation text;
--> statement-breakpoint
ALTER TABLE attempts ADD COLUMN retry_status text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS attempts_exam_session ON attempts(user_id, test_id, batch_id) WHERE exam_session IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS push_subscriptions (endpoint text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE, subscription text NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);
--> statement-breakpoint
ALTER TABLE content ADD COLUMN preview_file_id text;
