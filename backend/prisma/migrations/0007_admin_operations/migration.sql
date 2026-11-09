CREATE TABLE "cancellation_policies" (
  "id" UUID NOT NULL,
  "key" VARCHAR(60) NOT NULL,
  "customer_before_start_percent" INTEGER NOT NULL,
  "customer_after_start_percent" INTEGER NOT NULL,
  "provider_no_show_percent" INTEGER NOT NULL,
  "updated_by_id" UUID NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "cancellation_policies_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "cancellation_policies_key_key" UNIQUE ("key"),
  CONSTRAINT "cancellation_policies_updated_by_id_fkey"
    FOREIGN KEY ("updated_by_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "cancellation_policies_percent_check"
    CHECK (
      "customer_before_start_percent" BETWEEN 0 AND 100
      AND "customer_after_start_percent" BETWEEN 0 AND 100
      AND "provider_no_show_percent" BETWEEN 0 AND 100
    )
);
