CREATE INDEX IF NOT EXISTS "Message_channelId_deletedAt_clearedAt_createdAt_idx"
  ON "Message"("channelId", "deletedAt", "clearedAt", "createdAt");

CREATE INDEX IF NOT EXISTS "Message_authorId_createdAt_idx"
  ON "Message"("authorId", "createdAt");
