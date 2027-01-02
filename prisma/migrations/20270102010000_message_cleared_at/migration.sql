ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "clearedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "Message_channelId_clearedAt_idx" ON "Message"("channelId", "clearedAt");
