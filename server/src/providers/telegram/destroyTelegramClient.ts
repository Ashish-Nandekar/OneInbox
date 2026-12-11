import type { TelegramClient } from 'telegram';

// disconnect() leaves GramJS's ping loop alive for reusable clients.
export async function destroyTelegramClient(client: TelegramClient) {
  try {
    await client.destroy();
  } catch {
    // A cleanup failure must not turn a successful send into a retry.
    console.warn('Telegram client cleanup failed');
  }
}
