ALTER TABLE "payments"
  ADD COLUMN "payer_user_id" UUID,
  ADD COLUMN "paid_at" TIMESTAMPTZ(6);

UPDATE "payments" AS payments
SET "payer_user_id" = bookings."customer_id"
FROM "bookings" AS bookings
WHERE payments."booking_id" = bookings."id";

ALTER TABLE "payments"
  ALTER COLUMN "payer_user_id" SET NOT NULL;

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_payer_user_id_fkey"
  FOREIGN KEY ("payer_user_id") REFERENCES "users"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_transactions"
  ADD COLUMN "provider" VARCHAR(80) NOT NULL DEFAULT 'unknown',
  ADD COLUMN "idempotency_key" VARCHAR(180),
  ADD COLUMN "provider_event_id" VARCHAR(180);

CREATE UNIQUE INDEX "payment_transactions_idempotency_key_key"
  ON "payment_transactions" ("idempotency_key");

CREATE UNIQUE INDEX "payment_transactions_provider_event_id_key"
  ON "payment_transactions" ("provider_event_id");
