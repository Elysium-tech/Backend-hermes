CREATE TABLE IF NOT EXISTS "ChannelCategory" (
  "id" TEXT NOT NULL,
  "guildId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "icon" TEXT,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "ChannelCategory_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ChannelCategory_guildId_position_idx" ON "ChannelCategory"("guildId", "position");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ChannelCategory_guildId_fkey'
  ) THEN
    ALTER TABLE "ChannelCategory"
      ADD CONSTRAINT "ChannelCategory_guildId_fkey"
      FOREIGN KEY ("guildId") REFERENCES "Guild"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

ALTER TABLE "Channel" ADD COLUMN IF NOT EXISTS "categoryId" TEXT;

CREATE INDEX IF NOT EXISTS "Channel_categoryId_idx" ON "Channel"("categoryId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'Channel_categoryId_fkey'
  ) THEN
    ALTER TABLE "Channel"
      ADD CONSTRAINT "Channel_categoryId_fkey"
      FOREIGN KEY ("categoryId") REFERENCES "ChannelCategory"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Cria a categoria padrão "Canais" para servidores existentes e agrupa os canais atuais nela.
INSERT INTO "ChannelCategory" ("id", "guildId", "name", "icon", "position", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, g."id", 'Canais', NULL, 0, NOW(), NOW()
FROM "Guild" g
WHERE NOT EXISTS (
  SELECT 1 FROM "ChannelCategory" c WHERE c."guildId" = g."id"
);

UPDATE "Channel" ch
SET "categoryId" = c."id"
FROM "ChannelCategory" c
WHERE ch."guildId" = c."guildId"
  AND ch."categoryId" IS NULL;
