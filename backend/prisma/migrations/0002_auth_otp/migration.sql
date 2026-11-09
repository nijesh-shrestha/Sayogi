CREATE TYPE "OtpPurpose" AS ENUM ('SIGN_IN', 'PHONE_VERIFICATION');

CREATE TABLE "otp_challenges" (
  "id" UUID NOT NULL,
  "phone" VARCHAR(30) NOT NULL,
  "purpose" "OtpPurpose" NOT NULL,
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "consumed_at" TIMESTAMPTZ(6),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "user_id" UUID,
  CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "otp_challenges_phone_purpose_created_at_idx"
  ON "otp_challenges" ("phone", "purpose", "created_at");

CREATE INDEX "otp_challenges_expires_at_idx"
  ON "otp_challenges" ("expires_at");

ALTER TABLE "otp_challenges"
  ADD CONSTRAINT "otp_challenges_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
