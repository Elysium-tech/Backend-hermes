CREATE TABLE IF NOT EXISTS "MessageAttachment" (
  "id" TEXT NOT NULL,
  "messageId" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "mimeType" TEXT NOT NULL,
  "size" INTEGER NOT NULL,
  "width" INTEGER,
  "height" INTEGER,
  "durationMs" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "MessageAttachment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MessageAttachment_messageId_idx" ON "MessageAttachment"("messageId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'MessageAttachment_messageId_fkey'
  ) THEN
    ALTER TABLE "MessageAttachment"
      ADD CONSTRAINT "MessageAttachment_messageId_fkey"
      FOREIGN KEY ("messageId") REFERENCES "Message"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Limpa URLs externas antigas agora que avatar e ícone de servidor usam upload de arquivo (/media/...).
UPDATE "User" SET "avatarUrl" = NULL WHERE "avatarUrl" IS NOT NULL AND "avatarUrl" NOT LIKE '/media/%';
UPDATE "Guild" SET "iconUrl" = NULL WHERE "iconUrl" IS NOT NULL AND "iconUrl" NOT LIKE '/media/%';
