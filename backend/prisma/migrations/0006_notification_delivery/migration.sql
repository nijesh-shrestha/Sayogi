ALTER TABLE "notifications"
  ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_error" TEXT,
  ADD COLUMN "sent_at" TIMESTAMPTZ(6);
