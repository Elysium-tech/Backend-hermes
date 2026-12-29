-- CreateTable
CREATE TABLE "GuildMember" (
    "id" TEXT NOT NULL,
    "guildId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GuildMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "GuildMember_guildId_userId_key" ON "GuildMember"("guildId", "userId");

-- CreateIndex
CREATE INDEX "GuildMember_userId_idx" ON "GuildMember"("userId");

-- AddForeignKey
ALTER TABLE "GuildMember" ADD CONSTRAINT "GuildMember_guildId_fkey" FOREIGN KEY ("guildId") REFERENCES "Guild"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuildMember" ADD CONSTRAINT "GuildMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill 1: dono do servidor vira OWNER
INSERT INTO "GuildMember" ("id", "guildId", "userId", "role", "joinedAt")
SELECT gen_random_uuid()::text, g."id", g."ownerId", 'OWNER', g."createdAt"
FROM "Guild" g
WHERE NOT EXISTS (
  SELECT 1 FROM "GuildMember" gm
  WHERE gm."guildId" = g."id" AND gm."userId" = g."ownerId"
);

-- Backfill 2: quem já era membro de canais vira membro da guild com o maior papel encontrado
INSERT INTO "GuildMember" ("id", "guildId", "userId", "role", "joinedAt")
SELECT gen_random_uuid()::text, c."guildId", cm."userId",
  CASE
    WHEN bool_or(UPPER(cm."role") IN ('OWNER', 'ADMIN')) THEN 'ADMIN'
    WHEN bool_or(UPPER(cm."role") = 'MODERATOR') THEN 'MODERATOR'
    ELSE 'MEMBER'
  END,
  MIN(cm."joinedAt")
FROM "ChannelMember" cm
JOIN "Channel" c ON c."id" = cm."channelId"
WHERE NOT EXISTS (
  SELECT 1 FROM "GuildMember" gm
  WHERE gm."guildId" = c."guildId" AND gm."userId" = cm."userId"
)
GROUP BY c."guildId", cm."userId";
