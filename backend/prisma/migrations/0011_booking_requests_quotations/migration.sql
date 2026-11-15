CREATE TYPE "BookingRequestStatus" AS ENUM ('OPEN', 'QUOTATION_ACCEPTED', 'CANCELLED', 'EXPIRED');
CREATE TYPE "QuotationStatus" AS ENUM ('SUBMITTED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'EXPIRED');

CREATE TABLE "booking_requests" (
  "id" UUID NOT NULL,
  "customer_id" UUID NOT NULL,
  "service_id" UUID,
  "category_id" UUID,
  "address_id" UUID NOT NULL,
  "description" TEXT NOT NULL,
  "preferred_at" TIMESTAMPTZ(6),
  "attachment_ids" JSONB NOT NULL DEFAULT '[]',
  "status" "BookingRequestStatus" NOT NULL DEFAULT 'OPEN',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "booking_requests_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotations" (
  "id" UUID NOT NULL,
  "booking_request_id" UUID NOT NULL,
  "provider_account_id" UUID NOT NULL,
  "service_id" UUID NOT NULL,
  "subtotal" DECIMAL(12,2) NOT NULL,
  "tax_amount" DECIMAL(12,2) NOT NULL,
  "total_amount" DECIMAL(12,2) NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "scope_description" TEXT NOT NULL,
  "valid_until" TIMESTAMPTZ(6) NOT NULL,
  "scheduled_start_at" TIMESTAMPTZ(6) NOT NULL,
  "scheduled_end_at" TIMESTAMPTZ(6),
  "status" "QuotationStatus" NOT NULL DEFAULT 'SUBMITTED',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "quotations_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "quotation_items" (
  "id" UUID NOT NULL,
  "quotation_id" UUID NOT NULL,
  "description" TEXT NOT NULL,
  "quantity" DECIMAL(12,3) NOT NULL,
  "unit_price" DECIMAL(12,2) NOT NULL,
  "line_total" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "quotation_items_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "bookings" ADD COLUMN "booking_request_id" UUID;
ALTER TABLE "bookings" ADD COLUMN "quotation_id" UUID;

CREATE UNIQUE INDEX "bookings_quotation_id_key" ON "bookings"("quotation_id");
CREATE INDEX "bookings_booking_request_id_idx" ON "bookings"("booking_request_id");
CREATE INDEX "booking_requests_customer_id_created_at_idx" ON "booking_requests"("customer_id", "created_at");
CREATE INDEX "booking_requests_status_created_at_idx" ON "booking_requests"("status", "created_at");
CREATE INDEX "quotations_booking_request_id_status_idx" ON "quotations"("booking_request_id", "status");
CREATE INDEX "quotations_provider_account_id_status_idx" ON "quotations"("provider_account_id", "status");
CREATE INDEX "quotation_items_quotation_id_idx" ON "quotation_items"("quotation_id");

ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_address_id_fkey"
  FOREIGN KEY ("address_id") REFERENCES "addresses"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_booking_request_id_fkey"
  FOREIGN KEY ("booking_request_id") REFERENCES "booking_requests"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_provider_account_id_fkey"
  FOREIGN KEY ("provider_account_id") REFERENCES "provider_accounts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotations" ADD CONSTRAINT "quotations_service_id_fkey"
  FOREIGN KEY ("service_id") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "quotation_items" ADD CONSTRAINT "quotation_items_quotation_id_fkey"
  FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booking_request_id_fkey"
  FOREIGN KEY ("booking_request_id") REFERENCES "booking_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_quotation_id_fkey"
  FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
