ALTER TABLE "notifications"
  ADD COLUMN "source_event_id" UUID;

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_source_event_id_fkey"
  FOREIGN KEY ("source_event_id") REFERENCES "outbox_events"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE UNIQUE INDEX "notifications_source_event_id_key"
  ON "notifications" ("source_event_id");
