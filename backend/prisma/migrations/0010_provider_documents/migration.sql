CREATE TYPE "VerificationDocumentStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

CREATE TABLE "provider_verification_documents" (
  "id" UUID NOT NULL,
  "provider_account_id" UUID NOT NULL,
  "document_type" VARCHAR(80) NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "content_type" VARCHAR(100) NOT NULL,
  "file_size_bytes" INTEGER NOT NULL,
  "storage_key" TEXT NOT NULL,
  "status" "VerificationDocumentStatus" NOT NULL DEFAULT 'PENDING',
  "rejection_reason" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "provider_verification_documents_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "provider_verification_documents_storage_key_key"
  ON "provider_verification_documents"("storage_key");
CREATE INDEX "provider_verification_documents_provider_account_id_status_idx"
  ON "provider_verification_documents"("provider_account_id", "status");

ALTER TABLE "provider_verification_documents"
  ADD CONSTRAINT "provider_verification_documents_provider_account_id_fkey"
  FOREIGN KEY ("provider_account_id") REFERENCES "provider_accounts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
