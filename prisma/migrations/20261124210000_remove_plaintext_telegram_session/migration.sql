-- Bot-token Telegram accounts are incompatible with the MTProto provider.
UPDATE "connected_accounts"
SET "status" = 'error'
WHERE "provider" = 'telegram' AND "phoneNumber" IS NULL;

-- Erase any legacy plaintext session copies. New sessions remain in encryptedCredential.
UPDATE "connected_accounts" SET "sessionString" = NULL WHERE "sessionString" IS NOT NULL;
