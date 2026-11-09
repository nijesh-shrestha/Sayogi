CREATE TYPE "DispatchOfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'REJECTED', 'EXPIRED');

ALTER TABLE "bookings"
  ALTER COLUMN "provider_account_id" DROP NOT NULL,
  ALTER COLUMN "service_id" DROP NOT NULL;

ALTER TABLE "bookings"
  ADD COLUMN "service_category_id" UUID,
  ADD COLUMN "idempotency_key" VARCHAR(200),
  ADD COLUMN "expires_at" TIMESTAMPTZ(6);

CREATE TABLE "booking_dispatch_offers" (
  "id" UUID NOT NULL,
  "booking_id" UUID NOT NULL,
  "provider_account_id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "status" "DispatchOfferStatus" NOT NULL DEFAULT 'OFFERED',
  "offered_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "responded_at" TIMESTAMPTZ(6),
  CONSTRAINT "booking_dispatch_offers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "bookings_customer_id_idempotency_key_key"
  ON "bookings" ("customer_id", "idempotency_key");

CREATE UNIQUE INDEX "booking_dispatch_offers_booking_id_provider_account_id_key"
  ON "booking_dispatch_offers" ("booking_id", "provider_account_id");

CREATE INDEX "booking_dispatch_offers_provider_account_id_status_idx"
  ON "booking_dispatch_offers" ("provider_account_id", "status");

CREATE INDEX "bookings_service_category_id_idx"
  ON "bookings" ("service_category_id");

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_service_category_id_fkey"
  FOREIGN KEY ("service_category_id") REFERENCES "service_categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "booking_dispatch_offers"
  ADD CONSTRAINT "booking_dispatch_offers_booking_id_fkey"
  FOREIGN KEY ("booking_id") REFERENCES "bookings"("id")
  ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_dispatch_offers_provider_account_id_fkey"
  FOREIGN KEY ("provider_account_id") REFERENCES "provider_accounts"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "booking_dispatch_offers_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
