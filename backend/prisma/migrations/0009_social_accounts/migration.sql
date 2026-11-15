CREATE TYPE "SocialProvider" AS ENUM ('GOOGLE', 'FACEBOOK');

CREATE TABLE "social_accounts" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "provider" "SocialProvider" NOT NULL,
  "provider_user_id" VARCHAR(255) NOT NULL,
  "email" VARCHAR(320),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "social_accounts_provider_provider_user_id_key"
  ON "social_accounts"("provider", "provider_user_id");
CREATE UNIQUE INDEX "social_accounts_user_id_provider_key"
  ON "social_accounts"("user_id", "provider");
CREATE INDEX "social_accounts_email_idx" ON "social_accounts"("email");

ALTER TABLE "social_accounts"
  ADD CONSTRAINT "social_accounts_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
