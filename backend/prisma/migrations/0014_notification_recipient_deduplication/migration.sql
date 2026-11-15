DROP INDEX IF EXISTS "notifications_source_event_id_key";

CREATE UNIQUE INDEX "notifications_source_event_id_user_id_key"
  ON "notifications" ("source_event_id", "user_id");
