ALTER TABLE "connected_accounts"
ADD COLUMN IF NOT EXISTS "sessionString" TEXT,
ADD COLUMN IF NOT EXISTS "phoneNumber" TEXT;

ALTER TABLE "conversations"
ADD COLUMN IF NOT EXISTS "followUpAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "followUpNote" TEXT;

CREATE INDEX IF NOT EXISTS "conversations_userId_followUpAt_idx"
ON "conversations"("userId", "followUpAt");
